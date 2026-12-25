"""Release 2's two explicit preferences, resolved before feature admission.

Unset preferences return None. A configured but retired/invalid connection refuses;
there is no silent reroute. The common planner freezes destination, model and source,
checks them again at dispatch, opens only that key, and records actual usage.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from decimal import ROUND_CEILING, Decimal
from pathlib import Path
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.engine import Engine

from ac_platform.conversation_intelligence.admin_pricing import FX_USD_TO_INR, snapshot_on
from ac_platform.integrations import sealed
from ac_platform.provider_hub import envelope, plans
from ac_platform.provider_hub.adapters import Adapter, Connection, Failure, Request
from ac_platform.provider_hub.storage import ROUTES
from ac_platform.provider_hub.text_worker import IsolatedText

SELECTABLE = frozenset({"call_data.fast", "ask_dipak"})


def digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


def reservation_usd(
    request: Request, target: plans.Candidate, at: datetime | None = None
) -> Decimal:
    """Planning hold, never a bill: known worst-case token estimate or ₹10 unknown, at the
    list price of the day the request is asked for (``at``, now when none is given).

    One UTF-8 byte per input token plus protocol overhead overestimates ordinary
    text. Use the highest snapshot rate across context tiers; caches never reduce
    a reservation. The ledger keeps unknown holds until reconciliation.
    """
    price = snapshot_on(target.provider, target.model, at)
    if (
        price is None
        or price.input_usd_per_million_tokens is None
        or price.output_usd_per_million_tokens is None
    ):
        return Decimal(10) / FX_USD_TO_INR
    input_rate = max(
        price.input_usd_per_million_tokens, price.long_input_usd_per_million_tokens or Decimal(0)
    )
    output_rate = max(
        price.output_usd_per_million_tokens, price.long_output_usd_per_million_tokens or Decimal(0)
    )
    if request.knowledge:
        # What is written to the provider's cache costs more than what it reads fresh.
        input_rate = max(
            input_rate,
            price.cache_write_usd_per_million_tokens or Decimal(0),
            price.long_cache_write_usd_per_million_tokens or Decimal(0),
        )
    input_bytes = len(json.dumps(asdict(request), ensure_ascii=False).encode()) + 1024
    estimate = (input_rate * input_bytes + output_rate * request.max_tokens) / Decimal(1_000_000)
    return max(
        Decimal(2) / FX_USD_TO_INR,
        estimate.quantize(Decimal("0.0000000001"), rounding=ROUND_CEILING),
    )


def latest(database: Any, tenant: UUID, environment: str, feature: str) -> Any:
    return database.execute(
        select(ROUTES)
        .where(
            ROUTES.c.tenant_id == tenant,
            ROUTES.c.environment == environment,
            ROUTES.c.feature == feature,
        )
        .order_by(ROUTES.c.revision.desc())
        .limit(1)
    ).first()


class Runtime:
    def __init__(
        self,
        engine: Engine,
        tenant: UUID,
        environment: str,
        master: Callable[[], sealed.SealKey | None],
        *,
        adapter: Callable[[Connection], Adapter] = IsolatedText,
    ) -> None:
        self.engine, self.tenant, self.environment = engine, tenant, environment
        self.master, self.adapter = master, adapter

    def prepare(
        self,
        database: Any,
        *,
        feature: str,
        tenant: UUID,
        source: str,
        request: Request,
        check: Callable[[Any], None],
        ceiling_usd: Decimal | None = None,
        prefer: str | None = None,
    ) -> tuple[plans.Plan, plans.Authorize] | None:
        if feature not in SELECTABLE:
            raise Failure("feature_uses_default")
        route = latest(database, self.tenant, self.environment, feature)
        if route is None or not route.targets:
            return None
        if len(route.targets) != 1:
            raise Failure("route_invalid")
        # One price for the whole request, also when it goes out after a price change.
        asked = datetime.now(UTC)
        expires = int((asked + timedelta(minutes=10)).timestamp())
        bound_source = plans.Source(tenant, feature, source)
        authority = digest([str(route.id), route.revision, route.targets, source])

        def authorize(db: Any, current: plans.Source, target: plans.Candidate) -> plans.Grant:
            check(db)
            if current != bound_source:
                raise Failure("route_source_changed")
            # A preference change never mutates a request already admitted. It may
            # stop it before dispatch, but cannot send it to a different provider.
            selected = latest(db, self.tenant, self.environment, feature)
            if selected is None or selected.id != route.id:
                raise Failure("route_settings_changed")
            reserve = reservation_usd(request, target, asked)
            if ceiling_usd is not None and reserve > ceiling_usd:
                raise Failure("route_budget_exhausted")
            price = snapshot_on(target.provider, target.model, asked)
            return plans.Grant(
                authority,
                expires,
                1_000_000,
                request.max_tokens,
                reserve,
                price.input_usd_per_million_tokens if price else None,
                price.output_usd_per_million_tokens if price else None,
                price.cached_input_usd_per_million_tokens if price else None,
                price.cache_write_usd_per_million_tokens if price else None,
                price.long_context_threshold_tokens if price else None,
            )

        plan = plans.resolve(
            database,
            operations_tenant_id=self.tenant,
            environment=self.environment,
            source=bound_source,
            request=request,
            authorize=authorize,
            now=datetime.now(UTC),
            prefer=prefer,
        )
        return (plan, authorize) if plan else None

    def execute(
        self, prepared: tuple[plans.Plan, plans.Authorize], request: Request
    ) -> plans.Receipt:
        plan, authorize = prepared

        def open_key(row: Any, environment: str) -> str:
            master = self.master()
            if master is None:
                raise Failure("platform_key_missing")
            return envelope.unseal(master, row, environment).decode()

        return plans.execute(
            self.engine,
            plan,
            request,
            source=plan.source,
            authorize=authorize,
            open_key=open_key,
            adapter=self.adapter,
        )


def from_settings(settings: Any) -> Runtime:
    from ac_platform.provider_hub.runtime import _engine

    if settings.operations_tenant_id is None:
        raise Failure("hub_operations_workspace_missing")
    return Runtime(
        _engine(settings.database_url),
        settings.operations_tenant_id,
        settings.environment,
        sealed.load_key,
    )


def from_service(engine: Engine, service: dict[str, Any]) -> Runtime | None:
    tenant = service.get("operations_tenant_id")
    environment = service.get("environment")
    if not tenant or environment not in {"development", "staging", "production"}:
        return None

    def master() -> sealed.SealKey | None:
        key = sealed.load_key()
        if key is not None:
            return key
        paths = {
            p["master_key_file"]
            for p in service.get("providers", [])
            if p.get("mode") == "provider_hub" and p.get("master_key_file")
        }
        if len(paths) != 1:
            return None
        from ac_platform.conversation_intelligence.service_config import read_private_file

        return sealed.key_from(
            read_private_file(Path(next(iter(paths))), limit=128, confidential=True).decode("ascii")
        )

    return Runtime(engine, UUID(str(tenant)), environment, master)


def analysis_schema() -> dict[str, Any]:
    """Portable strict output without changing the native extraction contract.

    Strict JSON providers require every object closed and all properties required.
    Previously optional fields remain semantically optional through null values;
    the existing extractor already removes empty model fields before validation.
    """
    from ac_platform.call_data import extraction, taxonomy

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

    return dict(closed(extraction.response_schema(taxonomy.FAST_TYPES)))


def analysis_probe() -> tuple[Request, Callable[[str], None]]:
    from ac_platform.call_data import extraction, taxonomy

    segments = [
        extraction.Segment("synthetic-1", "Please send the proposal tomorrow.", 0, 2000, "prospect")
    ]
    system, user = extraction.build_prompt(
        segments,
        types=taxonomy.FAST_TYPES,
        call_date="Wednesday 02 December 2026, 12:00 India time",
    )

    def validate(value: str) -> None:
        document = json.loads(value)
        if not isinstance(document, dict) or not isinstance(document.get("facts"), list):
            raise Failure("feature_response_invalid")
        extraction.validate_response(document, segments, types=taxonomy.FAST_TYPES)

    return Request(
        "default",
        [{"role": "user", "content": user}],
        system=system,
        schema=analysis_schema(),
        max_tokens=12000,
        temperature=0.1,
    ), validate
