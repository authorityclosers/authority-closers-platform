"""P0-4 on disposable PostgreSQL: scoped minimal reports, found coverage and data quality."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.call_ai import capture_health
from ac_platform.call_ai.capture_setup_http import install_capture_setup_http
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.store import PHONE_DEVICES_KEY, LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE, world

PATH = "/v1/sales-xray/call-ai/capture-setup"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def install(here: Any) -> None:
    install_capture_setup_http(
        here.setup.app,
        RouteContext(
            here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()}),
            here.setup.require_actor,
            here.setup.sessions,
        ),
    )


def test_state_intake_is_minimal_identity_bound_and_visible_per_phone(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            device, second = str(uuid4()), str(uuid4())
            header = WRITE | {
                "X-Auto-Capture-Identity": f"{here.tenant_id}:{here.seller.person_id}"
            }
            body = {
                "device": device,
                "state": "ready",
                "cause": "recording_found",
                "consecutive_misses": 0,
            }
            for headers in (
                WRITE,
                WRITE | {"X-Auto-Capture-Identity": f"{uuid4()}:{here.seller.person_id}"},
            ):
                assert (
                    await here.client.post(PATH + "/state", json=body, headers=headers)
                ).status_code == 409
            assert (
                await here.client.post(
                    PATH + "/state",
                    json=body,
                    headers={"X-Auto-Capture-Identity": header["X-Auto-Capture-Identity"]},
                )
            ).status_code == 403
            for extra in (
                {"number": "+12025550123"},
                {"file": "call.m4a"},
                {"consecutive_misses": 301},
                {"consecutive_misses": -1},
                {"consecutive_misses": True},
                {"state": "invented"},
                {"cause": "arbitrary"},
                {"cause": "recorder_off"},
                {"device": "+12025550123"},
            ):
                assert (
                    await here.client.post(PATH + "/state", json=body | extra, headers=header)
                ).status_code == 422
            pairs = [
                ("ready", "waiting_first_call"),
                ("needs_folder", "needs_folder"),
                ("not_recording", "recorder_off"),
                ("switch_dialer", "dialer_changed"),
                ("third_party_dialer", "third_party_dialer"),
                ("google_share", "private_dialer"),
                ("no_recorder", "no_recorder"),
                ("permission_lost", "folder_access_lost"),
                ("off", "uploads_off"),
            ]
            for state, cause in pairs:
                sent = await here.client.post(
                    PATH + "/state",
                    json=body | {"state": state, "cause": cause, "consecutive_misses": 3},
                    headers=header,
                )
                assert sent.status_code == 200, sent.text
                assert sent.json() == {"recorded": True}
                assert sent.headers["cache-control"] == "private, no-store"
                async with here.setup.sessions() as db:
                    saved = await db.get(LeadDeskSettings, here.tenant_id)
                    state_view = saved.config[PHONE_DEVICES_KEY][str(here.seller.person_id)][
                        device
                    ][capture_health.KEY]
                    assert state_view["state"] == state
                    assert state_view["cause"] == cause
                    assert state_view["consecutive_misses"] == 3

            await here.client.post(PATH + "/state", json=body | {"device": second}, headers=header)
            assert (await here.client.get(PATH + "/team")).status_code == 403
            here.as_admin()
            team = await here.client.get(PATH + "/team")
            assert team.status_code == 200, team.text
            owner = next(
                r for r in team.json()["people"] if r["person_id"] == str(here.seller.person_id)
            )
            devices = {d["device"]: d for d in owner["devices"]}
            assert devices[device]["capture_health"]["state"] == "off"
            assert devices[second]["capture_health"]["state"] == "ready"
            assert devices[device]["capture_health"]["stale"] is False
            async with here.setup.sessions() as db:
                stored = await db.get(LeadDeskSettings, here.tenant_id)
                health = stored.config[PHONE_DEVICES_KEY][str(here.seller.person_id)][device][
                    capture_health.KEY
                ]
                assert set(health) == {"state", "cause", "consecutive_misses", "reported_at"}
            # A different signed-in member cannot reuse the old phone account's header.
            assert (
                await here.client.post(PATH + "/state", json=body, headers=header)
            ).status_code == 409
            here.client.cookies.clear()
            assert (
                await here.client.post(PATH + "/state", json=body, headers=header)
            ).status_code == 401

    run(exercise())


def test_capture_coverage_uses_found_not_uploaded_and_exact_periods(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = UUID(await here.add("Alex Example", "+12025550123"))
            now = datetime.now(UTC)
            events = []
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == lead).values(created_at=now - timedelta(days=100))
                )
                for age, data in [
                    (1, {"duration_seconds": 20}),
                    (2, {"duration_seconds": 10}),
                    (10, {"duration_seconds": 30}),
                    (40, {"duration_seconds": 40}),
                    (91, {"duration_seconds": 50}),
                    (1, {"duration_seconds": 0}),
                    (1, {"duration_seconds": 15, "simulated": True}),
                    (1, {"duration_seconds": 15}),
                ]:
                    event = LeadEvent(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        lead_id=lead,
                        kind="call",
                        actor_person_id=here.seller.person_id,
                        command_id=uuid4(),
                        data={"via": "phone", "direction": "outgoing", **data},
                        created_at=now - timedelta(days=age),
                    )
                    db.add(event)
                    events.append(event.id)
                # Private calls and another actor's calls stay out of own coverage.
                for actor, kind, data in [
                    (
                        here.seller.person_id,
                        "edited",
                        {"private_call": str(events[-1]), "private": True},
                    ),
                    (here.setup.state.person_id, "call", {"duration_seconds": 60, "via": "phone"}),
                ]:
                    db.add(
                        LeadEvent(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind=kind,
                            actor_person_id=actor,
                            command_id=uuid4(),
                            data=data,
                            created_at=now - timedelta(hours=1),
                        )
                    )
                desk = LeadDesk(
                    db,
                    Viewer(
                        person_id=here.seller.person_id,
                        tenant_id=here.tenant_id,
                        role="member",
                        name="",
                    ),
                    now=now,
                )
                await capture_health.recording_found(desk, events[0], lead)
                await capture_health.recording_found(desk, events[0], lead)
                await capture_health.recording_found(desk, events[2], lead)
                observations = (
                    await db.scalars(
                        select(LeadEvent).where(
                            LeadEvent.data[capture_health.FOUND].as_string().is_not(None)
                        )
                    )
                ).all()
                assert len(observations) == 2
            result = await here.client.get(PATH + "/coverage")
            assert result.status_code == 200, result.text
            assert result.json()["periods"] == [
                {"days": 7, "answered": 2, "found": 1, "rate": 50.0},
                {"days": 30, "answered": 3, "found": 2, "rate": 66.7},
                {"days": 90, "answered": 4, "found": 2, "rate": 50.0},
            ]
            assert result.json()["notes"] == {
                "unmatched_calls": 0,
                "dials_without_outcome": 0,
                "no_sync_24h": True,
                "refused_recordings": 0,
            }
            assert result.json()["truncated"] is False
            assert not any(
                value in result.text for value in (str(lead), "+12025550123", "Alex Example")
            )
            # Managers see the same denominator for that seller, not their own calls.
            here.as_admin()
            team = (await here.client.get(PATH + "/team")).json()
            seller = next(r for r in team["people"] if r["person_id"] == str(here.seller.person_id))
            assert seller["capture_coverage"] == result.json()

    run(exercise())


def test_quality_notes_unknown_outcomes_and_sync_are_separate_from_health(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = UUID(await here.add("Alex Example", "+12025550123"))
            now = datetime.now(UTC)
            async with here.setup.sessions() as db, db.begin():
                # A durable app pin whose call log never matched: no guessed denominator.
                db.add(
                    LeadEvent(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        lead_id=lead,
                        kind="call",
                        actor_person_id=here.seller.person_id,
                        command_id=uuid4(),
                        data={
                            "via": "dial",
                            "estimated": True,
                            "app_call_id": str(uuid4()),
                            "confirmation": "not_confirmed",
                            "duration_seconds": 0,
                        },
                        created_at=now - timedelta(hours=1),
                    )
                )
                row = await db.get(LeadDeskSettings, here.tenant_id)
                if row is None:
                    row = LeadDeskSettings(
                        tenant_id=here.tenant_id,
                        revision=1,
                        config={},
                        updated_by_person_id=None,
                        updated_at=now,
                    )
                    db.add(row)
                row.config = {
                    **row.config,
                    PHONE_DEVICES_KEY: {
                        str(here.seller.person_id): {
                            "old": {
                                "device_id": "old",
                                "reported_at": now.isoformat(),
                                "synced_at": (now - timedelta(hours=25)).isoformat(),
                            }
                        }
                    },
                }
            result = (await here.client.get(PATH + "/coverage")).json()
            assert result["periods"] == [
                {"days": days, "answered": 0, "found": 0, "rate": None} for days in (7, 30, 90)
            ]
            assert result["notes"] == {
                "unmatched_calls": 1,
                "dials_without_outcome": 1,
                "no_sync_24h": True,
                "refused_recordings": 0,
            }
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id)
                row.config = {
                    **row.config,
                    PHONE_DEVICES_KEY: {
                        str(here.seller.person_id): {
                            "new": {"device_id": "new", "synced_at": now.isoformat()}
                        }
                    },
                }
            assert (await here.client.get(PATH + "/coverage")).json()["notes"][
                "no_sync_24h"
            ] is False

    run(exercise())


def test_recording_call_marks_new_reuse_and_replay_before_upload(
    postgres_harness: Any, tmp_path: Path
) -> None:
    import asyncio

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = UUID(await here.add("Alex Example", "+12025550123"))
            now = datetime.now(UTC)
            reused = uuid4()
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == lead).values(created_at=now - timedelta(hours=1))
                )
                db.add(
                    LeadEvent(
                        id=reused,
                        tenant_id=here.tenant_id,
                        lead_id=lead,
                        kind="call",
                        actor_person_id=here.seller.person_id,
                        command_id=uuid4(),
                        data={
                            "via": "phone",
                            "direction": "incoming",
                            "connected": True,
                            "duration_seconds": 45,
                        },
                        created_at=now - timedelta(minutes=5),
                    )
                )
            header = WRITE | {
                "X-Auto-Capture-Identity": f"{here.tenant_id}:{here.seller.person_id}"
            }
            command = {
                "command_id": str(uuid4()),
                "number": "+12025550123",
                "started_at": (now - timedelta(minutes=10)).isoformat(),
                "duration_seconds": 30,
            }
            for body in (
                command,
                command
                | {
                    "command_id": str(uuid4()),
                    "started_at": (now - timedelta(minutes=5)).isoformat(),
                    "duration_seconds": 45,
                },
            ):
                results = await asyncio.gather(
                    *(
                        here.client.post("/v1/lead-desk/recording-call", json=body, headers=header)
                        for _ in range(2)
                    )
                )
                assert all(r.status_code == 200 for r in results), [r.text for r in results]
                assert results[0].json()["event_id"] == results[1].json()["event_id"]
            response = await here.client.get(PATH + "/coverage")
            assert response.json()["periods"][0] == {
                "days": 7,
                "answered": 2,
                "found": 2,
                "rate": 100.0,
            }
            async with here.setup.sessions() as db:
                observations = (
                    await db.scalars(
                        select(LeadEvent).where(
                            LeadEvent.tenant_id == here.tenant_id,
                            LeadEvent.data[capture_health.FOUND].as_string().is_not(None),
                        )
                    )
                ).all()
                assert len(observations) == 2
                assert str(reused) in {o.data[capture_health.FOUND] for o in observations}
                assert all(set(o.data) == {capture_health.FOUND} for o in observations)
                assert not (
                    await db.scalars(
                        select(LeadEvent).where(
                            LeadEvent.tenant_id == here.tenant_id,
                            LeadEvent.data["recording"].as_boolean().is_(True),
                        )
                    )
                ).all()
            hidden = await here.client.post(
                f"/v1/lead-desk/calls/{reused}/private",
                json={"command_id": str(uuid4()), "private": True},
                headers=WRITE,
            )
            assert hidden.status_code == 200, hidden.text
            private = await here.client.post(
                "/v1/lead-desk/recording-call",
                json=command
                | {
                    "command_id": str(uuid4()),
                    "started_at": (now - timedelta(minutes=5)).isoformat(),
                },
                headers=header,
            )
            assert private.status_code == 409
            denied = await here.client.post(
                "/v1/lead-desk/recording-call",
                json=command | {"number": "+12025550124"},
                headers=header,
            )
            assert denied.status_code == 409
            assert (await here.client.get(PATH + "/coverage")).json()["periods"][0] == {
                "days": 7,
                "answered": 1,
                "found": 1,
                "rate": 100.0,
            }

    run(exercise())


def test_recording_after_a_redial_attaches_to_the_connected_call(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Dipak, 10 Dec 2026: a failed dial 63 s before the redial made the recording 409."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = UUID(await here.add("Nitin Example", "+12025550177"))
            now = datetime.now(UTC)
            redial_at = now - timedelta(minutes=20)
            failed, talked, a, b = uuid4(), uuid4(), uuid4(), uuid4()
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == lead).values(created_at=now - timedelta(hours=2))
                )
                for event_id, at, data in (
                    (
                        failed,
                        redial_at - timedelta(seconds=63),
                        {"connected": False, "duration_seconds": 0},
                    ),
                    (talked, redial_at, {"connected": True, "duration_seconds": 690}),
                    (a, now - timedelta(minutes=50), {"connected": True, "duration_seconds": 40}),
                    (
                        b,
                        now - timedelta(minutes=50, seconds=2),
                        {"connected": True, "duration_seconds": 40},
                    ),
                ):
                    db.add(
                        LeadEvent(
                            id=event_id,
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            kind="call",
                            actor_person_id=here.seller.person_id,
                            command_id=uuid4(),
                            data={"via": "phone", "direction": "outgoing", **data},
                            created_at=at,
                        )
                    )
            header = WRITE | {
                "X-Auto-Capture-Identity": f"{here.tenant_id}:{here.seller.person_id}"
            }
            command = {
                "command_id": str(uuid4()),
                "number": "+12025550177",
                "started_at": redial_at.isoformat(),
                "duration_seconds": 690,
            }
            first = await here.client.post(
                "/v1/lead-desk/recording-call", json=command, headers=header
            )
            assert first.status_code == 200, first.text
            assert first.json()["event_id"] == str(talked)
            again = await here.client.post(
                "/v1/lead-desk/recording-call", json=command, headers=header
            )
            assert again.status_code == 200 and again.json()["event_id"] == str(talked)
            tie = await here.client.post(
                "/v1/lead-desk/recording-call",
                json=command
                | {
                    "command_id": str(uuid4()),
                    "started_at": (now - timedelta(minutes=50, seconds=1)).isoformat(),
                    "duration_seconds": 40,
                },
                headers=header,
            )
            assert tie.status_code == 409, tie.text

    run(exercise())


def test_after_call_sheet_saves_over_call_writes_but_not_a_persons_change(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Dipak, 10 Dec 2026: 5 saves refused while his own call was being logged."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            lead = await here.add("Prashant Example", "+12025550188")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(created_at=datetime.now(UTC) - timedelta(hours=1))
                )
            opened = (await here.detail(lead))["lead"]["revision"]
            header = WRITE | {
                "X-Auto-Capture-Identity": f"{here.tenant_id}:{here.seller.person_id}"
            }
            found = await here.client.post(
                "/v1/lead-desk/recording-call",
                json={
                    "command_id": str(uuid4()),
                    "number": "+12025550188",
                    "started_at": (datetime.now(UTC) - timedelta(minutes=3)).isoformat(),
                    "duration_seconds": 40,
                },
                headers=header,
            )
            assert found.status_code == 200, found.text
            assert (await here.detail(lead))["lead"]["revision"] > opened
            saved = await here.client.post(
                f"/v1/lead-desk/leads/{lead}/dispose",
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": opened,
                    "connected": False,
                    "reason": "did_not_pick",
                },
                headers=WRITE,
            )
            assert saved.status_code == 200, saved.text
            stale = (await here.detail(lead))["lead"]["revision"] - 1
            refused = await here.client.post(
                f"/v1/lead-desk/leads/{lead}/dispose",
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": stale,
                    "connected": False,
                    "reason": "did_not_pick",
                },
                headers=WRITE,
            )
            assert refused.status_code == 409, refused.text

    run(exercise())


def test_call_log_heartbeat_is_member_bound_and_minimal(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            url = PATH + "/call-log-health"
            person = str(here.seller.person_id)
            headers = WRITE | {"X-Auto-Capture-Identity": f"{here.tenant_id}:{person}"}
            body = {"state": "on", "waiting": 1, "lastCheckedAt": None, "appVersion": "1.0.1"}
            for invalid in (WRITE, WRITE | {"X-Auto-Capture-Identity": f"{uuid4()}:{person}"}):
                assert (await here.client.post(url, json=body, headers=invalid)).status_code == 409
            for extra in (
                {"number": "private"},
                {"name": "private"},
                {"waiting": True},
                {"lastCheckedAt": -1},
                {"state": "unknown"},
                {"appVersion": "private"},
            ):
                bad = await here.client.post(url, json=body | extra, headers=headers)
                assert bad.status_code == 422 and "private" not in bad.text
            assert (await here.client.get(url)).status_code == 403
            for state in ("on", "paused_permission", "paused_signed_out", "paused_other_company"):
                saved = await here.client.post(url, json=body | {"state": state}, headers=headers)
                assert saved.json() == {"ok": True}
                assert saved.headers["cache-control"] == "private, no-store"
                async with here.setup.sessions() as db:
                    row = await db.get(LeadDeskSettings, here.tenant_id)
                    report = row.config[capture_health.CALL_LOG_KEY][person]
                    assert set(report) == set(body) | {"received"}
                    assert report["state"] == state
                    at = datetime.fromisoformat(report["received"])
                    assert capture_health.phone_state(row.config, UUID(person), at) == state
                    assert capture_health.phone_state(row.config, uuid4(), at) == "never"
                    assert (
                        capture_health.phone_state(row.config, UUID(person), at + timedelta(days=1))
                        == "silent"
                    )
            here.as_admin()
            team = await here.client.get(url)
            assert team.json()["tenantId"] == str(here.tenant_id)
            item = next(row for row in team.json()["people"] if row["personId"] == person)
            assert set(item) == {"personId", "name", "state", "lastCheckedAt"}
            assert item["state"] == "paused_other_company"
            assert (await here.client.post(url, json=body, headers=headers)).status_code == 409
            here.as_seller()
            off = await here.client.post(url, json=body | {"state": "off"}, headers=headers)
            assert off.status_code == 200
            async with here.setup.sessions() as db:
                row = await db.get(LeadDeskSettings, here.tenant_id)
                assert person not in row.config[capture_health.CALL_LOG_KEY]
            here.client.cookies.clear()
            assert (await here.client.post(url, json=body, headers=headers)).status_code == 401

    run(exercise())
