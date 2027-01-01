"""A letter a program sent makes nobody Interested; an answer does (lead_desk/interest.py,
26 Dec 2026). A thousand people a program put on "Offer sent" change no number that says
Interested, and each sign from a person adds that one person. Fictional rows only."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4, uuid5

import pytest
from sqlalchemy import Engine, delete, select, update

from ac_platform.lead_desk import interest
from ac_platform.lead_desk.contracts import StageMove
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import templates
from ac_platform.lead_desk.lead_map import read as map_read
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadOutreachSender,
    LeadTouchReply,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from tests.database.conversation_harness import conversation_harness
from tests.database.purpose_world import NOW, Company, company
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT

LETTERS = 1000
OFFER = "offer_sent"
SENT_AT = NOW - timedelta(days=2)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def _stages(here: Company) -> None:
    """The company's own list of stages, with one that names what it sent."""
    own = journeys.Stage(OFFER, "Offer sent", "interested", "proposal")
    async with here.here.setup.sessions() as db, db.begin():
        profile = await journeys.read(db, here.tenant_id)
        at = next(i for i, stage in enumerate(profile.stages) if stage.kind == "won")
        others = [
            stage if stage.moves is None else replace(stage, moves=(*stage.moves, OFFER))
            for stage in profile.stages
        ]
        await journeys.save(
            db,
            here.tenant_id,
            stages=(*others[:at], own, *others[at:]),
            industry=None,
            expected_version=profile.version,
            note="Offer sent",
            by=here.admin,
            now=NOW - timedelta(days=30),
        )


async def _letters(here: Company, count: int, *, by_person: bool = False) -> list[UUID]:
    """People a program put on "Offer sent": over the API, many at once, or an import."""
    ids: list[UUID] = []
    async with here.here.setup.sessions() as db, db.begin():
        rows: list[Any] = []
        lines: list[Any] = []
        for number in range(count):
            lead_id = uuid4()
            ids.append(lead_id)
            made = SENT_AT - timedelta(hours=1)
            rows.append(
                Lead(
                    id=lead_id,
                    tenant_id=here.tenant_id,
                    revision=2,
                    pipeline_key="main",
                    pipeline="live",
                    source="webhook",
                    payload={},
                    name=f"Fictional letter {number:04d}",
                    phone=f"+9197{int(lead_id) % 10**8:08d}",
                    stage="interested",
                    step=OFFER,
                    stage_at=SENT_AT,
                    owner_person_id=here.seller,
                    assigned_at=made,
                    attempts=0,
                    calls=0,
                    repeats=0,
                    test_data=False,
                    created_at=made,
                    updated_at=SENT_AT,
                )
            )
            how: dict[str, Any] = (
                {"source": "seller"}
                if by_person
                else (
                    {"source": "seller", "via": "api", "by_app": {"label": "Own system"}},
                    {"source": "seller", "via": "bulk", "by_app": {"label": "Own system"}},
                    {"source": "import"},
                )[number % 3]
            )
            for kind, at, data in (
                ("captured", made, {"source": "webhook"}),
                (
                    "stage",
                    SENT_AT,
                    {
                        "v": 2,
                        "stage": "interested",
                        "step": OFFER,
                        "from_stage": "new",
                        "from_step": "new",
                        "to_kind": "interested",
                        "to_key": OFFER,
                        "pipeline": "main",
                        **how,
                    },
                ),
            ):
                lines.append(
                    LeadEvent(
                        id=uuid5(lead_id, kind),
                        tenant_id=here.tenant_id,
                        lead_id=lead_id,
                        kind=kind,
                        actor_person_id=None if kind == "captured" else here.seller,
                        data=data,
                        created_at=at,
                    )
                )
        db.add_all(rows)
        await db.flush()
        db.add_all(lines)
    return ids


async def _interested(here: Company) -> dict[str, int]:
    """Every number that says how many are Interested, by where it stands."""
    found: dict[str, int] = {}
    for name, params in (
        ("list", {"view": "interested"}),
        ("side", {"side": "inbound", "view": "interested"}),
        ("moved", {"moved": "interested", "moved_from": "2026-12-01", "moved_to": "2026-12-16"}),
    ):
        body = await here.get("admin", "/leads", scope="team", **params)
        found[name] = body["total"]
        found[f"{name} tab"] = body["stage_counts"]["interested"]
    report = await here.get("admin", "/reports/performance", days="30")
    found["report"] = report["current"]["interested"]
    found["report now"] = report["pipeline"]["interested"]
    found["report list"] = report["pipelines"]["main"]["interested"]
    sellers = await here.get("admin", "/performance/sellers", days="30")
    found["sellers"] = sellers["inbound"]["interested"]
    found["team"] = (await here.get("admin", "/team"))["by_stage"]["interested"]
    load = await here.get("admin", "/team/load")
    found["load"] = load["totals"]["by_stage"]["interested"]
    pipeline = await here.get("admin", "/reports/pipeline", days="30")
    found["sources"] = sum(row["interested"] for row in pipeline["sources"])
    return found


async def _add(here: Company, *rows: Any) -> None:
    async with here.here.setup.sessions() as db, db.begin():
        for row in rows:
            db.add(row)
            await db.flush()


def _line(here: Company, lead: UUID, kind: str, at: datetime, **data: Any) -> LeadEvent:
    return LeadEvent(
        id=uuid4(),
        tenant_id=here.tenant_id,
        lead_id=lead,
        kind=kind,
        actor_person_id=here.seller,
        data=data,
        created_at=at,
    )


async def _agrees(here: Company, *, fewer: str) -> set[UUID]:
    """The one question over all leads says of each what it says asked on its own; ``fewer``:
    which of the two short lists came back. Who only got a letter, of those who stand there."""
    async with here.desk("admin") as desk:
        lists = await interest._lists(desk)
        _, found = await interest._only_written_to(desk.db, here.tenant_id, lists)
        # What is kept in memory is that answer, whatever was written since the last one.
        assert await interest._written_to(desk.db, here.tenant_id, lists) == found
        assert await interest._written_to(desk.db, here.tenant_id, lists) == found
        assert ("only" if found.only is not None else "but") == fewer
        each, many = interest.of(lists), interest.of(lists, found)
        leads = (
            await desk.db.execute(
                select(Lead.id, each.sent_only, many.sent_only, each.unheard, many.unheard).where(
                    Lead.tenant_id == here.tenant_id
                )
            )
        ).all()
        assert {row[0] for row in leads if row[1]} == {row[0] for row in leads if row[2]}
        assert {row[0] for row in leads if row[4]} <= {row[0] for row in leads if row[3]}
        moves = (
            await desk.db.execute(
                select(LeadEvent.id, each.move_counts, many.move_counts)
                .join(Lead, Lead.id == LeadEvent.lead_id)
                .where(Lead.tenant_id == here.tenant_id, *interest._moves(LeadEvent))
            )
        ).all()
        assert [row[0] for row in moves if row[1] != row[2]] == []
    return {row[0] for row in leads if row[1]}


def test_the_map_counts_by_the_same_rule(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, monkeypatch, uuid4()) as here:
            await _stages(here)
            ids = await _letters(here, 5)
            async with here.here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id.in_(ids)).values(city="Pune"))

            async def pune() -> tuple[int, int, set[UUID]]:
                async with here.desk("admin") as desk:
                    [place] = (await map_read.everything(desk)).places
                    there = await map_read.people(desk, place.key, "leads", 0)
                assert there.total == place.leads
                silent = {one.lead_id for one in there.people if one.no_reply}
                body = await here.get("admin", "/leads", scope="team", view="interested")
                report = await here.get("admin", "/reports/performance", days="30")
                assert body["total"] == report["pipeline"].get("interested", 0) == place.interested
                return place.leads, place.interested, silent

            assert await pune() == (5, 0, set(ids))
            # One of them is phoned and speaks: that one is interested.
            await _add(here, _line(here, ids[0], "call", NOW, connected=True, duration_seconds=60))
            assert await pune() == (5, 1, set(ids[1:]))

    run(exercise())


def test_all_leads_in_one_question(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Histories of every odd kind: undone, moved by the stage list or a merge, from another
    list, won, with no line of the move at all."""

    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, monkeypatch, uuid4()) as here:
            await here.people("sales", "main", 16, first=10_000)
            await _stages(here)
            assert await _agrees(here, fewer="only") == set()
            by_hand = await _letters(here, 20, by_person=True)
            ids = await _letters(here, 9)
            assert await _agrees(here, fewer="only") == set(ids)
            own, letter = {"label": "Own system"}, {"stage": "interested", "step": OFFER}
            undone, relabelled, merged, elsewhere, won, bare, again, unsaid, plain = ids
            async with here.here.setup.sessions() as db, db.begin():
                for lead in (relabelled, merged, elsewhere, bare, unsaid):
                    await db.execute(delete(LeadEvent).where(LeadEvent.lead_id == lead))
            await _add(
                here,
                _line(here, undone, "edited", NOW, undone_result=str(uuid5(undone, "stage"))),
                _line(here, relabelled, "stage", NOW, v=2, source="stages_changed", by_app=own),
                _line(here, merged, "stage", NOW, source="merge", by_app=own, **letter),
                _line(here, elsewhere, "stage", NOW, from_pipeline="cold", by_app=own, **letter),
                _line(here, won, "stage", NOW, stage="won", step="won", by_app=own),
                _line(here, again, "stage", NOW, source="import", by_app=None, **letter),
                _line(here, unsaid, "stage", NOW, by_app=own, stage="interested"),
                _line(here, by_hand[0], "stage", NOW, by_app=own, **letter),
            )
            assert await _agrees(here, fewer="only") == {again, plain}
            more = await _letters(here, 60)
            assert await _agrees(here, fewer="but") == {again, plain, *more}

            # What is kept in memory is never older than the question, not even for one who
            # writes and asks in turns, and it isn't kept from a write that may not stay.
            async def but(db: Any) -> set[UUID]:
                found = await interest._written_to(db, here.tenant_id, lists)
                assert (found.only is None) and await interest._only_written_to(
                    db, here.tenant_id, lists
                ) == (None, found)
                return set(found.but)

            async with here.desk("admin") as desk:
                lists = await interest._lists(desk)
            sessions = here.here.setup.sessions
            async with sessions() as db, db.begin():
                line = _line(here, plain, "stage", NOW, stage="interested", step=OFFER)
                db.add(line)
                await db.flush()
                assert plain in await but(db)
                line.data = {**line.data, "by_app": own}
                await db.flush()
                assert plain not in await but(db)
                line.data = {"stage": "interested", "step": OFFER}
                await db.flush()
                assert plain in await but(db)
                line.data = {"stage": "interested", "step": OFFER, "by_app": own}
            assert await _agrees(here, fewer="but") == {again, plain, *more}

    run(exercise())


def test_a_letter_is_not_interest(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, monkeypatch, uuid4()) as here:
            await here.people("sales", "main", 16, first=10_000)
            await _stages(here)
            before = await _interested(here)
            assert all(count for name, count in before.items() if name != "sources"), before
            letters = await _letters(here, LETTERS)
            assert await _interested(here) == before
            assert await _agrees(here, fewer="but") == set(letters)

            page = await here.ask(
                "admin", "/leads", scope="team", contact="no_reply", search="letter"
            )
            assert page.status_code == 200, page.text
            assert page.json()["total"] == LETTERS
            assert all(row["no_reply"] for row in page.json()["leads"])
            # What a person moved themselves is their word, whatever the stage says.
            sent = await _letters(here, 1, by_person=True)
            one = {name: count + 1 for name, count in before.items()}
            assert await _interested(here) == one
            row = (await here.ask("admin", f"/leads/{sent[0]}")).json()["lead"]
            assert "no_reply" not in row

            number, sender = uuid4(), uuid4()
            await _add(
                here,
                LeadOutreachSender(
                    id=sender,
                    tenant_id=here.tenant_id,
                    key="fictional-mails",
                    label="Fictional mails",
                    kind="automation",
                    channels=["email"],
                    lead_defaults={},
                    guard_mode="report",
                    status="active",
                    revision=1,
                    created_at=NOW,
                    updated_at=NOW,
                ),
                LeadWhatsAppNumber(
                    id=number,
                    tenant_id=here.tenant_id,
                    waba_id="1000000041",
                    phone_number_id="20041",
                    display_number="+91 20041",
                    token={},
                    config={},
                    connected_by_person_id=here.admin,
                    status="active",
                    created_at=NOW,
                    updated_at=NOW,
                ),
            )

            def wrote(lead: UUID, words: str) -> LeadWhatsAppMessage:
                return LeadWhatsAppMessage(
                    id=uuid4(),
                    tenant_id=here.tenant_id,
                    number_id=number,
                    lead_id=lead,
                    wa_id="919700000041",
                    direction="in",
                    wamid=f"wamid.{uuid4()}",
                    kind="text",
                    body=words,
                    status="received",
                    meta_time=NOW,
                    created_at=NOW,
                )

            def answered(lead: UUID, *, stop: bool) -> LeadTouchReply:
                return LeadTouchReply(
                    id=uuid4(),
                    tenant_id=here.tenant_id,
                    lead_id=lead,
                    sender_id=sender,
                    channel="email",
                    kind="text",
                    excerpt="Please send the price" if not stop else "STOP",
                    opt_out=stop,
                    received_at=NOW,
                    created_at=NOW,
                )

            signs: dict[str, tuple[Any, int]] = {
                "a missed call": (
                    lambda lead: _line(
                        here, lead, "call", NOW, direction="missed", via="phone", duration_seconds=0
                    ),
                    0,
                ),
                "a STOP": (lambda lead: wrote(lead, "STOP"), 0),
                "a STOP by mail": (lambda lead: answered(lead, stop=True), 0),
                "a reply": (lambda lead: answered(lead, stop=False), 1),
                "a message": (lambda lead: wrote(lead, "Send me the price"), 1),
                "a call they answered": (
                    lambda lead: _line(
                        here,
                        lead,
                        "call",
                        NOW,
                        direction="outgoing",
                        via="phone",
                        duration_seconds=74,
                        connected=True,
                    ),
                    1,
                ),
                "a click to pay": (
                    lambda lead: _line(
                        here, lead, "edited", NOW, **{interest.SIGNAL: interest.PAY_CLICK}
                    ),
                    1,
                ),
            }
            now = one
            for (what, (sign, more)), lead in zip(signs.items(), letters, strict=False):
                await _add(here, sign(lead))
                now = {name: count + more for name, count in now.items()}
                assert await _interested(here) == now, what
                assert (lead in await _agrees(here, fewer="but")) == (not more), what
                page = await here.get("admin", f"/leads/{lead}")
                told = [event.get("signal") for event in page["events"]]
                # The lead's page names the click, and says nothing new of any other line.
                assert [name for name in told if name] == (
                    [interest.PAY_CLICK] if what == "a click to pay" else []
                )

            # A person marks one: it counts from that moment.
            async with here.desk("seller") as desk:
                lead = await desk._lead(letters[-1])
                await desk.move(
                    lead.id,
                    StageMove(
                        command_id=uuid4(),
                        expected_revision=lead.revision,
                        step="interested",
                        next_action_at=NOW + timedelta(days=1),
                    ),
                )
            marked = await _interested(here)
            assert marked["list"] == now["list"] + 1
            assert marked["report now"] == now["report now"] + 1

    run(exercise())


def test_the_same_door_a_program_uses(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The move itself, as an app sends it, reads as the rows above do; and a stage that says
    what they did, not what we did, counts as it always has."""

    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, monkeypatch, uuid4()) as here:
            await here.people("sales", "main", 16, first=10_000)
            await _stages(here)

            async def by_app(number: int, step: str) -> None:
                async with here.desk("admin") as desk:
                    lead = await desk._lead(here.lead_id("sales", number))
                    await desk.move(
                        lead.id,
                        StageMove(
                            command_id=uuid4(),
                            expected_revision=lead.revision,
                            step=step,
                            next_action_at=NOW + timedelta(days=1),
                            via="api",
                        ),
                        by_app={"label": "Own system"},
                    )

            async with here.here.setup.sessions() as db, db.begin():
                # Nobody spoke to these two: no answered call in their history.
                for number in (0, 8):
                    await db.execute(
                        delete(LeadEvent).where(
                            LeadEvent.lead_id == here.lead_id("sales", number),
                            LeadEvent.kind == "call",
                        )
                    )
            before = (await _interested(here))["list"]
            await by_app(0, OFFER)
            assert (await _interested(here))["list"] == before
            await by_app(8, "interested")
            assert (await _interested(here))["list"] == before + 1

    run(exercise())


def test_what_names_our_own_act() -> None:
    assert interest.of([("main", journeys.default_journey())]).plain
    acts = {
        profile.id: interest.our_act(
            journeys.Journey(
                1,
                None,
                tuple(
                    journeys.Stage(item.key, item.label, item.kind, item.milestone)
                    for item in profile.stages
                ),
            )
        )
        for profile in templates.TEMPLATES
    }
    assert acts["b2b_services"] == ("proposal_sent",)
    assert acts["insurance"] == ("quote_shared",)
    assert acts["clinic"] == ()
