"""Real lead-reply admission and settlement using the common immutable planner.

An explicit release-pinned approval is required in addition to the existing AI
switch, organisation rules and spend caps. Draft routes alone grant no permission.
Native worker launchers are untouched; this opt-in orchestrator opens each exact
envelope in the parent and dispatches one key to a bounded text child.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Callable
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from decimal import ROUND_CEILING, Decimal
from pathlib import Path
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import exists, or_, select, text, update
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.ai_spend import guard
from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository
from ac_platform.conversation_intelligence.service_config import read_private_file
from ac_platform.integrations import sealed
from ac_platform.lead_desk.ai_replies import admin_settings, companies, prompt, registry, service
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadAiSettings,
    LeadDeskSettings,
    LeadEvent,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.provider_hub import envelope, plans
from ac_platform.provider_hub.adapters import Adapter, Connection, Failure, Request
from ac_platform.provider_hub.text_worker import IsolatedText

RESERVED = "lead.ai_route_reserved"
SETTLED = "lead.ai_route_settled"


def digest(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()
    ).hexdigest()


def money(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.0001"), rounding=ROUND_CEILING)


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)


class Destination(Strict):
    connection_id: UUID
    provider: str
    kind: str
    base_url: str
    model: str
    max_cost_usd: Decimal = Field(ge=0, le=50000, allow_inf_nan=False)
    input_rate: Decimal = Field(ge=0, le=1_000_000, allow_inf_nan=False)
    output_rate: Decimal = Field(ge=0, le=1_000_000, allow_inf_nan=False)
    cached_input_rate: Decimal | None = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)


class Scope(Strict):
    tenant_id: UUID
    settings_revision: int = Field(gt=0, strict=True)
    organisation_settings_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    modes: list[str] = Field(min_length=1, max_length=3)
    channels: list[str] = Field(min_length=1, max_length=3)
    destinations: list[Destination] = Field(min_length=1, max_length=4)


class Approval(Strict):
    schema_version: str = Field(pattern=r"^ac.ai.lead_reply_routes/1$")
    release_id: str = Field(pattern=r"^[0-9a-f]{40}$")
    operations_tenant_id: UUID
    environment: str = Field(pattern=r"^(development|staging|production)$")
    approval_ref: str = Field(pattern=r"^[A-Za-z0-9._:/-]{1,160}$")
    expires_at_epoch: int = Field(gt=0, strict=True)
    usd_to_inr: Decimal = Field(gt=0, le=1000, allow_inf_nan=False)
    max_input_bytes: int = Field(gt=0, le=1_000_000, strict=True)
    max_output_tokens: int = Field(gt=0, le=32768, strict=True)
    scopes: list[Scope] = Field(min_length=1, max_length=100)


@dataclass(frozen=True)
class Context:
    reply_id: UUID
    source: plans.Source
    request: Request
    settings_revision: int
    mode: str
    channel: str


def source_digest(database: Any, reply_id: UUID) -> str:
    """Hash current source/provenance only; no prompt/message content is persisted.

    Include message erasure, opt-outs, incoming/outgoing changes and the business
    rules. Paid-state columns are deliberately excluded so reservation itself does
    not change the approved input. All queries are tenant-bound.
    """
    table = LeadAiReply.__table__
    row = database.execute(
        select(
            table.c.id,
            table.c.tenant_id,
            table.c.lead_id,
            table.c.channel,
            table.c.message_id,
            table.c.mode,
            table.c.sample,
            table.c.erased_at,
        ).where(table.c.id == reply_id)
    ).first()
    if row is None or row.erased_at is not None:
        raise Failure("route_source_unavailable")
    settings = database.execute(
        select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == row.tenant_id)
    ).scalar_one_or_none()
    values: list[Any] = [list(row), settings]
    if row.lead_id is not None:
        lead = database.execute(
            select(Lead.__table__).where(Lead.id == row.lead_id, Lead.tenant_id == row.tenant_id)
        ).first()
        if lead is None:
            raise Failure("route_source_unavailable")
        values.append(list(lead))
        # Match service.prepare's filters BEFORE limiting the history. Otherwise
        # newer comments/erased rows could hide an older prompt message from this
        # fingerprint. Meta lead names stay excluded by service.prepare.
        messages: Any = LeadWhatsAppMessage if row.channel == "whatsapp" else LeadSocialMessage
        query = select(messages.__table__).where(
            messages.tenant_id == row.tenant_id, messages.erased_at.is_(None)
        )
        if row.channel == "whatsapp":
            from ac_platform.lead_desk.whatsapp.cloud import wa_id

            query = query.where(
                (messages.lead_id == row.lead_id) | (messages.wa_id == wa_id(lead.phone))
            )
        else:
            account = database.execute(
                select(LeadSocialMessage.account_id).where(
                    LeadSocialMessage.id == row.message_id,
                    LeadSocialMessage.tenant_id == row.tenant_id,
                )
            ).scalar_one_or_none()
            values.append(str(account))
            query = query.where(
                messages.lead_id == row.lead_id,
                messages.channel == row.channel,
                messages.kind != "comment",
            )
            if account is not None:
                query = query.where(messages.account_id == account)
        values.append(
            [
                list(item)
                for item in database.execute(
                    query.order_by(messages.created_at.desc(), messages.id).limit(20)
                ).all()
            ]
        )
        values.append(
            [
                str(identifier)
                for identifier in database.execute(
                    select(LeadAiReply.id)
                    .where(
                        LeadAiReply.tenant_id == row.tenant_id,
                        LeadAiReply.lead_id == row.lead_id,
                        LeadAiReply.channel == row.channel,
                        LeadAiReply.outcome == "opted_out",
                    )
                    .order_by(LeadAiReply.id)
                ).scalars()
            ]
        )
    return digest(values)


def _said_yes_since() -> Any:
    """Their own later yes, as ``ai_replies.gate`` reads it."""
    return exists().where(
        LeadEvent.tenant_id == LeadAiReply.tenant_id,
        LeadEvent.lead_id == LeadAiReply.lead_id,
        LeadEvent.created_at > LeadAiReply.created_at,
        or_(
            LeadEvent.data["whatsapp_opt_in"].as_string() == "true",
            LeadEvent.data["said"].as_string() == "false",
            LeadEvent.data["ai_talk"].as_string() == "open",
        ),
    )


class Runtime:
    def __init__(
        self,
        engine: Engine,
        *,
        approval: Callable[[], Approval],
        approval_sha256: str,
        open_key: plans.OpenKey,
        adapter: Callable[[Connection], Adapter] = IsolatedText,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.engine, self.approval = engine, approval
        self.approval_sha256, self.open_key = approval_sha256, open_key
        self.adapter, self.clock = adapter, clock

    def authorize(
        self, context: Context, admitted_plan: plans.Plan | None = None
    ) -> plans.Authorize:
        def check(database: Any, source: plans.Source, candidate: plans.Candidate) -> plans.Grant:
            approval = self.approval()  # loader rechecks the pinned file at EVERY dispatch
            if (
                source != context.source
                or source_digest(database, context.reply_id) != source.source_sha256
            ):
                raise Failure("route_source_changed")
            current = database.execute(
                select(LeadAiSettings.__table__).order_by(LeadAiSettings.revision.desc()).limit(1)
            ).first()
            if current is None or current.revision != context.settings_revision:
                raise Failure("route_settings_changed")
            config = admin_settings.validate(current.config)
            row = database.execute(
                select(LeadAiReply.__table__).where(
                    LeadAiReply.id == context.reply_id,
                    LeadAiReply.tenant_id == source.tenant_id,
                )
            ).first()
            if not config["enabled"] or row is None or row.outcome != "queued":
                raise Failure("route_source_unavailable")
            if admitted_plan is not None:
                usage_ref = "hub:" + str(admitted_plan.id)
                evidence = database.execute(
                    select(AuditEvent.payload).where(
                        AuditEvent.tenant_id == row.tenant_id,
                        AuditEvent.resource_type == "lead_ai_reply",
                        AuditEvent.resource_id == str(row.id),
                        AuditEvent.action == RESERVED,
                        AuditEvent.payload["usage_ref"].as_string() == usage_ref,
                    )
                ).scalar_one_or_none()
                if (
                    row.usage_ref != usage_ref
                    or row.reason != "route_reserved"
                    or row.cost_inr != money(admitted_plan.ceiling_usd * approval.usd_to_inr)
                    or not evidence
                    or evidence.get("plan_sha256") != admitted_plan.sha256
                ):
                    raise Failure("route_reservation_changed")
            if (
                row.lead_id is not None
                and database.execute(
                    select(LeadAiReply.id)
                    .where(
                        LeadAiReply.tenant_id == row.tenant_id,
                        LeadAiReply.lead_id == row.lead_id,
                        LeadAiReply.channel == row.channel,
                        LeadAiReply.outcome == "opted_out",
                        ~_said_yes_since(),
                    )
                    .limit(1)
                ).first()
                is not None
            ):
                raise Failure("route_source_unavailable")
            scopes = [scope for scope in approval.scopes if scope.tenant_id == source.tenant_id]
            if len(scopes) != 1:
                raise Failure("route_scope_not_approved")
            scope = scopes[0]
            settings = database.execute(
                select(LeadDeskSettings.config).where(
                    LeadDeskSettings.tenant_id == source.tenant_id
                )
            ).scalar_one_or_none()
            if (
                scope.settings_revision != context.settings_revision
                or digest(settings or {}) != scope.organisation_settings_sha256
                or context.mode not in scope.modes
                or context.channel not in scope.channels
            ):
                raise Failure("route_scope_not_approved")
            matches = [
                target
                for target in scope.destinations
                if (
                    target.connection_id,
                    target.provider,
                    target.kind,
                    target.base_url,
                    target.model,
                )
                == (
                    candidate.connection_id,
                    candidate.provider,
                    candidate.kind,
                    candidate.base_url,
                    candidate.model,
                )
            ]
            if len(matches) != 1:
                raise Failure("route_destination_not_approved")
            if not (companies.named(candidate.provider) and companies.named(candidate.kind)):
                raise Failure("route_company_not_on_privacy_page")
            target = matches[0]
            return plans.Grant(
                digest(
                    [
                        self.approval_sha256,
                        asdict(source),
                        context.settings_revision,
                        str(context.reply_id),
                        target.model_dump(mode="json"),
                    ]
                ),
                approval.expires_at_epoch,
                approval.max_input_bytes,
                approval.max_output_tokens,
                target.max_cost_usd,
                target.input_rate,
                target.output_rate,
                target.cached_input_rate,
            )

        return check

    async def recover(self, db: AsyncSession, now: datetime) -> None:
        """Called once under the existing exclusive runner lock, never replay paid work."""
        await db.execute(
            update(LeadAiReply)
            .where(
                LeadAiReply.outcome == "queued",
                LeadAiReply.usage_ref.like("hub:%"),
            )
            .values(outcome="failed", reason="route_interrupted", settled_at=now)
        )

    async def audit(
        self, db: AsyncSession, row: LeadAiReply, action: str, payload: dict[str, Any]
    ) -> None:
        await AuditRepository(db).append(
            tenant_id=row.tenant_id,
            actor_person_id=None,
            actor_type="system",
            action=action,
            resource_type="lead_ai_reply",
            resource_id=row.id,
            payload=payload,
            now=self.clock(),
        )

    async def answer(
        self, sessions: async_sessionmaker[AsyncSession], reply_id: UUID, *, now: datetime
    ) -> dict[str, Any]:
        plan: plans.Plan | None = None
        context: Context | None = None
        ready: service.Prepared | None = None
        result: service.Outcome | None = None
        async with sessions() as db, db.begin():
            row = await db.get(LeadAiReply, reply_id, with_for_update=True)
            if row is None:
                return {"reply": str(reply_id), "outcome": "gone"}
            if row.usage_ref and row.usage_ref.startswith("hub:"):
                # A crash after reservation/dispatch must never ask again. Preserve
                # its counted ceiling and immutable audit evidence for reconciliation.
                if row.outcome == "queued":
                    row.outcome, row.reason, row.settled_at = "failed", "route_interrupted", now
                return {"reply": str(reply_id), "mode": row.mode, "outcome": row.outcome}
            if row.outcome != "queued":
                # It went to a person while the ones before it were answered: nobody is asked.
                return {"reply": str(reply_id), "mode": row.mode, "outcome": row.outcome}
            try:
                before = await db.run_sync(lambda sync: source_digest(sync, reply_id))
                ready = await service.prepare_row(db, row, now=now)
                after = await db.run_sync(lambda sync: source_digest(sync, reply_id))
            except Failure:
                before, after = "", "changed"
            by_itself = ready is not None and service.by_itself(row)
            late = service.gone_by(row, ready) if by_itself and ready is not None else None
            if before != after:
                result = service.Outcome("failed", "source_changed")
            elif ready is None or late is not None:
                result = service.Outcome("failed", late or "lead_gone")
            else:
                result = service.decide(ready)
                if result is None and ready.private.sealed:
                    # Words made from a phone call stand in this chat, and a route may lead to a
                    # company that may not read them (``from_calls``): a person answers.
                    result = service.Outcome("handoff", "unsure")
            if result is None and ready is not None:
                config, revision = await admin_settings.read(db)
                system, user = prompt.build(
                    ready.settings,
                    channel=ready.channel,
                    lead_name=ready.lead_name,
                    turns=ready.turns,
                    talk=ready.talk,
                )
                approval = self.approval()
                request = Request(
                    registry.model_name(config),
                    [{"role": "user", "content": user}],
                    system=system,
                    max_tokens=approval.max_output_tokens,
                    schema=registry.SCHEMA,
                )
                source_sha = after
                context = Context(
                    row.id,
                    plans.Source(row.tenant_id, "lead_desk_ai", source_sha),
                    request,
                    revision or 0,
                    row.mode,
                    row.channel,
                )
                try:
                    plan = await db.run_sync(
                        lambda sync: plans.resolve(
                            sync,
                            operations_tenant_id=approval.operations_tenant_id,
                            environment=approval.environment,
                            source=context.source,
                            request=request,
                            authorize=self.authorize(context),
                            now=self.clock(),
                        )
                    )
                    if plan is None:
                        raise Failure("route_not_configured")
                    ceiling = money(plan.ceiling_usd * approval.usd_to_inr)
                    # Serialize reservations across all route-enabled AI reply runners.
                    await db.execute(
                        text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
                        {"k": "ac.ai-route-budget"},
                    )
                    # One company's part first: the others keep theirs.
                    if await admin_settings.spent(
                        db, config, now, tenant_id=row.tenant_id
                    ) + ceiling > Decimal(admin_settings.company_cap(config)):
                        raise Failure("route_company_budget")
                    if await admin_settings.spent(db, config, now) + ceiling > Decimal(
                        config["cap_inr"]
                    ):
                        raise Failure("route_budget")
                    refusal = await guard.check_async(
                        db,
                        "lead_desk_ai",
                        environment=approval.environment,
                        trigger="person",
                        now=now,
                        additional_inr=ceiling,
                    )
                    if refusal is not None:
                        raise Failure("route_budget")
                    row.usage_ref = "hub:" + str(plan.id)
                    first = plan.targets[0].candidate
                    row.provider, row.model = first.provider, first.model
                    row.input_tokens = row.output_tokens = 0
                    row.cost_inr, row.reason = ceiling, "route_reserved"
                    await self.audit(
                        db,
                        row,
                        RESERVED,
                        {
                            "plan": json.loads(json.dumps(asdict(plan), default=str)),
                            "plan_sha256": plan.sha256,
                            "usage_ref": row.usage_ref,
                            "approval_sha256": self.approval_sha256,
                            "reserved_inr": str(ceiling),
                            "usd_to_inr": str(approval.usd_to_inr),
                        },
                    )
                except Failure as error:
                    plan = None
                    result = service.Outcome(
                        "handoff"
                        if error.code == "route_company_budget" and row.mode == "auto"
                        else "paused"
                        if error.code == "route_company_budget"
                        else "waiting"
                        if error.code == "route_budget" and row.mode == "auto"
                        else "paused"
                        if error.code == "route_budget"
                        else "failed",
                        "budget"
                        if error.code in ("route_budget", "route_company_budget")
                        else "route_refused",
                    )
            mode = row.mode
        if plan is not None and context is not None and ready is not None:
            receipt: plans.Receipt | None = None
            try:
                receipt = await asyncio.to_thread(
                    plans.execute,
                    self.engine,
                    plan,
                    context.request,
                    source=context.source,
                    authorize=self.authorize(context, plan),
                    open_key=self.open_key,
                    adapter=self.adapter,
                    clock=self.clock,
                )
                attempts = receipt.attempts
            except plans.ExecutionFailure as error:
                attempts = error.attempts
            except Failure:
                attempts = ()
            # Unknown paid usage retains the approved ceiling. It never settles as
            # free. Each actual provider/model gets its own canonical audit receipt.
            fx = approval.usd_to_inr
            entries: list[dict[str, Any]] = []
            for attempt in attempts:
                target = next(t for t in plan.targets if t.candidate == attempt.candidate)
                entries.append(
                    {
                        "id": str(attempt.id),
                        "connection_id": str(attempt.candidate.connection_id),
                        "provider": attempt.candidate.provider,
                        "model": attempt.candidate.model,
                        "outcome": attempt.outcome,
                        "input_tokens": attempt.usage.input_tokens,
                        "output_tokens": attempt.usage.output_tokens,
                        "cached_tokens": attempt.usage.cached_tokens,
                        "cost_usd": None if attempt.cost_usd is None else str(attempt.cost_usd),
                        "cost_inr": str(
                            money(
                                (
                                    attempt.cost_usd
                                    if attempt.cost_usd is not None
                                    else target.grant.max_cost_usd
                                )
                                * fx
                            )
                        ),
                        "cost_basis": "usage" if attempt.cost_usd is not None else "ceiling",
                    }
                )
            actual = attempts[-1].candidate if attempts else plan.targets[0].candidate
            completion = service.Completion(
                receipt.answer.text if receipt else "",
                actual.provider,
                actual.model,
                sum(a.usage.input_tokens or 0 for a in attempts),
                sum(a.usage.output_tokens or 0 for a in attempts),
                sum((Decimal(e["cost_inr"]) for e in entries), Decimal(0)),
                "hub:" + str(plan.id),
            )
            if receipt is None:
                result = service.Outcome("failed", "route_failed", completion=completion)
            else:

                class Completed:
                    async def complete(self, **kwargs: Any) -> service.Completion:
                        return completion

                result = await service.think(Completed(), ready)
            async with sessions() as db, db.begin():
                row = await db.get(LeadAiReply, reply_id, with_for_update=True)
                if (
                    row is None
                    or row.usage_ref != completion.usage_ref
                    or row.reason != "route_reserved"
                ):
                    raise Failure("route_settlement_unavailable")
                await self.audit(
                    db,
                    row,
                    SETTLED,
                    {
                        "plan_sha256": plan.sha256,
                        "usage_ref": completion.usage_ref,
                        "attempts": entries,
                        "cost_inr": str(completion.cost_inr),
                    },
                )
                try:
                    current_source = await db.run_sync(lambda sync: source_digest(sync, reply_id))
                except Failure:
                    current_source = ""
                if current_source != plan.source.source_sha256:
                    result = service.Outcome("failed", "source_changed", completion=completion)
                self.apply(row, ready, result, now)
                await self.stop(db, row, result, now)
        else:
            assert result is not None
            async with sessions() as db, db.begin():
                row = await db.get(LeadAiReply, reply_id, with_for_update=True)
                if row is None:
                    return {"reply": str(reply_id), "outcome": "gone"}
                self.apply(row, ready, result, now)
                await self.stop(db, row, result, now)
        return {"reply": str(reply_id), "mode": mode, "outcome": result.outcome}

    @staticmethod
    async def stop(
        db: AsyncSession, row: LeadAiReply, result: service.Outcome, now: datetime
    ) -> None:
        """A stop is on the lead at once, whether the rules or the model read it, and so is a
        doubt: what is automatic rests."""
        await service.record_word(db, row, result, now)

    @staticmethod
    def apply(
        row: LeadAiReply, ready: service.Prepared | None, result: service.Outcome, now: datetime
    ) -> None:
        if ready is not None:
            service.apply(row, ready, result, now=now)
        else:
            row.outcome, row.reason = result.outcome, result.reason
        # Legacy display columns have narrower numeric ranges than the normalized
        # ledger. Keep impossible/hostile counters and costs in the canonical audit
        # receipt; never truncate them or lose the entire settlement transaction.
        if row.input_tokens is not None and (
            row.input_tokens > 2**31 - 1 or (row.output_tokens or 0) > 2**31 - 1
        ):
            row.input_tokens = row.output_tokens = None
        if row.cost_inr is not None and row.cost_inr > Decimal("99999999.9999"):
            row.cost_inr = None
        if row.mode != "auto" or result.outcome in {"failed", "paused"}:
            row.settled_at = now


def from_files(engine: Engine, *, config: Any, path: Path, sha256: str) -> Runtime:
    """Runtime-only parent construction; no key is opened during dry-run/admission."""

    def approval() -> Approval:
        try:
            raw = read_private_file(path, limit=65536)
            if hashlib.sha256(raw).hexdigest() != sha256:
                raise ValueError
            result = Approval.model_validate_json(raw)
            if (result.release_id, result.operations_tenant_id, result.environment) != (
                config.release_id,
                config.operations_tenant_id,
                config.environment,
            ):
                raise ValueError
            return result
        except Exception:
            raise Failure("route_approval_unavailable") from None

    from ac_platform.conversation_intelligence.service_config import ProviderHubLauncherConfig

    master_files = {
        item.master_key_file
        for item in config.providers
        if isinstance(item, ProviderHubLauncherConfig)
    }
    if len(master_files) != 1:
        raise Failure("route_master_scope_invalid")
    master_file = Path(next(iter(master_files)))

    def open_key(row: Any, environment: str) -> str:
        try:
            master = sealed.key_from(
                read_private_file(master_file, limit=128, confidential=True).decode("ascii")
            )
            if master is None:
                raise ValueError
            return envelope.unseal(master, row, environment).decode()
        except Exception:
            raise Failure("credential_unavailable") from None

    approval()
    return Runtime(engine, approval=approval, approval_sha256=sha256, open_key=open_key)
