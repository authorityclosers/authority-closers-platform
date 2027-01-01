"""The AI leads a chat to the next step, on PostgreSQL, with Meta and the model faked: the visit
is written on the lead by this program, the seller hears of it, and nothing goes twice.

Every name and number is made up."""

from calendar import MONDAY, SATURDAY
from dataclasses import replace
from datetime import UTC, datetime, time, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import select, update

from ac_platform.lead_desk.ai_replies import closing, rules, runner, service
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadMeeting,
    LeadTask,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.whatsapp import cloud, things
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.test_ai_replies_trust_postgresql import NUMBER, World, live
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)
from tests.database.test_lead_desk_ai_replies_postgresql import CALLER
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud
from tests.unit.lead_desk_ai_replies.businesses import HOMES

LEADS = replace(HOMES, reach="leads")
Fixture = Any


async def _tap_send(self: Any, *_: Any, **more: Any) -> str:
    FakeCloud.sent.append({"what": "interactive", **more})
    return f"wamid.TAP{len(FakeCloud.sent)}"


@pytest.fixture(autouse=True)
def buttons(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(FakeCloud, "send_interactive", _tap_send, raising=False)


def _model(world: Any, **answer: Any) -> None:
    world.model.answer = {"handoff": False, "reason": "ok", **answer}


async def _start(world: Any, trade: str | None = "property", *, weekday: int | None = None) -> None:
    """Eleven in India on an upcoming day, in a company that lets the AI lead."""
    await world.configure(LEADS)
    async with world.setup.sessions() as db, db.begin():
        from ac_platform.lead_desk.models import LeadDeskSettings

        row = await db.scalar(select(LeadDeskSettings))
        if trade is not None:
            answers = {"sells": {"state": "typed", "value": {"trade": trade}}}
            row.config = {**row.config, "company_profile": {"answers": answers}}
    day = (datetime.now(IST) + timedelta(days=1)).date()
    if weekday is not None:
        day += timedelta(days=(weekday - day.weekday()) % 7)
    world.now = datetime.combine(day, time(11), tzinfo=IST).astimezone(UTC)


async def _taps(world: World, at: datetime) -> None:
    world.later(seconds=5)
    world.count += 1
    said = cloud.Inbound(
        NUMBER,
        CALLER,
        f"wamid.IN{world.count}",
        "interactive",
        closing.button(at, "en"),
        {cloud.CHOICE: closing.time_id(at)},
        world.now,
        None,
    )
    async with world.setup.sessions() as db, db.begin():
        await whatsapp.receive(db, cloud.Delivery(inbound=[said]), now=world.now)


async def _all(world: Any, table: Any) -> list[Any]:
    async with world.setup.sessions() as db:
        return list((await db.scalars(select(table).order_by(table.created_at))).all())


async def _ours(world: Any) -> list[LeadWhatsAppMessage]:
    return [row for row in await _all(world, LeadWhatsAppMessage) if row.direction == "out"]


async def _offer(world: Any) -> tuple[datetime, datetime]:
    _model(world, reply="Yes, every day.", step="offer")
    await world.writes("whatsapp", "Can I come for a site visit?")
    await world.tick()
    sent = (await _ours(world))[-1]
    items = (sent.media or {})["options"]["items"]
    first, second = (closing.time_of(one["id"]) for one in items)
    assert first is not None and second is not None
    return first, second


def test_from_a_question_to_a_visit_on_the_lead(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        first, second = await _offer(world)
        sent = (await _ours(world))[-1]
        assert sent.kind == "interactive" and first < second
        assert closing.spoken(first, "en") in sent.body and "PERSON" in sent.body
        assert "AI assistant of Fictional Homes" in sent.body

        asked = len(world.model.asked)
        await _taps(world, second)
        await world.tick()
        await world.tick()
        assert len(world.model.asked) == asked  # the model has no part in it
        meetings = await _all(world, LeadMeeting)
        assert [(m.starts_at, m.mode, m.status) for m in meetings] == [
            (second, "in_person", "scheduled")
        ]
        assert meetings[0].host_person_id == world.ids.seller
        ours = await _ours(world)
        assert len(ours) == 2  # one answer to each message, never two
        assert ours[-1].body.startswith(f"Done. Your visit is on {closing.spoken(second, 'en')}.")
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None and lead.next_action_at == second
        bell = await world.bell(world.ids.seller)
        assert [one.title for one in bell] == ["Asha Fictional: a time is set"]
        assert closing.spoken(second, "en") in bell[0].body

        # What stands is not moved by the AI: another time is a person's.
        await world.writes("whatsapp", "Can I come on Monday at 5 pm instead?")
        await world.tick()
        assert (await world.rows())[-1].reason == "time"
        assert len(await _all(world, LeadMeeting)) == 1

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_call_is_a_follow_up_and_an_older_one_stays(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world, trade=None)
        before = world.now + timedelta(days=9)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Lead).where(Lead.id == world.ids.asha).values(next_action_at=before)
            )
        _model(world, reply="Sure.", step="offer")
        await world.writes("whatsapp", "Is the 2 BHK ready to move in?")
        await world.tick()
        first, _ = closing.load({**await _line(world, "offered"), "does": "offer"}).times  # type: ignore[union-attr]
        await _taps(world, first)
        await world.tick()
        tasks = await _all(world, LeadTask)
        assert sorted((t.kind, t.starts_at) for t in tasks) == [
            ("call_back", first),
            ("call_back", before),
        ]
        assert (await _ours(world))[-1].body.startswith("Done. We call you on ")
        assert await _all(world, LeadMeeting) == []

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("channel", ["whatsapp", "instagram", "messenger"])
def test_a_time_they_speak_against_is_never_written_down(
    channel: str, postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        # A model that says "Done" by itself, and one that offers.
        for reply, step in (("Done, it is booked.", "none"), ("Sure.", "offer")):
            _model(world, reply=reply, step=step)
            for said in (
                "I want a visit, tomorrow at 11 is difficult",
                "Can I visit? Not sure yet",
                "kal 11 baje dekhta hoon",
                "11 am is too early",
            ):
                await world.writes(channel, said)
                await world.tick()
        assert await _all(world, LeadMeeting) == []
        assert await _all(world, LeadTask) == []
        steps = [row.data.get("ai_step") for row in await _all(world, LeadEvent)]
        assert "set" not in steps

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_words_changed_before_the_answer_goes_are_read_again(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world, weekday=MONDAY)
        await _offer(world)
        sent, send = len(await _ours(world)), runner._send

        async def changed(db: Any, client: Any, lead: Any, row: Any, **more: Any) -> str:
            assert closing.books(row.sample)  # it was a plain yes when it was read
            await db.execute(
                update(LeadWhatsAppMessage)
                .where(LeadWhatsAppMessage.id == row.message_id)
                .values(body="Tomorrow 11 is difficult")
            )
            return await send(db, client, lead, row, **more)

        monkeypatch.setattr(runner, "_send", changed)
        await world.writes("whatsapp", "Tomorrow 11 works")
        await world.tick()
        last = (await world.rows())[-1]
        assert (last.outcome, last.reason, last.draft) == ("handoff", "time", None)
        assert await _all(world, LeadMeeting) == []
        assert not any("Done" in (one.body or "") for one in (await _ours(world))[sent:])

    live(postgres_harness, tmp_path, monkeypatch, story)


async def _line(world: Any, step: str) -> dict[str, Any]:
    lines = [row.data for row in await _all(world, LeadEvent) if row.data.get("ai_step") == step]
    assert lines, step
    return dict(lines[-1])


def test_a_time_the_seller_filled_meanwhile_is_not_given_away(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        first, _ = await _offer(world)
        async with world.setup.sessions() as db, db.begin():
            db.add(
                LeadMeeting(
                    id=uuid4(),
                    tenant_id=world.ids.tenant,
                    lead_id=world.ids.ravi,
                    revision=1,
                    status="scheduled",
                    starts_at=first,
                    duration_minutes=30,
                    mode="in_person",
                    host_person_id=world.ids.seller,
                    created_by_person_id=world.ids.seller,
                    created_at=world.now,
                    updated_at=world.now,
                )
            )
        await _taps(world, first)
        await world.tick()
        assert len(await _all(world, LeadMeeting)) == 1
        body = (await _ours(world))[-1].body
        assert body.startswith("That time is not free any more.")
        assert closing.spoken(first, "en") not in body

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_yes_becomes_a_card_and_the_ai_is_silent_after(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        _model(world, reply="", step="agree", agreed=["3 BHK", "Ready to move in", "Rs 92 lakh"])
        await world.writes("whatsapp", "I want to buy the 3 BHK now")
        await world.tick()
        assert "- 3 BHK\n- Ready to move in\nIs this right?" in (await _ours(world))[-1].body
        await world.writes("whatsapp", "Yes, right")
        await world.tick()
        assert ((await world.rows())[-1].outcome, (await world.rows())[-1].reason) == (
            "handoff",
            "close",
        )
        note = (await _line(world, "close"))["note"]
        assert note == "Ready to close. They said yes to this:\n- 3 BHK\n- Ready to move in"
        bell = await world.bell(world.ids.seller)
        assert bell[-1].title == "Ready to close: Asha Fictional"
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None and lead.stage != "won"
        sent = len(await _ours(world))
        await world.writes("whatsapp", "How long does the paper work take?")
        await world.tick()
        assert len(await _ours(world)) == sent  # a person has the chat now

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_silence_gets_one_more_message_the_same_day_and_never_two(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        await _offer(world)
        sent = len(await _ours(world))
        world.later(hours=1)
        await world.tick()
        assert len(await _ours(world)) == sent  # not yet
        world.later(hours=1, minutes=5)
        await world.tick()
        ours = await _ours(world)
        assert len(ours) == sent + 1 and ours[-1].body.startswith("Both times are still free:")
        for _ in range(3):
            world.later(hours=2)
            await world.tick()
        assert len(await _ours(world)) == sent + 1

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("why", ["later", "wrote", "phoned", "evening", "answers"])
def test_no_second_message_after_a_later_a_person_or_in_the_evening(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, why: str
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        if why == "evening":
            world.later(hours=7)  # six in the evening: two hours later is too late
        if why == "answers":
            await world.configure(HOMES)
        _model(world, reply="Yes, covered. Do you have one car?", step="ask")
        await world.writes("whatsapp", "Is there parking?")
        await world.tick()
        if why == "later":
            _model(world, reply="Of course, thank you. When?", step="ask")
            await world.writes("whatsapp", "I will tell you later")
            await world.tick()
            # The one small step, with a day; nothing runs after them behind it.
            last = (await _ours(world))[-1].body or ""
            assert last.startswith("Of course, thank you. A short, free call can")
            assert closing.is_small_step(last)
        if why == "wrote":
            await world.phone_writes("Hello, Priya here.")
        if why == "phoned":
            async with world.setup.sessions() as db, db.begin():
                db.add(
                    LeadEvent(
                        id=uuid4(),
                        tenant_id=world.ids.tenant,
                        lead_id=world.ids.asha,
                        kind="call",
                        actor_person_id=world.ids.seller,
                        data={},
                        created_at=world.now + timedelta(minutes=1),
                    )
                )
        sent = len(await _ours(world))
        world.later(hours=2, minutes=5)
        await world.tick()
        assert len(await _ours(world)) == sent, why

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_nothing_of_a_meta_lead_form_reaches_the_model(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Lead)
                .where(Lead.id == world.ids.asha)
                .values(
                    source="meta",
                    name="Zubeda Formname",
                    city="Formcity",
                    company="Formbudget eighty lakh",
                )
            )
        _model(world, reply="Yes, covered. Do you have one car?", step="ask")
        await world.writes("whatsapp", "Is there parking?")
        await world.tick()
        system, user = world.model.asked[-1]
        for secret in ("Zubeda", "Formname", "Formcity", "Formbudget", "How far they are"):
            assert secret not in system + user
        assert "Lead's first name: unknown" in user and "Now it is" in user

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_page_sets_how_far_the_ai_may_go_and_an_older_page_keeps_it(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        from tests.database.test_lead_desk_ai_replies_postgresql import WRITE

        path = "/v1/lead-desk/ai-replies/settings"
        assert (await world.http.get(path)).json()["reach"] == "answers"
        # A company that runs on Auto already stays on it, whatever it was taught.
        body = {"mode": "auto", "about": "Flats in Fictional Nagar."}
        put = await world.http.put(path, json={**body, "reach": "leads"}, headers=WRITE)
        assert put.status_code == 200 and put.json()["reach"] == "leads"
        put = await world.http.put(path, json=body, headers=WRITE)
        assert put.json()["reach"] == "leads"
        bad = await world.http.put(path, json={**body, "reach": "all"}, headers=WRITE)
        assert bad.status_code == 422
        assert rules.read({}).reach == "answers"

    live(postgres_harness, tmp_path, monkeypatch, story)


async def _drafted(world: Any, at: datetime) -> Any:
    """They tapped ``at`` and the answer that books it is ready, but not sent yet."""
    from ac_platform.lead_desk.ai_replies import runner
    from ac_platform.lead_desk.models import LeadAiReply

    await _taps(world, at)
    async with world.setup.sessions() as db, db.begin():
        await runner.claim(db, now=world.now)
    async with world.setup.sessions() as db, db.begin():
        row = (
            await db.scalars(select(LeadAiReply).order_by(LeadAiReply.created_at.desc()).limit(1))
        ).one()
        if row.outcome == "queued":
            from ac_platform.lead_desk.ai_replies import service

            ready = await service.prepare_row(db, row, now=world.now)
            assert ready is not None
            result = service.decide(ready)
            assert result is not None
            service.apply(row, ready, result, now=world.now)
        assert row.outcome == "drafted" and row.sample and '"book"' in row.sample
        return row.id


@pytest.mark.parametrize("why", ["late", "answers", "suggest", "planned"])
def test_a_confirming_line_never_goes_without_its_visit(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, why: str
) -> None:
    async def story(world: Any) -> None:
        from ac_platform.lead_desk.ai_replies import service

        await _start(world)
        first, second = await _offer(world)
        await _drafted(world, first)
        if why == "late":
            world.later(minutes=11)
        if why == "answers":
            await world.configure(HOMES)
        if why == "suggest":
            await world.configure(replace(LEADS, mode="suggest"))
        if why == "planned":
            async with world.setup.sessions() as db, db.begin():
                db.add(
                    LeadMeeting(
                        id=uuid4(),
                        tenant_id=world.ids.tenant,
                        lead_id=world.ids.asha,
                        revision=1,
                        status="scheduled",
                        starts_at=second + timedelta(days=2),
                        duration_minutes=30,
                        mode="in_person",
                        host_person_id=world.ids.seller,
                        created_by_person_id=world.ids.seller,
                        created_at=world.now,
                        updated_at=world.now,
                    )
                )
        await world.tick()
        assert not [row for row in await _ours(world) if (row.body or "").startswith("Done.")]
        row = (await world.rows())[-1]
        assert row.outcome == "handoff" and row.draft is None
        meetings = await _all(world, LeadMeeting)
        assert [one.starts_at for one in meetings] == (
            [second + timedelta(days=2)] if why == "planned" else []
        )
        async with world.setup.sessions() as db:
            ready = await service.prepare_row(db, row, now=world.now)
            assert ready is not None and await service.ready_draft(db, ready) is None

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_seller_hears_when_the_confirming_line_did_not_go(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        from ac_platform.lead_desk.ai_replies import runner
        from ac_platform.lead_desk.store import DeskError

        await _start(world)
        first, _ = await _offer(world)

        async def refuse(*_: Any, **__: Any) -> None:
            raise DeskError(409, "WhatsApp isn't connected.")

        monkeypatch.setattr(runner, "send_on_channel", refuse)
        await _taps(world, first)
        await world.tick()
        assert len(await _all(world, LeadMeeting)) == 1
        bodies = [one.body for one in await world.bell(world.ids.seller)]
        assert any("did not reach them" in body for body in bodies)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_no_time_is_offered_on_a_day_the_seller_is_away(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        from ac_platform.lead_desk.models import LeadAvailability

        await _start(world)
        first, _ = await _offer(world)
        away = first.astimezone(IST).date()
        async with world.setup.sessions() as db, db.begin():
            db.add(
                LeadAvailability(
                    tenant_id=world.ids.tenant,
                    person_id=world.ids.seller,
                    status="on_leave",
                    starts_on=max(away, world.now.astimezone(IST).date() + timedelta(days=1)),
                    ends_on=away + timedelta(days=3),
                    revision=1,
                    command_id=uuid4(),
                    actor_person_id=world.ids.seller,
                    created_at=world.now,
                )
            )
        world.later(minutes=1)
        again, _ = await _offer(world)
        day = again.astimezone(IST).date()
        assert day == world.now.astimezone(IST).date() or day > away + timedelta(days=3)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_two_chats_never_get_the_same_hour_of_one_seller(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        import asyncio

        from ac_platform.lead_desk.ai_replies import booking

        await _start(world)
        at = (await _offer(world))[0]

        async def one(lead_id: Any) -> bool:
            from ac_platform.lead_desk.ai_replies import service

            async with world.setup.sessions() as db, db.begin():
                lead = await db.get(Lead, lead_id)
                assert lead is not None
                config = (await service_config(db)) or {}
                talk = await booking.talk(db, lead, "whatsapp", config, choice=None, now=world.now)
                await asyncio.sleep(0.3)  # both have looked before either writes
                talk = await booking.held(db, lead, talk)
                if not talk.free(at, "visit"):
                    return False
                desk = service.system_desk(db, lead, world.now)
                await booking.book(desk, lead, "whatsapp", "visit", at)
                await asyncio.sleep(0.3)
                return True

        async def service_config(db: Any) -> Any:
            from ac_platform.lead_desk.models import LeadDeskSettings

            return (await db.scalar(select(LeadDeskSettings))).config

        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).values(owner_person_id=world.ids.seller))
        done = await asyncio.gather(one(world.ids.asha), one(world.ids.ravi))
        assert sorted(done) == [False, True]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_request_for_a_sunday_call_does_not_book_the_seller(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world, weekday=SATURDAY)
        await world.writes("whatsapp", "udya 12 la call kara")
        await world.tick()
        await world.tick()
        assert await _all(world, LeadTask) == []
        assert await _all(world, LeadMeeting) == []
        [sent] = await _ours(world)
        assert "12:00 pm la call karu" not in sent.body
        assert not closing.books((await world.rows())[-1].sample)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_time_in_their_own_words_stands_on_the_lead(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world, weekday=MONDAY)
        asked = len(world.model.asked)
        await world.writes("whatsapp", "udya 12 la call kara")
        await world.tick()
        await world.tick()
        assert len(world.model.asked) == asked  # no model has a part in it
        noon = (world.now.astimezone(IST) + timedelta(days=1)).replace(
            hour=12, minute=0, second=0, microsecond=0
        )
        tasks = await _all(world, LeadTask)
        assert [(t.kind, t.starts_at) for t in tasks] == [("call_back", noon.astimezone(UTC))]
        [sent] = await _ours(world)
        assert "Aamhi tumhala" in sent.body and "12:00 pm la call karu" in sent.body
        bell = await world.bell(world.ids.seller)
        assert [one.title for one in bell] == ["Asha Fictional: a time is set"]

    live(postgres_harness, tmp_path, monkeypatch, story)


async def _keeps_pay(world: Any, words: str) -> None:
    from ac_platform.lead_desk.models import LeadDeskSettings

    async with world.setup.sessions() as db, db.begin():
        row = await db.scalar(select(LeadDeskSettings))
        row.config = {**row.config, things.KEY: [{"id": "pay", "text": words}]}


def test_a_buyer_who_wants_to_pay_gets_the_way_and_a_person(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        await _keeps_pay(world, "UPI: fictional.homes@examplebank")
        await world.writes("whatsapp", "How do I pay the token?")
        await world.tick()
        [sent] = await _ours(world)
        assert "UPI: fictional.homes@examplebank" in sent.body
        assert "Our team will write to you here" in sent.body
        assert (await world.rows())[-1].reason == "promise"
        assert len(await world.bell(world.ids.seller)) == 1
        assert world.model.asked == []

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_who_wants_to_pay_without_a_ready_way_is_told_and_a_person_called(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        await world.writes("whatsapp", "I want to pay the token")
        await world.tick()
        [sent] = await _ours(world)
        assert "will write to you here with the next step" in sent.body
        titles = [one.title for one in await world.bell(world.ids.seller)]
        assert "Ready to close: Asha Fictional" in titles

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("who", ["ai", "person"])
def test_a_hand_over_is_told_once_and_never_after_a_person(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, who: str
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        if who == "person":
            await world.writes("whatsapp", "Hello, is anybody there?")
            await world.phone_writes("Hello, Priya here.")
        before = len(await _ours(world))
        world.model.answer = service.ModelUnavailable("failed", "down")
        await world.writes("whatsapp", "Which bank do you work with?")
        await world.tick()
        ours = await _ours(world)
        if who == "person":
            assert len(ours) == before
            return
        assert len(ours) == before + 1 and "will read it and write to you here" in ours[-1].body
        world.later(minutes=2)
        await world.writes("whatsapp", "And is there a lift?")
        await world.tick()
        assert len(await _ours(world)) == before + 1  # not twice

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_at_the_cap_they_hear_that_a_person_writes(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _start(world)
        await world.admin(cap_inr=0)
        await world.writes("whatsapp", "Which bank do you work with?")
        await world.tick()
        assert await _ours(world) == []
        world.later(minutes=9)
        await world.tick()
        [sent] = await _ours(world)
        assert "will read it and write to you here" in sent.body

    live(postgres_harness, tmp_path, monkeypatch, story)
