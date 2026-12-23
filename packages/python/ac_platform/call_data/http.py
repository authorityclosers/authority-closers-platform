"""Call data API on the Sales XRay account session (/v1/sales-xray/call-data).

- GET  /leads/{lead_id}            a lead's facts from its calls, its open questions
- POST /objects/{object_id}/decision  a person's accept, edit or reject (writes the
  lead through the Lead Desk's own edit, so its owner and revision rules apply; a
  kept follow-up with a date ahead sets the lead's next call when it has none)
- POST /objects/{object_id}/undo-fill  one tap puts back a lead field the engine
  filled, while nobody has changed it since (the fact is rejected, so the same
  words don't fill it again)
- GET  /prospect-facts?lead_id=|call_id=  the agreed read for Prospect's Information
- GET  /taxonomy                   every type the engine knows, for the web app
- GET  /leads/{lead_id}/profile    the prospect profile, each field with where it came from
- GET  /commitments?lead_id=|call_id=  the after-call sheet's cards: what the call committed
- GET  /commitments?lead_id=&open=true  what the lead's calls still leave open: unanswered
  cards of the last week and the tasks that added themselves
- GET  /commitments/pending        the viewer's own unanswered cards, last day
- POST /commitments/{id}/decision  confirm, change or no (idempotent by command id)
- POST /commitments/{id}/undo      one tap undoes a card added by itself
- GET|PUT /commitments/settings    minutes before an unanswered card adds itself (0: never)

The after-call sheet is not the phone call report: /report and /transcript are unchanged.

Lead reads and writes go through the Lead Desk's visibility rules. A call's
facts without a lead are visible to the salesperson on that call and to the
workspace's owners and admins.
"""

from __future__ import annotations

import contextlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID, uuid5

from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from ac_platform.call_data import commitments, facts, profile, taxonomy, undo
from ac_platform.call_data.models import CallObject
from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk.contracts import FollowUp, LeadEdit
from ac_platform.lead_desk.store import MANAGERS, DeskError, LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
LEAD_LIMITS = {"name": 200, "company": 200, "city": 120, "interest": 200}


class DecisionCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command_id: UUID
    decision: Literal["accepted", "edited", "rejected"]
    value: dict[str, Any] | None = Field(default=None)


class UndoFillCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command_id: UUID


class CommitmentCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    command_id: UUID
    decision: Literal["confirm", "edit", "dismiss"]
    due_at: AwareDatetime | None = None
    kind: Literal["call_back", "whatsapp", "email", "send_file", "meeting", "other"] | None = None
    note: str | None = Field(default=None, max_length=commitments.NOTE_LIMIT)


class CommitmentUndo(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command_id: UUID


class CommitmentSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    auto_minutes: int = Field(ge=0, le=commitments.AUTO_MINUTES_RANGE[1])


def install_call_data_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/sales-xray/call-data", tags=["call-data"])
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)
    settings = ctx.settings

    def same_host(request: Request) -> None:
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Call facts are unavailable here.", headers=PRIVATE)

    @asynccontextmanager
    async def workspace(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[tuple[Any, Viewer]]:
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
                if tenant_id is None or tenant_id in (
                    settings.operations_tenant_id,
                    settings.public_learner_tenant_id,
                ):
                    raise HTTPException(403, "Open a workspace first.", headers=PRIVATE)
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
                if row is None:
                    raise HTTPException(403, "Open a workspace first.", headers=PRIVATE)
                yield (
                    auth,
                    Viewer(
                        person_id=actor.person_id,
                        tenant_id=tenant_id,
                        role=row[0],
                        name=person_name(row[1]),
                    ),
                )
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except facts.FactsError as error:
            raise HTTPException(error.status, _words(error.code), headers=PRIVATE) from None
        except commitments.CommitmentError as error:
            raise HTTPException(
                error.status,
                commitments.WORDS.get(error.code, "Check it and try again."),
                headers=PRIVATE,
            ) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see this.", headers=PRIVATE) from None

    def no_query(request: Request, allowed: frozenset[str] = frozenset()) -> None:
        if any(name not in allowed for name in request.query_params):
            raise HTTPException(422, "Remove the extra address options.", headers=PRIVATE)

    async def lead_view(auth: Any, viewer: Viewer, lead_id: UUID) -> dict[str, Any]:
        detail = await LeadDesk(auth.database, viewer).detail(lead_id)
        lead = detail.lead
        columns = {
            "name": lead.name,
            "company": lead.company,
            "city": lead.city,
            "interest": lead.interest,
        }
        view: dict[str, Any] = await auth.database.run_sync(
            lambda session: facts.lead_facts(
                session.connection(), viewer.tenant_id, lead_id, columns
            )
        )
        return view

    @router.get("/taxonomy")
    async def read_taxonomy(request: Request, response: Response) -> dict[str, object]:
        no_query(request)
        response.headers.update(PRIVATE)
        same_host(request)
        return taxonomy.registry()

    @router.get("/leads/{lead_id}")
    async def read_lead(lead_id: UUID, request: Request, response: Response) -> dict[str, Any]:
        no_query(request)
        async with workspace(request, response) as (auth, viewer):
            return await lead_view(auth, viewer, lead_id)

    @router.post("/objects/{object_id}/decision")
    async def decide(
        object_id: UUID, command: DecisionCommand, request: Request, response: Response
    ) -> dict[str, Any]:
        no_query(request)
        async with workspace(request, response, write=True) as (auth, viewer):
            database = auth.database
            owner = await database.execute(
                select(CallObject.lead_id, CallObject.person_id).where(
                    CallObject.id == object_id, CallObject.tenant_id == viewer.tenant_id
                )
            )
            found = owner.first()
            if found is None:
                raise HTTPException(404, "This fact is not here any more.", headers=PRIVATE)
            desk = LeadDesk(database, viewer)
            detail = await desk.detail(found.lead_id) if found.lead_id else None
            if detail is None and not (
                viewer.role in MANAGERS or found.person_id == viewer.person_id
            ):
                raise HTTPException(404, "This fact is not here any more.", headers=PRIVATE)
            now = datetime.now(UTC)
            decided = await database.run_sync(
                lambda session: facts.plan_decision(
                    session.connection(),
                    tenant_id=viewer.tenant_id,
                    object_id=object_id,
                    person_id=viewer.person_id,
                    decision=command.decision,
                    value=command.value,
                    command_id=command.command_id,
                    now=now,
                )
            )
            written = False
            if detail is not None and decided.lead_field and decided.lead_value:
                field = decided.lead_field
                value = decided.lead_value.strip()[: LEAD_LIMITS[field]]
                current = getattr(detail.lead, field)
                if value and (current or "").strip().casefold() != value.casefold():
                    await desk.edit(
                        detail.lead.lead_id,
                        LeadEdit(
                            command_id=uuid5(command.command_id, "lead-field"),
                            expected_revision=detail.lead.revision,
                            **{field: value},
                        ),
                    )
                    written = True
            # A follow-up the person kept becomes the lead's next call when it has none
            # (owner, 25 Oct 2026, the after-call chain); a next call already set stays.
            if detail is not None and decided.next_call is not None:
                lead = (await desk.detail(detail.lead.lead_id)).lead
                if lead.next_action_at is None:
                    # A closed lead keeps no next call; the answer still counts.
                    with contextlib.suppress(DeskError):
                        await desk.follow_up(
                            lead.lead_id,
                            FollowUp(
                                command_id=uuid5(command.command_id, "next-call"),
                                expected_revision=lead.revision,
                                at=decided.next_call,
                            ),
                        )
            try:
                await database.run_sync(
                    lambda session: facts.save_decision(
                        session.connection(), decided, lead_written=written
                    )
                )
                await database.flush()
            except IntegrityError:
                raise HTTPException(
                    409, "Someone answered this already. Refresh to see it.", headers=PRIVATE
                ) from None
            if found.lead_id is None:
                return {"schema": facts.LEAD_SCHEMA, "decided": str(object_id)}
            return await lead_view(auth, viewer, found.lead_id)

    @router.post("/objects/{object_id}/undo-fill")
    async def undo_fill(
        object_id: UUID, command: UndoFillCommand, request: Request, response: Response
    ) -> dict[str, Any]:
        no_query(request)
        async with workspace(request, response, write=True) as (auth, viewer):
            try:
                lead_id = await undo.undo_fill(
                    auth.database, viewer, object_id, command.command_id, datetime.now(UTC)
                )
            except IntegrityError:
                raise HTTPException(
                    409, "Someone answered this already. Refresh to see it.", headers=PRIVATE
                ) from None
            return await lead_view(auth, viewer, lead_id)

    @router.get("/prospect-facts")
    async def prospect_facts(
        request: Request,
        response: Response,
        lead_id: UUID | None = None,
        call_id: UUID | None = None,
        open: bool = False,  # noqa: A002 - the address option's name
    ) -> dict[str, Any]:
        no_query(request, frozenset({"lead_id", "call_id", "open"}))
        if (lead_id is None) == (call_id is None) or (open and lead_id is None):
            raise HTTPException(422, "Ask for one lead or one call.", headers=PRIVATE)
        async with workspace(request, response) as (auth, viewer):
            if lead_id is not None:
                await LeadDesk(auth.database, viewer).detail(lead_id)
                where = (CallObject.tenant_id == viewer.tenant_id) & (CallObject.lead_id == lead_id)
                subject = {"kind": "lead", "id": str(lead_id)}
            else:
                where = (CallObject.tenant_id == viewer.tenant_id) & (
                    CallObject.submission_id == call_id
                )
                if viewer.role not in MANAGERS:
                    where = where & (CallObject.person_id == viewer.person_id)
                subject = {"kind": "call", "id": str(call_id)}
            result: dict[str, Any] = await auth.database.run_sync(
                lambda session: facts.prospect_facts(session.connection(), where, subject)
            )
            return result

    @router.get("/leads/{lead_id}/profile")
    async def read_profile(lead_id: UUID, request: Request, response: Response) -> dict[str, Any]:
        no_query(request)
        async with workspace(request, response) as (auth, viewer):
            # The lead's own row (its real phone tells a placeholder name), visible to them.
            lead = await LeadDesk(auth.database, viewer)._lead(lead_id)
            result: dict[str, Any] = await auth.database.run_sync(
                lambda session: profile.lead_profile(session.connection(), viewer.tenant_id, lead)
            )
            return result

    @router.get("/commitments")
    async def read_commitments(
        request: Request,
        response: Response,
        lead_id: UUID | None = None,
        call_id: UUID | None = None,
        still_open: Annotated[bool, Query(alias="open")] = False,
    ) -> dict[str, Any]:
        no_query(request, frozenset({"lead_id", "call_id", "open"}))
        if (lead_id is None) == (call_id is None) or (still_open and lead_id is None):
            raise HTTPException(422, "Ask for one lead or one call.", headers=PRIVATE)
        async with workspace(request, response) as (auth, viewer):
            desk = LeadDesk(auth.database, viewer)
            if lead_id is not None:
                if still_open:
                    return await commitments.open_view(desk, lead_id)
                return await commitments.lead_view(desk, lead_id)
            assert call_id is not None
            return await commitments.call_view(desk, call_id)

    @router.get("/commitments/pending")
    async def read_pending(request: Request, response: Response) -> dict[str, Any]:
        no_query(request)
        async with workspace(request, response) as (auth, viewer):
            return await commitments.pending_view(LeadDesk(auth.database, viewer))

    @router.get("/commitments/settings")
    async def read_commitment_settings(request: Request, response: Response) -> dict[str, Any]:
        no_query(request)
        async with workspace(request, response) as (auth, viewer):
            config = (await LeadDesk(auth.database, viewer).settings())[1]
            return {"auto_minutes": commitments.auto_minutes(config)}

    @router.put("/commitments/settings")
    async def save_commitment_settings(
        command: CommitmentSettings, request: Request, response: Response
    ) -> dict[str, Any]:
        no_query(request)
        async with workspace(request, response, write=True) as (auth, viewer):
            minutes = await commitments.save_auto_minutes(
                LeadDesk(auth.database, viewer), command.auto_minutes
            )
            return {"auto_minutes": minutes}

    @router.post("/commitments/{item_id}/decision")
    async def answer_commitment(
        item_id: UUID, command: CommitmentCommand, request: Request, response: Response
    ) -> dict[str, Any]:
        no_query(request)
        async with workspace(request, response, write=True) as (auth, viewer):
            desk = LeadDesk(auth.database, viewer)
            try:
                lead_id = await commitments.answer(
                    desk,
                    item_id,
                    commitments.Answer(
                        command_id=command.command_id,
                        decision=command.decision,
                        due_at=command.due_at,
                        kind=command.kind,
                        note=command.note or None,
                    ),
                )
                await auth.database.flush()
            except IntegrityError:
                raise HTTPException(
                    409, "Someone answered this already. Refresh to see it.", headers=PRIVATE
                ) from None
            return await commitments.lead_view(desk, lead_id)

    @router.post("/commitments/{item_id}/undo")
    async def undo_commitment(
        item_id: UUID, command: CommitmentUndo, request: Request, response: Response
    ) -> dict[str, Any]:
        no_query(request)
        async with workspace(request, response, write=True) as (auth, viewer):
            desk = LeadDesk(auth.database, viewer)
            try:
                lead_id = await commitments.undo(desk, item_id, command.command_id)
                await auth.database.flush()
            except IntegrityError:
                raise HTTPException(
                    409, "Someone answered this already. Refresh to see it.", headers=PRIVATE
                ) from None
            return await commitments.lead_view(desk, lead_id)

    application.include_router(router)


_WORDS = {
    "decision_unknown": "Choose keep, change or remove.",
    "command_reused": "That answer was for another fact.",
    "fact_missing": "This fact is not here any more.",
    "fact_replaced": "A newer reading of the call replaced this fact. Refresh to see it.",
    "fact_type_retired": "This kind of fact is no longer used.",
    "already_answered": "This was answered already.",
    "fill_gone": "This was already changed or removed. Refresh to see it.",
    "fill_old": "This was filled before undo was possible. Change it on the lead instead.",
    "fill_changed": "Someone changed this field since. Nothing was undone.",
    "fill_name": "A lead needs a name. Change it on the lead instead.",
}


def _words(code: str) -> str:
    return _WORDS.get(code, "Check the value and try again.")
