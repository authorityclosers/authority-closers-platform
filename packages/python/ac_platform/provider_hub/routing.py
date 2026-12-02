"""Deterministic route execution. Fallback only before output on an explicit rejection.

Timeouts and broken transports are uncertain paid attempts; never fall back on
those. Fixed-source jobs must pin their approved provider/model before dispatch.
The ledger is independent of canonical feature billing, not a second settlement.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from ac_platform.provider_hub.adapters import Adapter, Answer, Connection, Failure, Request, Usage

FEATURES: dict[str, str] = {
    "call_transcription": "Call transcription",
    "call_facts": "Call facts",
    "call_report": "Call report and coaching",
    "one_pass.transcription": "One pass transcription",
    "one_pass.analysis": "One pass analysis",
    "pointer_review": "Pointer review",
    "brain4_shadow": "Brain 4",
    "call_data.fast": "Call data: fast",
    "call_data.deep": "Call data: deep",
    "lead_desk_ai": "Lead replies",
    "partner_quote_facts": "Partner quote facts",
    "ask_dipak": "Ask Dipak",
    "provider_test": "Connection tests",
}
# These targets must be frozen into a source-bound approved plan, not selected later.
FROZEN_FEATURES = frozenset({"call_transcription", "call_facts", "call_report"})


@dataclass(frozen=True, slots=True)
class Target:
    connection: Connection
    model: str
    input_rate: Decimal | None = None
    output_rate: Decimal | None = None


def estimate(usage: Usage, target: Target) -> Decimal | None:
    # Cached tokens may have a distinct price; without that rate no total is claimed.
    if (
        usage.input_tokens is None
        or usage.output_tokens is None
        or target.input_rate is None
        or target.output_rate is None
        or usage.cached_tokens
    ):
        return None
    return (
        Decimal(usage.input_tokens) * target.input_rate
        + Decimal(usage.output_tokens) * target.output_rate
    ) / Decimal(1_000_000)


class Router:
    def __init__(
        self,
        adapter: Callable[[Connection], Adapter],
        begin: Callable[[str, Target, int], Any],
        finish: Callable[[Any, str, Usage, Decimal | None], None],
    ) -> None:
        self.adapter, self.begin, self.finish = adapter, begin, finish

    def chat(
        self,
        feature: str,
        request: Request,
        targets: list[Target],
        *,
        revision: int,
        approved: tuple[str, str] | None = None,
    ) -> Answer:
        if feature not in FEATURES or not 1 <= len(targets) <= 4:
            raise Failure("route_invalid")
        if feature in FROZEN_FEATURES and (
            len(targets) != 1 or approved != (targets[0].connection.id, targets[0].model)
        ):
            raise Failure("route_requires_new_approved_plan")
        for index, target in enumerate(targets):
            attempt = self.begin(feature, target, revision)
            try:
                answer = self.adapter(target.connection).chat(
                    Request(
                        model=target.model,
                        messages=request.messages,
                        system=request.system,
                        max_tokens=request.max_tokens,
                        schema=request.schema,
                        tools=request.tools,
                        temperature=request.temperature,
                    )
                )
            except Failure as error:
                self.finish(attempt, error.code, Usage(), None)
                if error.retryable and index < len(targets) - 1:
                    continue
                raise
            except BaseException:
                self.finish(attempt, "interrupted", Usage(), None)
                raise
            self.finish(attempt, "succeeded", answer.usage, estimate(answer.usage, target))
            return answer
        raise Failure("route_exhausted")
