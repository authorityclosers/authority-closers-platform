"""Portable routed extraction preserves the default native schema and validators, and a
request is held and recorded at the price of its day."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, tzinfo
from decimal import Decimal
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import pytest

from ac_platform.call_data import extraction, taxonomy
from ac_platform.provider_hub import features, plans
from ac_platform.provider_hub.adapters import Request

LAST_SECOND = datetime(2026, 12, 31, 18, 29, 59, tzinfo=UTC)  # 31 December, 23:59:59 in India
NEW_YEAR = LAST_SECOND + timedelta(seconds=1)
MODEL = "gemini-3.8-flash"


def _clock(moment: datetime) -> type[datetime]:
    class Clock(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> Clock:
            return cls.fromtimestamp(moment.timestamp(), tz)

    return Clock


def _grants(monkeypatch: pytest.MonkeyPatch, *moments: datetime) -> list[plans.Grant]:
    """What one request may cost: asked for at the first moment, checked again at the rest."""
    tenant, source = uuid4(), "a" * 64
    route = SimpleNamespace(id=uuid4(), revision=1, targets=[{"model": MODEL}])
    target = plans.Candidate(uuid4(), "gemini", "gemini", "https://ai.example", MODEL, "stamp")
    request = Request(MODEL, [{"role": "user", "content": "word " * 20_000}], max_tokens=12_000)
    monkeypatch.setattr(features, "latest", lambda *_: route)
    monkeypatch.setattr(features.plans, "resolve", lambda *_, **values: values["authorize"])
    monkeypatch.setattr(features, "datetime", _clock(moments[0]))
    prepared = features.Runtime(cast(Any, None), uuid4(), "staging", lambda: None).prepare(
        None,
        feature="call_data.fast",
        tenant=tenant,
        source=source,
        request=request,
        check=lambda _: None,
    )
    assert prepared is not None
    grants = []
    for moment in moments:
        monkeypatch.setattr(features, "datetime", _clock(moment))
        grants.append(prepared[1](None, plans.Source(tenant, "call_data.fast", source), target))
    return grants


def test_a_request_is_held_and_recorded_at_the_price_of_its_india_day(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    before, dispatched_after_midnight = _grants(monkeypatch, LAST_SECOND, NEW_YEAR)
    assert (before.input_rate, before.output_rate) == (Decimal("0.75"), Decimal("3.75"))
    assert dispatched_after_midnight == before  # one price for the whole request
    (new_year,) = _grants(monkeypatch, NEW_YEAR)
    assert (new_year.input_rate, new_year.output_rate) == (Decimal("1.50"), Decimal("7.50"))
    assert new_year.max_cost_usd == before.max_cost_usd * 2 > Decimal("0.1")


def test_routed_schema_is_strict_without_mutating_native_schema_or_null_meaning() -> None:
    native = extraction.response_schema(taxonomy.FAST_TYPES)
    portable = features.analysis_schema()
    assert "additionalProperties" not in native
    assert extraction.response_schema(taxonomy.FAST_TYPES) == native
    value = portable["properties"]["facts"]["items"]["properties"]["value"]
    assert value["additionalProperties"] is False
    assert set(value["required"]) == set(value["properties"])
    assert {"type": "null"} in value["properties"]["text"]["anyOf"]
    raw = {key: None for key in value["properties"]}
    raw["text"] = "A synthetic name"
    segments = [extraction.Segment("s1", "My name is A synthetic name", 0, 1000, "prospect")]
    drafts, dropped = extraction.validate_response(
        {
            "facts": [
                {
                    "type": "person.name",
                    "value": raw,
                    "confidence": 0.9,
                    "basis": "observed",
                    "segments": ["s1"],
                }
            ]
        },
        segments,
        types=taxonomy.FAST_TYPES,
    )
    assert len(drafts) == 1 and drafts[0].value == {"text": "A synthetic name"} and not dropped
