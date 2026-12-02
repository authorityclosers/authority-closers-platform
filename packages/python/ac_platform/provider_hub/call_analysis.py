"""Call-data fast admission and actual destination accounting for the admin preference.

Original prompt/schema, consent, retention, erasure, attempts and result validation
remain in the call-data engine. Unknown-priced/uncertain routed work keeps its planning
pipeline budget hold instead of becoming a zero-cost completion.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from decimal import ROUND_CEILING, Decimal
from typing import Any

from ac_platform.call_data import engine
from ac_platform.call_data.provider import Answer, ProviderFailure
from ac_platform.call_data.settings import USD_TO_INR
from ac_platform.provider_hub import features, plans
from ac_platform.provider_hub.adapters import Failure, Request


def source(call: engine.Call) -> str:
    return features.digest(
        [
            str(call.tenant_id),
            str(call.recording_id),
            str(call.checkpoint_id),
            call.transcript_revision,
            call.source_sha256,
            sorted(call.withheld),
            [(s.id, s.text, s.start_ms, s.end_ms, s.speaker) for s in call.segments],
        ]
    )


@dataclass
class Prepared:
    runtime: features.Runtime
    plan: tuple[plans.Plan, plans.Authorize]
    request: Request
    hold: Decimal
    cost: Decimal | None = None

    @property
    def provider(self) -> str:
        return self.plan[0].targets[0].candidate.provider

    @property
    def model(self) -> str:
        return self.plan[0].targets[0].candidate.model

    def run(self) -> Answer:
        try:
            receipt = self.runtime.execute(self.plan, self.request)
        except plans.ExecutionFailure as error:
            self.cost = self._cost(error.attempts)
            usage = self._usage(error.attempts[-1].usage) if error.attempts else {}
            raise ProviderFailure(error.code, usage) from None
        except Failure as error:
            raise ProviderFailure(error.code) from None
        self.cost = self._cost(receipt.attempts)
        usage = self._usage(receipt.answer.usage)
        try:
            value = json.loads(receipt.answer.text)
            if not isinstance(value, dict) or not isinstance(value.get("facts"), list):
                raise ValueError
            return Answer(value, usage)
        except (ValueError, TypeError):
            raise ProviderFailure("unreadable_answer", usage) from None

    def _cost(self, attempts: Any) -> Decimal | None:
        if not attempts or any(a.cost_usd is None for a in attempts):
            return None
        amount = (sum((a.cost_usd for a in attempts), Decimal(0)) * USD_TO_INR).quantize(
            Decimal("0.0001"), rounding=ROUND_CEILING
        )
        # Full amounts remain in the hub ledger; preserve a budget hold when the
        # older Numeric(12,4) display cannot represent hostile usage counters.
        return amount if amount < Decimal(100_000_000) else None

    @staticmethod
    def _usage(usage: Any) -> dict[str, Any]:
        # Complete counters remain in the hub ledger. Legacy display columns are
        # int32; a hostile counter must not prevent the canonical failure write.
        return {
            "promptTokenCount": usage.input_tokens
            if usage.input_tokens is not None and usage.input_tokens < 2**31
            else None,
            "candidatesTokenCount": usage.output_tokens
            if usage.output_tokens is not None and usage.output_tokens < 2**31
            else None,
        }

    def settled(self) -> Decimal:
        return self.cost if self.cost is not None else self.hold


def prepare(
    database: Any,
    runtime: features.Runtime,
    call: engine.Call,
    settings: dict[str, Any],
    request: Request,
) -> Prepared | None:
    fingerprint = source(call)

    def check(db: Any) -> None:
        current = replace(call, segments=[], withheld=frozenset())
        engine.load(db, current)
        if source(current) != fingerprint or engine.admission_refusal(
            db, current, datetime.now(UTC)
        ):
            raise Failure("route_source_changed")
        config, _ = engine.read_settings(db)
        if config["fast"] != settings["fast"] or not config["fast"]["enabled"]:
            raise Failure("route_settings_changed")

    # The start is committed before dispatch; interrupted and unknown-priced work
    # keeps this canonical hold. The runner already serializes passes per database.
    remaining = Decimal(settings["fast"]["daily_cap_inr"]) - engine.spent_today(
        database, "fast", datetime.now(UTC)
    )
    # Unset routes preserve even the existing budget admission path verbatim.
    selected = features.latest(database, runtime.tenant, runtime.environment, "call_data.fast")
    if selected is None or not selected.targets:
        return None
    request = replace(request, schema=features.analysis_schema())
    if remaining <= 0:
        raise Failure("route_budget_exhausted")
    plan = runtime.prepare(
        database,
        feature="call_data.fast",
        tenant=call.tenant_id,
        source=fingerprint,
        request=request,
        check=check,
        ceiling_usd=remaining / USD_TO_INR,
    )
    if plan is None:
        return None
    return Prepared(
        runtime,
        plan,
        request,
        (plan[0].ceiling_usd * USD_TO_INR).quantize(Decimal("0.0001"), rounding=ROUND_CEILING),
    )
