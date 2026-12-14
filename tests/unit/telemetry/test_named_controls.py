"""Verify the named-control intake and content-free lake projection."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.http.telemetry import TelemetryEventInvalid, _validate_event_schema
from ac_platform.telemetry import lake, sales_xray
from ac_platform.telemetry.ingest import LearnerTelemetryBatch
from ac_platform.telemetry.sales_xray import SALES_XRAY_SURFACE


@pytest.mark.parametrize(
    "payload",
    [
        {"feature": "workspace_menu"},
        {"feature": "chats_filter_owner", "screen": "chats", "kind": "change", "value": "mine"},
        {
            "feature": "unnamed",
            "screen": "signin",
            "kind": "tap",
            "target": "button",
            "zone": "r1c3",
        },
        {
            "feature": "askdipak_lessons_search",
            "screen": "askdipak",
            "kind": "searched",
            "query_len": "6+",
            "results": "21+",
        },
        {
            "feature": "home_task_row_gesture",
            "kind": "swipe",
            "value": "right",
            "action": "complete",
        },
        {"feature": "home_page_pull_refresh", "kind": "refresh"},
    ],
)
def test_named_control_payloads_pass_intake(payload: dict[str, str]) -> None:
    batch = _named_control_batch(payload)
    _validate_event_schema(batch, SALES_XRAY_SURFACE)
    assert batch.events[0].payload == payload


@pytest.mark.parametrize(
    "extra",
    [
        {"value": "fictional_person"},
        {"value": "id_0123456789"},
        {"value": 42},
        {"query": "private text"},
        {"query_len": "7"},
        {"results": 42},
        {"kind": "clicked"},
        {"action": "private_action"},
        {"zone": "r5c3"},
    ],
)
def test_named_control_payloads_fail_closed(extra: dict[str, str | int]) -> None:
    with pytest.raises(TelemetryEventInvalid):
        _validate_event_schema(
            _named_control_batch({"feature": "chats_filter_owner", **extra}),
            SALES_XRAY_SURFACE,
        )


def _named_control_batch(payload: Mapping[str, str | int]) -> LearnerTelemetryBatch:
    return LearnerTelemetryBatch.model_validate(
        {
            "events": [
                {
                    "event_id": str(uuid4()),
                    "event_name": "sx.feature_used",
                    "occurred_at": "2026-12-14T13:00:00Z",
                    "session_id": str(uuid4()),
                    "route": "/chats",
                    "payload": payload,
                }
            ]
        }
    )


def test_lake_projects_named_control_codes_without_overloading_numeric_value() -> None:
    spec = lake.contract("analytics_events")
    assert (
        set(spec["columns"]["feature_value"]["enum"])
        == sales_xray.SALES_XRAY_EVENTS["sx.feature_used"].values["value"]
    )
    now = datetime.now(UTC)
    person = UUID(int=2)
    source: dict[str, Any] = {
        "tenant_id": UUID(int=1),
        "actor_person_id": person,
        "subject_person_id": person,
        "session_id": UUID(int=3),
        "event_id": UUID(int=4),
        "event_version": "1.0",
        "route": "/chats",
        "occurred_at": now,
        "retention_expires_at": now + timedelta(days=180),
    }
    key = b"fictional-test-only-key-32-bytes!!"
    source["event_name"] = "sx.feature_used"
    source["payload"] = {
        "feature": "chats_filter_owner",
        "kind": "change",
        "value": "mine",
    }
    choice = lake.project("analytics_events", source, key, "dev", spec)
    assert choice["feature_value"] == "mine"
    assert choice["value"] is None
    assert "feature" not in choice
    source["payload"] = {
        "feature": "askdipak_lessons_search",
        "kind": "searched",
        "screen": "askdipak",
        "query_len": "6+",
        "results": "21+",
    }
    search = lake.project("analytics_events", source, key, "dev", spec)
    assert (search["query_len"], search["results"]) == ("6+", "21+")
    source["event_name"] = "sx.web_vital"
    source["payload"] = {"metric": "lcp", "value": 170}
    vital = lake.project("analytics_events", source, key, "dev", spec)
    assert vital["value"] == 170
    assert vital["feature_value"] is None
    lake.validate([choice, search, vital], spec)
