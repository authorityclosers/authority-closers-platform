"""Company-number calls in the Sales XRay CRM (/v1/lead-desk).

- ``GET/PUT /calling``: the organisation's company number, recording notice, which
  leads may be called from it, and (``PUT /calling/me``) each seller's own mobile.
- ``GET /calling/leads/{id}``: may this lead be called from the company number now?
- ``POST /leads/{id}/calls/company``: ring the seller, then the lead (the bridge).
- ``GET /calls/company/{id}``: how that call is going (the app polls while it shows).
- ``GET /calls/company/{id}/recording``: the call's recording, for the seller's app to
  send through the usual upload (consent and AI setting as for any recording).
- ``POST /telephony/{provider}/status/…``: the provider's status webhook, signed by
  its address. The webhook only nudges: what counts is what the provider's API says.
- ``GET /telephony/notice/{version}.wav``: the recording notice the lead hears.
- ``POST /telephony/plivo/{answer,notice,incoming,after}/…``: what Plivo asks during a
  call (``plivo.py``). Each address is signed for its one purpose, and each request must
  also carry Plivo's own signature for that company's account.
- ``/calling/number…``: the company number's set-up inside the app (``number_setup.py``).

Development sits behind Cloudflare Access, so its webhook and notice use the Leads
webhook's bypass (``/v1/lead-desk/meta/webhook/telephony/…``), as WhatsApp's does.

Off unless this environment has a provider (``AC_TELEPHONY_PROVIDER``) and staff
listed the organisation (``AC_TELEPHONY_TENANTS``); then the organisation's owner
turns it on in Settings → Calling. Prices never appear in any answer here.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal
from uuid import UUID

import anyio
import structlog
from fastapi import APIRouter, BackgroundTasks, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import permission
from ac_platform.lead_desk.capture import normalise_phone
from ac_platform.lead_desk.company_marks import is_open
from ac_platform.lead_desk.models import Lead, LeadDeskSettings
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.lead_desk.telephony import (
    ledger,
    number_setup,
    plivo,
    policy,
    providers,
    service,
)
from ac_platform.tenancy.models import Membership, Organisation, Tenant

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}
NOTICES_DIR = Path(__file__).parent / "notices"
_MAX_WEBHOOK = 64 * 1024
# A seller picks up within the first minute; an older answer address opens nothing.
ANSWER_WITHIN = timedelta(minutes=10)
events = structlog.get_logger(__name__)
# The app polls a live call every few seconds; the provider is asked at most this often.
_ASK_EVERY = 4.0
_asked: dict[UUID, float] = {}


class _Command(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True, str_strip_whitespace=True)


class _View(BaseModel):
    model_config = ConfigDict(populate_by_name=True)


class SourceView(_View):
    key: str
    label: str
    on: bool


class NoticeView(_View):
    version: str
    text: str


class CallingView(_View):
    available: bool
    on: bool = False
    number: str | None = None
    provider: str | None = None
    notice: NoticeView | None = None
    notices: list[NoticeView] = Field(default_factory=list)
    window_days: int = Field(default=policy.DEFAULT_WINDOW_DAYS, alias="windowDays")
    sources: list[SourceView] = Field(default_factory=list)
    my_mobile: str | None = Field(default=None, alias="myMobile")
    can_manage: bool = Field(default=False, alias="canManage")
    ready: bool = False
    blockers: list[str] = Field(default_factory=list)
    paused: str | None = None
    test_only: bool = Field(default=False, alias="testOnly")


class CallingCommand(_Command):
    on: bool
    number: str | None = Field(default=None, max_length=32)
    notice_version: str = Field(default=policy.DEFAULT_NOTICE, alias="noticeVersion", max_length=64)
    window_days: int = Field(default=policy.DEFAULT_WINDOW_DAYS, alias="windowDays", ge=1, le=90)
    sources: list[str] = Field(default_factory=lambda: list(policy.DEFAULT_SOURCES), max_length=10)


class MobileCommand(_Command):
    mobile: str | None = Field(default=None, max_length=32)


class LeadCheck(_View):
    available: bool
    reason: str | None = None
    words: str | None = None


class StartCommand(_Command):
    command_id: UUID = Field(alias="commandId")


class CompanyCallView(_View):
    id: UUID
    lead_id: UUID = Field(alias="leadId")
    status: str
    final: bool
    words: str | None = None
    talk_seconds: int | None = Field(default=None, alias="talkSeconds")
    connected: bool | None = None
    event_id: UUID | None = Field(default=None, alias="eventId")
    recording: bool = False
    requested_at: datetime = Field(alias="requestedAt")
    hung_up_by: str | None = Field(default=None, alias="hungUpBy")


class PaperView(_View):
    type: str
    label: str
    name: str | None = None


class NumberView(_View):
    """Where the company number's set-up stands. No account, key or cost is in it."""

    available: bool
    can_manage: bool = Field(default=False, alias="canManage")
    # choose, paper, ready, working, refused, live, help
    step: str = "choose"
    # While working: 1 the paper is being checked, 2 the number, 3 switching on, 4 live.
    stage: int = 0
    kind: str | None = None
    business: str | None = None
    paper: PaperView | None = None
    papers: list[PaperView] = Field(default_factory=list)
    number: str | None = None
    reason: str | None = None
    my_mobile: str | None = Field(default=None, alias="myMobile")
    legal_wait: bool = Field(default=False, alias="legalWait")


class ChooseCommand(_Command):
    kind: Literal["new", "have"]


class PaperCommand(_Command):
    type: Literal["gst", "udyam", "incorporation"]
    business: str = Field(min_length=2, max_length=120)
    name: str = Field(min_length=1, max_length=200)
    data: str = Field(min_length=8, max_length=7_200_000)  # base64 of at most 5 MB


def call_view(call: ledger.CompanyCall) -> CompanyCallView:
    return CompanyCallView(
        id=call.id,
        lead_id=call.lead_id,
        status=call.status,
        final=call.final,
        words=call.words,
        talk_seconds=call.talk_seconds,
        connected=call.lead_answered,
        event_id=call.lead_event_id,
        recording=call.recording,
        requested_at=call.requested_at,
        hung_up_by=call.hung_up_by,
    )


def sign(secret: str, tenant_id: UUID, call_id: UUID) -> str:
    """The webhook address's signature: only the provider we gave it to knows it."""
    message = f"{tenant_id}:{call_id}".encode()
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()[:32]


def sign_for(secret: str, purpose: str, tenant_id: UUID, name: str) -> str:
    """An address's signature for one purpose, so one address never opens another."""
    message = f"{purpose}:{tenant_id}:{name}".encode()
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()[:32]


def install_telephony_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk", tags=["lead-desk"])
    settings = ctx.settings
    environment = str(settings.environment)
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)
    development = environment == "development"

    def same_host(request: Request) -> None:
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=NO_STORE)

    def provider() -> providers.Provider | None:
        return providers.provider_from_env(environment=environment)

    def run() -> policy.Rules:
        return policy.rules(environment=environment)

    def base() -> str | None:
        url = settings.sales_xray_app_url
        return str(url).rstrip("/") if url is not None else None

    def hook_prefix() -> str:
        # Development: under the Leads webhook's Cloudflare Access bypass.
        return "/v1/lead-desk/meta/webhook/telephony" if development else "/v1/lead-desk/telephony"

    def status_url(tenant_id: UUID, name: str) -> Any:
        key = secret()
        root = base()

        def url(call_id: UUID) -> str | None:
            if not key or root is None:
                return None  # no webhook: the app's polling follows the call
            middle = f"{name}/" if development else f"{name}/status/"
            return (
                f"{root}{hook_prefix()}/{middle}{tenant_id}/{call_id}/"
                f"{sign(key, tenant_id, call_id)}"
            )

        return url

    def notice_url(notice: policy.Notice) -> str | None:
        root = base()
        return f"{root}{hook_prefix()}/notice/{notice.version}.wav" if root else None

    def secret() -> str:
        return (os.environ.get("AC_TELEPHONY_WEBHOOK_SECRET") or "").strip()

    def plivo_url(purpose: str, tenant_id: UUID, name: str) -> str | None:
        root, key = base(), secret()
        if root is None or not key:
            return None
        return (
            f"{root}{hook_prefix()}/plivo/{purpose}/{tenant_id}/{name}/"
            f"{sign_for(key, purpose, tenant_id, name)}"
        )

    def answer_url(tenant_id: UUID, name: str) -> Any:
        if name != "plivo":
            return None
        return lambda call_id: plivo_url("answer", tenant_id, str(call_id))

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[LeadDesk]:
        response.headers.update(PRIVATE)
        same_host(request)
        if write:
            try:
                require_safe_origin(request, settings)
            except DomainError:
                raise HTTPException(
                    403, "Use this Sales XRay page to continue.", headers=PRIVATE
                ) from None
        try:
            async with asynccontextmanager(ctx.require_actor if write else read_actor)(
                request
            ) as auth:
                actor = auth.resolved.actor
                tenant_id = actor.tenant_id
                if (
                    tenant_id is None
                    or tenant_id == settings.operations_tenant_id
                    or tenant_id == settings.public_learner_tenant_id
                ):
                    raise HTTPException(
                        403, "Leads work inside an organisation workspace.", headers=PRIVATE
                    )
                row = (
                    await auth.database.execute(
                        select(Membership.role, Person)
                        .join(Person, Person.id == Membership.person_id)
                        .where(
                            Membership.tenant_id == tenant_id,
                            Membership.person_id == actor.person_id,
                            Membership.status == "active",
                            Membership.ended_at.is_(None),
                            Membership.role.in_(SALES_XRAY_MEMBER_ROLES),
                        )
                    )
                ).first()
                organisation = await auth.database.scalar(
                    select(Organisation.tenant_id).where(Organisation.tenant_id == tenant_id)
                )
                if row is None or organisation is None:
                    raise HTTPException(
                        403, "Leads work inside an organisation workspace.", headers=PRIVATE
                    )
                yield LeadDesk(
                    auth.database,
                    Viewer(
                        person_id=actor.person_id,
                        tenant_id=tenant_id,
                        role=row[0],
                        name=person_name(row[1]),
                        session_id=actor.session_id,
                    ),
                )
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except service.CallRefused as refused:
            raise HTTPException(
                refused.status,
                refused.refusal.words,
                headers={**PRIVATE, "X-Company-Call-Refused": refused.refusal.reason},
            ) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    async def offer(desk: LeadDesk, rules: policy.Rules) -> providers.Provider | None:
        """The calling service as this company uses it; None: not offered here. Staff list
        a company in the environment, or its own switch is on (Admin, number_setup)."""
        found = provider()
        if found is None:
            return None
        config = await service.company_config(desk.db, desk.tenant_id)
        if desk.tenant_id not in rules.tenants and not number_setup.switched_on(config):
            return None
        return providers.company_provider(found, desk.tenant_id, config)

    async def calling_view(desk: LeadDesk) -> CallingView:
        rules = run()
        found = await offer(desk, rules)
        manage = desk.viewer.can_manage
        if found is None:
            return CallingView(available=False, can_manage=manage)
        _, config = await desk.settings()
        value = policy.read(config)
        blockers = [
            refusal.words
            for refusal in (
                policy.place_check(value, rules, real_provider=found.real),
                policy.mobile_check(value, rules, desk.viewer.person_id, real_provider=found.real),
            )
            if refusal is not None
        ]
        left = await service.budget(desk.db, desk.tenant_id, policy.limits(config), desk.now)
        paused = None
        if left.paused is not None:
            paused = (
                policy.PAUSED.words
                if not manage
                else "Paused until tomorrow: today's calling limit is reached."
                if left.paused == "day"
                else "Paused until the 1st: this month's calling limit is reached."
            )
        notice = value.notice
        return CallingView(
            available=True,
            on=value.on,
            number=value.number,
            provider=found.label if manage else None,
            notice=NoticeView(version=notice.version, text=notice.text) if notice else None,
            notices=[NoticeView(version=n.version, text=n.text) for n in policy.NOTICES.values()],
            window_days=value.window_days,
            sources=[
                SourceView(key=key, label=label, on=key in value.sources)
                for key, label in policy.SOURCES.items()
            ],
            my_mobile=value.mobiles.get(str(desk.viewer.person_id)),
            can_manage=manage,
            ready=not blockers and paused is None,
            blockers=blockers,
            paused=paused,
            test_only=found.real and not rules.production,
        )

    async def save(desk: LeadDesk, value: policy.CallingSettings) -> None:
        try:
            stored = policy.as_config(value)
        except ValueError as error:
            raise DeskError(422, str(error)) from None
        row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
        if row is None:
            row = LeadDeskSettings(
                tenant_id=desk.tenant_id,
                revision=1,
                config={},
                updated_by_person_id=None,
                updated_at=desk.now,
            )
            desk.db.add(row)
        # Its own part of the settings: the team settings form's revision stays.
        row.config = {**(row.config or {}), policy.KEY: stored}
        await desk.db.flush()

    async def current(desk: LeadDesk) -> policy.CallingSettings:
        row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
        return policy.read(row.config if row is not None and row.config else {})

    @router.get("/calling", response_model=CallingView, response_model_by_alias=True)
    async def calling(request: Request, response: Response) -> CallingView:
        async with desk_for(request, response) as desk:
            return await calling_view(desk)

    @router.put("/calling", response_model=CallingView, response_model_by_alias=True)
    async def save_calling(
        command: CallingCommand, request: Request, response: Response
    ) -> CallingView:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            if await offer(desk, run()) is None:
                raise DeskError(409, policy.NOT_SET_UP.words)
            number = normalise_phone(command.number) if command.number else None
            if command.number and number is None:
                raise DeskError(422, "That doesn't look like a phone number.")
            config = await service.company_config(desk.db, desk.tenant_id)
            given = number_setup.read(config)
            if (
                number_setup.switched_on(config) and given.step == "live" and number != given.number
            ):  # another number would refuse every call, and call backs would ring nobody
                raise DeskError(409, "This number was set up for your company, so it stays.")
            value = replace(
                await current(desk),
                on=command.on,
                number=number,
                notice_on=True,  # owner, 27 Oct 2026: "recording notice on"
                notice_version=command.notice_version,
                window_days=command.window_days,
                sources=tuple(command.sources),
            )
            await save(desk, value)
            return await calling_view(desk)

    @router.put("/calling/me", response_model=CallingView, response_model_by_alias=True)
    async def save_mobile(
        command: MobileCommand, request: Request, response: Response
    ) -> CallingView:
        async with desk_for(request, response, write=True) as desk:
            if await offer(desk, run()) is None:
                raise DeskError(409, policy.NOT_SET_UP.words)
            mobile = normalise_phone(command.mobile) if command.mobile else None
            if command.mobile and mobile is None:
                raise DeskError(422, "That doesn't look like a mobile number.")
            value = await current(desk)
            mobiles = {k: v for k, v in value.mobiles.items() if k != str(desk.viewer.person_id)}
            if mobile is not None:
                mobiles[str(desk.viewer.person_id)] = mobile
            await save(desk, replace(value, mobiles=mobiles))
            return await calling_view(desk)

    @router.get("/calling/leads/{lead_id}", response_model=LeadCheck, response_model_by_alias=True)
    async def lead_check(lead_id: UUID, request: Request, response: Response) -> LeadCheck:
        async with desk_for(request, response) as desk:
            rules = run()
            found = await offer(desk, rules)
            if found is None:
                return LeadCheck(available=False, reason="not_set_up")
            lead = await desk._lead(lead_id)
            if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
                return LeadCheck(
                    available=False,
                    reason="not_yours",
                    words="Only the lead's owner or a manager can call this lead.",
                )
            said = await permission.refuse_call(desk, lead)
            if said is not None:
                return LeadCheck(available=False, reason="no_permission", words=said)
            _, config = await desk.settings()
            value = policy.read(config)
            refusal = (
                policy.place_check(value, rules, real_provider=found.real)
                or policy.lead_check(
                    value,
                    rules,
                    source=lead.source,
                    asked_at=lead.created_at,
                    phone=lead.phone,
                    now=desk.now,
                    real_provider=found.real,
                )
                or policy.mobile_check(
                    value, rules, desk.viewer.person_id, real_provider=found.real
                )
            )
            if refusal is None:
                left = await service.budget(
                    desk.db, desk.tenant_id, policy.limits(config), desk.now
                )
                refusal = policy.PAUSED if left.paused is not None else None
            if refusal is not None:
                return LeadCheck(available=False, reason=refusal.reason, words=refusal.words)
            return LeadCheck(available=True)

    @router.post(
        "/leads/{lead_id}/calls/company",
        response_model=CompanyCallView,
        response_model_by_alias=True,
    )
    async def start_call(
        lead_id: UUID, command: StartCommand, request: Request, response: Response
    ) -> CompanyCallView:
        rules = run()
        async with desk_for(request, response, write=True) as desk:
            found = await offer(desk, rules)
            if found is None:
                raise service.CallRefused(policy.NOT_SET_UP)
            tenant_id = desk.tenant_id
            prepared = await service.prepare(
                desk,
                lead_id=lead_id,
                command_id=command.command_id,
                provider=found,
                run=rules,
                env=os.environ,
                status_url=status_url(tenant_id, found.name),
                notice_url=notice_url,
                answer_url=answer_url(tenant_id, found.name),
            )
        # The request is on record; now the provider, with no transaction open.
        try:
            call = await service.settle(ctx.sessions, found, prepared, now=datetime.now(UTC))
        except providers.TelephonyError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        return call_view(call)

    async def own_call(desk: LeadDesk, call_id: UUID) -> ledger.CompanyCall:
        call = await ledger.read(desk.db, desk.tenant_id, call_id)
        if call is None or not (
            desk.viewer.can_manage or call.seller_person_id == desk.viewer.person_id
        ):
            raise DeskError(404, "This call isn't on your desk.")
        return call

    @router.get(
        "/calls/company/{call_id}", response_model=CompanyCallView, response_model_by_alias=True
    )
    async def read_call(call_id: UUID, request: Request, response: Response) -> CompanyCallView:
        async with desk_for(request, response) as desk:
            call = await own_call(desk, call_id)
            tenant_id = desk.tenant_id
        now = datetime.now(UTC)
        tick = time.monotonic()
        if not call.final and tick - _asked.get(call_id, 0.0) >= _ASK_EVERY:
            _asked[call_id] = tick
            if len(_asked) > 2000:
                _asked.clear()
            call = (
                await service.refresh(ctx.sessions, provider(), tenant_id, call_id, now=now) or call
            )
        return call_view(call)

    @router.get("/calls/company/{call_id}/recording")
    async def call_recording(call_id: UUID, request: Request, response: Response) -> Response:
        async with desk_for(request, response) as desk:
            call = await own_call(desk, call_id)
            person_id = desk.viewer.person_id
        from ac_platform.lead_desk.telephony.pipeline import STATE, STORED

        intake = getattr(application.state, STATE, None)
        if intake is not None:
            async with ctx.sessions() as db:
                stored = (await intake.events(db, call)).get(STORED)
            if stored is not None:
                path = intake.path(call.tenant_id, call.id)
                if await anyio.to_thread.run_sync(path.is_file):
                    content = await anyio.to_thread.run_sync(path.read_bytes)
                    digest = hashlib.sha256(content).hexdigest()
                    if digest != stored["sha256"]:
                        raise HTTPException(
                            409, "The recording could not be verified.", headers=PRIVATE
                        )
                    async with ctx.sessions() as db, db.begin():
                        await ledger.recording_fetched(
                            db,
                            call,
                            person_id=person_id,
                            size=len(content),
                            sha256=digest,
                            now=datetime.now(UTC),
                        )
                    extension = "wav" if stored["content_type"] == "audio/wav" else "mp3"
                    filename = f"company-call.{extension}"
                    return Response(
                        content,
                        media_type=stored["content_type"],
                        headers={
                            **PRIVATE,
                            "X-Recording-Sha256": digest,
                            "Content-Disposition": f'attachment; filename="{filename}"',
                            "X-Content-Type-Options": "nosniff",
                        },
                    )
        found = await service.for_company(ctx.sessions, provider(), call.tenant_id)
        if not call.final or not call.recording or not call.sid:
            raise HTTPException(409, "There's no recording for this call yet.", headers=PRIVATE)
        if found is None or found.name != call.provider:
            raise HTTPException(409, policy.NOT_SET_UP.words, headers=PRIVATE)
        try:
            report = await service.ask(found, call)
            if not report.recording_url:
                raise providers.TelephonyError("The recording isn't ready yet.", status=409)
            recording = await found.fetch_recording(report.recording_url)
        except providers.TelephonyError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        digest = hashlib.sha256(recording.content).hexdigest()
        async with ctx.sessions() as db, db.begin():
            await ledger.recording_fetched(
                db,
                call,
                person_id=person_id,
                size=len(recording.content),
                sha256=digest,
                now=datetime.now(UTC),
                provider_url=report.recording_url if hasattr(found, "delete_recording") else None,
            )
        day = call.requested_at.astimezone(service.IST).strftime("%Y-%m-%d-%H%M")
        return Response(
            recording.content,
            media_type=recording.content_type,
            headers={
                **PRIVATE,
                "Content-Disposition": f'attachment; filename="company-call-{day}.mp3"',
                "X-Recording-Sha256": digest,
            },
        )

    # ----- the provider's side: its status webhook and the notice it plays ----------------

    async def body_of(request: Request, limit: int = _MAX_WEBHOOK) -> bytes:
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > limit:
                raise HTTPException(413, "That's too large.", headers=NO_STORE)
            raw.extend(chunk)
        return bytes(raw)

    async def from_plivo(
        found: providers.Provider | None, tenant_id: UUID, request: Request, raw: bytes
    ) -> dict[str, str]:
        """The form Plivo sent, once its signature for this company's account holds."""
        mine = await service.for_company(ctx.sessions, found, tenant_id)
        root = base()
        form = plivo.read_form(raw)
        query = f"?{request.url.query}" if request.url.query else ""
        signed = False
        if isinstance(mine, plivo.PlivoProvider) and root is not None:
            try:
                signed = await mine.signed(
                    f"{root}{request.url.path}{query}", form, request.headers
                )
            except providers.TelephonyError as error:  # its token couldn't be read just now
                raise HTTPException(503, "Try again.", headers=NO_STORE) from error
        if not signed:
            raise HTTPException(404, "Unknown call.", headers=NO_STORE)
        return {name: values[0] for name, values in form.items()}

    async def note_legs(
        tenant_id: UUID, call_id: UUID, form: dict[str, str], now: datetime
    ) -> None:
        """What a signed callback adds: which call the second phone's is, and that the
        recording is ready. The facts themselves are asked from Plivo."""
        # A call nobody picked up has no second phone: its hangup alone names the call.
        first = form.get("DialALegUUID")
        if not first and (form.get("Event") or "").lower() == "hangup":
            first = form.get("CallUUID")
        other = form.get("DialBLegUUID") or None
        ready = bool(form.get("RecordingID"))
        async with ctx.sessions() as db, db.begin():
            call = await ledger.read(db, tenant_id, call_id)
            if call is None:
                return
            if ready and not call.recording:
                await ledger.recording_ready(db, call, now=now)
            if first and (first != call.sid or (other is not None and other != call.other_leg)):
                await ledger.leg(db, call, sid=first, other_leg=other or call.other_leg, now=now)

    async def status_webhook(
        name: str,
        tenant_id: UUID,
        call_id: UUID,
        mac: str,
        request: Request,
        background: BackgroundTasks,
    ) -> dict[str, str]:
        same_host(request)
        key = secret()
        found = provider()
        if (
            not key
            or not hmac.compare_digest(mac, sign(key, tenant_id, call_id))
            or found is None
            or found.name != name
        ):
            raise HTTPException(404, "Unknown call.", headers=NO_STORE)
        raw = await body_of(request)
        now = datetime.now(UTC)
        if name == "plivo":
            form = await from_plivo(found, tenant_id, request, raw)
            await note_legs(tenant_id, call_id, form, now)
        # The signed address identifies a call; only its provider API supplies status
        # and recording URLs. Replaying or altering a callback cannot supply new facts.
        call = await service.refresh(ctx.sessions, found, tenant_id, call_id, now=now)
        from ac_platform.lead_desk.telephony.pipeline import STATE

        intake = getattr(application.state, STATE, None)
        if intake is not None and call is not None:
            background.add_task(intake.resume, found, tenant_id, call_id)
        return {"call": "final" if call is not None and call.final else "open"}

    @router.post("/telephony/{name}/status/{tenant_id}/{call_id}/{mac}")
    async def status_hook(
        name: str,
        tenant_id: UUID,
        call_id: UUID,
        mac: str,
        request: Request,
        background: BackgroundTasks,
    ) -> dict[str, str]:
        return await status_webhook(name, tenant_id, call_id, mac, request, background)

    @router.post("/meta/webhook/telephony/{name}/{tenant_id}/{call_id}/{mac}")
    async def status_hook_dev(
        name: str,
        tenant_id: UUID,
        call_id: UUID,
        mac: str,
        request: Request,
        background: BackgroundTasks,
    ) -> dict[str, str]:
        return await status_webhook(name, tenant_id, call_id, mac, request, background)

    # ----- what Plivo asks while a call is on ------------------------------------------------

    def words(xml: str) -> Response:
        return Response(xml, media_type="application/xml", headers=NO_STORE)

    async def plivo_asks(
        purpose: str,
        tenant_id: UUID,
        name: str,
        mac: str,
        request: Request,
    ) -> Response:
        same_host(request)
        key = secret()
        found = provider()
        if (
            purpose not in {"answer", "notice", "incoming", "after"}
            or not key
            or not hmac.compare_digest(mac, sign_for(key, purpose, tenant_id, name))
            or found is None
            or found.name != "plivo"
        ):
            raise HTTPException(404, "Unknown call.", headers=NO_STORE)
        form = await from_plivo(found, tenant_id, request, await body_of(request))
        now = datetime.now(UTC)
        if purpose == "incoming" and (
            form.get("HangupCause")
            or form.get("Event") == "Hangup"
            or form.get("CallStatus") in {"completed", "busy", "failed", "timeout", "no-answer"}
        ):
            # The same address hears that the call ended: nobody is rung, and a caller who
            # hung up during the notice is on the lead at once.
            ended = service.incoming_id(tenant_id, form.get("CallUUID") or "")
            await service.refresh(ctx.sessions, found, tenant_id, ended, now=now)
            return words(plivo.hangup_xml())
        if purpose == "incoming":
            return await incoming(found, tenant_id, form, now)
        if purpose == "after":
            # The seller's phone stopped ringing, or the talk ended.
            if form.get("DialStatus") == "completed":
                return words(plivo.hangup_xml())
            return words(plivo.say_xml("Nobody can pick up right now. We will call you back."))
        try:
            call_id = UUID(name)
        except ValueError:
            raise HTTPException(404, "Unknown call.", headers=NO_STORE) from None
        async with ctx.sessions() as db, db.begin():
            call = await ledger.read(db, tenant_id, call_id)
            if call is None or call.provider != "plivo" or call.final:
                raise HTTPException(404, "Unknown call.", headers=NO_STORE)
            notice = policy.NOTICES.get(call.notice_version or "")
            audio = notice_url(notice) if notice is not None else None
            if audio is None:
                return words(plivo.hangup_xml())
            if purpose == "notice":
                return words(plivo.play_xml(audio))
            lead = await db.get(Lead, call.lead_id)
            value = policy.read(await service.company_config(db, tenant_id))
            lead_phone = lead.phone if lead is not None and lead.tenant_id == tenant_id else None
            if not await is_open(db, tenant_id):
                lead_phone = None  # closed since the seller's phone rang: the lead's never does
            asked = await ledger.request_of(db, tenant_id, call_id)
            sid = form.get("CallUUID") or ""
            if sid and sid != call.sid:
                await ledger.leg(db, call, sid=sid, other_leg=None, now=now)
        play = plivo_url("notice", tenant_id, str(call_id))
        follow = status_url(tenant_id, "plivo")(call_id)
        # The number we ring is the one the call was cleared for, and only for a while.
        if (
            call.direction != "outgoing"
            or lead_phone is None
            or value.number is None
            or ledger.tail(lead_phone) != asked.get("lead_phone")
            or now - call.requested_at > ANSWER_WITHIN
            or play is None
            or follow is None
        ):
            return words(
                plivo.say_xml("This call can't be connected. Open the lead and try again.")
            )
        return words(
            plivo.bridge_xml(
                lead=lead_phone,
                caller_id=value.number,
                limit=call.time_limit,
                notice_url=play,
                status_url=follow,
            )
        )

    async def incoming(
        found: providers.Provider, tenant_id: UUID, form: dict[str, str], now: datetime
    ) -> Response:
        """A lead calls the company number: the notice, then the seller's phone."""
        sid = form.get("CallUUID") or ""
        mine = await service.for_company(ctx.sessions, found, tenant_id)
        if not sid or not isinstance(mine, plivo.PlivoProvider):
            return words(plivo.hangup_xml())

        def number(raw: str | None) -> str | None:
            digits = (raw or "").strip().lstrip("+")
            return normalise_phone(f"+{digits}") if digits.isdigit() else None

        try:
            locked = await mine.recordings_locked()
        except providers.TelephonyError:
            locked = False
        if not locked:  # no recording that others could open, and no unrecorded call either
            return words(plivo.say_xml(service.NOT_ANSWERING))
        async with ctx.sessions() as db, db.begin():
            back = await service.call_back(
                db,
                tenant_id=tenant_id,
                sid=sid,
                caller=number(form.get("From")),
                number=number(form.get("To")),
                provider=mine,
                run=run(),
                env=os.environ,
                record=True,
                now=now,
            )
        if back.call is None or back.seller is None or back.number is None:
            return words(plivo.say_xml(back.words or service.NOT_ANSWERING))
        notice = policy.NOTICES.get(back.call.notice_version or "")
        audio = notice_url(notice) if notice is not None else None
        follow = status_url(tenant_id, "plivo")(back.call.id)
        after = plivo_url("after", tenant_id, str(back.call.id))
        if audio is None or follow is None or after is None:
            return words(plivo.say_xml(service.NOT_ANSWERING))
        return words(
            plivo.callback_xml(
                seller=back.seller,
                caller_id=back.number,
                limit=back.call.time_limit,
                notice_url=audio,
                status_url=follow,
                after_url=after,
            )
        )

    @router.post("/telephony/plivo/{purpose}/{tenant_id}/{name}/{mac}")
    async def plivo_hook(
        purpose: str, tenant_id: UUID, name: str, mac: str, request: Request
    ) -> Response:
        return await plivo_asks(purpose, tenant_id, name, mac, request)

    # Plivo's pages don't say how it reads the notice (confirmSound), so both ways work.
    @router.get("/telephony/plivo/notice/{tenant_id}/{name}/{mac}")
    @router.get("/meta/webhook/telephony/plivo/notice/{tenant_id}/{name}/{mac}")
    async def plivo_notice(tenant_id: UUID, name: str, mac: str, request: Request) -> Response:
        return await plivo_asks("notice", tenant_id, name, mac, request)

    @router.post("/meta/webhook/telephony/plivo/{purpose}/{tenant_id}/{name}/{mac}")
    async def plivo_hook_dev(
        purpose: str, tenant_id: UUID, name: str, mac: str, request: Request
    ) -> Response:
        return await plivo_asks(purpose, tenant_id, name, mac, request)

    # ----- the company number's set-up --------------------------------------------------------

    def papers() -> Path | None:
        from ac_platform.lead_desk.telephony.pipeline import STATE

        intake = getattr(application.state, STATE, None)
        return intake.root.parent / "company-papers" if intake is not None else None

    async def move_on(tenant_id: UUID) -> None:
        try:
            await number_setup.advance(
                ctx.sessions,
                provider(),
                tenant_id,
                incoming_url=lambda tenant: plivo_url("incoming", tenant, "number"),
                papers=papers(),
            )
        except Exception:  # noqa: BLE001 - the sweep goes on with it
            events.warning("lead_desk_company_number_step_failed")

    application.state.company_number_step = move_on

    async def number_view(desk: LeadDesk) -> NumberView:
        config = await service.company_config(desk.db, desk.tenant_id)
        manage = desk.viewer.can_manage
        if not number_setup.switched_on(config):
            return NumberView(available=False, can_manage=manage)
        value, calling_ = number_setup.read(config), policy.read(config)
        found, rules = provider(), run()
        organisation = await desk.db.scalar(select(Tenant.name).where(Tenant.id == desk.tenant_id))
        me = str(desk.viewer.person_id)
        mine = calling_.mobiles.get(me)
        if mine is None and manage:
            person = await desk.db.get(Person, desk.viewer.person_id)
            mine = (
                normalise_phone(person.whatsapp_number)
                if person and person.whatsapp_number
                else None
            )
        paper = value.paper or {}
        kind = str(paper.get("type") or "")
        return NumberView(
            available=True,
            can_manage=manage,
            step="working" if value.step in number_setup.WORKING else value.step,
            stage={"account": 1, "review": 1, "renting": 2, "linking": 3, "live": 4}.get(
                value.step, 0
            ),
            kind=value.kind,
            business=(value.business or organisation) if manage else None,
            paper=PaperView(type=kind, label=number_setup.PAPERS[kind], name=str(paper.get("name")))
            if manage and kind in number_setup.PAPERS
            else None,
            papers=[PaperView(type=k, label=label) for k, label in number_setup.PAPERS.items()],
            number=value.number if value.step == "live" else None,
            reason=value.reason if manage and value.step == "refused" else None,
            my_mobile=mine,
            legal_wait=found is not None
            and found.real
            and rules.production
            and not rules.counsel_cleared,
        )

    @asynccontextmanager
    async def setup_for(
        request: Request, response: Response, steps: set[str]
    ) -> AsyncIterator[tuple[LeadDesk, LeadDeskSettings, number_setup.Setup]]:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            row = await number_setup.row_for(desk.db, desk.tenant_id, desk.now)
            if not number_setup.switched_on(row.config or {}):
                raise DeskError(404, "The company number isn't offered here yet.")
            value = number_setup.read(row.config or {})
            if value.step not in steps:
                raise DeskError(409, "Your number is already being set up.")
            yield desk, row, value

    async def keep(
        desk: LeadDesk, row: LeadDeskSettings, value: number_setup.Setup, said: str | None = None
    ) -> None:
        await number_setup.save(
            desk.db,
            row,
            value,
            now=desk.now,
            person_id=desk.viewer.person_id,
            session_id=desk.viewer.session_id,
            said=said,
        )

    @router.get("/calling/number", response_model=NumberView, response_model_by_alias=True)
    async def company_number(request: Request, response: Response) -> NumberView:
        async with desk_for(request, response) as desk:
            return await number_view(desk)

    @router.put("/calling/number", response_model=NumberView, response_model_by_alias=True)
    async def choose_number(
        command: ChooseCommand, request: Request, response: Response
    ) -> NumberView:
        async with setup_for(request, response, {"choose", "paper", "ready", "refused"}) as (
            desk,
            row,
            value,
        ):
            found = provider()
            # A company with its own account at Plivo had its papers checked there.
            own = isinstance(found, plivo.PlivoProvider) and desk.tenant_id in found.accounts.own
            step: number_setup.Step = "ready" if own or value.step == "ready" else "paper"
            await keep(desk, row, replace(value, kind=command.kind, step=step))
            return await number_view(desk)

    @router.put("/calling/number/paper", response_model=NumberView, response_model_by_alias=True)
    async def add_paper(command: PaperCommand, request: Request, response: Response) -> NumberView:
        root = papers()
        try:
            content = base64.b64decode(command.data, validate=True)
        except ValueError:
            content = b""
        found_kind = number_setup.paper_kind(content)
        if found_kind is None:
            raise HTTPException(422, "Add a PDF or a photo (JPG or PNG).", headers=PRIVATE)
        if len(content) > number_setup.MAX_PAPER:
            raise HTTPException(413, "That file is over 5 MB. Add a smaller one.", headers=PRIVATE)
        if root is None:
            raise HTTPException(503, "Papers can't be added here yet.", headers=PRIVATE)
        async with setup_for(request, response, {"paper", "ready", "refused"}) as (
            desk,
            row,
            value,
        ):
            digest = await number_setup.keep_paper(root, desk.tenant_id, content)
            await keep(
                desk,
                row,
                replace(
                    value,
                    step="ready",
                    business=command.business,
                    reason=None,
                    paper={
                        "type": command.type,
                        "name": command.name,
                        "bytes": len(content),
                        "sha256": digest,
                        "content_type": found_kind,
                    },
                ),
                said="paper",
            )
            return await number_view(desk)

    @router.post("/calling/number/start", response_model=NumberView, response_model_by_alias=True)
    async def start_number(
        command: MobileCommand,
        request: Request,
        response: Response,
        background: BackgroundTasks,
    ) -> NumberView:
        async with setup_for(request, response, {"ready"}) as (desk, row, value):
            mobile = normalise_phone(command.mobile) if command.mobile else None
            if command.mobile and mobile is None:
                raise DeskError(422, "That doesn't look like a mobile number.")
            if mobile is not None:
                calling_ = policy.read(row.config or {})
                stored = policy.as_config(
                    replace(
                        calling_,
                        mobiles={**calling_.mobiles, str(desk.viewer.person_id): mobile},
                    )
                )
                row.config = {**(row.config or {}), policy.KEY: stored}
            await keep(desk, row, replace(value, step="account", started_at=desk.now.isoformat()))
            tenant_id = desk.tenant_id
            view = await number_view(desk)
        background.add_task(move_on, tenant_id)
        return view

    def notice_audio(file_name: str, request: Request) -> Response:
        same_host(request)
        notice = policy.NOTICES.get(file_name.removesuffix(".wav"))
        if notice is None or not file_name.endswith(".wav"):
            raise HTTPException(404, "No such notice.", headers=NO_STORE)
        return Response(
            (NOTICES_DIR / notice.file).read_bytes(),
            media_type="audio/wav",
            headers={"Cache-Control": "public, max-age=86400"},
        )

    @router.get("/telephony/notice/{file_name}")
    def notice(file_name: str, request: Request) -> Response:
        return notice_audio(file_name, request)

    @router.get("/meta/webhook/telephony/notice/{file_name}")
    def notice_dev(file_name: str, request: Request) -> Response:
        return notice_audio(file_name, request)

    application.include_router(router)
