"""After-call commitment pushes on PostgreSQL (after-call spec, 11 Dec 2026): a fictional
call's commitments reach its seller's phone once, two minutes after they are heard and only
while none is answered ("2 things from your call with Amit", kinds only); after the
workspace's minutes they add themselves and the seller hears that once ("Added: ..."). Both
open the after-call sheet for that call. Fictional rows only, a local fake model."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, insert, select

from ac_platform.call_data import commitments
from ac_platform.call_data.models import CallObject
from ac_platform.conversation_intelligence.models import ConversationRecording
from ac_platform.lead_desk import commitment_push, report_push
from ac_platform.lead_desk.models import LeadDeskSettings, LeadDevice
from ac_platform.lead_desk.store import LeadDesk
from tests.database.conversation_harness import conversation_harness
from tests.database.test_call_commitments_postgresql import (
    _in_session,
    _owned_call,
    _typed_next_call,
)
from tests.database.test_call_data_postgresql import ROOT


@pytest.fixture
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def _with_phone(postgres_harness: Engine, tenant: UUID, person: UUID, now: datetime) -> str:
    """The seller's phone, and the workspace's settings row."""
    token = "fictional-phone-" + uuid4().hex
    with postgres_harness.begin() as connection:
        connection.execute(
            insert(LeadDevice).values(
                id=uuid4(),
                tenant_id=tenant,
                person_id=person,
                platform="android",
                token=token,
                token_sha256=sha256(token.encode()).hexdigest(),
                created_at=now,
                last_seen_at=now,
            )
        )
        if (
            connection.execute(
                select(LeadDeskSettings.tenant_id).where(LeadDeskSettings.tenant_id == tenant)
            ).first()
            is None
        ):
            connection.execute(
                insert(LeadDeskSettings).values(
                    tenant_id=tenant, revision=1, config={}, updated_at=now
                )
            )
    return token


def test_nothing_is_said_of_a_next_call_that_stays_where_it_was(postgres_harness: Engine) -> None:
    """The seller chose the next call: adding the call's things by itself leaves it there, and
    "3 things from your call" named the promises, so "Added" would say nothing new."""
    seeded = _owned_call(postgres_harness)
    viewer = seeded["viewer"]
    tenant = viewer.tenant_id
    now = datetime.now(UTC)
    _with_phone(postgres_harness, tenant, viewer.person_id, now)
    _typed_next_call(postgres_harness, seeded, now + timedelta(days=3))

    async def collect(at: datetime) -> list[str]:
        async def work(database: Any) -> list[commitment_push.CommitmentAlert]:
            return await commitment_push.collect(database, at, every=timedelta(0))

        found = await _in_session(postgres_harness, work)
        return [alert.reason for alert in found if alert.tenant_id == tenant]

    async def exercise() -> None:
        assert await collect(now + timedelta(minutes=3)) == ["things"]

        async def auto(database: Any) -> int:
            return await commitments.add_unanswered(database, now + timedelta(minutes=20))

        assert await _in_session(postgres_harness, auto) >= 1
        assert await collect(now + timedelta(minutes=21)) == []
        with postgres_harness.connect() as connection:
            config = connection.execute(
                select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant)
            ).scalar_one()
        outcomes = [entry["outcome"] for entry in commitment_push.ledger_entries(config)]
        assert outcomes == ["sent", "as_planned"]

        # A deeper reading of the call then hears a meeting: that is new, and told once.
        later = now + timedelta(minutes=25)
        with postgres_harness.begin() as connection:
            promise = (
                connection.execute(
                    select(CallObject.__table__).where(
                        CallObject.lead_id == seeded["lead_id"],
                        CallObject.type_key == "commitment.follow_up",
                    )
                )
                .mappings()
                .one()
            )
            day = (now + timedelta(days=5)).date().isoformat()
            connection.execute(
                insert(CallObject).values(
                    **{
                        **promise,
                        "id": uuid4(),
                        "value": {
                            "text": "Meeting at the office",
                            "date": day,
                            "time": "12:00",
                            "purpose": "Meeting at the office",
                        },
                        "created_at": later,
                    }
                )
            )

        async def again(database: Any) -> int:
            return await commitments.add_unanswered(database, later + timedelta(minutes=16))

        assert await _in_session(postgres_harness, again) == 1
        assert await collect(later + timedelta(minutes=17)) == ["added"]
        assert await collect(later + timedelta(minutes=18)) == []

    from tests.database.test_conversation_postgresql import run

    run(exercise())


def test_commitment_pushes_once_each(postgres_harness: Engine) -> None:
    seeded = _owned_call(postgres_harness)
    viewer = seeded["viewer"]
    tenant, person, lead_id = viewer.tenant_id, viewer.person_id, seeded["lead_id"]
    now = datetime.now(UTC)
    token = _with_phone(postgres_harness, tenant, person, now)

    async def collect(at: datetime) -> list[commitment_push.CommitmentAlert]:
        async def work(database: Any) -> list[commitment_push.CommitmentAlert]:
            return await commitment_push.collect(database, at, every=timedelta(0))

        found = await _in_session(postgres_harness, work)
        return [alert for alert in found if alert.tenant_id == tenant]

    async def words(at: datetime) -> Any:
        async def work(database: Any) -> Any:
            return await report_push.call_words(LeadDesk(database, viewer, now=at), lead_id)

        return await _in_session(postgres_harness, work)

    async def exercise() -> None:
        # While the seller may be on the after-call sheet: nothing yet.
        assert await collect(now + timedelta(seconds=30)) == []
        alerts = await collect(now + timedelta(minutes=3))
        assert [(a.person_id, a.lead_id, a.reason, a.tokens) for a in alerts] == [
            (person, lead_id, "things", [token])
        ]
        count = alerts[0].count
        assert count >= 1
        assert alerts[0].data() == {
            "type": "lead_desk",
            "kind": "commitments",
            "reason": "things",
            "lead": str(lead_id),
            "tenant": str(tenant),
            "alerts": "1",
            "count": str(count),
        }
        assert await collect(now + timedelta(minutes=4)) == []  # once
        said = await words(now + timedelta(minutes=3, seconds=5))
        assert said is not None
        things = "1 thing" if count == 1 else f"{count} things"
        assert said.title == f"{things} from your call with Amit"
        assert said.body.endswith("Tap to review.") and "a call-back time" in said.body.lower()
        assert ":" not in said.body  # no times on the lock screen
        assert said.url.startswith(f"/leads#lead={lead_id}&after_call=")

        # Nobody answered: they add themselves after 15 minutes, and that is said once.
        async def auto(database: Any) -> int:
            return await commitments.add_unanswered(database, now + timedelta(minutes=20))

        assert await _in_session(postgres_harness, auto) >= 1
        added = await collect(now + timedelta(minutes=21))
        assert [(a.reason, a.lead_id) for a in added] == [("added", lead_id)]
        assert await collect(now + timedelta(minutes=22)) == []
        said = await words(now + timedelta(minutes=21, seconds=5))
        assert said is not None and said.title.startswith("Added")
        assert said.body in {"Tap to see it, or Undo.", "Tap to see them, or Undo."}

        with postgres_harness.connect() as connection:
            config = connection.execute(
                select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant)
            ).scalar_one()
        entries = commitment_push.ledger_entries(config)
        assert [entry["outcome"] for entry in entries] == ["sent", "sent"]
        assert "amit" not in repr(config.get(commitment_push.KEY)).lower()

    from tests.database.test_conversation_postgresql import run

    run(exercise())


def test_two_calls_of_one_team_are_both_told(postgres_harness: Engine) -> None:
    """Two calls whose things add themselves in the same minute: the second is told too."""
    seeded = _owned_call(postgres_harness)
    viewer = seeded["viewer"]
    tenant = viewer.tenant_id
    now = datetime.now(UTC)
    _with_phone(postgres_harness, tenant, viewer.person_id, now)
    other = uuid4()
    with postgres_harness.begin() as connection:
        heard = (
            connection.execute(
                select(CallObject.__table__).where(
                    CallObject.lead_id == seeded["lead_id"],
                    CallObject.type_key.like("commitment.%"),
                )
            )
            .mappings()
            .all()
        )
        assert heard
        recording = (
            connection.execute(
                select(ConversationRecording.__table__).where(
                    ConversationRecording.id == heard[0]["recording_id"]
                )
            )
            .mappings()
            .one()
        )
        connection.execute(
            insert(ConversationRecording).values(
                **{**recording, "id": other, "request_key": f"fictional-{other.hex}"}
            )
        )
        for row in heard:
            connection.execute(
                insert(CallObject).values(**{**row, "id": uuid4(), "recording_id": other})
            )

    async def collect(at: datetime) -> list[str]:
        async def work(database: Any) -> list[commitment_push.CommitmentAlert]:
            return await commitment_push.collect(database, at, every=timedelta(0))

        found = await _in_session(postgres_harness, work)
        return [alert.reason for alert in found if alert.tenant_id == tenant]

    async def exercise() -> None:
        assert await collect(now + timedelta(minutes=3)) == ["things", "things"]

        async def auto(database: Any) -> int:
            return await commitments.add_unanswered(database, now + timedelta(minutes=20))

        assert await _in_session(postgres_harness, auto) >= 2
        await collect(now + timedelta(minutes=21))
        with postgres_harness.connect() as connection:
            config = connection.execute(
                select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant)
            ).scalar_one()
        added = [
            entry["key"]
            for entry in commitment_push.ledger_entries(config)
            if entry["key"].startswith("added:")
        ]
        assert len(added) == 2 and f"added:{other}" in added

    from tests.database.test_conversation_postgresql import run

    run(exercise())


def test_push_words() -> None:
    now = datetime(2026, 12, 11, 12, 0, tzinfo=UTC)
    assert commitment_push.things_words(
        "sunil patil", ["a call-back time", "a promise", "a promise"]
    ) == (
        "3 things from your call with Sunil",
        "A call-back time and a promise. Tap to review.",
    )
    assert commitment_push.things_words("", ["a meeting"]) == (
        "1 thing from your call",
        "A meeting. Tap to review.",
    )
    title, body = commitment_push.added_words(
        "Sunil Patil", 1, "call_back", now + timedelta(days=1), now
    )
    assert title.startswith("Added: call Sunil tomorrow ") and body == "Tap to see it, or Undo."
    assert commitment_push.added_words("Sunil", 2, None, None, now) == (
        "Added 2 things from your call with Sunil",
        "Tap to see them, or Undo.",
    )
