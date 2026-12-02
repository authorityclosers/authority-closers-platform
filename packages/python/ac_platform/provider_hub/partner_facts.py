"""Approved partner quote-facts routes, before canonical admission and spend.

Route mode extracts and enqueues only; the existing delivery worker keeps its
separate signing credentials. No provider key enters that worker or its child.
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
from sqlalchemy import select, text
from sqlalchemy.engine import Engine

from ac_platform.ai_spend import guard
from ac_platform.audit.models import AuditEvent
from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationAcquisitionUsage,
    ConversationVisitorClaim,
)
from ac_platform.conversation_intelligence.guest_models import ConversationGuestSubmission
from ac_platform.conversation_intelligence.models import (
    ConversationCheckpoint,
    ConversationPermission,
    ConversationRecording,
    ConversationReportDraft,
)
from ac_platform.conversation_intelligence.pointer_review import admission_refusal
from ac_platform.conversation_intelligence.sensitive_segment_models import (
    ConversationSensitiveSegmentMark,
)
from ac_platform.conversation_intelligence.service_config import read_private_file
from ac_platform.conversation_intelligence.speaker_map_models import ConversationSpeakerMapRevision
from ac_platform.identity.models import Person
from ac_platform.integrations import sealed
from ac_platform.partner_events import extraction as ledger
from ac_platform.partner_events.models import PartnerWebhookEndpoint
from ac_platform.partner_events.payload import Extraction
from ac_platform.partner_events.quote_facts import (
    Profile,
    QuoteFactsError,
    build_prompt,
    parse_facts,
    prompt_sha256,
)
from ac_platform.provider_hub import envelope, plans
from ac_platform.provider_hub.adapters import Adapter, Connection, Failure, Request
from ac_platform.provider_hub.text_worker import IsolatedText

RESERVED = "partner_events.ai_route_reserved"
SETTLED = "partner_events.ai_route_settled"


def digest(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()
    ).hexdigest()


def money(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.0001"), rounding=ROUND_CEILING)


def reservation_inr(plan: plans.Plan, fx: Decimal) -> Decimal:
    # Settlement rounds each actual attempt upwards. Reserve in that same unit
    # so a chain cannot exceed its hold merely because of per-attempt rounding.
    return sum((money(target.grant.max_cost_usd * fx) for target in plan.targets), Decimal(0))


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
    endpoint_id: UUID
    endpoint_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    profile_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    destinations: list[Destination] = Field(min_length=1, max_length=4)


class Approval(Strict):
    schema_version: str = Field(pattern=r"^ac.ai.partner_facts_routes/1$")
    release_id: str = Field(pattern=r"^[0-9a-f]{40}$")
    operations_tenant_id: UUID
    environment: str = Field(pattern=r"^(development|staging|production)$")
    approval_ref: str = Field(pattern=r"^[A-Za-z0-9._:/-]{1,160}$")
    expires_at_epoch: int = Field(gt=0, strict=True)
    usd_to_inr: Decimal = Field(gt=0, le=1000, allow_inf_nan=False)
    max_input_bytes: int = Field(gt=0, le=1_000_000, strict=True)
    max_output_tokens: int = Field(gt=0, le=32768, strict=True)
    scopes: list[Scope] = Field(min_length=1, max_length=100)


def response_schema(profile: Profile) -> dict[str, Any]:
    """Close the profile schema for strict JSON providers; optional values are nullable.

    Validation still uses the original facts contract. Never mutate the cached
    native Gemini profile or relax its source/evidence checks.
    """

    def closed(value: Any) -> Any:
        if isinstance(value, list):
            return [closed(item) for item in value]
        if not isinstance(value, dict):
            return value
        result = {key: closed(item) for key, item in value.items()}
        if result.get("type") == "object":
            properties = result.get("properties", {})
            required = result.get("required", [])
            result["properties"] = {
                name: item if name in required else {"anyOf": [item, {"type": "null"}]}
                for name, item in properties.items()
            }
            result["required"] = list(properties)
            result["additionalProperties"] = False
        return result

    return dict(closed(profile.response_schema))


def endpoint(database: Any, candidate: Any) -> Any:
    row = database.execute(
        select(PartnerWebhookEndpoint.__table__).where(
            PartnerWebhookEndpoint.id == candidate.endpoint_id,
            PartnerWebhookEndpoint.tenant_id == candidate.tenant_id,
        )
    ).first()
    if (
        row is None
        or row.status != "active"
        or row.facts_profile != candidate.facts_profile
        or "analysis.completed" not in row.events
        or candidate.created_at <= row.events_since
    ):
        raise Failure("route_endpoint_unavailable")
    return row


def source_digest(database: Any, candidate: Any, profile: Profile, now: datetime) -> str:
    """Fingerprint every prompt dependency; retain only the digest, never its content.

    The same report/source admission runs at preparation, dispatch and settlement.
    Duplicate-revision sensitive marks, C2 texts used for withholding, speaker-map
    history, guest ownership/claims and the uploader's name are included.
    """
    connection = (
        database.connection() if callable(getattr(database, "connection", None)) else database
    )
    if admission_refusal(connection, candidate.report, now) is not None:
        raise Failure("route_source_unavailable")
    draft = database.execute(
        select(ConversationReportDraft.__table__).where(
            ConversationReportDraft.id == candidate.draft_id,
            ConversationReportDraft.tenant_id == candidate.tenant_id,
        )
    ).first()
    guest = database.execute(
        select(ConversationGuestSubmission.__table__).where(
            ConversationGuestSubmission.tenant_id == candidate.tenant_id,
            ConversationGuestSubmission.submission_id == candidate.submission_id,
        )
    ).first()
    if (
        draft is None
        or guest is None
        or draft.created_at != candidate.created_at
        or guest.recording_id != candidate.recording_id
        or guest.source_sha256 != candidate.source_sha256
    ):
        raise Failure("route_source_unavailable")
    values: list[Any] = [asdict(profile), list(endpoint(database, candidate))]

    def rows(model: Any, *where: Any) -> list[Any]:
        table = model.__table__
        result = [
            list(row)
            for row in database.execute(
                select(table).where(*where).order_by(*table.primary_key.columns)
            )
        ]
        values.append(result)
        return result

    recording = database.execute(
        select(ConversationRecording.__table__).where(
            ConversationRecording.id == candidate.recording_id,
            ConversationRecording.tenant_id == candidate.tenant_id,
        )
    ).one()
    values.append(list(recording))
    rows(ConversationPermission, ConversationPermission.id == recording.permission_id)
    rows(
        ConversationReportDraft,
        ConversationReportDraft.id == candidate.draft_id,
        ConversationReportDraft.tenant_id == candidate.tenant_id,
    )
    rows(
        ConversationCheckpoint,
        ConversationCheckpoint.recording_id == candidate.recording_id,
        ConversationCheckpoint.stage == "C2",
    )
    rows(
        ConversationSensitiveSegmentMark,
        (ConversationSensitiveSegmentMark.recording_id == candidate.recording_id)
        | (ConversationSensitiveSegmentMark.transcript_revision == candidate.transcript_revision),
    )
    rows(
        ConversationSpeakerMapRevision,
        ConversationSpeakerMapRevision.tenant_id == candidate.tenant_id,
        ConversationSpeakerMapRevision.submission_id == candidate.submission_id,
    )
    rows(
        ConversationGuestSubmission,
        ConversationGuestSubmission.tenant_id == candidate.tenant_id,
        ConversationGuestSubmission.submission_id == candidate.submission_id,
    )
    usage = ConversationAcquisitionUsage.__table__
    claim = ConversationVisitorClaim.__table__
    usage_rows = database.execute(
        select(usage).where(
            usage.c.tenant_id == candidate.tenant_id,
            usage.c.submission_id == candidate.submission_id,
        )
    ).all()
    values.append([list(row) for row in usage_rows])
    for row in usage_rows:
        claims = (
            database.execute(
                select(claim).where(
                    claim.c.tenant_id == candidate.tenant_id, claim.c.visitor_id == row.visitor_id
                )
            ).all()
            if row.visitor_id is not None
            else []
        )
        values.append([list(item) for item in claims])
        people = {row.person_id} | {item.person_id for item in claims}
        rows(Person, Person.id.in_([item for item in people if item is not None]))
    return digest(values)


@dataclass(frozen=True)
class Context:
    candidate: Any
    profile: Profile
    source: plans.Source
    request: Request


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
        self.engine, self.approval, self.approval_sha256 = engine, approval, approval_sha256
        self.open_key, self.adapter, self.clock = open_key, adapter, clock

    def authorize(
        self, context: Context, plan: plans.Plan | None = None, claimed: ledger.Claim | None = None
    ) -> plans.Authorize:
        def check(database: Any, source: plans.Source, target: plans.Candidate) -> plans.Grant:
            approval = self.approval()
            candidate, profile = context.candidate, context.profile
            connection = (
                database.connection()
                if callable(getattr(database, "connection", None))
                else database
            )
            if candidate.tenant_id in guard.skipped_tenants(connection, approval.environment):
                raise Failure("route_source_unavailable")
            if (
                source != context.source
                or source_digest(database, candidate, profile, self.clock()) != source.source_sha256
            ):
                raise Failure("route_source_changed")
            scopes = [
                scope
                for scope in approval.scopes
                if (scope.tenant_id, scope.endpoint_id)
                == (candidate.tenant_id, candidate.endpoint_id)
            ]
            if len(scopes) != 1:
                raise Failure("route_scope_not_approved")
            scope = scopes[0]
            if scope.endpoint_sha256 != digest(
                list(endpoint(database, candidate))
            ) or scope.profile_sha256 != digest(asdict(profile)):
                raise Failure("route_scope_not_approved")
            matches = [
                item
                for item in scope.destinations
                if (item.connection_id, item.provider, item.kind, item.base_url, item.model)
                == (
                    target.connection_id,
                    target.provider,
                    target.kind,
                    target.base_url,
                    target.model,
                )
            ]
            if len(matches) != 1:
                raise Failure("route_destination_not_approved")
            if plan is not None:
                if claimed is None or claimed.attempt_id is None:
                    raise Failure("route_reservation_changed")
                events = database.execute(
                    select(AuditEvent.__table__).where(
                        AuditEvent.tenant_id == source.tenant_id,
                        AuditEvent.resource_type == ledger.RESOURCE,
                        AuditEvent.resource_id == str(candidate.recording_id),
                        AuditEvent.action.in_([RESERVED, SETTLED, ledger.STARTED, ledger.FINISHED]),
                        AuditEvent.payload["attempt_id"].as_string() == str(claimed.attempt_id),
                    )
                ).all()
                starts = [item for item in events if item.action == ledger.STARTED]
                reserves = [item for item in events if item.action == RESERVED]
                if (
                    len(starts) != 1
                    or len(reserves) != 1
                    or any(item.action in {SETTLED, ledger.FINISHED} for item in events)
                    or reserves[0].payload.get("plan_sha256") != plan.sha256
                    or reserves[0].payload.get("reserved_inr")
                    != str(reservation_inr(plan, approval.usd_to_inr))
                ):
                    raise Failure("route_reservation_changed")
            item = matches[0]
            return plans.Grant(
                digest(
                    [
                        self.approval_sha256,
                        asdict(source),
                        str(candidate.endpoint_id),
                        item.model_dump(mode="json"),
                    ]
                ),
                approval.expires_at_epoch,
                approval.max_input_bytes,
                approval.max_output_tokens,
                item.max_cost_usd,
                item.input_rate,
                item.output_rate,
                item.cached_input_rate,
            )

        return check

    async def extract(
        self,
        sessions: Any,
        candidate: Any,
        profile: Profile,
        *,
        daily_cap: int,
        view: Any,
        before: str,
    ) -> tuple[Extraction | None, dict[str, Any]]:
        """Called by the actual pipeline after saved-facts/dry-run checks."""
        system, user = build_prompt(profile, view.segments, view.speakers)
        approval = self.approval()
        request = Request(
            profile.model_id,
            [{"role": "user", "content": user}],
            system=system,
            max_tokens=profile.max_output_tokens,
            schema=response_schema(profile),
        )
        source = plans.Source(candidate.tenant_id, "partner_quote_facts", before)
        context = Context(candidate, profile, source, request)
        prompt_digest = prompt_sha256(profile, system, user)
        try:
            async with sessions() as session, session.begin():
                plan = await session.run_sync(
                    lambda sync: plans.resolve(
                        sync,
                        operations_tenant_id=approval.operations_tenant_id,
                        environment=approval.environment,
                        source=source,
                        request=request,
                        authorize=self.authorize(context),
                        now=self.clock(),
                    )
                )
                if plan is None:
                    raise Failure("route_not_configured")
                await session.execute(
                    text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
                    {"k": "ac.ai-route-budget"},
                )
                refusal = await guard.check_async(
                    session,
                    "partner_quote_facts",
                    environment=approval.environment,
                    now=self.clock(),
                    additional_inr=reservation_inr(plan, approval.usd_to_inr),
                )
                if refusal is not None:
                    return None, {"facts_wait": "route_budget"}
                claimed = await ledger.claim(
                    session,
                    candidate.report,
                    profile,
                    prompt_digest=prompt_digest,
                    daily_cap=daily_cap,
                    now=self.clock(),
                )
                if claimed.attempt_id is None:
                    return (
                        (Extraction("failed", profile.name), {"facts": "failed"})
                        if claimed.refused == "attempts_exhausted"
                        else (None, {"facts_wait": claimed.refused})
                    )
                await ledger._append(
                    session,
                    candidate.report,
                    RESERVED,
                    {
                        "attempt_id": str(claimed.attempt_id),
                        "plan_sha256": plan.sha256,
                        "plan": json.loads(json.dumps(asdict(plan), default=str)),
                        "approval_sha256": self.approval_sha256,
                        "reserved_inr": str(reservation_inr(plan, approval.usd_to_inr)),
                        "usd_to_inr": str(approval.usd_to_inr),
                    },
                    self.clock(),
                )
        except Failure:
            return None, {"facts_wait": "route_refused"}

        receipt: plans.Receipt | None = None
        try:
            receipt = await asyncio.to_thread(
                plans.execute,
                self.engine,
                plan,
                request,
                source=source,
                authorize=self.authorize(context, plan, claimed),
                open_key=self.open_key,
                adapter=self.adapter,
                clock=self.clock,
            )
            attempts = receipt.attempts
        except plans.ExecutionFailure as error:
            attempts = error.attempts
        except Failure:
            attempts = ()
        entries: list[dict[str, Any]] = []
        for attempt in attempts:
            target = next(item for item in plan.targets if item.candidate == attempt.candidate)
            entries.append(
                {
                    "id": str(attempt.id),
                    "provider": attempt.candidate.provider,
                    "connection_id": str(attempt.candidate.connection_id),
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
                            * approval.usd_to_inr
                        )
                    ),
                    "cost_basis": "usage" if attempt.cost_usd is not None else "ceiling",
                }
            )
        usage = {
            "promptTokenCount": sum(item.usage.input_tokens or 0 for item in attempts),
            "candidatesTokenCount": sum(item.usage.output_tokens or 0 for item in attempts),
        }
        # Narrow legacy columns are display only. Full counters and spend remain
        # canonical in append-only destination receipts, even for hostile usage.
        if any(value > 2**31 - 1 for value in usage.values()):
            usage = {}
        facts: list[dict[str, Any]] = []
        dropped = 0
        outcome = "route_failed"
        if receipt is not None:
            try:
                value = json.loads(receipt.answer.text)
                if not isinstance(value, dict) or not isinstance(value.get("facts"), list):
                    raise QuoteFactsError("quote_facts_response_invalid")
                facts, dropped = parse_facts(value, view.segments, view.speakers)
                outcome = "saved"
            except (QuoteFactsError, ValueError, TypeError):
                outcome = "parse_failed"
        async with sessions() as session, session.begin():
            await ledger._lock_call(session, candidate.report)
            # This check also rejects speaker/withholding/endpoint changes made
            # during HTTP; current source admission alone does not detect these.
            try:
                current = await session.run_sync(
                    lambda sync: source_digest(sync, candidate, profile, self.clock())
                )
            except Failure:
                current = ""
            if current != before:
                outcome = "refused_route_source_changed"
            await ledger._append(
                session,
                candidate.report,
                SETTLED,
                {
                    "attempt_id": str(claimed.attempt_id),
                    "plan_sha256": plan.sha256,
                    "attempts": entries,
                    "cost_inr": str(
                        sum((Decimal(item["cost_inr"]) for item in entries), Decimal(0))
                    ),
                },
                self.clock(),
            )
            # The full actual destination is canonical in the audit, including
            # model names longer than the legacy 64-character display column.
            from dataclasses import replace

            actual = attempts[-1].candidate if attempts else plan.targets[0].candidate
            actual_profile = replace(
                profile, model_id=actual.model if len(actual.model) <= 64 else "hub:see-audit"
            )
            if outcome == "saved":
                outcome = await ledger.save_complete(
                    session,
                    candidate.report,
                    actual_profile,
                    claimed,
                    facts=facts,
                    prompt_digest=prompt_digest,
                    usage=usage,
                    now=self.clock(),
                )
            else:
                await ledger.save_failed(
                    session,
                    candidate.report,
                    actual_profile,
                    claimed,
                    error_code=outcome,
                    prompt_digest=prompt_digest,
                    usage=usage,
                    now=self.clock(),
                )
        line = {
            "facts_attempt": claimed.attempt,
            "facts_outcome": outcome,
            "facts_dropped": dropped,
        }
        if outcome == "saved":
            return Extraction("complete", profile.name, facts), line
        if outcome.startswith("refused_") or claimed.attempt < ledger.MAX_ATTEMPTS:
            return None, line
        return Extraction("failed", profile.name), line


def from_files(engine: Engine, *, config: Any, path: Path, sha256: str) -> Runtime:
    def approval() -> Approval:
        try:
            raw = read_private_file(path, limit=65536)
            if hashlib.sha256(raw).hexdigest() != sha256:
                raise ValueError
            value = Approval.model_validate_json(raw)
            if (value.release_id, value.operations_tenant_id, value.environment) != (
                config.release_id,
                config.operations_tenant_id,
                config.environment,
            ):
                raise ValueError
            return value
        except Exception:
            raise Failure("route_approval_unavailable") from None

    from ac_platform.conversation_intelligence.service_config import ProviderHubLauncherConfig

    files = {
        item.master_key_file
        for item in config.providers
        if isinstance(item, ProviderHubLauncherConfig)
    }
    if len(files) != 1:
        raise Failure("route_master_scope_invalid")
    master_file = Path(next(iter(files)))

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
