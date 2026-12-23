"""Revenue leakage on PostgreSQL: a company's leads read into facts, the report and the leads
behind its numbers through the API, who may read and set what, and how much it asks of the
database. Every name and number is made up."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.leakage import read, service
from ac_platform.lead_desk.leakage.facts import Concern, LeadPath, Promise, Try
from ac_platform.lead_desk.models import (
    Lead,
    LeadDealAmount,
    LeadEvent,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world

ROOT = Path(__file__).resolve().parents[2]
NOW = datetime.now(UTC).replace(microsecond=0)
DAY = timedelta(days=1)
HOUR = timedelta(hours=1)
MINUTE = timedelta(minutes=1)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


@dataclass
class Desk:
    """One organisation's leads, written as the desk writes them, at chosen times."""

    db: AsyncSession
    tenant_id: UUID
    seller: UUID

    async def lead(self, name: str, asked: datetime, **fields: Any) -> UUID:
        if fields.get("owner_person_id"):
            fields.setdefault("assigned_at", asked)
        lead = Lead(
            **{
                "id": uuid4(),
                "tenant_id": self.tenant_id,
                "revision": 1,
                "source": "webhook",
                "source_label": "Website · main form",
                "payload": {"name": name},
                "name": name,
                "phone": None,
                "stage": "new",
                "attempts": 0,
                "calls": 0,
                "repeats": 0,
                "test_data": False,
                "created_at": asked,
                "updated_at": asked,
                **fields,
            }
        )
        self.db.add(lead)
        await self.db.flush()
        return lead.id

    async def line(
        self, lead_id: UUID, kind: str, at: datetime, by: UUID | None = None, /, **data: Any
    ) -> UUID:
        row = LeadEvent(
            id=uuid4(),
            tenant_id=self.tenant_id,
            lead_id=lead_id,
            kind=kind,
            data=data,
            actor_person_id=by,
            created_at=at,
        )
        self.db.add(row)
        await self.db.flush()
        return row.id

    async def stage(self, lead_id: UUID, to: str, at: datetime, **data: Any) -> UUID:
        lead = await self.db.get(Lead, lead_id)
        assert lead is not None
        before, lead.stage = lead.stage, to
        lead.stage_at = at
        lead.outcome_reason = data.get("outcome_reason")
        return await self.line(
            lead_id,
            "stage",
            at,
            data.pop("by", self.seller),
            v=2,
            from_kind=before,
            to_kind=to,
            stage=to,
            from_stage=before,
            **{"source": "manual", **data},
        )

    async def recording(self, lead_id: UUID, at: datetime, **data: Any) -> tuple[UUID, UUID]:
        """A recorded call: its line, its submission and its audio's row."""
        submission, recording = uuid4(), uuid4()
        await self.line(
            lead_id,
            "call",
            at,
            self.seller,
            via="phone",
            direction="outgoing",
            duration_seconds=300,
            submission_id=str(submission),
            **data,
        )
        await self.db.execute(
            text(
                "INSERT INTO conversation_recordings (id, tenant_id, person_id, permission_id,"
                " request_key, intent_sha256, source_sha256, source_bytes, content_type,"
                " source_revision, generation, state, created_at) VALUES (:id, :tenant, :person,"
                " :other, :key, :sha, :sha, 10, 'audio/wav', 1, 1, 'ready', :at)"
            ),
            {
                "id": recording,
                "tenant": self.tenant_id,
                "person": self.seller,
                "other": uuid4(),
                "key": str(recording),
                "sha": "a" * 64,
                "at": at,
            },
        )
        await self.db.execute(
            text(
                "INSERT INTO conversation_guest_submissions (tenant_id, submission_id, person_id,"
                " recording_id, processing_lease_id, usage_id, source_sha256, capture_source,"
                " created_at) VALUES (:tenant, :id, :person, :recording, :other, :other2, :sha,"
                " 'web_upload', :at)"
            ),
            {
                "tenant": self.tenant_id,
                "id": submission,
                "person": self.seller,
                "recording": recording,
                "other": uuid4(),
                "other2": uuid4(),
                "sha": "a" * 64,
                "at": at,
            },
        )
        return submission, recording

    async def skills(
        self, recording: UUID, at: datetime, ratings: dict[str, int | None], **row: Any
    ) -> None:
        dimensions = [
            {
                "id": key,
                "applicability": "applicable" if rating is not None else "not_applicable",
                "rating": rating,
            }
            for key, rating in ratings.items()
        ]
        await self.db.execute(
            text(
                "INSERT INTO conversation_brain4_reviews (id, tenant_id, recording_id, run_id,"
                " report_draft_id, source_sha256, transcript_revision, version, rubric_sha256,"
                " model_id, prompt_sha256, state, payload, payload_sha256, trigger, created_by,"
                " created_at, finished_at) VALUES (:id, :tenant, :recording, :other, :other2,"
                " :source, 'made-up', 'brain4-review/1', :sha, 'made-up', :sha, 'saved',"
                " CAST(:payload AS json), :sha, 'auto', 'test', :at, :at)"
            ),
            {
                "id": uuid4(),
                "tenant": self.tenant_id,
                "recording": recording,
                "other": uuid4(),
                "other2": uuid4(),
                "source": row.get("source", "a" * 64),
                "sha": "b" * 64,
                "payload": _json({"dimensions": dimensions}),
                "at": at,
            },
        )

    async def said(
        self,
        recording: UUID,
        submission: UUID | None,
        lead_id: UUID | None,
        kind: str,
        value: dict[str, Any],
        quote: str = "",
        **row: Any,
    ) -> UUID:
        found = uuid4()
        await self.db.execute(
            text(
                "INSERT INTO call_objects (id, tenant_id, recording_id, submission_id, person_id,"
                " lead_id, run_id, type_key, category, taxonomy_version, value, display, evidence,"
                " confidence, basis, mentions, pipeline, pipeline_version, retracted,"
                " supersedes_id, created_at) VALUES (:id, :tenant, :recording, :submission,"
                " :person, :lead, NULL, :kind, 'made-up', '1', CAST(:value AS json), 'x',"
                " CAST(:evidence AS json), 0.9, 'person', 1, 'person', '1', :retracted, :instead,"
                " :at)"
            ),
            {
                "id": found,
                "tenant": self.tenant_id,
                "recording": recording,
                "submission": submission,
                "person": self.seller,
                "lead": lead_id,
                "kind": kind,
                "value": _json(value),
                "evidence": _json(
                    [
                        {
                            "segment_id": row.get("segment", "s1"),
                            "quote": quote,
                            "start_ms": 1000,
                            "end_ms": 4000,
                        }
                    ]
                ),
                "retracted": row.get("retracted", False),
                "instead": row.get("instead"),
                "at": NOW - DAY,
            },
        )
        return found


def _json(value: Any) -> str:
    import json

    return json.dumps(value)


@asynccontextmanager
async def written(here: World) -> AsyncIterator[Desk]:
    """Rows of a call's report are written without the whole pipeline before them."""
    async with here.setup.sessions() as db, db.begin():
        await db.execute(text("SET LOCAL session_replication_role = replica"))
        yield Desk(db, here.tenant_id, here.seller.person_id)


async def loaded(here: World, now: datetime = NOW) -> read.Loaded:
    async with here.setup.sessions() as db:
        desk = LeadDesk(
            db,
            Viewer(
                person_id=here.setup.state.person_id,
                tenant_id=here.tenant_id,
                role="admin",
                name="A",
            ),
            now=now,
        )
        return await read.load(desk, now)


def signs_in(
    here: World, *, person: UUID | None = None, tenant: UUID | None = None
) -> service.SignIn:
    """An admin's way in, for the report asked without its address."""

    @asynccontextmanager
    async def sign_in() -> AsyncIterator[LeadDesk]:
        async with here.setup.sessions() as db, db.begin():
            yield LeadDesk(
                db,
                Viewer(
                    person_id=person or here.setup.state.person_id,
                    tenant_id=tenant or here.tenant_id,
                    role="admin",
                    name="A",
                ),
            )

    return sign_in


async def kept(here: World) -> service._Kept:
    """The reading the report of this moment is told from."""
    async with signs_in(here)() as desk:
        look = await service._look(desk)
    return await service._worked(signs_in(here), look, service.Asked())


def by_id(found: read.Loaded) -> dict[UUID, LeadPath]:
    return {path.lead_id: path for path in found.paths}


# ----- facts ----------------------------------------------------------------------------


def test_a_leads_whole_way_is_read_from_its_history(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            seller = here.seller.person_id
            asked = NOW - 20 * DAY
            filed = asked + 2 * MINUTE
            retry, first, second, third = (filed + n * DAY for n in (2, 3, 4, 6))
            async with written(here) as desk:
                lead = await desk.lead(
                    "Fictional Asha",
                    filed,
                    received_at=asked,
                    interest="Data-Science",
                    owner_person_id=seller,
                    assigned_at=filed + MINUTE,
                )
                for number in range(2):
                    await desk.lead(f"Fictional Same {number}", filed, interest="data science")
                await desk.line(lead, "captured", filed, source="webhook")
                await desk.line(lead, "assigned", filed + MINUTE, to=str(seller), rule="turns")
                # The Call button: away from the app 40 seconds, and nobody answered.
                await desk.line(
                    lead, "call", filed + 30 * MINUTE, seller, simulated=False, duration_seconds=40
                )
                await desk.line(
                    lead,
                    "result",
                    filed + 31 * MINUTE,
                    seller,
                    connected=False,
                    follow_up_at=retry.isoformat(),
                )
                # The next day they talk and agree a time, then another one.
                await desk.line(
                    lead,
                    "call",
                    filed + DAY,
                    seller,
                    via="phone",
                    direction="outgoing",
                    duration_seconds=180,
                )
                await desk.line(
                    lead,
                    "result",
                    filed + DAY + 4 * MINUTE,
                    seller,
                    connected=True,
                    follow_up_at=first.isoformat(),
                )
                await desk.line(
                    lead,
                    "scheduled",
                    filed + 2 * DAY,
                    seller,
                    follow_up_at=second.isoformat(),
                    previous_at=first.isoformat(),
                )
                await desk.line(lead, "message", filed + 2 * DAY + HOUR, seller, channel="whatsapp")
                await desk.line(
                    lead, "message", filed + 2 * DAY + 2 * HOUR, None, channel="whatsapp", auto=True
                )
                desk.db.add(
                    LeadWhatsAppMessage(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        number_id=uuid4(),
                        lead_id=lead,
                        wa_id="910000000000",
                        direction="in",
                        kind="text",
                        body="Hello",
                        status="received",
                        created_at=filed + 2 * DAY + 3 * HOUR,
                    )
                )
                await desk.line(
                    lead, "call", filed + 3 * DAY, seller, via="phone", direction="missed"
                )
                await desk.line(
                    lead,
                    "call",
                    filed + 3 * DAY + HOUR,
                    seller,
                    via="phone",
                    direction="incoming",
                    duration_seconds=60,
                )
                await desk.stage(lead, "interested", filed + 3 * DAY + 2 * HOUR)
                await desk.line(
                    lead,
                    "task",
                    filed + 3 * DAY + 3 * HOUR,
                    seller,
                    action="created",
                    task_id=str(uuid4()),
                    kind="send_file",
                    due_at=(filed + 5 * DAY).isoformat(),
                )
                await desk.line(
                    lead,
                    "task",
                    filed + 3 * DAY + 4 * HOUR,
                    seller,
                    action="created",
                    task_id=str(uuid4()),
                    kind="call_back",
                    due_at=third.isoformat(),
                )
                await desk.stage(lead, "won", filed + 6 * DAY)
                for minute, amount in ((0, 40_000), (5, 45_000)):
                    desk.db.add(
                        LeadDealAmount(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            lead_id=lead,
                            amount=amount,
                            currency="INR",
                            won_at=filed + 6 * DAY,
                            side="inbound",
                            created_at=filed + 6 * DAY + minute * MINUTE,
                        )
                    )
            found = await loaded(here)
            path = by_id(found)[lead]
            assert (path.arrived_at, path.filed_at) == (asked, filed)
            assert (path.source, path.came, path.valid) == ("Website", "itself", True)
            assert path.course == "data science"  # the spelling used most
            assert path.owners == ((filed + MINUTE, seller),)
            assert path.calls == (
                Try(filed + 30 * MINUTE - timedelta(seconds=40), seller, True, False),
                Try(filed + DAY, seller, True, True),
                Try(filed + 3 * DAY + HOUR, seller, False, True),
            )
            assert path.contacts == (filed + 2 * DAY + HOUR,)
            assert path.from_buyer == (
                filed + 2 * DAY + 3 * HOUR,
                filed + 3 * DAY,
                filed + 3 * DAY + HOUR,
            )
            assert path.promises == (
                Promise(filed + DAY + 4 * MINUTE, first, seller, filed + 2 * DAY),
                Promise(filed + 2 * DAY, second, seller, filed + 3 * DAY + 4 * HOUR),
                Promise(filed + 3 * DAY + 4 * HOUR, third, seller),
            )
            assert path.steps == ((filed + 3 * DAY + 3 * HOUR, filed + 5 * DAY),)
            assert path.warm_at == filed + 3 * DAY + 2 * HOUR
            assert (path.result, path.result_at, path.amount) == ("paid", filed + 6 * DAY, 45_000)
            assert seller in found.names

    run(exercise())


def test_which_leads_are_read_and_where_each_came_from(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            seller = here.seller.person_id
            asked = NOW - 12 * DAY
            other = await seed(here.setup.engine, role="admin")
            async with written(here) as desk:
                ad = await desk.lead("Fictional Ad", asked, source="meta", source_label="Ad 7")
                chat = await desk.lead(
                    "Fictional Chat", asked, source_label="WhatsApp · our number"
                )
                hand = await desk.lead("Fictional Hand", asked, source="manual", source_label=None)
                listed = await desk.lead(
                    "Fictional Listed", asked, source="csv", source_label="File: october.csv"
                )
                await desk.line(listed, "captured", asked, source="csv", import_file="October list")
                # A cold list's lead who asked by itself: the way begins when it asked.
                turned = await desk.lead(
                    "Fictional Turned",
                    asked - 90 * DAY,
                    source="csv",
                    source_label="File: old.csv",
                    pipeline="live",
                    owner_person_id=seller,
                )
                await desk.line(
                    turned,
                    "call",
                    asked - 50 * DAY,
                    seller,
                    via="phone",
                    direction="outgoing",
                    duration_seconds=20,
                )
                await desk.line(
                    turned,
                    "repeat",
                    asked,
                    source="webhook",
                    source_label="Website · main form",
                    to_inbound=True,
                    payload={"note": "not read"},
                )
                junk = await desk.lead("Fictional Junk", asked, stage="junk", stage_at=asked + DAY)
                never = await desk.lead(
                    "Fictional Never",
                    asked,
                    stage="lost",
                    stage_at=asked + DAY,
                    outcome_reason="not_a_lead",
                )
                put_away = await desk.lead(
                    "Fictional Put Away",
                    asked,
                    stage="won",
                    stage_at=asked + DAY,
                    archived_at=NOW - DAY,
                )
                # Left out: a list to call, old leads, tests, doubles, the Bin, put away open.
                for name, fields in (
                    ("Cold", {"pipeline": "cold"}),
                    ("Old", {"pipeline": "history"}),
                    ("Test", {"test_data": True}),
                    ("Double", {"merged_into_id": ad, "merged_at": NOW}),
                    ("Binned", {"binned_at": NOW, "archived_at": NOW}),
                    ("Away", {"archived_at": NOW}),
                ):
                    await desk.lead(f"Fictional {name}", asked, **fields)
                await desk.lead("<test lead: made up>", asked, source="meta")
                # Closed by the file it came in: nothing of its way was seen here.
                done = await desk.lead("Fictional Done", asked, source="csv")
                await desk.line(done, "captured", asked, source="csv", **{"import": True})
                await desk.stage(done, "won", asked + MINUTE, source="import")
                elsewhere = Desk(desk.db, UUID(str(other.tenant_id)), other.person_id)
                await elsewhere.lead("Fictional Elsewhere", asked)
            found = by_id(await loaded(here))
            assert {lead: (path.source, path.came, path.valid) for lead, path in found.items()} == {
                ad: ("Meta ads", "itself", True),
                chat: ("WhatsApp", "itself", True),
                hand: ("Added by hand", "hand", True),
                listed: ("October list", "file", True),
                turned: ("Website", "itself", True),
                junk: ("Website", "itself", False),
                never: ("Website", "itself", False),
                put_away: ("Website", "itself", True),
            }
            assert (found[turned].arrived_at, found[turned].filed_at) == (asked, asked)
            assert found[turned].calls == () and found[turned].from_buyer == (asked,)
            assert found[ad].owners == ((asked, None),)
            assert found[never].lost_reason == "not_a_lead"

    run(exercise())


def test_private_mistaken_and_undone_calls_are_in_no_number(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            seller = here.seller.person_id
            asked = NOW - 9 * DAY
            async with written(here) as desk:
                lead = await desk.lead("Fictional Ravi", asked, owner_person_id=seller)
                phone = {"via": "phone", "direction": "outgoing", "duration_seconds": 90}
                private = await desk.line(lead, "call", asked + HOUR, seller, **phone)
                await desk.line(
                    lead,
                    "edited",
                    asked + 2 * HOUR,
                    seller,
                    private_call=str(private),
                    private=True,
                )
                # Private, then not private after all.
                kept = await desk.line(lead, "call", asked + 3 * HOUR, seller, **phone)
                for minute, hidden in ((1, True), (2, False)):
                    await desk.line(
                        lead,
                        "edited",
                        asked + 3 * HOUR + minute * MINUTE,
                        seller,
                        private_call=str(kept),
                        private=hidden,
                    )
                await desk.line(lead, "call", asked + 4 * HOUR, seller, **phone, simulated=True)
                # The Call button; the phone's own log says later how long they talked.
                dial = await desk.line(
                    lead, "call", asked + 5 * HOUR, seller, simulated=False, duration_seconds=300
                )
                await desk.line(
                    lead,
                    "edited",
                    asked + 6 * HOUR,
                    seller,
                    timed_call=str(dial),
                    duration_seconds=250,
                )
                # An answer taken back agreed nothing.
                answer = await desk.line(
                    lead,
                    "result",
                    asked + 7 * HOUR,
                    seller,
                    connected=True,
                    follow_up_at=(asked + 2 * DAY).isoformat(),
                )
                await desk.line(
                    lead, "edited", asked + 7 * HOUR + MINUTE, seller, undone_result=str(answer)
                )
                # "We talked" with no call line anywhere: from another phone.
                await desk.line(lead, "result", asked + 3 * DAY, seller, connected=True)
                quiet = await desk.recording(lead, asked + 4 * DAY)
                await desk.skills(quiet[1], asked + 4 * DAY, {"D01": 4})
                hidden_call = await desk.recording(lead, asked + 5 * DAY)
                await desk.skills(hidden_call[1], asked + 5 * DAY, {"D01": 1})
                await desk.said(
                    hidden_call[1],
                    hidden_call[0],
                    lead,
                    "friction.objection",
                    {"text": "It is too expensive", "kind": "price", "resolved": False},
                )
                line = await desk.db.scalar(
                    text(
                        "SELECT id FROM lead_desk_events WHERE lead_id = :lead"
                        " AND data ->> 'submission_id' = :submission"
                    ),
                    {"lead": lead, "submission": str(hidden_call[0])},
                )
                await desk.line(
                    lead,
                    "edited",
                    asked + 5 * DAY + HOUR,
                    seller,
                    private_call=str(line),
                    private=True,
                )
            path = by_id(await loaded(here))[lead]
            assert path.calls == (
                Try(asked + 3 * HOUR, seller, True, True),
                Try(asked + 5 * HOUR - timedelta(seconds=300), seller, True, True),
                Try(asked + 3 * DAY, seller, True, True),
                Try(asked + 4 * DAY, seller, True, True),
            )
            assert path.promises == ()
            assert [(call.submission_id, dict(call.skills)) for call in path.heard] == [
                (quiet[0], {"D01": 4})
            ]

    run(exercise())


def test_what_the_ai_heard_reaches_the_lead_it_was_said_on(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            seller = here.seller.person_id
            asked = NOW - 9 * DAY
            async with written(here) as desk:
                lead = await desk.lead("Fictional Meera", asked, owner_person_id=seller)
                submission, recording = await desk.recording(lead, asked + DAY)
                # The newest read of the audio the call has now, asked-for skills only.
                await desk.skills(recording, asked + DAY, {"D01": 1})
                await desk.skills(recording, asked + 2 * DAY, {"D01": 4, "D02": 2, "D03": None})
                await desk.skills(recording, asked + 3 * DAY, {"D01": 5}, source="c" * 64)
                said = {
                    "price": ("Fees thodi zyada hai", "price", False),
                    "family": ("Ghar pe pooch ke batata hoon", "authority", True),
                }
                for quote, kind, resolved in said.values():
                    await desk.said(
                        recording,
                        submission,
                        lead,
                        "friction.objection",
                        {"text": "Objection", "kind": kind, "resolved": resolved},
                        quote,
                    )
                gone = await desk.said(
                    recording, submission, lead, "commitment.next_step", {"text": "Old"}
                )
                await desk.said(
                    recording,
                    submission,
                    lead,
                    "commitment.next_step",
                    {"text": "Old"},
                    retracted=True,
                    instead=gone,
                )
                for text_, answered in (("Is there a demo?", False), ("When does it start?", True)):
                    await desk.said(
                        recording,
                        submission,
                        lead,
                        "friction.question",
                        {"text": text_, "answered": answered},
                    )
                await desk.said(
                    recording,
                    submission,
                    lead,
                    "money.price_quoted",
                    {"text": "Forty thousand", "lower": 40000, "currency_code": "INR"},
                )
            path = by_id(await loaded(here))[lead]
            (call,) = path.heard
            assert (call.at, call.by, call.submission_id) == (asked + DAY, seller, submission)
            assert dict(call.skills) == {"D01": 4, "D02": 2}
            assert {concern.key: concern for concern in call.concerns} == {
                "price": Concern("price", False, "Fees thodi zyada hai", 1000, 4000),
                "family": Concern("family", True, "Ghar pe pooch ke batata hoon", 1000, 4000),
            }
            assert (call.next_step, call.unanswered, call.prices) == (
                False,
                ("Is there a demo?",),
                (40_000,),
            )

    run(exercise())


def test_words_taken_back_are_gone_from_the_very_next_look(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """A report and its lists share one reading for a minute; words that a person rejects or
    erases, and those of a deleted recording, are in none of them from that moment."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            asked = NOW - 20 * DAY
            async with written(here) as desk:
                lead = await desk.lead("Three Calls", asked, stage="follow_up")
                facts = []
                for day, words in enumerate(("Too dear", "No time now", "Not this month")):
                    submission, recording = await desk.recording(lead, asked + (day + 1) * DAY)
                    fact = await desk.said(
                        recording,
                        submission,
                        lead,
                        "friction.objection",
                        {"text": words, "kind": "price", "resolved": False},
                        words,
                    )
                    facts.append((recording, fact))

            async def quotes() -> set[str | None]:
                return {
                    concern.quote
                    for path in (await kept(here)).loaded.paths
                    for heard in path.heard
                    for concern in heard.concerns
                }

            async def change(statement: str, **values: Any) -> None:
                async with here.setup.engine.begin() as connection:
                    await connection.execute(text(statement), values)

            assert await quotes() == {"Too dear", "No time now", "Not this month"}
            await change(
                "INSERT INTO call_object_decisions (id, tenant_id, object_id, recording_id,"
                " decision, actor, person_id, lead_written, created_at) VALUES (:id, :tenant,"
                " :fact, :recording, 'rejected', 'person', :person, false, now())",
                id=uuid4(),
                tenant=here.tenant_id,
                fact=facts[0][1],
                recording=facts[0][0],
                person=here.seller.person_id,
            )
            assert await quotes() == {"No time now", "Not this month"}
            await change(
                "UPDATE call_objects SET erased_at = now(), value = NULL, display = NULL,"
                " evidence = NULL WHERE id = :fact",
                fact=facts[1][1],
            )
            assert await quotes() == {"Not this month"}
            await change(
                "UPDATE conversation_recordings SET deleted_at = now() WHERE id = :recording",
                recording=facts[2][0],
            )
            assert await quotes() == set()

    run(exercise())


def test_what_the_desk_itself_writes_is_read_the_same_way(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """A lead worked through the app's own routes, not rows written by a test."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            seller = here.seller.person_id
            lead_id = await here.add("Fictional Kiran", "98765 22222")

            async def ok(answer: Any) -> dict[str, Any]:
                assert answer.status_code == 200, answer.text
                body: dict[str, Any] = answer.json()
                return body

            started = datetime.now(UTC) - 2 * MINUTE
            await ok(
                await here.client.post(
                    f"{BASE}/leads/{lead_id}/calls/phone",
                    json={"command_id": str(uuid4()), "tracked_started_at": started.isoformat()},
                    headers=WRITE,
                )
            )
            await ok(await here.dispose(lead_id, connected=False, reason="did_not_pick"))
            waiting = by_id(await loaded(here, datetime.now(UTC)))[UUID(lead_id)]
            assert (waiting.source, waiting.came, waiting.result) == (
                "Added by hand",
                "hand",
                "open",
            )
            assert waiting.owner == seller and waiting.promises == ()
            assert [(call.by, call.out, call.answered) for call in waiting.calls] == [
                (seller, True, False)
            ]
            first, second, starts = (NOW + n * DAY for n in (1, 5, 2))
            await ok(
                await here.dispose(
                    lead_id, connected=True, step="interested", follow_up_at=first.isoformat()
                )
            )
            await ok(await here.post(f"/leads/{lead_id}/follow-up", lead_id, at=second.isoformat()))
            agreed = by_id(await loaded(here, datetime.now(UTC)))[UUID(lead_id)]
            assert [(promise.due_at, promise.by) for promise in agreed.promises] == [
                (first, seller),
                (second, seller),
            ]
            assert agreed.promises[0].moved_at == agreed.promises[1].made_at
            assert agreed.promises[1].moved_at is None
            assert agreed.warm_at is not None and any(call.answered for call in agreed.calls)
            await ok(
                await here.move(
                    lead_id,
                    "meeting_scheduled",
                    meeting={"startsAt": starts.isoformat(), "mode": "google_meet"},
                )
            )
            await ok(await here.move(lead_id, "won", amount=95_000))
            done = by_id(await loaded(here, datetime.now(UTC)))[UUID(lead_id)]
            assert starts in {due for _, due in done.steps}
            assert all(promise.moved_at is not None for promise in done.promises)
            assert (done.result, done.amount) == ("paid", 95_000)
            assert done.result_at is not None and done.result_at >= done.arrived_at

    run(exercise())
