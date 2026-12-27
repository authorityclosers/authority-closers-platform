"""One memory for the AI that answers, on PostgreSQL with Meta and the model faked: what a chat
told comes back with the next answer, a person puts it right or deletes it, two changes at one
moment both count, and nobody else's lead, company or owner-only answer is ever in it.

Every name and number is made up."""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.ask_dipak import founders_brain
from ac_platform.call_data import engine, facts
from ac_platform.lead_desk import deletion, merging
from ac_platform.lead_desk.ai_replies import (
    asked,
    cli,
    from_calls,
    knows,
    memory,
    memory_store,
    prompt,
    rules,
    runner,
    service,
)
from ac_platform.lead_desk.contracts import MergeLeads
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadEvent,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.store import DeskError
from ac_platform.tenancy.models import Membership
from tests.database.test_ai_replies_trust_postgresql import live
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE
from tests.unit.lead_desk_ai_replies.businesses import HOMES

Fixture = Any
BASE = "/v1/lead-desk"
KNOWS = f"{BASE}/ai-replies/knows"
GOOD = {"reply": "Yes, every day 10am to 7pm.", "handoff": False, "reason": "ok"}
WISH = "wants | 3 BHK Wakad | 3 BHK chahiye Wakad me"
Story = Callable[[Any], Awaitable[None]]


@pytest.fixture
def play(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Callable[[Story], None]:
    return lambda story: live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.fixture(autouse=True)
def calls_offered(monkeypatch: pytest.MonkeyPatch) -> None:
    """The part made from phone calls isn't offered yet; its own rules are tried here."""
    monkeypatch.setattr(knows, "OFFERED", frozenset(knows.SOURCES))


async def uses(world: Any, **sources: Any) -> None:
    async with world.setup.sessions() as db, db.begin():
        await db.execute(
            update(LeadDeskSettings).values(
                config={
                    rules.KEY: {**rules.as_config(HOMES), "mode": "auto"},
                    founders_brain.FLAG: True,
                    knows.KEY: sources,
                }
            )
        )


async def role(world: Any, value: str) -> None:
    async with world.setup.sessions() as db, db.begin():
        await db.execute(
            update(Membership).where(Membership.person_id == world.ids.me).values(role=value)
        )


async def card(world: Any, lead: UUID | None = None, status: int = 200) -> Any:
    found = await world.http.get(f"{BASE}/leads/{lead or world.ids.asha}/ai-memory")
    assert found.status_code == status, found.text
    return found.json()


async def send(world: Any, method: str, path: str, body: Any, status: int = 200) -> Any:
    found = await world.http.request(method, path, json=body, headers=WRITE)
    assert found.status_code == status, found.text
    return found.json()


async def lines(world: Any, lead: UUID | None = None) -> list[dict[str, Any]]:
    async with world.setup.sessions() as db:
        rows = await db.scalars(
            select(LeadEvent).where(
                LeadEvent.lead_id == (lead or world.ids.asha),
                LeadEvent.data[memory_store.KEY].as_string().is_not(None),
            )
        )
        return [dict(row.data) for row in rows.all()]


async def tells(world: Any, words: str, *heard: str) -> None:
    """They write, and the model answers with what it heard."""
    world.model.answer = {**GOOD, "heard": list(heard)}
    await world.writes("whatsapp", words)
    await world.tick()


def test_what_a_chat_told_is_in_the_next_answer(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world, chats=True)
        await tells(world, "3 BHK chahiye Wakad me", WISH, "budget | 90 lakh | budget 90 lakh")
        first = world.model.asked[-1]
        assert '"heard"' in first[0] and "What this lead said earlier" not in first[1]
        assert [one["value"] for one in await lines(world)] == ["3 BHK Wakad"]

        await tells(world, "Sunday ko site khuli hai?")
        assert '- Wants: "3 BHK Wakad"' in world.model.asked[-1][1]
        assert "90 lakh" not in world.model.asked[-1][1]

        shown = await card(world)
        assert shown["on"] is True
        assert [
            (one["label"], one["value"], one["words"], one["by"]) for one in shown["facts"]
        ] == [("Wants", "3 BHK Wakad", "3 BHK chahiye Wakad me", None)]
        # It is no line of what happened with the lead.
        async with world.setup.sessions() as db:
            detail = await world.desk(db, world.ids.me, "admin").detail(world.ids.asha)
            assert not [one for one in detail.events if one.kind == "suggestion"]

    play(story)


def test_nothing_is_kept_or_asked_until_the_owner_switches_it_on(
    play: Callable[[Story], None],
) -> None:
    async def story(world: Any) -> None:
        await uses(world)
        await tells(world, "3 BHK chahiye Wakad me", WISH)
        assert '"heard"' not in world.model.asked[-1][0] and await lines(world) == []
        shown = await card(world)
        assert shown["on"] is False and shown["facts"] == []

    play(story)


def test_a_person_puts_it_right_and_deletes_it(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world, chats=True)
        await tells(world, "3 BHK chahiye Wakad me", WISH)
        one = (await card(world))["facts"][0]
        path = f"{BASE}/leads/{world.ids.asha}/ai-memory/{one['id']}"
        old = {"value": "2 BHK Baner", "seen": "something else"}
        assert (await send(world, "PUT", path, old, 409))["detail"] == memory_store.CHANGED
        for bad in ("", "x" * 81, "x" * 9_000, "Call 98765 43210", "Hindu family", None, 5):
            await send(world, "PUT", path, {"value": bad, "seen": one["value"]}, 422)
        put = await send(world, "PUT", path, {"value": "2 BHK Baner", "seen": one["value"]})
        assert put["facts"][0]["value"] == "2 BHK Baner" and put["facts"][0]["by"]
        world.sync()
        odd = f"{BASE}/leads/{world.ids.asha}/ai-memory/not-a-line"
        await send(world, "PUT", odd, {"value": "2 BHK", "seen": "x"}, 422)
        await send(world, "PUT", path, {"value": "2 BHK", "seen": "x", "more": 1}, 422)
        # The same message heard again doesn't bring the old value back.
        await tells(world, "Sunday ko khula?", WISH)
        assert (await card(world))["facts"][0]["value"] == "2 BHK Baner"

        gone = await send(world, "POST", f"{path}/forget", {"seen": "2 BHK Baner"})
        assert gone["facts"] == []
        assert "BHK" not in str(await lines(world))
        world.sync()
        await tells(world, "Aur parking?", WISH)
        assert (await card(world))["facts"] == []
        await tells(world, "ab 4 BHK chahiye", "wants | 4 BHK | ab 4 BHK chahiye")
        assert [x["value"] for x in (await card(world))["facts"]] == ["4 BHK"]
        await send(world, "POST", f"{path}/forget", {"seen": "2 BHK Baner"}, 404)

    play(story)


def test_who_sees_and_changes_it(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world, chats=True)
        await tells(world, "3 BHK chahiye Wakad me", WISH)
        one = (await card(world))["facts"][0]
        path = f"{BASE}/leads/{world.ids.asha}/ai-memory/{one['id']}"
        # A line belongs to its lead alone, and a lead that isn't here has none.
        other = f"{BASE}/leads/{world.ids.ravi}/ai-memory/{one['id']}"
        await send(world, "PUT", other, {"value": "x", "seen": one["value"]}, 404)
        await card(world, uuid4(), 404)
        # A seller sees and changes their own leads, and nobody else's.
        await role(world, "member")
        await card(world, status=403)
        await send(world, "POST", f"{path}/forget", {"seen": one["value"]}, 403)
        assert (await world.http.get(KNOWS)).status_code == 403
        async with world.setup.sessions() as db, db.begin():
            await db.execute(
                update(Lead).where(Lead.id == world.ids.asha).values(owner_person_id=world.ids.me)
            )
        assert (await card(world))["facts"][0]["value"] == "3 BHK Wakad"
        assert (await send(world, "POST", f"{path}/forget", {"seen": one["value"]}))["facts"] == []
        # The switches are the owner's and the admins'; a manager only reads them.
        await send(world, "PUT", KNOWS, {"source": "calls", "on": True}, 403)
        await role(world, "manager")
        assert (await world.http.get(KNOWS)).json()["canChange"] is False
        await send(world, "PUT", KNOWS, {"source": "calls", "on": True}, 403)
        await send(world, "PUT", f"{KNOWS}/answers/q022", {"told": False}, 403)

    play(story)


def test_another_company_has_nothing_of_it(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world, chats=True)
        await tells(world, "3 BHK chahiye Wakad me", WISH)
        async with world.setup.sessions() as db:
            theirs = world.desk(db, world.ids.me, "admin")
            theirs.tenant_id = uuid4()
            with pytest.raises(DeskError) as refused:
                await service.lead_for(theirs, world.ids.asha)
            assert refused.value.status == 404
            lead = await db.get(Lead, world.ids.asha)
            db.expunge(lead)
            lead.tenant_id = uuid4()
            assert await memory_store.load(db, lead) == memory.Card()
            assert await from_calls.part(db, lead, on=True) == from_calls.NOTHING

    play(story)


def test_two_at_one_moment_both_count(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world, chats=True)
        await world.writes("whatsapp", "3 BHK chahiye Wakad me, budget 80 lakh")
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            ready = await service.prepare(db, lead, "whatsapp", now=world.now)

        async def keeps(*heard: str) -> None:
            async with world.setup.sessions() as db, db.begin():
                lead = await db.get(Lead, world.ids.asha)
                await memory_store.keep(db, lead, heard, ready.turns, now=world.now)
                await asyncio.sleep(0.05)

        await asyncio.gather(
            keeps(WISH),
            keeps("budget | 80 lakh | budget 80 lakh"),
            keeps(WISH),
            keeps("budget | 80 lakh | budget 80 lakh"),
        )
        assert sorted(one["value"] for one in await lines(world)) == ["3 BHK Wakad", "80 lakh"]

        # An answer and a person at one moment: the person's word stands.
        one = next(x for x in (await card(world))["facts"] if x["label"] == "Budget")
        path = f"{BASE}/leads/{world.ids.asha}/ai-memory/{one['id']}"
        put = send(world, "PUT", path, {"value": "70 lakh", "seen": "80 lakh"})
        await asyncio.gather(put, keeps("budget | 80 lakh | budget 80 lakh"))
        budgets = [x["value"] for x in await lines(world) if x[memory_store.KEY] == "budget"]
        assert budgets == ["70 lakh"]

    play(story)


def test_it_stays_small(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world, chats=True)
        for n in range(12):
            await world.writes("whatsapp", f"thing number {n} is a worry")
            async with world.setup.sessions() as db, db.begin():
                lead = await db.get(Lead, world.ids.asha)
                ready = await service.prepare(db, lead, "whatsapp", now=world.now)
                heard = [f"doubt | thing number {n} | thing number {n} is a worry"]
                await memory_store.keep(db, lead, heard, ready.turns, now=world.now)
        assert len(await lines(world)) == memory.SEVERAL["doubt"]

    play(story)


def test_a_message_taken_back_takes_its_memory_along(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world, chats=True)
        await tells(world, "3 BHK chahiye Wakad me", WISH)
        async with world.setup.sessions() as db, db.begin():
            row = await db.scalar(
                select(LeadWhatsAppMessage).where(LeadWhatsAppMessage.direction == "in")
            )
            row.media = {**(row.media or {}), "deleted": world.now.isoformat()}
            await db.flush()
            lead = await db.get(Lead, world.ids.asha)
            assert (await memory_store.load(db, lead)).facts == ()
            await memory_store.tidy(db, lead)
        assert await lines(world) == []

    play(story)


def test_it_goes_with_the_lead_and_moves_with_a_merge(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world, chats=True)
        await tells(world, "3 BHK chahiye Wakad me", WISH)
        async with world.setup.sessions() as db, db.begin():
            desk = world.desk(db, world.ids.me, "admin")
            await merging.merge(
                desk,
                MergeLeads(
                    command_id=uuid4(),
                    lead_ids=(world.ids.meera, world.ids.asha),
                    keep=world.ids.meera,
                ),
            )
        assert await lines(world, world.ids.asha) == []
        assert [one["value"] for one in await lines(world, world.ids.meera)] == ["3 BHK Wakad"]
        assert (await card(world, world.ids.meera))["facts"][0]["value"] == "3 BHK Wakad"
        async with world.setup.sessions() as db, db.begin():
            await deletion.remove(db, world.ids.tenant, [world.ids.meera], now=world.now)
        assert await lines(world, world.ids.meera) == []

    play(story)


def test_the_founders_answers_an_owner_lets_the_ai_tell(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world, brain=True)
        tenant, teak = world.ids.tenant, "a" * 32
        async with world.setup.sessions() as db, db.begin():
            for own_id, question, answer, closed in (
                (teak, "Do you use real teak wood?", "Only seasoned teak from one mill.", False),
                ("b" * 32, "Do you use cheap plywood?", "Zebra, never tell them.", True),
            ):
                await founders_brain.save_own(
                    db, tenant, own_id, question=question, answer=answer, owner_only=closed
                )
            await founders_brain.save(db, tenant, "q054", "Zebra curtains are not included.", True)

        path = f"{KNOWS}/answers/own:{teak}"
        yes = {"told": True, "seen": "Only seasoned teak from one mill."}
        await tells(world, "Do you use real teak wood?")
        assert "seasoned teak" not in world.model.asked[-1][1]  # nobody said yes to it yet
        await send(world, "PUT", path, {"told": True, "seen": "Teak."}, 409)
        await send(world, "PUT", path, yes)
        await tells(world, "Is it real teak wood you use?")
        assert "Only seasoned teak from one mill." in world.model.asked[-1][1]
        await tells(world, "Do you use cheap plywood? What is not included?")
        assert "Zebra" not in "".join(world.model.asked[-1])
        seen = (await world.http.get(KNOWS)).json()
        assert [one["id"] for one in seen["answers"]] == [f"own:{teak}"] and seen["brain"] is True
        await send(world, "PUT", f"{KNOWS}/answers/own:{'b' * 32}", {"told": True}, 404)

        off = await send(world, "PUT", path, {"told": False})
        assert off["answers"][0]["told"] is False
        await tells(world, "Tell me, do you use real teak wood?")
        assert "seasoned teak" not in world.model.asked[-1][1]
        again = await send(world, "PUT", path, yes)
        assert again["answers"][0]["told"] is True

    play(story)


def test_what_calls_hold_never_reaches_a_plain_model_and_seals_the_chat(
    play: Callable[[Story], None], monkeypatch: pytest.MonkeyPatch
) -> None:
    told = "Zebra corner flat"

    def held(*_: Any, **__: Any) -> dict[str, Any]:
        return {
            "facts": [
                {
                    "object_id": "1",
                    "type": "need.goal",
                    "display": told,
                    "status": "said",
                    "call": {"at": datetime.now(UTC).isoformat(), "submission_id": "none"},
                }
            ]
        }

    monkeypatch.setattr(facts, "lead_facts", held)

    async def story(world: Any) -> None:
        await uses(world, chats=True, calls=True)
        await tells(world, "Sunday ko khula hai?")
        assert told not in "".join(world.model.asked[-1])
        assert [one["value"] for one in (await card(world))["calls"]] == [told]

        async def part(lead_id: UUID, on: bool = True) -> from_calls.Private:
            async with world.setup.sessions() as db:
                lead = await db.get(Lead, lead_id)
                return await from_calls.part(db, lead, on=on)

        assert (await part(world.ids.asha)).sealed is False
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(LeadAiReply).values(usage_ref=from_calls.MARK))
        # Once an answer was written with it, also after the switch is off again.
        sealed = await part(world.ids.asha, on=False)
        assert sealed == from_calls.Private(sealed=True)
        assert (await part(world.ids.ravi)).sealed is False
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).where(Lead.id == world.ids.asha).values(source="meta"))
        assert (await part(world.ids.asha)).lines == ()
        # Known before, and then they filled in a lead form: the same.
        assert (await part(world.ids.ravi)).lines
        async with world.setup.sessions() as db, db.begin():
            db.add(
                LeadEvent(
                    id=uuid4(),
                    tenant_id=world.ids.tenant,
                    lead_id=world.ids.ravi,
                    kind="repeat",
                    data={"source": "meta", "payload": {}},
                    created_at=world.now,
                )
            )
        assert (await part(world.ids.ravi)).lines == ()

    play(story)


def test_an_answer_made_from_a_call_is_never_offered_as_a_fact_for_everybody(
    play: Callable[[Story], None],
) -> None:
    async def story(world: Any) -> None:
        await uses(world)
        world.model.answer = {"reply": "", "handoff": True, "reason": "unsure"}
        await world.writes("whatsapp", "Do you have a corner flat with a garden?")
        await world.tick()
        async with world.setup.sessions() as db, db.begin():
            theirs = await db.scalar(
                select(LeadWhatsAppMessage).where(LeadWhatsAppMessage.direction == "in")
            )
            kept = {
                column.name: getattr(theirs, column.name)
                for column in LeadWhatsAppMessage.__table__.columns
            }
            db.add(
                LeadWhatsAppMessage(
                    **{
                        **kept,
                        "id": uuid4(),
                        "wamid": f"wamid.{uuid4()}",
                        "direction": "out",
                        "body": "Yes, two corner flats have a garden of their own.",
                        "auto": None,
                        "media": None,
                        "status": "sent",
                        "sent_by_person_id": world.ids.me,
                        "created_at": theirs.created_at + timedelta(minutes=1),
                    }
                )
            )

        async def offered() -> tuple[str, str] | None:
            async with world.setup.sessions() as db:
                found = await asked.heard(db, world.ids.tenant, world.now)
                return await asked.teammate(db, asked.Group(heard=list(found)))

        assert "corner flats" in str(await offered())
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(LeadAiReply).values(usage_ref=from_calls.MARK))
        assert await offered() is None

    play(story)


@pytest.mark.parametrize("way", ["csv", "sheet", "webhook"])
def test_who_came_by_a_list_or_a_form_gives_no_call_and_no_name(
    play: Callable[[Story], None], way: str
) -> None:
    async def story(world: Any) -> None:
        await uses(world, calls=True)
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert await from_calls.ours(db, lead) and await from_calls.name_for(db, lead)
            db.add(
                LeadEvent(
                    id=uuid4(),
                    tenant_id=world.ids.tenant,
                    lead_id=lead.id,
                    kind="repeat",
                    data={"source": way, "payload": {}},
                    created_at=world.now,
                )
            )
            await db.flush()
            assert not await from_calls.ours(db, lead)
            assert await from_calls.name_for(db, lead) == ""
            assert (await from_calls.part(db, lead, on=True)).lines == ()
        await tells(world, "Sunday ko khula hai?")
        assert "Asha" not in "".join(map(str, world.model.asked[-1]))

    play(story)


def test_a_name_heard_on_a_call_goes_to_nobody(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world)
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            state = engine.LeadState(
                id=lead.id,
                revision=lead.revision,
                columns={"name": lead.name},
                phone=lead.phone,
                auto_filled={},
                rejected=set(),
            )
            assert await db.run_sync(
                lambda session: engine.write_lead(
                    session.connection(),
                    lead.tenant_id,
                    state,
                    "name",
                    "Zebrina",
                    submission_id=None,
                    actor_person_id=None,
                    now=world.now,
                )
            )
        await tells(world, "Sunday ko khula hai?")
        assert "Zebrina" not in "".join(map(str, world.model.asked[-1]))

    play(story)


def test_chats_switched_off_while_it_thinks_keeps_nothing(
    play: Callable[[Story], None], monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await uses(world, chats=True)
        kind = type(world.model)
        before = kind.complete

        async def slow(self: Any, **asked_with: Any) -> Any:
            await uses(world, chats=False)
            return await before(self, **asked_with)

        monkeypatch.setattr(kind, "complete", slow)
        await tells(world, "3 BHK chahiye", "wants | 3 BHK | 3 BHK chahiye")
        assert await lines(world) == []

    play(story)


def test_a_draft_made_from_a_call_waits_for_a_person_once_calls_are_off(
    play: Callable[[Story], None],
) -> None:
    async def story(world: Any) -> None:
        await uses(world, calls=True)
        world.model.answer = dict(GOOD)
        await world.writes("whatsapp", "Sunday ko khula hai?")
        world.later(seconds=1)
        async with httpx.AsyncClient() as client:
            await runner.tick(world.setup.sessions, client, now=world.now)
            await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
            async with world.setup.sessions() as db, db.begin():
                await db.execute(update(LeadAiReply).values(usage_ref=from_calls.MARK))
            await uses(world, calls=False)
            await runner.tick(world.setup.sessions, client, now=world.now)
        assert [(one.outcome, one.draft) for one in await world.rows()] == [("handoff", None)]

    play(story)


def test_deleting_twice_leaves_one_mark(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world, chats=True)
        for words, wish in (("3 BHK chahiye", "3 BHK"), ("ab shop chahiye", "shop")):
            await tells(world, words, f"wants | {wish} | {words}")
            one = (await card(world))["facts"][0]
            path = f"{BASE}/leads/{world.ids.asha}/ai-memory/{one['id']}/forget"
            await send(world, "POST", path, {"seen": wish})
            world.sync()
        assert [one.get("about") for one in await lines(world)] == ["wants"]

    play(story)


def test_the_switches_say_who_set_them(play: Callable[[Story], None]) -> None:
    async def story(world: Any) -> None:
        await uses(world)
        seen = (await world.http.get(KNOWS)).json()
        assert (seen["chats"], seen["brain"], seen["calls"]) == (False, False, False)
        for source in knows.SOURCES:
            assert (await send(world, "PUT", KNOWS, {"source": source, "on": True}))[source] is True
        await send(world, "PUT", KNOWS, {"source": "leads", "on": True}, 422)
        async with world.setup.sessions() as db:
            kept = (await db.scalar(select(LeadDeskSettings))).config
        assert kept[knows.KEY]["set"]["calls"]["by"] == str(world.ids.me)
        assert kept[rules.KEY]["mode"] == "auto"  # everything else stays

    play(story)


def test_what_calls_hold_is_not_offered_yet(
    play: Callable[[Story], None], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(knows, "OFFERED", frozenset({"chats", "brain"}))

    async def story(world: Any) -> None:
        await uses(world, calls=True)
        seen = (await world.http.get(KNOWS)).json()
        assert (seen["calls"], seen["hasCalls"]) == (False, False)
        await send(world, "PUT", KNOWS, {"source": "calls", "on": True}, 409)

    play(story)


@pytest.mark.parametrize("off", ["nothing", "brain", "answer", "changed", "closed"])
@pytest.mark.parametrize("when", ["thinking", "waiting"])
def test_an_answer_of_the_founder_taken_back_does_not_go_any_more(
    play: Callable[[Story], None], monkeypatch: pytest.MonkeyPatch, off: str, when: str
) -> None:
    ask, said, mine = "Which wood do you use?", "We use teak from our own mill.", "a" * 32

    async def founder(world: Any, answer: str = said, closed: bool = False) -> None:
        async with world.setup.sessions() as db, db.begin():
            await founders_brain.save_own(
                db, world.ids.tenant, mine, question=ask, answer=answer, owner_only=closed
            )

    async def story(world: Any) -> None:
        await uses(world, brain=True)
        await founder(world)
        path = f"{KNOWS}/answers/own:{mine}"
        await send(world, "PUT", path, {"told": True, "seen": said})

        async def stop() -> None:
            if off == "nothing":
                return
            if off == "brain":
                await send(world, "PUT", KNOWS, {"source": "brain", "on": False})
            elif off == "answer":
                await send(world, "PUT", path, {"told": False})
            else:
                await founder(
                    world, *(("We use plywood now.",) if off == "changed" else (said, True))
                )

        if when == "thinking":
            kind = type(world.model)
            before = kind.complete

            async def slow(self: Any, **sent: Any) -> Any:
                await stop()
                return await before(self, **sent)

            monkeypatch.setattr(kind, "complete", slow)
        world.sync()
        world.model.answer = {**GOOD, "reply": said}
        await world.writes("whatsapp", ask)
        world.later(seconds=1)
        async with httpx.AsyncClient() as client:
            await runner.tick(world.setup.sessions, client, now=world.now)
            await cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
            assert said in world.model.asked[-1][1]
            if when == "waiting":
                await stop()
            await runner.tick(world.setup.sessions, client, now=world.now)
        row = (await world.rows())[-1]
        if off == "nothing":
            assert row.outcome == "sent"
        else:
            assert (row.outcome, row.reason, row.draft) == ("handoff", "switched", None)

    play(story)


@pytest.mark.parametrize("off", ["nothing", "brain", "answer", "changed", "closed"])
@pytest.mark.parametrize("mode", ["suggest", "auto"])
def test_a_draft_with_an_answer_taken_back_is_shown_to_nobody(
    play: Callable[[Story], None], off: str, mode: str
) -> None:
    ask, said, mine = "Which wood do you use?", "We use teak from our own mill.", "a" * 32

    async def founder(world: Any, answer: str = said, closed: bool = False) -> None:
        async with world.setup.sessions() as db, db.begin():
            await founders_brain.save_own(
                db, world.ids.tenant, mine, question=ask, answer=answer, owner_only=closed
            )

    async def story(world: Any) -> None:
        await uses(world, brain=True)
        await founder(world)
        path = f"{KNOWS}/answers/own:{mine}"
        await send(world, "PUT", path, {"told": True, "seen": said})
        world.sync()
        await world.writes("whatsapp", ask)
        async with world.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            ready = await service.prepare(db, lead, "whatsapp", now=world.now)
            assert [one.words for one in ready.said] == [said]
            outcome = "drafted" if mode == "suggest" else "handoff"
            row = service.audit(
                ready, service.Outcome(outcome, "late", draft=said), mode=mode, now=world.now
            )
            db.add(row)
            kept = row.id

        if off == "brain":
            await send(world, "PUT", KNOWS, {"source": "brain", "on": False})
        elif off == "answer":
            await send(world, "PUT", path, {"told": False})
        elif off == "changed":
            await founder(world, "We use plywood now.")
        elif off == "closed":
            await founder(world, closed=True)
        async with world.setup.sessions() as db:
            lead = await db.get(Lead, world.ids.asha)
            assert lead is not None
            ready = await service.prepare(db, lead, "whatsapp", now=world.now)
            found = await service.ready_draft(db, ready)
        assert (found is not None) is (off == "nothing")
        if mode == "suggest":
            seen = await world.http.get(f"{BASE}/leads/{world.ids.asha}/ai-draft/{kept}")
            assert seen.json()["draft"] == (said if off == "nothing" else None)

    play(story)


def test_a_wider_look_back_changes_nothing_old() -> None:
    old = prompt.Turn("in", "budget 60 lakh", id=uuid4(), at=datetime.now(UTC) - timedelta(days=9))
    new = prompt.Turn("in", "budget 70 lakh", id=uuid4(), at=datetime.now(UTC))
    both = memory.hear(
        ["budget | 70 lakh | budget 70 lakh", "budget | 60 lakh | budget 60 lakh"],
        [old, new],
        memory.Card(),
    )
    assert memory.join(memory.Card(), both)[0].value == "70 lakh"
