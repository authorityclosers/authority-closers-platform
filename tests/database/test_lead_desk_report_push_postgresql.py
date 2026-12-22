"""The "Report ready" push on PostgreSQL (11 Dec 2026): when a call on a lead gets its first full
report, its seller's phone hears it once, ids only, and the words read on the seller's own
session say "Report ready: Mandeep Sharma, 1 min call" and open the lead. Never a held call,
a voicemail, a call on no lead, an old report or a re-run; a workspace's first look floods
nobody; a seller with every alert off hears nothing. Made-up people only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select

from ac_platform.conversation_intelligence.acquisition_library import report_state
from ac_platform.lead_desk import report_push
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import LeadDeskSettings, LeadEvent
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world
from tests.unit.http.test_organisation_activity import seed_call


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def pushed(here: World, now: datetime) -> list[report_push.ReportAlert]:
    async with here.setup.sessions() as db, db.begin():
        alerts = await report_push.collect(db, now, every=timedelta(0))
    return [alert for alert in alerts if alert.tenant_id == here.tenant_id]


async def report(here: World, at: datetime, **options: Any) -> UUID:
    """A call the seller made, with its full report written at ``at``."""
    seller = here.seller.person_id

    async with here.setup.sessions() as db, db.begin():
        return await db.run_sync(
            lambda sync: seed_call(sync, here.tenant_id, seller, created_at=at, **options)
        )


async def on_lead(here: World, lead: str, submission: UUID, at: datetime, **data: Any) -> None:
    async with here.setup.sessions() as db, db.begin():
        db.add(
            LeadEvent(
                id=uuid4(),
                tenant_id=here.tenant_id,
                lead_id=UUID(lead),
                kind="call",
                actor_person_id=here.seller.person_id,
                command_id=None,
                data={"via": "phone", "submission_id": str(submission), **data},
                created_at=at,
            )
        )


def test_report_ready_reaches_the_seller_once(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_seller()
            token = "fictional-phone-" + uuid4().hex
            registered = await here.client.post(
                f"{BASE}/devices", json={"token": token}, headers=WRITE
            )
            assert registered.status_code == 200, registered.text
            mandeep = await here.add("mandeep sharma", "98760 84001")
            swaroop = await here.add("Fictional Swaroop", "98760 84002")
            chand = await here.add("Fictional Chand", "98760 84003")
            async with here.setup.sessions() as db, db.begin():
                if await db.get(LeadDeskSettings, here.tenant_id) is None:
                    db.add(
                        LeadDeskSettings(
                            tenant_id=here.tenant_id,
                            config={},
                            revision=1,
                            updated_at=datetime.now(UTC),
                        )
                    )
            now = datetime.now(UTC)

            # Before the workspace's first look: 20 minutes old is not news then.
            before = await report(here, now - timedelta(minutes=20), report=True, seconds=61)
            await on_lead(here, mandeep, before, now - timedelta(minutes=21))
            # The real one: a 61-second call on Mandeep's lead, report just written.
            ready = await report(here, now - timedelta(minutes=1), report=True, seconds=61)
            await on_lead(here, mandeep, ready, now - timedelta(minutes=3), duration_seconds=61)
            # Held (a short call), even with a report row; a voicemail; on no lead; too old.
            held = await report(
                here, now - timedelta(minutes=1), report=True, seconds=40, plan_state="held"
            )
            await on_lead(here, swaroop, held, now - timedelta(minutes=2))
            voicemail = await report(here, now - timedelta(minutes=1), report=True, seconds=3)
            await on_lead(
                here,
                chand,
                voicemail,
                now - timedelta(minutes=2),
                connected=False,
                reason="voicemail",
            )
            await report(here, now - timedelta(minutes=1), report=True, seconds=90)
            old = await report(here, now - timedelta(hours=3), report=True, seconds=90)
            await on_lead(here, mandeep, old, now - timedelta(hours=3))
            # Still processing: no report yet.
            processing = await report(here, now - timedelta(minutes=1), plan_state="quoted")
            await on_lead(here, chand, processing, now - timedelta(minutes=1))

            alerts = await pushed(here, now)
            assert [(a.person_id, a.lead_id, a.submission_id, a.tokens) for a in alerts] == [
                (here.seller.person_id, UUID(mandeep), ready, [token])
            ]
            assert alerts[0].data() == {
                "type": "lead_desk",
                "kind": "report",
                "lead": mandeep,
                "tenant": str(here.tenant_id),
                "alerts": "1",
                "count": "0",
            }
            # Once: a retried or later pass sends nothing again.
            assert await pushed(here, now + timedelta(seconds=40)) == []

            # The words, on the seller's own session: plain, and they open the lead.
            said = await here.client.get(f"{BASE}/leads/{mandeep}/alert")
            assert said.status_code == 200, said.text
            assert said.json()["title"] == "Report ready: Mandeep Sharma, 1 min call"
            assert said.json()["body"] == "Tap to open the report."
            assert said.json()["url"] == f"/leads#lead={mandeep}&report={ready}"
            # Not someone else's words: the admin never hears this seller's report.
            here.as_admin()
            other = await here.client.get(f"{BASE}/leads/{mandeep}/alert")
            assert other.status_code != 200 or not other.json()["title"].startswith("Report ready")

            # A re-run of the same call is not news; the ledger keeps ids only.
            async with here.setup.sessions() as db:
                row = await db.get(LeadDeskSettings, here.tenant_id)
                assert row is not None
                ledger = report_push.read(row.config)
                assert ledger.since is not None
                outcomes = {entry["submission"]: entry["outcome"] for entry in ledger.entries}
                assert outcomes[str(ready)] == "sent"
                assert outcomes[str(held)] == "held"
                assert outcomes[str(voicemail)] == "not_connected"
                assert str(before) not in outcomes and str(old) not in outcomes
                assert "mandeep" not in repr(row.config.get(report_push.KEY)).lower()

            # A seller who switched every alert off hears nothing.
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                assert row is not None
                row.config = {
                    **row.config,
                    "notify": {
                        str(here.seller.person_id): {
                            "new_enquiry": False,
                            "follow_up_due": False,
                            "missed_follow_up": False,
                            "team_alerts": False,
                        }
                    },
                }
            muted = await report(here, now + timedelta(minutes=1), report=True, seconds=200)
            await on_lead(here, swaroop, muted, now)
            assert await pushed(here, now + timedelta(minutes=2)) == []
            async with here.setup.sessions() as db:
                row = await db.get(LeadDeskSettings, here.tenant_id)
                assert row is not None
                entries = report_push.read(row.config).entries
                assert [e["outcome"] for e in entries if e["submission"] == str(muted)] == ["quiet"]

    run(exercise())


def test_report_state_on_call_rows(postgres_harness: Any, tmp_path: Path) -> None:
    """Calls rows carry their report (after-call spec, 11 Dec 2026): ready opens it,
    reading says how long, short and no recording say why there is none."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            # Calls lists today's, and one was six minutes ago (main at 00:02 IST, 23 Dec 2026).
            if (now - timedelta(minutes=7)).astimezone(IST).date() != now.astimezone(IST).date():
                pytest.skip("the call would be yesterday's, just after midnight")
            lead = await here.add("Fictional Rows", "98760 84101")
            ready = await report(here, now - timedelta(minutes=5), report=True, seconds=61)
            # An analysis not started yet (an active plan needs a real acceptance; the
            # reading rule is in test_report_state_rules).
            waiting = await report(
                here, now - timedelta(seconds=30), seconds=120, plan_state="quoted"
            )
            await on_lead(here, lead, ready, now - timedelta(minutes=6), connected=True)
            await on_lead(here, lead, waiting, now - timedelta(minutes=1), connected=True)
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    LeadEvent(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        lead_id=UUID(lead),
                        kind="call",
                        actor_person_id=here.seller.person_id,
                        command_id=None,
                        data={"via": "phone", "connected": True, "duration_seconds": 40},
                        created_at=now - timedelta(seconds=20),
                    )
                )
            here.as_seller()
            page = await here.client.get(f"{BASE}/activity", params={"kind": "call"})
            assert page.status_code == 200, page.text
            reports = [item.get("report") for item in page.json()["items"]]
            states = [item and item["state"] for item in reports]
            assert states == ["no_recording", "none", "ready"], reports
            assert reports[2]["id"] == str(ready) and reports[2]["eta_s"] is None
            assert reports[1] == {"id": str(waiting), "state": "none", "eta_s": None}
            assert reports[0]["id"] is None

            # The lead page's call history: the same field, only when asked for.
            plain = await here.client.get(f"{BASE}/leads/{lead}")
            assert plain.status_code == 200, plain.text
            assert all("report" not in event for event in plain.json()["events"])
            asked = await here.client.get(f"{BASE}/leads/{lead}", params={"include_report": "1"})
            assert asked.status_code == 200, asked.text
            events = asked.json()["events"]
            calls = [event for event in events if event["kind"] == "call"]
            assert [event["report"]["state"] for event in calls] == [
                "no_recording",
                "none",
                "ready",
            ], calls
            assert calls[2]["report"] == {"id": str(ready), "state": "ready", "eta_s": None}
            assert all("report" not in event for event in events if event["kind"] != "call")
            junk = await here.client.get(f"{BASE}/leads/{lead}", params={"other": "1"})
            assert junk.status_code == 422

    run(exercise())


def test_no_conversation_guard_reads_only_that_hold(postgres_harness: Any, tmp_path: Path) -> None:
    """The full-report guard (11 Dec 2026) refuses only a call held as no conversation;
    a short call with dialogue and a data-only or AI-off hold stay allowed."""
    from sqlalchemy import update

    from ac_platform.conversation_intelligence.acquisition_retry import heard_no_conversation
    from ac_platform.conversation_intelligence.guest_models import ConversationGuestSubmission
    from ac_platform.conversation_intelligence.models import ConversationProcessingPlan

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            now = datetime.now(UTC)
            for code, refused in (
                ("ai_no_conversation", True),
                ("ai_short_call", False),
                ("ai_data_only", False),
                ("ai_off", False),
                (None, False),
            ):
                call = await report(here, now, seconds=40, plan_state="held")
                async with here.setup.sessions() as db, db.begin():
                    link = await db.scalar(
                        select(ConversationGuestSubmission).where(
                            ConversationGuestSubmission.submission_id == call
                        )
                    )
                    assert link is not None
                    await db.execute(
                        update(ConversationProcessingPlan)
                        .where(ConversationProcessingPlan.recording_id == link.recording_id)
                        .values(progress={} if code is None else {"failure_code": code})
                    )
                    scope = SimpleNamespace(
                        tenant_id=link.tenant_id,
                        recording_id=link.recording_id,
                        processing_lease_id=link.processing_lease_id,
                    )
                    for _ in range(2):  # a repeat reads the same
                        assert await heard_no_conversation(db, scope) is refused, code

    run(exercise())


def test_report_state_rules() -> None:
    now = datetime.now(UTC)
    sub = uuid4()

    def state(**options: Any) -> dict[str, Any]:
        return report_state(
            options.pop("submission", sub), seconds=60, since=now, now=now, **options
        )

    assert state(has_report=True, plan_state="completed")["state"] == "ready"
    assert state(has_report=False, plan_state="active") == {
        "id": str(sub),
        "state": "reading",
        "eta_s": 108,
    }
    assert state(has_report=False, plan_state="short_call")["state"] == "short"
    for other in (None, "quoted", "data_only", "ai_off", "held", "cancelled", "completed"):
        assert state(has_report=False, plan_state=other)["state"] == "none"
    assert state(submission=None, has_report=False, plan_state=None) == {
        "id": None,
        "state": "no_recording",
        "eta_s": None,
    }


def test_report_link_opens_the_report_and_commitments_open_after_call() -> None:
    from ac_platform.lead_desk import commitment_push

    lead, call = uuid4(), uuid4()
    assert report_push.url(lead, str(call)) == f"/leads#lead={lead}&report={call}"
    assert report_push.url(lead, None) == f"/leads#lead={lead}"
    assert commitment_push._url(lead, str(call)) == f"/leads#lead={lead}&after_call={call}"


def test_event_report_is_left_out_until_set() -> None:
    from datetime import UTC, datetime

    from ac_platform.lead_desk.contracts import CallReportState, LeadEventView

    event = LeadEventView(kind="call", at=datetime.now(UTC), actor_name=None)
    assert "report" not in event.model_dump(mode="json", by_alias=True)
    call = uuid4()
    with_report = event.model_copy(
        update={"report": CallReportState(id=call, state="ready", eta_s=None)}
    )
    assert with_report.model_dump(mode="json", by_alias=True)["report"] == {
        "id": str(call),
        "state": "ready",
        "eta_s": None,
    }


def test_words_and_lengths() -> None:
    assert report_push.length_words(None) == "call"
    assert report_push.length_words(12) == "12 sec call"
    assert report_push.length_words(59) == "1 min call"
    assert report_push.length_words(61) == "1 min call"
    assert report_push.length_words(125) == "2 min call"
    assert report_push.report_words("asha patil", 61) == (
        "Report ready: Asha Patil, 1 min call",
        "Tap to open the report.",
    )
    assert report_push.report_words("", None)[0] == "Report ready: call"
