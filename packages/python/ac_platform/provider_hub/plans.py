"""Key-free route selection before a feature admits a paid attempt.

Draft routing is preference, never permission or a price authority. The feature
must approve every exact destination against its source/consent/quote contract.
It reserves the returned ceiling before handing the plan to ``execute``. No
environment flag, newest-key lookup or route re-read can change an accepted plan.

This is the shared contract for feature integrations, not an activation switch.
Native audio/tier contracts still need their own executor; this executor handles
normalized text requests only. Canonical feature settlement consumes the receipt,
not a second sum of the hub's informational attempt ledger.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID, uuid4, uuid5

from sqlalchemy import insert, select, update
from sqlalchemy.engine import Engine

from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub.adapters import (
    MODEL,
    Adapter,
    Answer,
    Connection,
    Failure,
    HttpAdapter,
    Request,
    Usage,
    base_url,
)
from ac_platform.provider_hub.routing import FEATURES
from ac_platform.provider_hub.storage import ATTEMPTS, ROUTES

_SHA = re.compile(r"[0-9a-f]{64}")
_PROVIDER = re.compile(r"[a-z][a-z0-9_-]{0,31}")
TEXT_KINDS = frozenset({"anthropic", "openai", "gemini", "xai", "openai_compatible"})


def _digest(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    ).hexdigest()


def request_digest(request: Request) -> str:
    # Include all semantics, not only prompt text. No content leaves this function.
    return _digest(asdict(request))


@dataclass(frozen=True, slots=True)
class Source:
    tenant_id: UUID
    feature: str
    source_sha256: str
    operation: Literal["text", "gemini_native", "speech"] = "text"

    def __post_init__(self) -> None:
        if (
            not isinstance(self.tenant_id, UUID)
            or self.feature not in FEATURES
            or self.feature == "provider_test"
            or not _SHA.fullmatch(self.source_sha256)
            or self.operation not in {"text", "gemini_native", "speech"}
            or (self.feature.startswith("one_pass.") and self.operation != "gemini_native")
            or (self.feature == "call_transcription" and self.operation == "text")
        ):
            raise Failure("route_source_invalid")


@dataclass(frozen=True, slots=True)
class Candidate:
    connection_id: UUID
    provider: str
    kind: str
    base_url: str
    model: str
    credential_stamp: str
    credential_source: str = "sealed"


@dataclass(frozen=True, slots=True)
class Grant:
    """Returned by existing feature authority, never constructed from draft rates.

    The authority reference binds the actual consent/price/capability evidence.
    A fallback needs its own grant, and the feature reserves the sum of ceilings.
    Missing actual usage is unknown cost, never a zero-cost settlement.
    """

    authority_sha256: str
    expires_at_epoch: int
    max_input_bytes: int
    max_output_tokens: int
    max_cost_usd: Decimal
    input_rate: Decimal | None = None
    output_rate: Decimal | None = None
    cached_input_rate: Decimal | None = None
    cache_write_rate: Decimal | None = None
    #: Above this many input tokens the provider's price is another one.
    rates_up_to_tokens: int | None = None

    def __post_init__(self) -> None:
        if (
            not _SHA.fullmatch(self.authority_sha256)
            or any(
                type(value) is not int or value <= 0
                for value in (self.expires_at_epoch, self.max_input_bytes, self.max_output_tokens)
            )
            or not isinstance(self.max_cost_usd, Decimal)
            or not self.max_cost_usd.is_finite()
            or self.max_cost_usd < 0
            or any(
                value is not None
                and (not isinstance(value, Decimal) or not value.is_finite() or value < 0)
                for value in (
                    self.input_rate,
                    self.output_rate,
                    self.cached_input_rate,
                    self.cache_write_rate,
                )
            )
        ):
            raise Failure("route_grant_invalid")


@dataclass(frozen=True, slots=True)
class ApprovedTarget:
    candidate: Candidate
    grant: Grant


@dataclass(frozen=True, slots=True)
class Plan:
    id: UUID
    operations_tenant_id: UUID
    environment: str
    route_id: UUID
    revision: int
    source: Source
    request_sha256: str
    targets: tuple[ApprovedTarget, ...]

    @property
    def ceiling_usd(self) -> Decimal:
        return sum((target.grant.max_cost_usd for target in self.targets), Decimal(0))

    @property
    def sha256(self) -> str:
        # dataclass values include only ids, hashes, destinations and price bounds.
        return _digest(json.loads(json.dumps(asdict(self), default=str)))


Authorize = Callable[[Any, Source, Candidate], Grant]
OpenKey = Callable[[Any, str], str]


def _candidate(row: Any, model: str, environment: str, source: Source) -> Candidate:
    meta = row.meta if row is not None and isinstance(row.meta, dict) else {}
    try:
        provider, kind = meta["provider"], meta["kind"]
        if (
            row.retired_at is not None
            or meta.get("environment") != environment
            or (meta.get("tested") is not True and meta.get("credential_source") != "server_gemini")
            or not isinstance(meta.get("models"), list)
            or model not in meta["models"]
            or not MODEL.fullmatch(model)
            or not _PROVIDER.fullmatch(provider)
            or kind not in TEXT_KINDS | {"deepgram", "elevenlabs"}
            or (kind != "openai_compatible" and provider != kind)
        ):
            raise ValueError
        url = base_url(kind, meta["base_url"])
        credential_source = meta.get("credential_source", "sealed")
        if credential_source != "sealed":
            from ac_platform.provider_hub.server_identity import MARKER, SEAL_ID
            from ac_platform.provider_hub.server_identity import MODEL as SERVER_MODEL

            if (
                credential_source != "server_gemini"
                or source.feature != "ask_dipak"
                or source.operation != "text"
                or kind != "gemini"
                or model != SERVER_MODEL
                or row.sealed != MARKER
                or row.seal_key_id != SEAL_ID
            ):
                raise Failure("route_capability_unavailable")
        if (
            (source.operation == "text" and kind not in TEXT_KINDS)
            or (source.operation == "gemini_native" and kind != "gemini")
            or (source.operation == "speech" and kind not in {"deepgram", "elevenlabs"})
        ):
            raise Failure("route_capability_unavailable")
        return Candidate(
            row.id,
            provider,
            kind,
            url,
            model,
            _digest([row.sealed, row.seal_key_id, meta]),
            credential_source,
        )
    except Failure:
        raise
    except Exception:
        raise Failure("route_connection_unavailable") from None


def _row(database: Any, identifier: UUID, tenant: UUID) -> Any:
    return database.execute(
        select(IntegrationSecret.__table__).where(
            IntegrationSecret.id == identifier,
            IntegrationSecret.tenant_id == tenant,
            IntegrationSecret.purpose == "provider_key",
        )
    ).first()


def _bounds(grant: Grant, request: Request, now: datetime) -> None:
    if (
        not isinstance(grant, Grant)
        or grant.expires_at_epoch <= int(now.timestamp())
        or type(request.max_tokens) is not int
        or not 0 < request.max_tokens <= grant.max_output_tokens
        or len(json.dumps(asdict(request), ensure_ascii=False).encode()) > grant.max_input_bytes
    ):
        raise Failure("route_approval_unavailable")


def resolve(
    database: Any,
    *,
    operations_tenant_id: UUID,
    environment: str,
    source: Source,
    request: Request,
    authorize: Authorize,
    now: datetime,
    prefer: str | None = None,
) -> Plan | None:
    """Inside feature pre-admission transaction; opens no key or network connection.

    None means no configured route: retain the existing feature default. A bad or
    unapproved configured route fails closed instead of silently using that default.
    ``authorize`` runs for ALL targets before a plan can be admitted/reserved.
    ``prefer`` is another model of the same connection for this one request; it is used
    only when the connection's own tested list has it, else the saved choice stands.
    """
    if environment not in {"development", "staging", "production"}:
        raise Failure("route_scope_invalid")
    try:
        request = Request(**asdict(request))
        row = database.execute(
            select(ROUTES)
            .where(
                ROUTES.c.tenant_id == operations_tenant_id,
                ROUTES.c.environment == environment,
                ROUTES.c.feature == source.feature,
            )
            .order_by(ROUTES.c.revision.desc())
            .limit(1)
        ).first()
        if row is None or row.targets == []:
            return None
        if not isinstance(row.targets, list) or not 1 <= len(row.targets) <= 4:
            raise Failure("route_invalid")
        targets = []
        seen = set()
        for item in row.targets:
            identifier, model = UUID(item["connection_id"]), item["model"]
            if str(identifier) != item["connection_id"] or (identifier, model) in seen:
                raise Failure("route_invalid")
            seen.add((identifier, model))
            connection = _row(database, identifier, operations_tenant_id)
            meta = connection.meta if connection is not None else None
            if prefer and isinstance(meta, dict) and prefer in (meta.get("models") or []):
                model = prefer
            candidate = _candidate(connection, model, environment, source)
            grant = authorize(database, source, candidate)
            # The request uses the chosen model before bounds/quote approval.
            chosen = Request(**{**asdict(request), "model": candidate.model})
            _bounds(grant, chosen, now)
            for name in ("input_rate", "output_rate"):
                if item.get(name) is not None and Decimal(str(item[name])) != getattr(grant, name):
                    raise Failure("route_price_not_approved")
            targets.append(ApprovedTarget(candidate, grant))
        return Plan(
            uuid4(),
            operations_tenant_id,
            environment,
            row.id,
            row.revision,
            source,
            request_digest(request),
            tuple(targets),
        )
    except Failure:
        raise
    except Exception:
        # SQL/authority failures can include bound values; never pass them onward.
        raise Failure("route_admission_unavailable") from None


def cost(usage: Usage, grant: Grant) -> Decimal | None:
    if (
        usage.input_tokens is None
        or usage.output_tokens is None
        or grant.input_rate is None
        or grant.output_rate is None
        or (usage.cached_tokens and grant.cached_input_rate is None)
        or (usage.cached_tokens or 0) + (usage.written_tokens or 0) > usage.input_tokens
        or (grant.rates_up_to_tokens is not None and usage.input_tokens > grant.rates_up_to_tokens)
    ):
        return None
    cached, written = usage.cached_tokens or 0, usage.written_tokens or 0
    return (
        Decimal(usage.input_tokens - cached - written) * grant.input_rate
        + Decimal(usage.output_tokens) * grant.output_rate
        + Decimal(cached) * (grant.cached_input_rate or Decimal(0))
        # A cache written at a price nobody gave is counted a quarter dearer, never cheaper.
        + Decimal(written) * (grant.cache_write_rate or grant.input_rate * Decimal("1.25"))
    ) / Decimal(1_000_000)


@dataclass(frozen=True, slots=True)
class Attempt:
    id: UUID
    candidate: Candidate
    outcome: str
    usage: Usage
    cost_usd: Decimal | None


@dataclass(frozen=True, slots=True)
class Receipt:
    plan_sha256: str
    answer: Answer = field(repr=False)
    attempts: tuple[Attempt, ...]

    @property
    def actual(self) -> Candidate:
        return self.attempts[-1].candidate

    @property
    def cost_usd(self) -> Decimal | None:
        if any(attempt.cost_usd is None for attempt in self.attempts):
            return None
        return sum((attempt.cost_usd or Decimal(0) for attempt in self.attempts), Decimal(0))


class ExecutionFailure(Failure):
    def __init__(self, code: str, plan: Plan, attempts: list[Attempt]) -> None:
        super().__init__(code)
        self.plan_sha256 = plan.sha256
        self.attempts = tuple(attempts)


def _reflects(answer: Answer, key: str) -> bool:
    # Check decoded strings as well as nested JSON strings. Comparing a raw key
    # only with json.dumps(...) misses keys containing quotes/backslashes.
    def contains(value: Any, depth: int = 0) -> bool:
        if depth > 16:
            return True  # ambiguous nesting fails closed before anything is forwarded
        if isinstance(value, str):
            if key in value:
                return True
            try:
                decoded = json.loads(value)
            except (ValueError, TypeError):
                return False
            return contains(decoded, depth + 1)
        if isinstance(value, dict):
            return any(contains(k, depth + 1) or contains(v, depth + 1) for k, v in value.items())
        if isinstance(value, list):
            return any(contains(item, depth + 1) for item in value)
        return False

    try:
        return contains(asdict(answer))
    except (RecursionError, TypeError, ValueError):
        return True


def execute(
    engine: Engine,
    plan: Plan,
    request: Request,
    *,
    source: Source,
    authorize: Authorize,
    open_key: OpenKey,
    adapter: Callable[[Connection], Adapter] = HttpAdapter,
    clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    dispatch: Callable[[Candidate, Request], Answer] | None = None,
) -> Receipt:
    """Only after canonical feature reservation, with the exact admitted request.

    Rechecks each actual target and source authority immediately before dispatch.
    The key loader gets only that row, never the whole route or a newest-key query.
    Ledger failure prevents dispatch; uncertain paid attempts never fall back.
    Callers must retain ExecutionFailure.attempts for canonical failure accounting.
    """
    if source != plan.source or request_digest(request) != plan.request_sha256:
        raise Failure("route_plan_mismatch")
    if source.operation != "text":
        raise Failure("route_requires_native_executor")
    if not 1 <= len(plan.targets) <= 4:
        raise Failure("route_invalid")
    # Adapter and authority callbacks cannot mutate the next fallback's request.
    request = Request(**asdict(request))
    attempts: list[Attempt] = []
    for index, target in enumerate(plan.targets):
        candidate, grant = target.candidate, target.grant
        chosen = Request(**{**asdict(request), "model": candidate.model})
        # A retried worker cannot dispatch the same accepted plan twice. The
        # primary key fences concurrent/replayed starts, including uncertain
        # attempts whose finish write or worker process was interrupted.
        identifier = uuid5(plan.id, f"{plan.sha256}:{index}")
        try:
            with engine.begin() as database:
                row = _row(database, candidate.connection_id, plan.operations_tenant_id)
                if _candidate(row, candidate.model, plan.environment, source) != candidate:
                    raise Failure("route_connection_changed")
                if authorize(database, source, candidate) != grant:
                    raise Failure("route_approval_changed")
                _bounds(grant, chosen, clock())
                database.execute(
                    insert(ATTEMPTS).values(
                        id=identifier,
                        tenant_id=plan.operations_tenant_id,
                        environment=plan.environment,
                        feature=source.feature,
                        connection_id=candidate.connection_id,
                        model=candidate.model,
                        route_revision=plan.revision,
                        started_at=clock(),
                        outcome="started",
                        reserved_cost_usd=grant.max_cost_usd,
                    )
                )
        except Failure as error:
            raise ExecutionFailure(error.code, plan, attempts) from None
        except Exception:
            raise ExecutionFailure("route_dispatch_unavailable", plan, attempts) from None

        usage, amount = Usage(), None
        error_code, retryable = "interrupted", False
        key = ""
        try:
            if candidate.credential_source == "server_gemini":
                if dispatch is None:
                    raise Failure("server_identity_unavailable")
                answer = dispatch(candidate, chosen)
            else:
                try:
                    key = open_key(row, plan.environment)
                    if not key or len(key) > 4096 or any(ord(c) <= 32 for c in key):
                        raise ValueError
                except Exception:
                    raise Failure("credential_unavailable") from None
                answer = adapter(
                    Connection(
                        str(candidate.connection_id), candidate.kind, candidate.base_url, key
                    )
                ).chat(chosen)
            usage, amount = answer.usage, cost(answer.usage, grant)
            if key and _reflects(answer, key):
                raise Failure("provider_response_invalid")
            if usage.output_tokens is not None and usage.output_tokens > grant.max_output_tokens:
                raise Failure("route_output_bound_exceeded")
            if amount is not None and amount > grant.max_cost_usd:
                raise Failure("route_cost_bound_exceeded")
            error_code = "succeeded"
        except Failure as error:
            error_code, retryable = error.code, error.retryable
        except Exception:
            error_code = "provider_transport_uncertain"
        finally:
            key = ""
            attempt = Attempt(identifier, candidate, error_code, usage, amount)
            attempts.append(attempt)
            # A failed ledger write aborts the chain, including after success. It
            # cannot cause a second provider to run after a paid uncertain result.
            try:
                with engine.begin() as database:
                    result = database.execute(
                        update(ATTEMPTS)
                        .where(
                            ATTEMPTS.c.id == identifier,
                            ATTEMPTS.c.tenant_id == plan.operations_tenant_id,
                            ATTEMPTS.c.environment == plan.environment,
                            ATTEMPTS.c.finished_at.is_(None),
                        )
                        .values(
                            finished_at=clock(),
                            outcome=error_code,
                            input_tokens=usage.input_tokens,
                            output_tokens=usage.output_tokens,
                            cached_tokens=usage.cached_tokens,
                            cost_usd=amount,
                        )
                    )
                    if result.rowcount != 1:
                        raise ValueError
            except Exception:
                raise ExecutionFailure("route_accounting_unavailable", plan, attempts) from None
        if error_code == "succeeded":
            return Receipt(plan.sha256, answer, tuple(attempts))
        if not retryable or index == len(plan.targets) - 1:
            raise ExecutionFailure(error_code, plan, attempts)
    raise ExecutionFailure("route_exhausted", plan, attempts)
