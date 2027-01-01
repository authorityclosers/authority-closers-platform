"""Ask before calling, on PostgreSQL (lead_desk/permission.py): what a person said to a phone
call and to WhatsApp, whom Start calling takes, and that nothing changes while it is off.
Made-up people and numbers only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.ask_dipak import seller_path
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import (
    digest_push,
    due_soon,
    outreach,
    permission,
    push,
    response_queue,
    team,
)
from ac_platform.lead_desk.ai_replies import gate
from ac_platform.lead_desk.models import (
    Lead,
    LeadDeskSettings,
    LeadDevice,
    LeadEvent,
    LeadTask,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.outreach import record_opt_out
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import inbox
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_merge_undo_postgresql import merge, undo
from tests.database.test_lead_os_acceptance_postgresql import (
    BASE,
    ROOT,
    WRITE,
    World,
    later,
    world,
)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def be_owner(here: World) -> None:
    async with here.setup.sessions() as db, db.begin():
        await db.execute(
            update(Membership)
            .where(
                Membership.tenant_id == here.tenant_id,
                Membership.person_id == here.setup.state.person_id,
            )
            .values(role="owner")
        )


async def rule(here: World, status: int = 200, **body: Any) -> Any:
    here.as_admin()
    saved = await here.client.put(f"{BASE}/permission", json=body, headers=WRITE)
    here.as_seller()
    assert saved.status_code == status, saved.text
    return saved.json()


async def say(here: World, lead: str, state: str, status: int = 200, **more: Any) -> Any:
    done = await here.client.post(
        f"{BASE}/leads/{lead}/permission",
        json={"command_id": str(uuid4()), "channel": "call", "state": state, **more},
        headers=WRITE,
    )
    assert done.status_code == status, done.text
    return done.json()


async def get(here: World, path: str, status: int = 200) -> Any:
    found = await here.client.get(f"{BASE}{path}")
    assert found.status_code == status, found.text
    return found.json()


async def listed(here: World, query: str) -> set[str]:
    return {row["lead_id"] for row in (await get(here, f"/leads?{query}"))["leads"]}


async def rung(here: World) -> set[str]:
    """Everyone Start calling would open one after the other: each is put aside once open."""
    found: list[str] = []
    while (opened := await get(here, "/next")) is not None:
        found.append(opened["lead"]["lead_id"])
        assert len(found) == len(set(found)) < 20
        await give(here, found[-1:], here.setup.state.person_id)
    await give(here, found, here.seller.person_id)
    return set(found)


async def give(here: World, leads: list[str], person: UUID) -> None:
    async with here.setup.sessions() as db, db.begin():
        await db.execute(
            update(Lead)
            .where(Lead.id.in_([UUID(one) for one in leads]))
            .values(owner_person_id=person)
        )


async def permit(here: World, lead: str) -> tuple[str, str]:
    shown = (await here.detail(lead))["permit"]
    return shown["call"]["state"], shown["whatsapp"]["state"]


def desk_of(here: World, db: Any, person: UUID, role: str) -> LeadDesk:
    return LeadDesk(db, Viewer(person, here.tenant_id, role, "Fictional Person"))


async def stopped(here: World, lead: str, channel: str) -> None:
    """Their own stop, as the outreach log keeps it."""
    async with here.setup.sessions() as db, db.begin():
        row = await db.scalar(select(Lead).where(Lead.id == UUID(lead)))
        assert row is not None
        desk = desk_of(here, db, here.setup.state.person_id, "admin")
        await record_opt_out(desk, row, channel, "They wrote STOP")


async def wrote(here: World, lead: str, wa_id: str) -> None:
    """Their own first message, in the company's chat."""
    async with here.setup.sessions() as db, db.begin():
        number = LeadWhatsAppNumber(
            id=uuid4(),
            tenant_id=here.tenant_id,
            waba_id="1000000001",
            phone_number_id=str(uuid4().int)[:15],
            display_number="+91 90000 00000",
            token={},
            status="active",
            config={},
            connected_by_person_id=here.setup.state.person_id,
            created_at=datetime.now(UTC),
            updated_at=datetime.now(UTC),
        )
        db.add(number)
        await db.flush()
        db.add(
            LeadWhatsAppMessage(
                id=uuid4(),
                tenant_id=here.tenant_id,
                number_id=number.id,
                lead_id=UUID(lead),
                wa_id=wa_id,
                direction="in",
                kind="text",
                body="Namaste",
                status="received",
                created_at=datetime.now(UTC),
            )
        )


def test_off_changes_nothing(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Asha", "+919811100021")
            await stopped(here, lead, "call")
            page = await get(here, "/leads?view=to_call")
            assert "permit" not in page["leads"][0]
            assert "permit" not in await here.detail(lead)
            assert not {"calls_closed", "asks_first"} & set(await get(here, "/me"))
            # Today's Start calling, with a stop and all.
            assert await rung(here) == {lead}
            assert (await get(here, "/permission")) == {
                "on": False,
                "calls": "open",
                "can_set": False,
                "can_fill": False,
            }
            await say(here, lead, "yes", 409, how="Said so on a call")
            assert (await here.client.get(f"{BASE}/leads?call_permit=yes")).status_code == 409

    run(exercise())


def test_only_the_owner_sets_the_rule(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await rule(here, 403, on=True)
            await be_owner(here)
            assert (await rule(here, on=True))["calls"] == "open"
            assert (await rule(here, calls="only_yes")) == {
                "on": True,
                "calls": "only_yes",
                "can_set": True,
                "can_fill": True,
            }
            refused = await here.client.put(f"{BASE}/permission", json={"on": False}, headers=WRITE)
            assert refused.status_code == 403

    run(exercise())


def test_only_yes_opens_nobody_else(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            silent = await here.add("Fictional Silent", "+919811100031")
            asked = await here.add("Fictional Asked", "+919811100032")
            yes = await here.add("Fictional Yes", "+919811100033")
            no = await here.add("Fictional No", "+919811100034")
            stop = await here.add("Fictional Stop", "+919811100035")
            await say(here, asked, "asked")
            await say(here, yes, "yes", 422)  # a yes says how
            await say(here, yes, "yes", how="On Instagram, after 5")
            await say(here, no, "no")
            await say(here, stop, "stop")

            # "Yes and not asked": today's people, less a no and a stop.
            assert await rung(here) == {silent, asked, yes}
            assert await listed(here, "view=to_call") == {silent, asked, yes}
            assert (await get(here, "/badge"))["to_call"] == 3

            await rule(here, calls="only_yes")
            assert await rung(here) == {yes}
            # The phone app's own reads: the list, its count, the badge and Home's queue.
            page = await get(here, "/leads?view=to_call")
            assert [row["lead_id"] for row in page["leads"]] == [yes]
            assert page["leads"][0]["permit"] == {
                "call": "yes",
                "whatsapp": "not_asked",
                "may_call": True,
            }
            assert (await get(here, "/badge"))["to_call"] == 1
            assert (await get(here, "/sides"))["inbound"]["to_call"] == 1
            desk = await get(here, "")
            assert [row["lead_id"] for row in desk["queue"]] == [yes]
            assert desk["me"]["asks_first"] is True

    run(exercise())


def chats(here: World) -> None:
    settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    install_whatsapp_http(
        here.setup.app, RouteContext(settings, here.setup.require_actor, here.setup.sessions)
    )


async def agrees(here: World, lead: str, agreed: bool, how: str, status: int) -> str:
    """A yes or a no as it is noted in the chat."""
    done = await here.client.post(
        f"{BASE}/leads/{lead}/whatsapp/opt-in",
        json={"command_id": str(uuid4()), "agreed": agreed, "how": how},
        headers=WRITE,
    )
    assert done.status_code == status, done.text
    return done.text


async def heard(here: World, lead: str, text: str) -> None:
    """Their own message, as the chat reads it."""
    async with here.setup.sessions() as db, db.begin():
        row = await db.get(Lead, UUID(lead))
        assert row is not None
        await gate.heard(db, row, "whatsapp", text, now=datetime.now(UTC))


@pytest.mark.parametrize("by", ["them", "a seller"])
def test_a_whatsapp_stop_stands_whatever_is_noted(
    postgres_harness: Any, tmp_path: Path, by: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            chats(here)
            lead = await here.add("Fictional Asha", "+919811100042")
            await wrote(here, lead, "919811100042")
            if by == "them":
                await stopped(here, lead, "whatsapp")
            else:
                await say(here, lead, "stop", channel="whatsapp")
            for turn in (here.as_seller, here.as_admin):
                turn()
                # Neither softened by a no, nor lifted by a yes with a proof.
                assert "asked to stop" in await agrees(here, lead, False, "They said no", 409)
                assert await permit(here, lead) == ("not_asked", "stop")
                await agrees(here, lead, True, "They said so today, on a call", 409)
                assert await permit(here, lead) == ("not_asked", "stop")
            shown = await get(here, f"/leads/{lead}/whatsapp")
            assert shown["stopped"] and shown["stopFinal"]
            await heard(here, lead, "you can message me again")
            assert await permit(here, lead) == ("not_asked", "yes")
            assert (await get(here, f"/leads/{lead}/whatsapp"))["stopFinal"] is False

    run(exercise())


def test_a_no_noted_after_a_stop_changes_no_state(postgres_harness: Any, tmp_path: Path) -> None:
    """Written while this was off, when a no could follow a stop."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            chats(here)
            lead = await here.add("Fictional Asha", "+919811100043")
            await stopped(here, lead, "whatsapp")
            await agrees(here, lead, False, "They said no", 200)
            await rule(here, on=True)
            assert await permit(here, lead) == ("not_asked", "stop")
            assert await listed(here, "whatsapp_permit=stop") == {lead}
            await agrees(here, lead, True, "They said so today, on a call", 409)

    run(exercise())


def test_their_stop_is_written_after_a_sellers_no(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            chats(here)
            lead = await here.add("Fictional Asha", "+919811100044")
            await agrees(here, lead, False, "They said no", 200)
            assert (await permit(here, lead))[1] == "no"
            await stopped(here, lead, "whatsapp")
            assert (await permit(here, lead))[1] == "stop"
            await agrees(here, lead, True, "They said so today, on a call", 409)

    run(exercise())


async def firmly(here: World, lead: str) -> bool:
    """Their stop inside a longer message (``outreach.FIRM``)."""
    async with here.setup.sessions() as db, db.begin():
        row = await db.get(Lead, UUID(lead))
        assert row is not None
        desk = desk_of(here, db, here.setup.state.person_id, "admin")
        return await record_opt_out(desk, row, "whatsapp", gate.ASKED, firm={outreach.FIRM: True})


async def no_stop(here: World, lead: str) -> None:
    """A teammate read it and taps "Not a stop"."""
    async with here.setup.sessions() as db, db.begin():
        row = await db.get(Lead, UUID(lead))
        assert row is not None
        desk = desk_of(here, db, here.seller.person_id, "member")
        now = await gate.turn(db, row, "whatsapp")
        await gate.go_on(desk, row, "whatsapp", message_id=now.newest_id, held=now.held)


async def kept(here: World, lead: str) -> dict[str, bool]:
    async with here.setup.sessions() as db:
        return await outreach.stops(db, here.tenant_id, UUID(lead))


def test_a_stop_inside_a_longer_message_is_one_until_somebody_read_it(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            chats(here)
            lead = await here.add("Fictional Asha", "+919811100045")
            await wrote(here, lead, "919811100045")
            assert await firmly(here, lead)
            assert await permit(here, lead) == ("not_asked", "stop")
            assert await listed(here, "whatsapp_permit=stop") == {lead}
            # A person may answer them, but notes no yes in their name.
            shown = await get(here, f"/leads/{lead}/whatsapp")
            assert (shown["stopped"], shown["stopFinal"]) == (False, False) and shown["noAt"]
            await agrees(here, lead, True, "They said so today, on a call", 409)
            await no_stop(here, lead)
            assert await permit(here, lead) == ("not_asked", "yes")
            assert await listed(here, "whatsapp_permit=stop") == set()
            assert await listed(here, "whatsapp_permit=yes") == {lead}
            # A plain one is written over the next, and no tap lifts it.
            assert await firmly(here, lead)
            await stopped(here, lead, "whatsapp")
            await no_stop(here, lead)
            assert await permit(here, lead) == ("not_asked", "stop")
            assert (await get(here, f"/leads/{lead}/whatsapp"))["stopFinal"]

    run(exercise())


def test_a_merge_makes_no_plain_stop_of_one_inside_a_longer_message(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            chats(here)
            first = await here.add("Fictional Asha", "+919811100046")
            other = await here.add("Fictional Asha B", "+919811100047")
            assert await firmly(here, other)
            # Noted later, and for the other number.
            await say(here, first, "yes", channel="whatsapp", how="On Instagram")
            merge_id = await merge(here, first, other)
            assert (await permit(here, first))[1] == "stop"
            assert await kept(here, first) == {"whatsapp": True}
            assert (await undo(here, merge_id)).status_code == 200
            assert (await permit(here, first))[1] == "yes"
            assert (await permit(here, other))[1] == "stop"
            assert await kept(here, other) == {"whatsapp": True}

    run(exercise())


def test_while_off_a_yes_after_a_stop_needs_where_it_was_said(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """The chat's own rule, as ever: also when a plain no was noted in between."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            chats(here)
            lead = await here.add("Fictional Asha", "+919811100045")
            await stopped(here, lead, "whatsapp")
            for before in (None, "They said no"):
                if before is not None:
                    await agrees(here, lead, False, before, 200)
                assert "Write where and when" in await agrees(here, lead, True, "agreed", 422)
                assert (await get(here, f"/leads/{lead}/whatsapp"))["optedIn"] is False
            await agrees(here, lead, True, "Wrote yes on Instagram today", 200)
            shown = await get(here, f"/leads/{lead}/whatsapp")
            assert (shown["optedIn"], shown["stopped"], shown["stopFinal"]) == (True, False, False)
            # What was noted rightly then still counts once people are asked first.
            await rule(here, on=True)
            assert (await permit(here, lead))[1] == "yes"

    run(exercise())


def test_every_state_is_found_by_its_filter(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            leads: dict[tuple[str, str], str] = {}
            number = 919811100400
            for channel in ("call", "whatsapp"):
                for state in ("not_asked", "asked", "yes", "no", "stop"):
                    number += 1
                    lead = leads[channel, state] = await here.add(
                        f"Fictional {number}", f"+{number}"
                    )
                    if state == "not_asked":
                        continue
                    if state == "stop":  # after another word
                        await say(here, lead, "yes", channel=channel, how="On Instagram")
                    await say(here, lead, state, channel=channel, how="On Instagram")
            # A yes for a number they no longer have is none; a stop stays.
            for state in ("yes", "stop"):
                async with here.setup.sessions() as db, db.begin():
                    lead = await here.add(f"Fictional Other {state}", f"+91981110050{len(state)}")
                    leads["other", state] = lead
                    await say(here, lead, state, how="On Instagram")
                    await say(here, lead, state, channel="whatsapp", how="On Instagram")
                    await db.execute(
                        update(Lead)
                        .where(Lead.id == UUID(lead))
                        .values(phone=f"+91981110060{len(state)}")
                    )
            await wrote(here, leads["call", "yes"], "919811100403")
            said = {lead: await permit(here, lead) for lead in leads.values()}
            for at, channel in enumerate(("call", "whatsapp")):
                for state in ("not_asked", "asked", "yes", "no", "stop"):
                    found = await listed(here, f"{channel}_permit={state}")
                    assert found == {one for one, states in said.items() if states[at] == state}
                    assert found, (channel, state)
            for calls, states in (
                ("open", {"not_asked", "asked", "yes"}),
                ("only_yes", {"yes"}),
            ):
                await rule(here, calls=calls)
                assert await listed(here, "view=to_call") == {
                    one for one, (call, _) in said.items() if call in states
                }

    run(exercise())


def test_a_stop_is_final(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            chats(here)
            lead = await here.add("Fictional Asha", "+919811100041")
            await say(here, lead, "stop", how="On the call")
            await say(here, lead, "stop", channel="whatsapp")
            for channel in ("call", "whatsapp"):
                for state in ("yes", "no", "asked"):
                    await say(here, lead, state, 409, channel=channel, how="They said so today")
            here.as_admin()  # not a manager either
            await say(here, lead, "yes", 409, how="They said so today")
            undone = await here.client.post(
                f"{BASE}/leads/{lead}/whatsapp/opt-in",
                json={
                    "command_id": str(uuid4()),
                    "agreed": True,
                    "how": "They said so today, on a call",
                },
                headers=WRITE,
            )
            assert undone.status_code == 409, undone.text
            here.as_seller()
            assert await permit(here, lead) == ("stop", "stop")
            assert await rung(here) == set()
            async with here.setup.sessions() as db:
                desk = desk_of(here, db, here.seller.person_id, "member")
                row = await db.scalar(select(Lead).where(Lead.id == UUID(lead)))
                assert row is not None
                assert await permission.refuse_call(desk, row) == "They said stop to calls."
                _, config = await desk.settings()
                assert (await inbox.opt_in_state(db, row, config))[0] is False
                with pytest.raises(DeskError):
                    await inbox.record_opt_in(
                        desk,
                        row.id,
                        command_id=uuid4(),
                        agreed=True,
                        how="They said so today, on a call",
                    )

    run(exercise())


def test_said_yes_not_called_yet(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            waits = await here.add("Fictional Waits", "+919811100051")
            called = await here.add("Fictional Called", "+919811100052")
            before = await here.add("Fictional Before", "+919811100053")
            await here.add("Fictional Silent", "+919811100054")
            logged = await here.dispose(before, connected=False, reason="did_not_pick")
            assert logged.status_code == 200, logged.text
            for lead in (waits, called, before):
                await say(here, lead, "yes", how="Wrote yes on Instagram")
            logged = await here.dispose(called, connected=False, reason="did_not_pick")
            assert logged.status_code == 200, logged.text
            assert await listed(here, "call_permit=yes") == {waits, called, before}
            assert await listed(here, "call_permit=yes_not_called") == {waits, before}
            # The same as a saved list.
            made = await here.client.post(
                f"{BASE}/views",
                json={
                    "command_id": str(uuid4()),
                    "name": "Said yes, not called",
                    "filter": {"call_permit": "yes_not_called"},
                },
                headers=WRITE,
            )
            assert made.status_code in (200, 201), made.text

    run(exercise())


def test_a_call_time_is_the_next_task(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            lead = await here.add("Fictional Asha", "+919811100061")
            at = later(days=2)
            shown = await say(here, lead, "yes", how="On Instagram", call_at=at)
            assert shown["permit"]["call"]["how"] == "On Instagram"
            assert shown["permit"]["call"]["by"]
            async with here.setup.sessions() as db:
                [task] = (
                    await db.scalars(select(LeadTask).where(LeadTask.lead_id == UUID(lead)))
                ).all()
            assert (task.kind, task.status) == ("call_back", "open")
            assert abs(task.starts_at - datetime.fromisoformat(at)) < timedelta(minutes=1)
            await say(here, lead, "no", 422, call_at=at)

    run(exercise())


def test_another_number_is_not_asked_again_yet(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True, calls="only_yes")
            lead = await here.add("Fictional Asha", "+919811100071")
            await say(here, lead, "yes", how="On Instagram")
            await say(here, lead, "yes", channel="whatsapp", how="On Instagram")
            assert await permit(here, lead) == ("yes", "yes")

            async def number(phone: str) -> None:
                async with here.setup.sessions() as db, db.begin():
                    await db.execute(update(Lead).where(Lead.id == UUID(lead)).values(phone=phone))

            await number("+919811100072")
            assert await permit(here, lead) == ("not_asked", "not_asked")
            assert await rung(here) == set()
            await number("+919811100071")
            assert await permit(here, lead) == ("yes", "yes")
            await say(here, lead, "stop")
            await number("+919811100072")
            assert (await permit(here, lead))[0] == "stop"

    run(exercise())


def test_they_wrote_first(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            lead = await here.add("Fictional Asha", "+919811100081")
            await wrote(here, lead, "919811100081")
            # WhatsApp yes for that chat; a call still needs its own.
            assert await permit(here, lead) == ("not_asked", "yes")
            assert await listed(here, "whatsapp_permit=yes") == {lead}

    run(exercise())


def test_one_yes_is_not_the_whole_business(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True, calls="only_yes")
            asha = await here.add("Fictional Asha", "+919811100091")
            ravi = await here.add("Fictional Ravi", "+919811100092")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id.in_([UUID(asha), UUID(ravi)]))
                    .values(company="Fictional Gifts")
                )
            await say(here, asha, "yes", how="On Instagram")
            assert await permit(here, ravi) == ("not_asked", "not_asked")
            assert await rung(here) == {asha}

    run(exercise())


def test_a_merge_keeps_the_stricter(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            phone = 919811100100
            for kept_says, gone_says, stays in (
                ("yes", "no", "no"),
                ("yes", None, "not_asked"),
                ("no", "yes", "no"),
                ("yes", "stop", "stop"),
                ("stop", "yes", "stop"),
            ):
                kept = await here.add("Fictional Asha", f"+{phone}")
                gone = await here.add("Fictional Asha B", f"+{phone + 1}")
                phone += 2
                for lead, state in ((kept, kept_says), (gone, gone_says)):
                    if state is not None:
                        await say(here, lead, state, how="On Instagram")
                merge_id = await merge(here, kept, gone)
                assert (await permit(here, kept))[0] == stays, (kept_says, gone_says)
                back = await undo(here, merge_id)
                assert back.status_code == 200, back.text
                assert (await permit(here, kept))[0] == kept_says
                assert (await permit(here, gone))[0] == (gone_says or "not_asked")

    run(exercise())


def test_a_stop_noted_while_two_were_one_stands_on_both(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            kept = await here.add("Fictional Asha", "+919811100191")
            gone = await here.add("Fictional Asha B", "+919811100192")
            await say(here, gone, "yes", how="On Instagram")
            merge_id = await merge(here, kept, gone)
            await say(here, kept, "stop", how="On the phone")
            await say(here, kept, "stop", channel="whatsapp")
            assert (await undo(here, merge_id)).status_code == 200
            assert await permit(here, kept) == ("stop", "stop")
            assert await permit(here, gone) == ("stop", "stop")
            assert await rung(here) == set()

    run(exercise())


def test_odd_rows_of_a_file(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            asha, binu, chitra, dev = [
                await here.add(f"Fictional {name}", f"+91981110021{at}")
                for at, name in enumerate(("Asha", "Binu", "Chitra", "Dev"))
            ]
            data = (
                b"Phone,Call permission,How,When\n"
                b"9811100210,yes,On Instagram,31/12/2099\n"  # a day still to come
                b"9811100211,yes,On Instagram,\n"  # two rows, two answers
                b"9811100211,no,On a call,\n"
                b"9811100212,yes,On Instagram,\n"  # a stop wins over the other row
                b"9811100212,stop,On a call,\n"
                b"9811100210 / 9811100213,yes,On Instagram,\n"  # two people in one cell
                b"9811100213,yes,On Instagram,\n"
                b"9811100213,yes,On Instagram,\n"  # said twice
            )

            async def put(**query: Any) -> Any:
                done = await here.client.post(
                    f"{BASE}/permission/file",
                    params={"file": "yes.csv", **query},
                    content=data,
                    headers=WRITE,
                )
                assert done.status_code == 200, done.text
                return done.json()

            here.as_admin()
            checked = await put()
            assert [(row["fate"], row["note"]) for row in checked["rows"]] == [
                ("fault", "“31/12/2099” is no day in the last two years"),
                ("fault", "Two rows say different things of this person"),
                ("fault", "Two rows say different things of this person"),
                ("fault", "Two rows say different things of this person"),
                ("new", None),
                ("fault", "Two numbers in one cell. Give each its own row"),
                ("new", None),
                ("same", None),
            ]
            command = str(uuid4())
            await put(command_id=command, digest=checked["digest"])
            here.as_seller()
            states = [(await permit(here, lead))[0] for lead in (asha, binu, chitra, dev)]
            assert states == ["not_asked", "not_asked", "stop", "yes"]
            # Somebody changes one, and the same request comes once more: what it did stands.
            await say(here, dev, "no")
            here.as_admin()
            again = await put(command_id=command, digest=checked["digest"])
            assert again["saved"] is True
            assert (await permit(here, dev))[0] == "no"

    run(exercise())


def test_filled_from_a_file(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True)
            first = await here.add("Fictional One", "+919811100201")
            second = await here.add("Fictional Two", "+919811100202")
            third = await here.add("Fictional Three", "+919811100203")
            await say(here, third, "stop")
            data = (
                b"Name,Mobile,Call permission,WhatsApp permission,How\n"
                b"One,98111 00201,Yes,yes,Wrote back on Instagram\n"
                b"Two,9811100202,No,,\n"
                b"Three,9811100203,yes,,\n"
                b"Nobody,9811100204,yes,,\n"
                b"Odd,9811100201,perhaps,,\n"
            )

            async def put(**query: Any) -> Any:
                return await here.client.post(
                    f"{BASE}/permission/file",
                    params={"file": "yes.csv", **query},
                    content=data,
                    headers=WRITE,
                )

            assert (await put()).status_code == 403  # a manager's
            here.as_admin()
            checked = (await put()).json()
            assert [row["fate"] for row in checked["rows"]] == [
                "new",
                "new",
                "stop",
                "not_here",
                "fault",
            ]
            assert await permit(here, first) == ("not_asked", "not_asked")
            command = str(uuid4())
            assert (await put(command_id=command, digest="0" * 64)).status_code == 409
            for _ in range(2):  # sent twice, put in once
                saved = await put(command_id=command, digest=checked["digest"])
                assert saved.status_code == 200, saved.text
            assert await permit(here, first) == ("yes", "yes")
            assert await permit(here, second) == ("no", "not_asked")
            assert (await permit(here, third))[0] == "stop"
            async with here.setup.sessions() as db:
                lines = (
                    await db.scalars(
                        select(LeadEvent).where(
                            LeadEvent.lead_id == UUID(first),
                            LeadEvent.data[permission.CALL].as_string() == "yes",
                        )
                    )
                ).all()
            assert len(lines) == 1 and lines[0].data["how"] == "Wrote back on Instagram"

    run(exercise())


def test_a_files_yes_for_a_second_number_opens_nobody(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await rule(here, on=True, calls="only_yes")
            leads = [await here.add(f"Fictional {at}", f"+9198111002{at}1") for at in range(1, 6)]
            async with here.setup.sessions() as db, db.begin():
                for at, lead in enumerate(leads, 1):
                    row = await db.get(Lead, UUID(lead))
                    assert row is not None and row.phone == f"+9198111002{at}1"
                    numbers = [row.phone, f"+9198111002{at}2"]
                    row.payload = {**(row.payload or {}), "phone_numbers": numbers}
            data = (
                b"Mobile,Call permission,WhatsApp permission,How\n"
                b"9811100212,yes,yes,Her brother said so\n"
                b"9811100222,asked,,\n"
                b"9811100232,stop,yes,\n"  # a stop is taken from any number
                b"9811100241,no,,\n"
                b"9811100242,yes,,\n"  # is no other answer of the same person
                b"9811100251,yes,,\n"
            )
            here.as_admin()

            async def put(**query: Any) -> Any:
                done = await here.client.post(
                    f"{BASE}/permission/file",
                    params={"file": "yes.csv", **query},
                    content=data,
                    headers=WRITE,
                )
                assert done.status_code == 200, done.text
                return done.json()

            checked = await put()
            saved = await put(command_id=str(uuid4()), digest=checked["digest"])
            for read in (checked, saved):
                assert [row["fate"] for row in read["rows"]] == [
                    "second",
                    "second",
                    "new",
                    "new",
                    "second",
                    "new",
                ]
                assert [row["note"] for row in read["rows"]] == [
                    *(permission.SECOND,) * 3,
                    None,
                    permission.SECOND,
                    None,
                ]
            here.as_seller()
            assert [await permit(here, lead) for lead in leads] == [
                ("not_asked", "not_asked"),
                ("not_asked", "not_asked"),
                ("stop", "not_asked"),
                ("no", "not_asked"),
                ("yes", "not_asked"),
            ]
            assert await rung(here) == {leads[4]}

    run(exercise())


def test_a_new_seller_reads_one_kind_sentence(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def not_yet(*_: Any) -> bool:
        return False

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await here.add("Fictional Asha", "+919811100301")
            monkeypatch.setattr(permission, "may_call", not_yet)
            assert (await get(here, "/me"))["calls_closed"]["href"] == "/ask-dipak?view=train"
            assert await listed(here, "view=to_call") == set()
            assert (await get(here, "/badge"))["to_call"] == 0
            refused = await get(here, "/next", 403)
            assert refused["detail"] == permission.CLOSED.words

    run(exercise())


def test_the_learning_path_itself_opens_start_calling(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Asha", "+919811100302")

            async def path(on: bool, **row: Any) -> None:
                async with here.setup.sessions() as db, db.begin():
                    settings = await db.get(LeadDeskSettings, here.tenant_id)
                    if settings is None:
                        settings = LeadDeskSettings(
                            tenant_id=here.tenant_id,
                            revision=1,
                            config={},
                            updated_at=datetime.now(UTC),
                        )
                        db.add(settings)
                    person = str(here.seller.person_id)
                    settings.config = {
                        **settings.config,
                        seller_path.brain.FLAG: True,
                        seller_path.review.KEY: {"on": on, "people": {person: row}},
                    }

            await path(True)
            assert "calls_closed" in await get(here, "/me")
            assert (await get(here, "/next", 403))["detail"] == permission.CLOSED.words
            await path(True, call={"by": str(uuid4())})
            assert "calls_closed" not in await get(here, "/me")
            assert await rung(here) == {lead}
            await path(False)
            assert await rung(here) == {lead}

    run(exercise())


async def words(here: World, *leads: str) -> tuple[str, list[str]]:
    """The seller's phone alert for several leads, and the title of each one's own."""
    async with here.setup.sessions() as db:
        desk = desk_of(here, db, here.seller.person_id, "member")
        several = await desk.alert_summary()
        return f"{several.title}: {several.body}", [
            (await desk.alert_text(UUID(one))).title for one in leads
        ]


async def phones(here: World) -> None:
    now = datetime.now(UTC)
    async with here.setup.sessions() as db, db.begin():
        for at, person in enumerate((here.seller.person_id, here.setup.state.person_id)):
            db.add(
                LeadDevice(
                    id=uuid4(),
                    tenant_id=here.tenant_id,
                    person_id=person,
                    platform="android",
                    token=str(uuid4()),
                    token_sha256=str(at) * 64,
                    created_at=now,
                    last_seen_at=now,
                )
            )


async def is_due(here: World, ago: timedelta) -> None:
    """Everybody's follow-up came due this long ago, and no phone rang for it yet."""
    async with here.setup.sessions() as db, db.begin():
        await db.execute(
            update(Lead)
            .where(Lead.tenant_id == here.tenant_id)
            .values(next_action_at=datetime.now(UTC) - ago, alerted_due_at=None)
        )


async def pushed(here: World) -> dict[UUID, set[str]]:
    """Whose phone rings now for which follow-ups."""
    async with here.setup.sessions() as db, db.begin():
        return {
            alert.person_id: {str(lead) for kind, lead in alert.leads if kind == "due"}
            for alert in await push.collect(db, datetime.now(UTC))
        }


DONE = {"fallback": {"recent"}}


async def day(here: World) -> str:
    """Every list of the seller's day, and what is due soon, as one text; not whom they
    called last, which asks for nothing."""
    async with here.setup.sessions() as db:
        desk = desk_of(here, db, here.seller.person_id, "member")
        return "\n".join(
            [
                (await team.my_day_for(desk)).model_dump_json(exclude=DONE),
                (await response_queue.view(desk)).model_dump_json(),
                str(await due_soon.soon(desk)),
            ]
        )


def test_no_alert_and_no_list_asks_to_call_who_said_no(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await be_owner(here)
            await phones(here)
            stop = await here.add("Fictional Stopword", "+919811100401")
            no = await here.add("Fictional Noword", "+919811100402")
            fine = await here.add("Fictional Fineword", "+919811100403")
            every = (stop, no, fine)
            for lead in every:
                await here.dispose(lead, connected=False, reason="did_not_pick")
            await is_due(here, timedelta(minutes=2))

            # Off, everything is as it was.
            several, each = await words(here, *every)
            assert several.startswith("3 leads to call now")
            assert all(one.startswith("Call ") for one in each)
            today = await day(here)
            assert all(name in today for name in ("Stopword", "Noword", "Fineword"))

            await rule(here, on=True)
            await say(here, stop, "stop")
            await say(here, no, "no")
            await is_due(here, timedelta(minutes=2))
            several, each = await words(here, *every)
            assert several == "1 lead to call now: Fictional Fineword"
            assert each == [
                "Follow-up: Fictional Stopword",
                "Follow-up: Fictional Noword",
                "Call Fictional Fineword now",
            ]
            async with here.setup.sessions() as db:
                desk = desk_of(here, db, here.seller.person_id, "member")
                told = await desk.alert_text(UUID(stop))
                evening = await digest_push.counts(desk)
            assert told.body.startswith("They said stop to calls")
            today = await day(here)
            assert "Stopword" not in today and "Noword" not in today and "Fineword" in today
            assert evening == {"follow_ups": 1, "overdue": 1, "new": 0}

            # Nobody left to call: no number, no name.
            await say(here, fine, "no")
            several, _ = await words(here)
            assert several == "Follow-ups are due: Open Sales XRay to see who."

            # Asked first, and not asked yet: no alert says to call them.
            asked = await here.add("Fictional Askedword", "+919811100404")
            await rule(here, calls="only_yes")
            await is_due(here, timedelta(minutes=2))
            _, each = await words(here, asked)
            assert each == ["Follow-up: Fictional Askedword"]
            assert "Askedword" not in await day(here)

    run(exercise())


def test_a_seller_whose_calls_are_closed_is_asked_to_call_nobody(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await phones(here)
            lead = await here.add("Fictional Learnword", "+919811100411")
            await here.dispose(lead, connected=False, reason="did_not_pick")
            await pushed(here)  # that it is new is told first
            await is_due(here, timedelta(minutes=2))
            assert (await pushed(here))[here.seller.person_id] == {lead}
            assert "Learnword" in await day(here)

            async def not_yet(_: Any, __: UUID, person: UUID) -> bool:
                return person != here.seller.person_id

            monkeypatch.setattr(permission, "may_call", not_yet)
            await is_due(here, timedelta(minutes=1))
            assert here.seller.person_id not in await pushed(here)
            several, (one,) = await words(here, lead)
            assert several == "Follow-ups are due: Open Sales XRay to see who."
            assert one == "Follow-up: Fictional Learnword"
            assert "Learnword" not in await day(here)
            async with here.setup.sessions() as db:
                desk = desk_of(here, db, here.seller.person_id, "member")
                assert await team.nudge_now(desk) is None
                # A manager who looks at the seller's day sees the same.
                boss = desk_of(here, db, here.setup.state.person_id, "admin")
                shown = await team.my_day_for(boss, here.seller.person_id)
                assert "Learnword" not in shown.model_dump_json(exclude=DONE)

    run(exercise())
