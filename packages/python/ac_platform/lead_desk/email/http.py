"""Email API on the active Sales XRay organisation session. No provider secrets in DTOs."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

import httpx
from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse
from pydantic import Field
from sqlalchemy import and_, func, or_, select

from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import outbound, outreach
from ac_platform.lead_desk.email import inbox, providers, reconcile, recovery, service, webhook
from ac_platform.lead_desk.email.content import VARIABLES, ContentError, render
from ac_platform.lead_desk.email.models import (
    EmailCampaign,
    EmailMailbox,
    EmailMessage,
    EmailSubscription,
    EmailTemplate,
)
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.say import held
from ac_platform.lead_desk.store import LeadDesk, Viewer, person_name
from ac_platform.outbox.repository import RecoveryStateRepository
from ac_platform.tenancy.models import Membership, Organisation

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie", "Referrer-Policy": "no-referrer"}


class Consent(service.Command):
    command_id: UUID
    agreed: bool
    evidence: str = Field(min_length=1, max_length=200)


class CloseHeld(service.Command):
    reason: str = Field(min_length=1, max_length=500)


class Change(service.Command):
    status: Literal["running", "paused", "cancelled"]


def message_view(row: EmailMessage) -> dict[str, Any]:
    return {
        "id": str(row.id),
        "lead_id": str(row.lead_id),
        "direction": row.direction,
        "status": row.status,
        "from": row.sender,
        "to": row.recipient,
        "subject": row.subject,
        "text": row.text_body,
        "at": row.created_at.isoformat(),
        "error_code": row.error_code,
    }


def template_view(row: EmailTemplate) -> dict[str, Any]:
    return {
        "id": str(row.id),
        "version": row.version,
        "name": row.name,
        "subject": row.subject,
        "body": row.body,
        "archived": row.archived,
        "at": row.created_at.isoformat(),
    }


def install(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk/email", tags=["lead-email"])
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    def host(request: Request) -> None:
        if not ctx.settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Email isn't available here.", headers=PRIVATE)

    def request_origin(request: Request) -> str:
        host(request)
        # Return to the same approved host family as the host-only session cookie.
        origin = ctx.settings.sales_xray_origin_for(request.url.hostname)
        if not origin:
            raise providers.ProviderError("unavailable")
        return origin.rstrip("/")

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False, callback: bool = False
    ) -> AsyncIterator[LeadDesk]:
        response.headers.update(PRIVATE)
        host(request)
        try:
            if write and not callback:
                require_safe_origin(request, ctx.settings)
            async with asynccontextmanager(ctx.require_actor if write else read_actor)(
                request
            ) as auth:
                actor = auth.resolved.actor
                tenant = actor.tenant_id
                if tenant is None or tenant in {
                    ctx.settings.operations_tenant_id,
                    ctx.settings.public_learner_tenant_id,
                }:
                    raise HTTPException(403, "Use an organisation workspace.", headers=PRIVATE)
                org = await auth.database.scalar(
                    select(Organisation.tenant_id).where(Organisation.tenant_id == tenant)
                )
                found = (
                    await auth.database.execute(
                        select(Membership.role, Person)
                        .join(Person, Person.id == Membership.person_id)
                        .where(
                            Membership.tenant_id == tenant,
                            Membership.person_id == actor.person_id,
                            Membership.status == "active",
                            Membership.ended_at.is_(None),
                        )
                    )
                ).first()
                if org is None or found is None:
                    raise HTTPException(
                        403, "Use an active organisation membership.", headers=PRIVATE
                    )
                desk = LeadDesk(
                    auth.database,
                    Viewer(
                        actor.person_id, tenant, found[0], person_name(found[1]), actor.session_id
                    ),
                )
                await service.allowed(desk)
                yield desk
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except providers.ProviderError as error:
            raise HTTPException(409, str(error), headers=PRIVATE) from None
        except ContentError as error:
            raise HTTPException(422, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(
                403 if write else 401, "Sign in and use this Sales XRay page.", headers=PRIVATE
            ) from None

    @router.get("/settings")
    async def settings(request: Request, response: Response) -> dict[str, Any]:
        async with desk_for(request, response) as desk:
            rows = list(
                await desk.db.scalars(
                    select(EmailMailbox).where(
                        EmailMailbox.tenant_id == desk.tenant_id,
                        EmailMailbox.person_id == desk.viewer.person_id,
                    )
                )
            )
            return {
                "manager": desk.viewer.can_manage,
                "providers": [
                    {
                        "provider": provider,
                        "ready": providers.app(provider) is not None,
                    }
                    for provider in ("microsoft", "google")
                ],
                "bulk_ready": providers.bulk_app() is not None,
                "variables": sorted(VARIABLES),
                "mailboxes": [
                    {
                        "id": str(row.id),
                        "provider": row.provider,
                        "address": row.address,
                        "status": row.status,
                        "synced_at": row.sync_at.isoformat() if row.sync_at else None,
                    }
                    for row in rows
                ],
            }

    @router.post("/oauth/{provider}/start")
    async def connect(
        provider: Literal["microsoft", "google"], request: Request, response: Response
    ) -> dict[str, str]:
        async with desk_for(request, response, write=True) as desk:
            cfg = providers.app(provider)
            if cfg is None:
                raise providers.ProviderError("unavailable")
            return {"url": await service.start_connect(desk, cfg, request_origin(request))}

    @router.get("/oauth/{provider}/callback")
    async def callback(
        provider: Literal["microsoft", "google"],
        request: Request,
        response: Response,
        state: str = Query(min_length=43, max_length=128),
        code: str | None = Query(default=None, max_length=16_384),
        error: str | None = Query(default=None, max_length=200),
    ) -> RedirectResponse:
        origin = request_origin(request)
        cfg = providers.app(provider)
        if cfg is None:
            raise HTTPException(409, "Email is being set up.", headers=PRIVATE)
        # Consume/commit before exchange, including a cancelled authorization.
        async with desk_for(request, response, write=True, callback=True) as desk:
            challenge = await service.consume_connect(desk, cfg, state)
        outcome = "cancelled"
        if not error and code:
            try:
                async with httpx.AsyncClient(verify=await outbound.trusted()) as client:
                    adapter = providers.Mailbox(cfg, client)
                    tokens = await adapter.exchange(
                        code=code,
                        redirect_uri=providers.callback_url(origin, provider),
                        verifier=challenge.verifier,
                    )
                    sender = await adapter.identity(tokens.access)
                async with desk_for(request, response, write=True, callback=True) as desk:
                    await service.finish_connect(desk, cfg, challenge, tokens, sender)
                outcome = "connected"
            except providers.ProviderError:
                outcome = "failed"
        return RedirectResponse(
            origin + "/settings/email?connection=" + outcome, status_code=303, headers=PRIVATE
        )

    @router.post("/mailboxes/{mailbox_id}/disconnect")
    async def disconnect(mailbox_id: UUID, request: Request, response: Response) -> dict[str, bool]:
        async with desk_for(request, response, write=True) as desk:
            await service.disconnect(desk, mailbox_id)
            return {"disconnected": True}

    @router.post("/mailboxes/{mailbox_id}/sync")
    async def sync(mailbox_id: UUID, request: Request, response: Response) -> dict[str, int]:
        async with desk_for(request, response, write=True) as desk:
            await service.mailbox(desk, mailbox_id)
        async with httpx.AsyncClient(verify=await outbound.trusted()) as client:
            added = await inbox.sync_one(
                ctx.sessions,
                mailbox_id,
                client,
                now=datetime.now(UTC),
                external_side_effects_hold=ctx.settings.external_side_effects_hold,
            )
        return {"added": added}

    @router.get("/leads/{lead_id}")
    async def history(
        lead_id: UUID,
        request: Request,
        response: Response,
        before: datetime | None = None,
        before_id: UUID | None = None,
    ) -> dict[str, Any]:
        async with desk_for(request, response) as desk:
            lead = await desk._lead(lead_id)
            query = select(EmailMessage).where(
                EmailMessage.tenant_id == desk.tenant_id, EmailMessage.lead_id == lead.id
            )
            if before is not None:
                if before.tzinfo is None:
                    raise DeskError(422, "The history time needs a timezone.")
                if before_id is None:
                    raise DeskError(422, "Use the message reference with the history time.")
                query = query.where(
                    or_(
                        EmailMessage.created_at < before,
                        and_(EmailMessage.created_at == before, EmailMessage.id < before_id),
                    )
                )
            rows = list(
                await desk.db.scalars(
                    query.order_by(EmailMessage.created_at.desc(), EmailMessage.id.desc()).limit(
                        101
                    )
                )
            )
            return {
                "email": lead.email,
                "messages": [message_view(row) for row in rows[:100]],
                "more": len(rows) > 100,
                "email_opt_in": (lead.payload or {}).get("email_opt_in") is True,
            }

    @router.post("/leads/{lead_id}/send", status_code=202)
    async def send(
        lead_id: UUID,
        command: service.Send,
        request: Request,
        response: Response,
        as_it_is: Annotated[bool, Query(alias="asItIs")] = False,
    ) -> dict[str, Any]:
        async with desk_for(request, response, write=True) as desk:

            async def sent() -> bool:
                return bool(
                    await desk.db.scalar(
                        select(EmailMessage.id).where(
                            EmailMessage.tenant_id == desk.tenant_id,
                            EmailMessage.command_id == command.command_id,
                        )
                    )
                )

            read = render(command.subject, command.body, dict.fromkeys(VARIABLES, ""))
            await held.hold(
                desk,
                lead_id,
                [read.subject, read.text],
                command_id=command.command_id,
                sent=sent,
                as_it_is=as_it_is,
            )
            return message_view(await service.queue(desk, lead_id, command))

    @router.post("/leads/{lead_id}/consent")
    async def consent(
        lead_id: UUID, command: Consent, request: Request, response: Response
    ) -> dict[str, bool]:
        async with desk_for(request, response, write=True) as desk:
            await service.lock(desk)
            lead = await desk._lead(lead_id, lock=True)
            # A no is irreversible from this record screen; a resubscription needs
            # an authenticated recipient flow rather than a seller's checkbox.
            if command.agreed and "email" in await outreach.opt_outs(
                desk.db, desk.tenant_id, lead.id
            ):
                raise DeskError(
                    409, "This address has unsubscribed. It cannot be opted in from this screen."
                )
            # Lead event command IDs are already the desk's idempotency authority.
            from ac_platform.lead_desk.models import LeadEvent

            previous_event = await desk.db.scalar(
                select(LeadEvent).where(
                    LeadEvent.tenant_id == desk.tenant_id,
                    LeadEvent.command_id == command.command_id,
                )
            )
            if previous_event is not None:
                if previous_event.lead_id != lead.id or (
                    previous_event.data.get("email_opt_in") != command.agreed
                    or previous_event.data.get("evidence") != command.evidence
                ):
                    raise DeskError(409, "This consent reference has already been used.")
                return {"recorded": True}
            lead.payload = {**lead.payload, "email_opt_in": command.agreed}
            desk._event(
                lead,
                "edited",
                {
                    "email_opt_in": command.agreed,
                    "evidence": command.evidence,
                    "by": str(desk.viewer.person_id),
                },
                actor=desk.viewer.person_id,
                command_id=command.command_id,
            )
            if not command.agreed:
                await outreach.record_opt_out(desk, lead, "email", "recorded_by_seller")
                sub = await service.subscription(desk, lead.email or "")
                sub.suppressed_at = desk.now
            return {"recorded": True}

    @router.post("/messages/{message_id}/reconcile")
    async def reconcile_message(
        message_id: UUID, request: Request, response: Response
    ) -> dict[str, Any]:
        async with (
            desk_for(request, response, write=True) as desk,
            httpx.AsyncClient(verify=await outbound.trusted()) as client,
        ):
            return message_view(await reconcile.reconcile(desk, message_id, client))

    @router.post("/messages/{message_id}/cancel")
    async def cancel(message_id: UUID, request: Request, response: Response) -> dict[str, Any]:
        async with desk_for(request, response, write=True) as desk:
            await service.lock(desk)
            row = await desk.db.scalar(
                select(EmailMessage)
                .where(
                    EmailMessage.tenant_id == desk.tenant_id,
                    EmailMessage.id == message_id,
                    EmailMessage.actor_id == desk.viewer.person_id,
                )
                .with_for_update()
            )
            if row is None:
                raise DeskError(404, "This email isn't yours.")
            await desk._lead(row.lead_id)
            if row.status not in {"queued", "cancelled"}:
                raise DeskError(409, "Sending has already started. Check its status.")
            if row.status == "queued":
                service.transition(desk, row, "cancelled", "by_sender")
            return message_view(row)

    @router.get("/templates")
    async def templates(
        request: Request, response: Response, template_id: UUID | None = None
    ) -> list[dict[str, Any]]:
        async with desk_for(request, response) as desk:
            query = select(EmailTemplate).where(EmailTemplate.tenant_id == desk.tenant_id)
            if template_id:
                query = query.where(EmailTemplate.id == template_id)
            rows = list(
                await desk.db.scalars(query.order_by(EmailTemplate.created_at.desc()).limit(500))
            )
            if template_id:
                return [template_view(row) for row in rows]
            latest: dict[UUID, EmailTemplate] = {}
            for row in rows:
                if row.id not in latest or row.version > latest[row.id].version:
                    latest[row.id] = row
            return [template_view(row) for row in latest.values()]

    @router.put("/templates/{template_id}")
    async def save_template(
        template_id: UUID, command: service.TemplateCommand, request: Request, response: Response
    ) -> dict[str, Any]:
        async with desk_for(request, response, write=True) as desk:
            return template_view(await service.save_template(desk, template_id, command))

    @router.post("/leads/{lead_id}/preview")
    async def preview(
        lead_id: UUID, command: service.Send, request: Request, response: Response
    ) -> dict[str, str]:
        async with desk_for(request, response, write=True) as desk:
            lead = await desk._lead(lead_id)
            safe = render(command.subject, command.body, service.values(lead))
            return {"subject": safe.subject, "text": safe.text}

    @router.post("/campaigns", status_code=201)
    async def create_campaign(
        command: service.CampaignCommand, request: Request, response: Response
    ) -> dict[str, str]:
        async with desk_for(request, response, write=True) as desk:
            row = await service.create_campaign(desk, command)
            return {"id": str(row.id), "status": row.status}

    @router.get("/campaigns")
    async def campaigns(request: Request, response: Response) -> list[dict[str, Any]]:
        async with desk_for(request, response) as desk:
            await service.allowed(desk, manager=True)
            rows = list(
                await desk.db.scalars(
                    select(EmailCampaign)
                    .where(EmailCampaign.tenant_id == desk.tenant_id)
                    .order_by(EmailCampaign.created_at.desc())
                    .limit(100)
                )
            )
            result = []
            for row in rows:
                counts: dict[str, int] = {
                    key: count
                    for key, count in (
                        (
                            await desk.db.execute(
                                select(EmailMessage.status, func.count())
                                .where(
                                    EmailMessage.tenant_id == desk.tenant_id,
                                    EmailMessage.campaign_id == row.id,
                                )
                                .group_by(EmailMessage.status)
                            )
                        ).all()
                    )
                }
                result.append(
                    {
                        "id": str(row.id),
                        "name": row.name,
                        "kind": row.kind,
                        "status": row.status,
                        "counts": counts,
                    }
                )
            return result

    @router.get("/campaigns/{campaign_id}/messages")
    async def campaign_messages(
        campaign_id: UUID,
        request: Request,
        response: Response,
        before: datetime | None = None,
        before_id: UUID | None = None,
    ) -> dict[str, Any]:
        async with desk_for(request, response) as desk:
            await service.allowed(desk, manager=True)
            job = await desk.db.scalar(
                select(EmailCampaign.id).where(
                    EmailCampaign.tenant_id == desk.tenant_id, EmailCampaign.id == campaign_id
                )
            )
            if job is None:
                raise DeskError(404, "This campaign isn't here.")
            query = select(EmailMessage).where(
                EmailMessage.tenant_id == desk.tenant_id, EmailMessage.campaign_id == campaign_id
            )
            if before is not None:
                if before.tzinfo is None or before_id is None:
                    raise DeskError(422, "Use the time and reference from the last message.")
                query = query.where(
                    or_(
                        EmailMessage.created_at < before,
                        and_(EmailMessage.created_at == before, EmailMessage.id < before_id),
                    )
                )
            rows = list(
                await desk.db.scalars(
                    query.order_by(EmailMessage.created_at.desc(), EmailMessage.id.desc()).limit(
                        101
                    )
                )
            )
            return {"messages": [message_view(row) for row in rows[:100]], "more": len(rows) > 100}

    @router.post("/campaigns/{campaign_id}/status")
    async def change(
        campaign_id: UUID, command: Change, request: Request, response: Response
    ) -> dict[str, str]:
        async with desk_for(request, response, write=True) as desk:
            await service.allowed(desk, manager=True)
            await RecoveryStateRepository(desk.db).get(shared_lock=True)
            await service.lock(desk)
            row = await desk.db.scalar(
                select(EmailCampaign)
                .where(EmailCampaign.tenant_id == desk.tenant_id, EmailCampaign.id == campaign_id)
                .with_for_update()
            )
            if row is None:
                raise DeskError(404, "This campaign isn't here.")
            if row.status in {"cancelled", "complete"}:
                raise DeskError(409, "This campaign has ended.")
            if command.status == "running":
                await recovery.generation(desk.db, expected=row.recovery_generation or 0)
            row.status = command.status
            await service.audit(desk, "campaign_status", row.id, {"status": row.status})
            return {"id": str(row.id), "status": row.status}

    @router.post("/messages/{message_id}/close-held")
    async def close_held(
        message_id: UUID, command: CloseHeld, request: Request, response: Response
    ) -> dict[str, Any]:
        async with desk_for(request, response, write=True) as desk:
            return message_view(await recovery.close_held(desk, message_id, reason=command.reason))

    @router.post("/webhooks/resend")
    async def resend_webhook(request: Request) -> dict[str, bool]:
        host(request)
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw) > 65536:
                raise HTTPException(413, "Email webhook is too large.", headers=PRIVATE)
        try:
            event_id, body = webhook.verify(bytes(raw), request.headers, now=datetime.now(UTC))
            changed = await webhook.apply(ctx.sessions, event_id, body, now=datetime.now(UTC))
        except webhook.InvalidWebhook:
            raise HTTPException(400, "Invalid email webhook.", headers=PRIVATE) from None
        return {"recorded": changed}

    @router.get("/unsubscribe/{token}")
    async def unsubscribe_page(token: str, request: Request) -> HTMLResponse:
        host(request)
        # GET is informational: security scanners must not unsubscribe a recipient.
        if not 32 <= len(token) <= 64 or not token.replace("_", "").replace("-", "").isalnum():
            raise HTTPException(404, "This link isn't valid.", headers=PRIVATE)
        return HTMLResponse(
            '<!doctype html><html lang="en"><meta name="viewport" '
            'content="width=device-width"><title>Unsubscribe</title>'
            '<h1>Stop marketing emails</h1><form method="post">'
            '<button type="submit">Unsubscribe</button></form></html>',
            headers={
                **PRIVATE,
                "Content-Security-Policy": (
                    "default-src 'none'; form-action 'self'; frame-ancestors 'none'"
                ),
            },
        )

    @router.post("/unsubscribe/{token}")
    async def unsubscribe(token: str, request: Request) -> dict[str, bool]:
        host(request)
        if not 32 <= len(token) <= 64:
            raise HTTPException(404, "This link isn't valid.", headers=PRIVATE)
        async with ctx.sessions() as db, db.begin():
            row = await db.scalar(select(EmailSubscription).where(EmailSubscription.token == token))
            if row is None:
                raise HTTPException(404, "This link isn't valid.", headers=PRIVATE)
            desk = LeadDesk(db, Viewer(UUID(int=0), row.tenant_id, "", "Unsubscribe"))
            await service.lock(desk)
            await db.refresh(row, with_for_update=True)
            row.suppressed_at = row.suppressed_at or datetime.now(UTC)
            # Address-wide suppression also covers future copies of this lead.
        return {"unsubscribed": True}

    application.include_router(router)
