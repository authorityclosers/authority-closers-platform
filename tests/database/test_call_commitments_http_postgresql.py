"""After-call commitments and the prospect profile through the HTTP API on PostgreSQL.

The routes the after-call sheet (sx-uiux) calls: read the cards, answer one (Sales XRay
origin only, idempotent), the workspace minutes, the profile and a profile undo.
Disposable loopback PostgreSQL, fictional rows only, a local fake model.
"""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy.orm import sessionmaker

from ac_platform.call_data import engine as call_engine
from ac_platform.call_data.http import install_call_data_http
from ac_platform.call_data.runner import process_call
from ac_platform.http.routes import RouteContext
from tests.database.test_call_commitments_postgresql import CALL, FOLLOW_AT
from tests.database.test_call_data_http_postgresql import _call_on_lead
from tests.database.test_call_data_postgresql import FakeModel
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _organisation

WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
BASE = "/v1/sales-xray/call-data"


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def _read(postgres_harness: Any, recording_id: UUID, submission_id: UUID) -> dict[str, Any]:
    sync = sessionmaker(postgres_harness, expire_on_commit=False)
    with sync() as session:
        calls = call_engine.candidates(
            session.connection(),
            not_before=datetime.now(UTC) - timedelta(hours=1),
            hours=48,
            limit=5,
            recording_id=recording_id,
        )
        settings_now, _ = call_engine.read_settings(session.connection())
    calls[0].submission_id = submission_id
    return process_call(
        sync,
        calls[0],
        settings=settings_now,
        apply=True,
        trigger="operator",
        created_by="test:call-commitments",
        model_client=FakeModel(CALL),
        test_sources=set(),
    )


def test_the_after_call_sheet_api(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_call_data_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                added = await client.post(
                    "/v1/lead-desk/leads",
                    json={"command_id": str(uuid4()), "name": "Amit Sharma", "phone": "9876500012"},
                    headers=WRITE,
                )
                assert added.status_code == 201, added.text
                lead_id = UUID(added.json()["lead"]["lead_id"])
                recording_id, submission_id = await _call_on_lead(setup, lead_id)
                assert _read(postgres_harness, recording_id, submission_id)["outcome"] == (
                    "succeeded"
                )

                assert (await client.get(f"{BASE}/commitments")).status_code == 422
                both = await client.get(
                    f"{BASE}/commitments",
                    params={"lead_id": str(lead_id), "call_id": str(submission_id)},
                )
                assert both.status_code == 422
                view = await client.get(f"{BASE}/commitments", params={"lead_id": str(lead_id)})
                assert view.status_code == 200, view.text
                assert view.headers["cache-control"] == "private, no-store"
                body = view.json()
                assert (body["schema"], body["reading"], body["auto_minutes"]) == (
                    "call-commitments/1",
                    False,
                    15,
                )
                items = {item["type"]: item for item in body["items"]}
                follow = items["commitment.follow_up"]
                assert follow["state"] == "pending"
                assert datetime.fromisoformat(follow["due_at"]) == FOLLOW_AT
                by_call = await client.get(
                    f"{BASE}/commitments", params={"call_id": str(submission_id)}
                )
                assert {i["id"] for i in by_call.json()["items"]} == set(
                    i["id"] for i in body["items"]
                )

                left = {"lead_id": str(lead_id), "open": "true"}
                still = await client.get(f"{BASE}/commitments", params=left)
                assert still.status_code == 200, still.text
                assert {i["id"] for i in still.json()["items"]} == {i["id"] for i in body["items"]}
                wrong = await client.get(
                    f"{BASE}/commitments", params={"call_id": str(submission_id), "open": "true"}
                )
                assert wrong.status_code == 422
                # Only the cards know "open"; the facts say so instead of leaving it out.
                facts = await client.get(f"{BASE}/prospect-facts", params=left)
                assert facts.status_code == 422

                decide = f"{BASE}/commitments/{follow['id']}/decision"
                command = {"command_id": str(uuid4()), "decision": "confirm"}
                refused = await client.post(decide, json=command)
                assert refused.status_code == 403
                bad = await client.post(
                    decide, json={**command, "decision": "maybe"}, headers=WRITE
                )
                assert bad.status_code == 422
                kept = await client.post(decide, json=command, headers=WRITE)
                assert kept.status_code == 200, kept.text
                now_items = {i["type"]: i for i in kept.json()["items"]}
                assert now_items["commitment.follow_up"]["state"] == "confirmed"
                assert now_items["commitment.follow_up"]["task"]["kind"] == "call_back"
                again = await client.post(decide, json=command, headers=WRITE)
                assert again.status_code == 200
                other = await client.post(
                    decide, json={"command_id": str(uuid4()), "decision": "dismiss"}, headers=WRITE
                )
                assert other.status_code == 409
                assert other.json()["detail"] == "This was answered already."
                not_auto = await client.post(
                    f"{BASE}/commitments/{follow['id']}/undo",
                    json={"command_id": str(uuid4())},
                    headers=WRITE,
                )
                assert not_auto.status_code == 409
                # Answered: the lead asks about it no more.
                still = await client.get(f"{BASE}/commitments", params=left)
                assert follow["id"] not in {i["id"] for i in still.json()["items"]}
                missing = await client.post(
                    f"{BASE}/commitments/{uuid4()}/decision", json=command, headers=WRITE
                )
                assert missing.status_code in (404, 409)

                desk = (await client.get(f"/v1/lead-desk/leads/{lead_id}")).json()
                assert datetime.fromisoformat(desk["lead"]["next_action_at"]) == FOLLOW_AT

                pending = await client.get(f"{BASE}/commitments/pending")
                assert pending.status_code == 200, pending.text
                assert all(item["state"] == "pending" for item in pending.json()["items"])

                minutes = await client.get(f"{BASE}/commitments/settings")
                assert minutes.json() == {"auto_minutes": 15}
                saved = await client.put(
                    f"{BASE}/commitments/settings", json={"auto_minutes": 30}, headers=WRITE
                )
                assert saved.status_code == 200 and saved.json() == {"auto_minutes": 30}
                wrong = await client.put(
                    f"{BASE}/commitments/settings", json={"auto_minutes": 3}, headers=WRITE
                )
                assert wrong.status_code == 422
                assert (await client.get(f"{BASE}/commitments/settings")).json() == {
                    "auto_minutes": 30
                }

                profile = await client.get(f"{BASE}/leads/{lead_id}/profile")
                assert profile.status_code == 200, profile.text
                fields = {f["key"]: f for f in profile.json()["fields"]}
                assert profile.json()["schema"] == "lead-profile/1"
                assert (fields["interest"]["source"], fields["timeline"]["source"]) == (
                    "call",
                    "call",
                )
                undone = await client.post(
                    f"{BASE}/objects/{fields['timeline']['object_id']}/undo-fill",
                    json={"command_id": str(uuid4())},
                    headers=WRITE,
                )
                assert undone.status_code == 200, undone.text
                again_profile = await client.get(f"{BASE}/leads/{lead_id}/profile")
                timeline = next(f for f in again_profile.json()["fields"] if f["key"] == "timeline")
                assert timeline["value"] is None
                assert (await client.get(f"{BASE}/leads/{uuid4()}/profile")).status_code == 404
        finally:
            await setup.engine.dispose()

    run(exercise())
