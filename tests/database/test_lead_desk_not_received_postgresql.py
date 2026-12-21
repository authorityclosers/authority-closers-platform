"""Not received and Not connected need no follow-up date (SX-KAVITA-1222, Dipak, 22 Dec 2026).

About nine calls in ten end unanswered. The seller says so in one tap and the desk picks the
next try itself; a time the seller does give is kept. The other answers still ask when to
follow up, as before. The stage the lead lands on is found by its kind, never by its
words: here a fictional business renamed its not-connected stage "Not Received" and even
marked it as needing a follow-up.
"""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.http import install_lead_desk_http
from ac_platform.lead_desk.journey.http import install_journey_http
from ac_platform.lead_desk.models import LeadJourneyVersion
from ac_platform.tenancy.models import Membership, Organisation
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup

WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
BASE = "/v1/lead-desk"

# A fictional business's own stages, renamed: its not-connected stage is "Not Received".
STAGES: list[dict[str, Any]] = [
    {"key": "new", "label": "Fresh Enquiry", "kind": "new", "milestone": "lead"},
    {
        "key": "open_leads",
        "label": "Open Leads",
        "kind": "follow_up",
        "milestone": "contacted",
        "needs": ["next_action"],
    },
    {
        "key": "not_received",
        "label": "Not Received",
        "kind": "not_connected",
        "milestone": "unreachable",
        "needs": ["next_action"],
    },
    {
        "key": "keen",
        "label": "Keen",
        "kind": "interested",
        "milestone": "qualified",
        "needs": ["next_action"],
    },
    {"key": "demo_given", "label": "Demo Given", "kind": "interested", "milestone": "proposal"},
    {"key": "won", "label": "Won", "kind": "won", "milestone": "won"},
    {"key": "lost", "label": "Closed", "kind": "lost", "milestone": "lost"},
]


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def _organisation(setup: Any) -> None:
    async with setup.sessions() as db, db.begin():
        db.add(
            Organisation(
                tenant_id=setup.state.tenant_id,
                created_by_person_id=setup.state.person_id,
                creation_command_id=uuid4(),
                domain_verification_token=uuid4().hex + uuid4().hex,
            )
        )
        db.add(
            LeadJourneyVersion(
                tenant_id=setup.state.tenant_id,
                version=1,
                industry=None,
                stages=STAGES,
                note="Fictional renamed stages",
                created_by_person_id=None,
                created_at=datetime.now(UTC),
            )
        )
        await db.execute(
            update(Membership)
            .where(Membership.person_id == setup.state.person_id)
            .values(role="admin")
        )
    settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    context = RouteContext(settings, setup.require_actor, setup.sessions)
    install_lead_desk_http(setup.app, context)
    install_journey_http(setup.app, context)


def test_unanswered_calls_save_without_a_follow_up_and_others_still_ask(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            seller = await seed(setup.engine, tenant_id=setup.state.tenant_id, role="member")
            seller_token = await _session(setup, seller)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:

                def as_(token: str) -> None:
                    client.cookies.set(setup.settings.session_cookie_name, token)

                as_(setup.token)
                for person, available in ((seller.person_id, True), (setup.state.person_id, False)):
                    saved = await client.put(
                        f"{BASE}/team/{person}",
                        json={"expected_revision": 0, "available": available, "max_open": 50},
                        headers=WRITE,
                    )
                    assert saved.status_code == 200, saved.text

                async def lead(name: str) -> dict[str, Any]:
                    as_(setup.token)
                    added = await client.post(
                        f"{BASE}/leads",
                        json={"command_id": str(uuid4()), "name": name, "phone": phone(name)},
                        headers=WRITE,
                    )
                    assert added.status_code == 201, added.text
                    as_(seller_token)
                    row: dict[str, Any] = added.json()["lead"]
                    return row

                def phone(name: str) -> str:
                    return f"98765 {sum(map(ord, name)) % 100000:05d}"

                async def dispose(row: dict[str, Any], **answer: Any) -> httpx.Response:
                    return await client.post(
                        f"{BASE}/leads/{row['lead_id']}/dispose",
                        json={
                            "command_id": str(uuid4()),
                            "expected_revision": row["revision"],
                            **answer,
                        },
                        headers=WRITE,
                    )

                # Not received (no answer) and Not connected: saved with no time at all.
                # The lead lands on the business's own not-connected stage, by its kind,
                # though it is called "Not Received" and marked as needing a follow-up.
                for name, reason in (
                    ("Fictional Unanswered", "did_not_pick"),
                    ("Fictional Unreachable", "not_connected"),
                ):
                    row = await lead(name)
                    saved = await dispose(row, connected=False, reason=reason)
                    assert saved.status_code == 200, (reason, saved.text)
                    after = saved.json()["lead"]
                    assert (after["stage"], after["stage_label"]) == (
                        "not_connected",
                        "Not Received",
                    ), reason
                    assert after["last_result"] == reason
                    # The desk picked the next try itself: in an hour on a first try.
                    retry = datetime.fromisoformat(after["next_action_at"]) - datetime.now(UTC)
                    assert timedelta(minutes=55) < retry < timedelta(minutes=65), reason

                # A time the seller does give is kept, as before.
                row = await lead("Fictional Habit")
                chosen = (datetime.now(UTC) + timedelta(days=2)).replace(microsecond=0)
                kept = await dispose(
                    row, connected=False, reason="did_not_pick", follow_up_at=chosen.isoformat()
                )
                assert kept.status_code == 200, kept.text
                assert datetime.fromisoformat(kept.json()["lead"]["next_action_at"]) == chosen

                # The other answers are unchanged: a talk that stays open still asks when,
                # by the desk's stage or by one of the business's own.
                row = await lead("Fictional Talker")
                for answer in (
                    {"stage": "interested"},
                    {"stage": "follow_up"},
                    {"step": "keen"},
                    {"step": "open_leads"},
                ):
                    refused = await dispose(row, connected=True, **answer)
                    assert refused.status_code == 422, (answer, refused.text)
                later = (datetime.now(UTC) + timedelta(days=1)).isoformat()
                talked = await dispose(row, connected=True, step="keen", follow_up_at=later)
                assert talked.status_code == 200, talked.text
                assert talked.json()["lead"]["stage_label"] == "Keen"
                # A missed call still says why: no reason, no save.
                row = talked.json()["lead"]
                assert (await dispose(row, connected=False)).status_code == 422
        finally:
            await setup.engine.dispose()

    run(exercise())
