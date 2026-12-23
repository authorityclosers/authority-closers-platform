"""The report pushes on PostgreSQL (11 and 23 Dec 2026): when a call on a lead gets its first full
report, its seller's phone hears it once, ids only, and the words read on the seller's own
session say "Report ready: Mandeep Sharma, 1 min call" and open the lead. Never a held call,
a voicemail, a call on no lead, an old report or a re-run; a workspace's first look floods
nobody; a seller with every alert off hears nothing. A call whose analysis stopped on an
error is told once too, "Report didn't finish: Mandeep Sharma". Made-up people only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.audit.service import AuditRepository
from ac_platform.conversation_intelligence.acquisition_library import report_state
from ac_platform.conversation_intelligence.guest_models import ConversationGuestSubmission
from ac_platform.conversation_intelligence.models import (
    ConversationCommand,
    ConversationProcessingPlan,
    ConversationReportDraft,
    ConversationRun,
)
from ac_platform.lead_desk import bell, report_push
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.outbox.models import Job
from ac_platform.product_updates.reading import listed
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


async def stopped(
    here: World, at: datetime, code: str, *, accepted: bool = True, **options: Any
) -> UUID:
    """A call the seller made whose analysis stopped at ``at`` with this code."""
    submission = await report(here, at, plan_state="held", **options)
    async with here.setup.sessions() as db, db.begin():
        link = await db.scalar(
            select(ConversationGuestSubmission).where(
                ConversationGuestSubmission.submission_id == submission
            )
        )
        assert link is not None
        values: dict[str, Any] = {"progress": {"failure_code": code}}
        if accepted:
            event = await AuditRepository(db).append(
                tenant_id=link.tenant_id,
                actor_person_id=None,
                actor_type="operator",
                action="fictional.plan_accepted",
                resource_type="conversation_processing_plan",
                now=at,
            )
            command = ConversationCommand(
                id=uuid4(),
                tenant_id=link.tenant_id,
                person_id=link.person_id,
                key=str(uuid4()),
                action="fictional_accept",
                intent_sha256="7" * 64,
                audit_event_id=event.id,
                created_at=at,
            )
            db.add(command)
            await db.flush()
            values["acceptance_command_id"] = command.id
        await db.execute(
            update(ConversationProcessingPlan)
            .where(ConversationProcessingPlan.recording_id == link.recording_id)
            .values(**values)
        )
    return submission


async def tried_again(here: World, submission: UUID, at: datetime, *, report: bool) -> None:
    """A newer try of the call: still waiting, or finished with its report."""
    async with here.setup.sessions() as db, db.begin():
        link = await db.scalar(
            select(ConversationGuestSubmission).where(
                ConversationGuestSubmission.submission_id == submission
            )
        )
        assert link is not None
        binding = {
            "tenant_id": link.tenant_id,
            "person_id": link.person_id,
            "recording_id": link.recording_id,
        }
        db.add(
            ConversationProcessingPlan(
                id=uuid4(),
                **binding,
                processing_lease_id=link.processing_lease_id,
                generation=1,
                plan_sha256="a" * 64,
                manifest={},
                state="completed" if report else "quoted",
                progress={},
                next_check_at=at,
                created_at=at,
                expires_at=at + timedelta(hours=1),
            )
        )
        if not report:
            return
        job, run_id = uuid4(), uuid4()
        db.add(
            Job(
                id=job,
                tenant_id=link.tenant_id,
                kind="fictional",
                dedupe_key=str(job),
                payload={},
            )
        )
        await db.flush()
        db.add(
            ConversationRun(
                id=run_id,
                **binding,
                request_key=str(run_id),
                intent_sha256="2" * 64,
                recipe_revision="fictional",
                generation=1,
                state="completed",
                job_id=job,
                created_at=at,
            )
        )
        await db.flush()
        db.add(
            ConversationReportDraft(
                id=uuid4(),
                **binding,
                run_id=run_id,
                source_revision=1,
                source_sha256=link.source_sha256,
                report_sha256="3" * 64,
                transcript_sha256="4" * 64,
                profile_sha256="5" * 64,
                evidence_receipt_sha256="6" * 64,
                payload={},
                transcript={},
                evidence_receipt={},
                created_at=at,
            )
        )


def test_a_report_that_did_not_finish_is_told_once(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def unreadable(*_: Any, **__: Any) -> bool:
        raise ValueError("fictional")

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_seller()
            token = "fictional-phone-" + uuid4().hex
            registered = await here.client.post(
                f"{BASE}/devices", json={"token": token}, headers=WRITE
            )
            assert registered.status_code == 200, registered.text
            seller = Viewer(
                person_id=here.seller.person_id, tenant_id=here.tenant_id, role="member", name=""
            )
            mandeep = await here.add("mandeep sharma", "98760 84201")
            other = await here.add("Fictional Swaroop", "98760 84202")
            now = datetime.now(UTC)
            async with here.setup.sessions() as db, db.begin():
                if await db.get(LeadDeskSettings, here.tenant_id) is None:
                    db.add(
                        LeadDeskSettings(
                            tenant_id=here.tenant_id, config={}, revision=1, updated_at=now
                        )
                    )

            async def call(at: datetime, code: str, lead: str = other, **options: Any) -> UUID:
                submission = await stopped(here, at, code, **options)
                await on_lead(here, lead, submission, at - timedelta(minutes=1))
                return submission

            five = now - timedelta(minutes=5)
            failed = await call(five, "stage_failed", mandeep, seconds=61)
            # Stopped a minute ago: a new try may start by itself, so not yet.
            fresh = await call(now - timedelta(minutes=1), "processing_coordinator_timeout")
            # Held on purpose or waiting for its person, never started, or tried again.
            quiet = [
                await call(five, code)
                for code in (
                    "ai_off",
                    "ai_data_only",
                    "ai_short_call",
                    "ai_no_conversation",
                    "account_profile_required",
                    "needs_new_acceptance",
                )
            ]
            quiet.append(await call(five, "processing_budget_expired", accepted=False))
            quiet.append(await call(five, "stage_failed"))
            await tried_again(here, quiet[-1], now - timedelta(minutes=4), report=False)
            quiet.append(await call(now - timedelta(hours=3), "stage_failed"))
            nowhere = await stopped(here, five, "stage_failed")  # on no lead

            alerts = await pushed(here, now)
            assert [(a.person_id, a.lead_id, a.submission_id, a.tokens) for a in alerts] == [
                (here.seller.person_id, UUID(mandeep), failed, [token])
            ]
            # The phone's own kind for a report: every installed app knows it.
            assert (alerts[0].data()["kind"], alerts[0].data()["lead"]) == ("report", mandeep)
            assert await pushed(here, now + timedelta(seconds=40)) == []  # once

            said = await here.client.get(f"{BASE}/leads/{mandeep}/alert")
            assert said.status_code == 200, said.text
            assert said.json()["title"] == "Report didn't finish: Mandeep Sharma"
            assert said.json()["body"] == "Tap to try again."
            assert said.json()["url"] == f"/leads#lead={mandeep}&report={failed}"

            # Three minutes after it stopped, with no newer try, the other one is told. A call
            # whose tries cannot be read is told too: the pass carries everyone's alerts.
            monkeypatch.setattr(report_push, "retry_open", unreadable)
            told = now + timedelta(minutes=2, seconds=30)
            later = await pushed(here, told)
            assert [a.submission_id for a in later] == [fresh]
            async with here.setup.sessions() as db:
                words = await report_push.latest_words(LeadDesk(db, seller), UUID(other), now=told)
                assert words is not None
                assert (words[1].title, words[1].body) == (
                    "Report didn't finish: Fictional Swaroop",
                    "Tap to open the call.",
                )
            async with here.setup.sessions() as db:
                row = await db.get(LeadDeskSettings, here.tenant_id)
                assert row is not None
                entries = report_push.read(row.config, key=report_push.FAILED_KEY).entries
                assert {e["submission"]: e["outcome"] for e in entries} == {
                    str(failed): "sent",
                    str(fresh): "sent",
                    str(nowhere): "no_lead",
                }

            # The next try works: "Report ready" is still told, and speaks for the lead.
            done = now + timedelta(minutes=3)
            await tried_again(here, failed, done, report=True)
            ready = await pushed(here, done + timedelta(seconds=30))
            assert [a.submission_id for a in ready] == [failed]
            async with here.setup.sessions() as db:
                words = await report_push.latest_words(
                    LeadDesk(db, seller), UUID(mandeep), now=done + timedelta(minutes=1)
                )
                assert words is not None
                assert words[1].title == "Report ready: Mandeep Sharma, 1 min call"

            # Outside working hours a seller who keeps them quiet hears nothing.
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                assert row is not None
                tomorrow = (now.astimezone(IST).weekday() + 2) % 7
                row.config = {
                    **row.config,
                    "notify": {str(here.seller.person_id): {"quiet": True}},
                    "work_hours": {"days": [tomorrow], "start": "10:00", "end": "19:00"},
                }
            night = await call(now + timedelta(minutes=10), "stage_failed")
            assert await pushed(here, now + timedelta(minutes=14)) == []
            async with here.setup.sessions() as db:
                row = await db.get(LeadDeskSettings, here.tenant_id)
                assert row is not None
                entries = report_push.read(row.config, key=report_push.FAILED_KEY).entries
                assert [e["outcome"] for e in entries if e["submission"] == str(night)] == ["quiet"]

    run(exercise())


def test_more_stopped_calls_than_the_ledger_keeps_are_told_once(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(report_push, "KEEP", 4)

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_seller()
            registered = await here.client.post(
                f"{BASE}/devices", json={"token": "fictional-" + uuid4().hex}, headers=WRITE
            )
            assert registered.status_code == 200, registered.text
            lead = await here.add("Fictional Swaroop", "98760 84202")
            now = datetime.now(UTC)
            async with here.setup.sessions() as db, db.begin():
                if await db.get(LeadDeskSettings, here.tenant_id) is None:
                    db.add(
                        LeadDeskSettings(
                            tenant_id=here.tenant_id, config={}, revision=1, updated_at=now
                        )
                    )
            for index in range(6):
                at = now - timedelta(minutes=5, seconds=index)
                await on_lead(here, lead, await stopped(here, at, "stage_failed"), at)
            told = [
                len(await pushed(here, now + timedelta(seconds=40 * look))) for look in range(4)
            ]
            assert told == [6, 0, 0, 0]

    run(exercise())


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


def test_report_ready_is_in_the_bell_whatever_the_phone_does(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """The bell says it once for each call, with no phone registered, in quiet hours and for a
    call on no lead; never for a held call or a voicemail."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_seller()
            mandeep = await here.add("mandeep sharma", "98760 84011")
            chand = await here.add("Fictional Chand", "98760 84012")
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                if row is None:
                    row = LeadDeskSettings(
                        tenant_id=here.tenant_id,
                        config={},
                        revision=1,
                        updated_at=datetime.now(UTC),
                    )
                    db.add(row)
                # Every alert off: the phone stays quiet.
                row.config = {
                    **(row.config or {}),
                    "notify": {
                        str(here.seller.person_id): {
                            "new_enquiry": False,
                            "follow_up_due": False,
                            "missed_follow_up": False,
                            "team_alerts": False,
                        }
                    },
                }
            now = datetime.now(UTC)
            ready = await report(here, now - timedelta(minutes=1), report=True, seconds=61)
            await on_lead(here, mandeep, ready, now - timedelta(minutes=3), duration_seconds=61)
            alone = await report(here, now - timedelta(minutes=2), report=True, seconds=90)
            held = await report(
                here, now - timedelta(minutes=1), report=True, seconds=40, plan_state="held"
            )
            await on_lead(here, mandeep, held, now - timedelta(minutes=2))
            voicemail = await report(here, now - timedelta(minutes=1), report=True, seconds=3)
            await on_lead(here, chand, voicemail, now - timedelta(minutes=2), connected=False)

            assert await pushed(here, now) == []
            assert await pushed(here, now + timedelta(seconds=40)) == []

            async def lines(tenant_id: UUID) -> dict[str, tuple[str, str]]:
                async with here.setup.sessions() as db:
                    found = await listed(db, here.seller.person_id, tenant_id)
                    assert not any(line.urgent for line in found if line.kind == "report_ready")
                    return {
                        line.dedupe_key.removeprefix(bell.REPORT_KEY): (line.title, line.href)
                        for line in found
                        if line.kind == "report_ready"
                    }

            assert await lines(here.tenant_id) == {
                str(ready): (
                    "Report ready: Mandeep Sharma, 1 min call",
                    f"/leads#lead={mandeep}&report={ready}",
                ),
                str(alone): ("Report ready: 2 min call", f"/analysis/calls/{alone}"),
            }
            # It opens only there, so another workspace's bell doesn't show it.
            assert await lines(uuid4()) == {}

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
    assert report_push.stopped_words("asha patil", again=True) == (
        "Report didn't finish: Asha Patil",
        "Tap to try again.",
    )
    # No "Try again" on the call (the tries are used up): only what is there.
    assert report_push.stopped_words("", again=False) == (
        "Report didn't finish",
        "Tap to open the call.",
    )
