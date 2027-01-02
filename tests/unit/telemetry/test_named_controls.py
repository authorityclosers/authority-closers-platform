"""Verify the named-control intake and content-free lake projection."""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator, Mapping
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from ac_platform.application.settings import Settings
from ac_platform.http import telemetry as telemetry_http
from ac_platform.http.auth import AuthenticatedTransaction
from ac_platform.http.problem import register_problem_handlers
from ac_platform.http.telemetry import TelemetryEventInvalid, _parse_batch, _validate_event_schema
from ac_platform.kernel.authz import ActorContext
from ac_platform.learning.planning_models import AnalyticsEvent
from ac_platform.telemetry import durable, heartbeat, lake, sales_xray
from ac_platform.telemetry.ingest import (
    LearnerTelemetryBatch,
    TelemetryConsent,
    TelemetryConsentStatus,
)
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
        {"query": "private text"},
        {"query_len": "7"},
        {"results": 42},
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


async def _parsed_event(event_name: str, payload: dict[str, Any]) -> LearnerTelemetryBatch:
    body = json.dumps(
        {
            "events": [
                {
                    "event_id": str(uuid4()),
                    "event_name": event_name,
                    "occurred_at": "2026-12-14T13:00:00Z",
                    "session_id": str(uuid4()),
                    "route": "/chats",
                    "payload": payload,
                }
            ]
        }
    ).encode()

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": body}

    batch = await _parse_batch(Request({"type": "http"}, receive), SALES_XRAY_SURFACE)
    _validate_event_schema(batch, SALES_XRAY_SURFACE)
    return batch


def test_unknown_control_codes_are_scrubbed_before_storage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    raw = "Fictional.Person@example.test"
    now = datetime.now(UTC)
    tenant, person, session = uuid4(), uuid4(), uuid4()
    actor = ActorContext(tenant_id=tenant, person_id=person, session_id=session)
    sql = MagicMock()
    sql.execute.return_value.scalar_one.return_value = 0
    auth = MagicMock(spec=AuthenticatedTransaction)
    auth.resolved.actor = actor
    auth.resolved.company = None
    auth.database.run_sync = AsyncMock(side_effect=lambda operation: operation(sql))

    async def require_actor(_request: Request) -> AsyncIterator[AuthenticatedTransaction]:
        yield auth

    grant = TelemetryConsent(
        status=TelemetryConsentStatus.GRANTED,
        captured_at=now - timedelta(minutes=1),
        policy_version="named-control-test",
        tenant_id=tenant,
        person_id=person,
        session_id=session,
    )
    repository = MagicMock()

    def store(_database: object, events: list[AnalyticsEvent]) -> tuple[int, int, list[str]]:
        return len(events), 0, [event.event_id for event in events]

    repository.add_analytics_events.side_effect = store
    monkeypatch.setattr(telemetry_http, "PlanningRepository", lambda: repository)
    monkeypatch.setattr(durable, "root_for", lambda _environment: tmp_path)
    monkeypatch.setattr(heartbeat, "root_for", lambda _environment: tmp_path / "heartbeat")
    application = FastAPI()
    register_problem_handlers(application)
    telemetry_http.install_telemetry_http(
        application,
        settings=Settings(
            environment="test", database_url="sqlite://", public_app_url="https://app.example.test"
        ),
        require_actor=require_actor,
        consent_resolver=lambda _db, _actor: grant,
        retention_days=180,
        retention_policy_id="named-control-test",
        admission=sales_xray.SalesXrayAdmission(),
        surface=SALES_XRAY_SURFACE,
    )

    def event(name: str, payload: dict[str, str | int]) -> dict[str, Any]:
        return {
            "event_name": name,
            "event_id": str(uuid4()),
            "session_id": str(session),
            "occurred_at": now.isoformat(),
            "route": "/chats",
            "payload": payload,
        }

    with TestClient(application, headers={"origin": "https://app.example.test"}) as client:
        taxonomy = client.get("/v1/telemetry/taxonomy").json()["events"]
        named = next(item for item in taxonomy if item["event_name"] == "sx.feature_used")
        assert {"custom", "other"} <= set(named["allowed_values"]["value"])
        assert "other" in named["allowed_values"]["kind"]
        response = client.post(
            "/v1/telemetry/events",
            json={
                "events": [
                    event(
                        "sx.feature_used",
                        {"feature": "chats_filter_owner", "kind": raw, "value": raw},
                    ),
                    event("sx.web_vital", {"metric": "lcp", "value": 170}),
                ]
            },
        )
        assert response.status_code == 202, response.text
        assert response.json()["accepted"] == 2
        bad = client.post(
            "/v1/telemetry/events",
            json={
                "events": [
                    event("sx.web_vital", {"metric": "lcp", "value": "unlisted"}),
                ]
            },
        )
        assert bad.status_code == 422

        auth.resolved.company = object()
        company = client.get("/v1/telemetry/taxonomy")
        assert company.status_code == 200
        assert company.json()["events"] == []

    repository.add_analytics_events.assert_called_once()
    rows = repository.add_analytics_events.call_args.args[1]
    payload = {"feature": "chats_filter_owner", "kind": "other", "value": "other"}
    assert [row.payload for row in rows] == [payload, {"metric": "lcp", "value": 170}]
    assert raw not in response.text
    assert raw not in caplog.text
    journal = next(tmp_path.glob("*.open")).read_text()
    assert json.loads(journal)["events"][0]["payload"] == payload
    assert raw not in journal
    source = {field: getattr(rows[0], field) for field in durable.FIELDS}
    projected = lake.project("analytics_events", source, b"x" * 32, "dev")
    lake.validate([projected], lake.contract("analytics_events"))
    assert (projected["feature_value"], projected["kind"]) == ("other", "other")
    assert raw not in str(projected)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "name,payload",
    [
        ("sx.web_vital", {"metric": "cls", "value": "unlisted"}),
        ("sx.clip_played", {"kind": "unlisted"}),
        ("sx.feature_used", {"feature": "chats_filter_owner", "results": "unlisted"}),
    ],
)
async def test_other_telemetry_fields_still_return_422(name: str, payload: dict[str, Any]) -> None:
    with pytest.raises(TelemetryEventInvalid) as error:
        await _parsed_event(name, payload)
    assert error.value.status == 422
