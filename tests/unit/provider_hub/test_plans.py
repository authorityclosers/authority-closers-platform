"""Route approvals and pricing never treat missing authority/usage as free."""

from __future__ import annotations

from dataclasses import replace
from decimal import Decimal
from uuid import uuid4

import pytest

from ac_platform.provider_hub.adapters import Failure, Request, Usage
from ac_platform.provider_hub.plans import Grant, Source, cost, request_digest


def grant(**changes: object) -> Grant:
    return replace(Grant("a" * 64, 2_000_000_000, 10000, 100, Decimal("1")), **changes)


@pytest.mark.parametrize(
    "changes",
    [
        {"max_cost_usd": Decimal("NaN")},
        {"max_cost_usd": Decimal("Infinity")},
        {"max_cost_usd": Decimal("-1")},
        {"input_rate": Decimal("NaN")},
        {"cached_input_rate": Decimal("-1")},
        {"output_rate": Decimal("Infinity")},
        {"max_output_tokens": True},
        {"max_input_bytes": 0},
        {"expires_at_epoch": 0},
        {"authority_sha256": "draft-price-is-not-approval"},
    ],
)
def test_invalid_price_or_authority_is_refused(changes: dict[str, object]) -> None:
    with pytest.raises(Failure, match="route_grant_invalid"):
        grant(**changes)


@pytest.mark.parametrize("feature", ["ask_dipak", "provider_test", "unmapped-feature"])
def test_deterministic_and_operator_paths_do_not_gain_feature_inference(feature: str) -> None:
    with pytest.raises(Failure, match="route_source_invalid"):
        Source(uuid4(), feature, "a" * 64)


@pytest.mark.parametrize(
    "feature", ["one_pass.analysis", "one_pass.transcription", "call_transcription"]
)
def test_native_feature_cannot_be_silently_downgraded_to_text(feature: str) -> None:
    with pytest.raises(Failure, match="route_source_invalid"):
        Source(uuid4(), feature, "a" * 64)


def test_rates_include_known_cached_tokens_without_inventing_unknown_usage() -> None:
    rates = grant(input_rate=Decimal(2), output_rate=Decimal(8), cached_input_rate=Decimal("0.5"))
    assert cost(Usage(100, 20, 40), rates) == Decimal("0.0003")
    assert cost(Usage(100, 20, 0), rates) == Decimal("0.00036")
    assert cost(Usage(100, 20, 40), replace(rates, cached_input_rate=None)) is None
    assert cost(Usage(None, 20), rates) is None
    assert cost(Usage(100, None), rates) is None
    assert cost(Usage(10, 20, 40), rates) is None
    assert cost(Usage(0, 0), rates) == 0
    assert cost(Usage(100, 20), grant()) is None


def test_request_binding_covers_model_options_schema_tools_and_unicode() -> None:
    original = Request("model", [{"role": "user", "content": "सिंथेटिक"}], schema={"type": "object"})
    for changed in (
        replace(original, model="new-model"),
        replace(original, system="different source"),
        replace(original, max_tokens=4),
        replace(original, tools=[{"name": "tool"}]),
        replace(original, temperature=1),
        replace(original, schema={"type": "string"}),
        replace(original, messages=[{"role": "user", "content": "different"}]),
    ):
        assert request_digest(original) != request_digest(changed)
    assert len(request_digest(original)) == 64
