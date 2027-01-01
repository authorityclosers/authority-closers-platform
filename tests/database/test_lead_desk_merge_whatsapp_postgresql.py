"""One person, two leads merged into one, two phone numbers: an answer goes to the number that
wrote, a STOP from either number stands on both leads, and Take back gives each its own, with
their Instagram messages, a recording that comes later and the count of a call marked since."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.lead_desk import merging, outreach, permission
from ac_platform.lead_desk.ai_replies import gate
from ac_platform.lead_desk.contracts import CallPrivacy
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import (
    Lead,
    LeadDeskSettings,
    LeadEvent,
    LeadMerge,
    LeadSocialAccount,
    LeadSocialMessage,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.social import inbox as social
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import campaigns, cloud
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_merge_undo_postgresql import change, merge, phone_log, undo
from tests.database.test_lead_desk_permission_postgresql import be_owner, rule
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world

# A Monday, half past ten at night in India: the office is closed.
NIGHT = datetime(2027, 1, 18, 17, 0, tzinfo=UTC)
CFG: Any = None


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


@pytest.fixture(autouse=True)
def no_real_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(whatsapp, "token", lambda cfg, row: "made-up")


class Api:
    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []

    async def send_text(self, _number: str, _token: str, *, to: str, body: str) -> str:
        self.sent.append((to, body))
        return f"wamid.OUT{uuid4().hex}"


class Line:
    """The company's own WhatsApp number, with an answer for after hours."""

    def __init__(self, here: World) -> None:
        self.here, self.api, self.id = here, Api(), str(uuid4().int)[:16]

    async def __aenter__(self) -> Line:
        here, now = self.here, datetime.now(UTC)
        async with here.setup.sessions() as db, db.begin():
            db.add(
                LeadWhatsAppNumber(
                    id=uuid4(),
                    tenant_id=here.tenant_id,
                    waba_id="1000000001",
                    phone_number_id=self.id,
                    display_number="+91 90000 00000",
                    token={},
                    status="active",
                    config={"out_of_hours": {"on": True, "text": "We open at 9."}},
                    connected_by_person_id=here.setup.state.person_id,
                    created_at=now,
                    updated_at=now,
                )
            )
            hours = {
                "days": [0, 1, 2, 3, 4],
                "start": "09:00",
                "end": "18:00",
                "pause_leads": False,
            }
            row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
            if row is None:
                row = LeadDeskSettings(
                    tenant_id=here.tenant_id, revision=1, config={}, updated_at=now
                )
                db.add(row)
            row.config = {**(row.config or {}), "work_hours": hours}
        return self

    async def __aexit__(self, *_: object) -> None:
        async with self.here.setup.sessions() as db, db.begin():
            await db.execute(
                update(LeadWhatsAppNumber)
                .where(LeadWhatsAppNumber.phone_number_id == self.id)
                .values(status="disconnected", disconnected_at=datetime.now(UTC))
            )

    async def hears(self, words: str, wa: str, at: datetime | None = None) -> None:
        at = at or datetime.now(UTC)
        message = cloud.Inbound(
            phone_number_id=self.id,
            wa_id=wa,
            wamid=f"wamid.{uuid4().hex}",
            kind="text",
            body=words,
            media=None,
            at=at,
            profile_name="Fictional",
        )
        async with self.here.setup.sessions() as db, db.begin():
            await whatsapp.receive(db, cloud.Delivery(inbound=[message]), now=at)

    async def after_hours(self, at: datetime) -> None:
        api: Any = self.api
        async with self.here.setup.sessions() as db:
            await whatsapp.out_of_hours_replies(db, CFG, api, now=at, save=db.commit)
            await db.commit()

    async def answer(self, lead_id: str, words: str, at: datetime | None = None) -> None:
        here = self.here
        seller = Viewer(here.seller.person_id, here.tenant_id, "member", "Fictional Seller")
        api: Any = self.api
        async with here.setup.sessions() as db, db.begin():
            await whatsapp.send(
                LeadDesk(db, seller, now=at or datetime.now(UTC)),
                CFG,
                api,
                UUID(lead_id),
                command_id=uuid4(),
                number_id=None,
                body=words,
                template=None,
                language=None,
                values=[],
            )


async def two_leads(here: World, digits: str) -> tuple[str, str]:
    kept = await here.add("Fictional Kept", f"98760 {digits}1")
    other = await here.add("Fictional Other", f"98760 {digits}2")
    for lead in (kept, other):
        await change(here, lead, created_at=datetime.now(UTC) - timedelta(days=1))
    return kept, other


async def to_bin(here: World, lead_id: str) -> None:
    here.as_admin()
    sent = {"command_id": str(uuid4()), "lead_ids": [lead_id]}
    done = await here.client.post(f"{BASE}/leads/bin", json=sent, headers=WRITE)
    assert done.is_success, done.text
    here.as_seller()


async def chat(here: World, lead_id: str) -> list[str | None]:
    async with here.setup.sessions() as db:
        said = select(LeadWhatsAppMessage.body).where(LeadWhatsAppMessage.lead_id == UUID(lead_id))
        return list(await db.scalars(said.order_by(LeadWhatsAppMessage.created_at)))


def test_an_answer_goes_to_the_number_that_wrote(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here, Line(here) as line:
            kept, other = await two_leads(here, "7500")
            await merge(here, kept, other)
            await line.hears("Are you open now?", "919876075002", NIGHT)
            for half_minute in range(3):
                await line.after_hours(NIGHT + timedelta(seconds=30 * half_minute))
            assert line.api.sent == [("919876075002", "We open at 9.")]

            await line.answer(kept, "Yes, tell me.", NIGHT + timedelta(minutes=5))
            assert line.api.sent[1:] == [("919876075002", "Yes, tell me.")]
            await line.hears("This is my other phone", "919876075001", NIGHT + timedelta(minutes=6))
            await line.answer(kept, "Got it.", NIGHT + timedelta(minutes=7))
            assert line.api.sent[2:] == [("919876075001", "Got it.")]

    run(exercise())


def test_someone_in_the_bin_keeps_nobody_else_waiting(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here, Line(here) as line:
            binned = await here.add("Fictional Binned", "98760 75003")
            await here.add("Fictional Else", "98760 75004")
            await to_bin(here, binned)
            await line.hears("Hello?", "919876075003", NIGHT)
            await line.hears("Hello too?", "919876075004", NIGHT + timedelta(seconds=1))
            await line.after_hours(NIGHT + timedelta(seconds=30))
            assert line.api.sent == [("919876075004", "We open at 9.")]

    run(exercise())


def test_a_stop_from_either_number_stands_on_both_leads(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here, Line(here) as line:
            kept, other = await two_leads(here, "7510")
            for digits in ("919876075101", "919876075102"):
                await line.hears("Hello", digits)
            await merge(here, kept, other)
            await line.hears("STOP", "919876075102")
            boss = Viewer(here.setup.state.person_id, here.tenant_id, "admin", "Fictional Admin")
            async with here.setup.sessions() as db:
                desk = LeadDesk(db, boss)
                leads = {name: await db.get(Lead, UUID(name)) for name in (kept, other)}
                for name, lead in leads.items():
                    assert lead is not None
                    assert await whatsapp.said_no(db, lead)
                    agreed, how = await whatsapp.opt_in_state(db, lead)
                    assert not agreed and how
                    found = await outreach.opt_outs(db, here.tenant_id, UUID(name))
                    assert found == {"whatsapp"}
                [row] = await whatsapp.numbers(db, here.tenant_id)
                ready, skipped = await whatsapp.bulk_plan(desk, row, [UUID(kept), UUID(other)])
                assert (ready, skipped) == ([], {"said_stop": 1, "merged": 1})
                assert set(skipped) <= set(whatsapp.SKIP_WORDS)
                chosen = await campaigns.audience(
                    desk, {"owners": [str(here.seller.person_id)], "lead_ids": [kept, other]}
                )
                assert other not in {str(lead.id) for lead in chosen}
                # One that was already in a campaign when it was merged stops there.
                campaign: Any = SimpleNamespace(tenant_id=here.tenant_id, kind="broadcast")
                nobody: Any = None
                assert (
                    await campaigns._stop_reason(
                        db, campaign, nobody, leads[other], {}, now=datetime.now(UTC)
                    )
                    == "merged"
                )
            for lead_id in (kept, other):
                with pytest.raises(DeskError):
                    await line.answer(lead_id, "One more thing")
            assert line.api.sent == []

    run(exercise())


async def may_write(here: World, *leads: str) -> list[bool]:
    """Whether these people may be written to, as every reader of their words has it."""
    found = []
    async with here.setup.sessions() as db:
        for lead_id in leads:
            lead = await db.get(Lead, UUID(lead_id))
            assert lead is not None
            state = (await permission.states(db, here.tenant_id, [lead]))[lead.id][1]
            stops = {
                await gate.standing(db, lead, "whatsapp") == "stop",
                await whatsapp.said_no(db, lead),
                "whatsapp" in await outreach.opt_outs(db, here.tenant_id, lead.id),
                state == "stop",
            }
            assert len(stops) == 1, (lead_id, state, stops)
            found.append(stops == {False})
    return found


# What is heard, before and after the merge ("="), from the lead that stays (K) and the one
# merged into it (G); whether they may be written to as one, and K and G once they part again.
WORDS = {
    "their own stop stays": ("K STOP, =, G START", False, [False, True]),
    "a merged one's stop": ("G STOP, =, G START", True, [True, True]),
    "both within the merge": ("=, G STOP, G START", True, [True, True]),
    "both had stopped": ("K STOP, G STOP, =, G START", False, [False, True]),
    "the other stops too": ("G STOP, =, K STOP, G START", False, [False, True]),
    "and stops again": ("G STOP, =, G START, G STOP", False, [True, False]),
    "the lead's own yes": ("K STOP, G STOP, =, K START", True, [True, False]),
    "one after the other": ("K STOP, G STOP, =, G START, K START", True, [True, True]),
    "a yes before the merge": ("K STOP, G STOP, G START, =", False, [False, True]),
    "nobody stopped": ("=, G START", True, [True, True]),
}


async def hear(here: World, line: Line, words: str, kept: str, other: str, digits: str) -> str:
    merge_id = ""
    for each in words.split(", "):
        if each == "=":
            merge_id = await merge(here, kept, other)
        else:
            who, said = each.split()
            await line.hears(said, digits + ("1" if who == "K" else "2"))
    return merge_id


@pytest.mark.parametrize("name", WORDS)
def test_a_yes_lifts_only_the_stop_of_its_own_number(
    postgres_harness: Any, tmp_path: Path, name: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here, Line(here) as line:
            await be_owner(here)
            await rule(here, on=True)
            kept, other = await two_leads(here, "7550")
            words, as_one, apart = WORDS[name]
            merge_id = await hear(here, line, words, kept, other, "91987607550")
            assert await may_write(here, kept) == [as_one]
            assert (await undo(here, merge_id)).status_code == 200
            assert await may_write(here, kept, other) == apart

    run(exercise())


def test_while_nobody_is_asked_first_a_yes_lifts_every_stop(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here, Line(here) as line:
            kept, other = await two_leads(here, "7560")
            words = "K STOP, =, G START"
            merge_id = await hear(here, line, words, kept, other, "91987607560")
            assert await may_write(here, kept) == [True]
            async with here.setup.sessions() as db:
                said = await db.scalar(
                    select(LeadEvent.data)
                    .where(LeadEvent.lead_id == UUID(kept), LeadEvent.kind == "edited")
                    .order_by(LeadEvent.created_at.desc())
                    .limit(1)
                )
            # For everybody: the line names no number of its own.
            assert said is not None and said["whatsapp_opt_in"] is True
            assert merging.mark(UUID(other)).keys().isdisjoint(said)
            assert (await undo(here, merge_id)).status_code == 200
            assert await may_write(here, kept, other) == [True, True]

    run(exercise())


@pytest.mark.parametrize("earlier", [False, True], ids=["now", "an earlier merge"])
def test_take_back_returns_the_newer_messages(
    postgres_harness: Any, tmp_path: Path, earlier: bool
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here, Line(here) as line:
            kept, other = await two_leads(here, "7530" if earlier else "7520")
            mine, theirs = (
                f"9198760{'7530' if earlier else '7520'}{digit}" for digit in ("1", "2")
            )
            await line.hears("Hello", theirs)
            merged = await merge(here, kept, other)
            if earlier:
                # Merges made before 23 Dec 2026 don't say the merged lead's number.
                async with here.setup.sessions() as db, db.begin():
                    row = await db.get(LeadMerge, UUID(merged))
                    assert row is not None
                    numbers = dict(row.moved.get("numbers", {}))
                    numbers.pop("gone_phone", None)
                    row.moved = {**row.moved, "numbers": numbers}
            await line.hears("Still there?", theirs)
            await line.hears("From my own phone", mine)
            assert await chat(here, kept) == ["Hello", "Still there?", "From my own phone"]
            assert (await undo(here, merged)).is_success
            assert await chat(here, kept) == ["From my own phone"]
            assert await chat(here, other) == ["Hello", "Still there?"]

    run(exercise())


async def rings(here: World, digits: str, *minutes: int) -> list[UUID]:
    """Calls the seller's phone logged with this number, so many minutes ago."""
    now = datetime.now(UTC)
    rows = [
        {
            "number": f"+{digits}",
            "log_id": f"p-{digits}-{ago}",
            "started_at": (now - timedelta(minutes=ago)).isoformat(),
        }
        for ago in minutes
    ]
    sent = await phone_log(here, str(uuid4()), *rows)
    return [UUID(call["event_id"]) for call in sent["calls"]]


def as_seller(here: World) -> Viewer:
    return Viewer(here.seller.person_id, here.tenant_id, "member", "Fictional Seller")


@pytest.mark.parametrize("before", [False, True], ids=["made since", "made before the merge"])
def test_take_back_counts_no_call_that_was_marked_private(
    postgres_harness: Any, tmp_path: Path, before: bool
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            digits = "7550" if before else "7540"
            kept, other = await two_leads(here, digits)
            await change(here, kept, calls=3)
            events = await rings(here, f"9198760{digits}2", 18, 9) if before else []
            merged = await merge(here, kept, other)
            if not before:
                events = await rings(here, f"9198760{digits}2", 2, 1)
            async with here.setup.sessions() as db, db.begin():
                await LeadDesk(db, as_seller(here)).set_call_privacy(
                    events[0], CallPrivacy(command_id=uuid4(), private=True)
                )
            assert (await here.stored(kept)).calls == 4
            assert (await undo(here, merged)).is_success
            assert ((await here.stored(kept)).calls, (await here.stored(other)).calls) == (3, 1)

    run(exercise())


def test_a_recording_follows_its_call_after_take_back(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept, other = await two_leads(here, "7560")
            merged = await merge(here, kept, other)
            [event] = await rings(here, "919876075602", 1)
            [mine] = await rings(here, "919876075601", 3)
            assert (await undo(here, merged)).is_success
            # The phone was told the kept lead, before the merge was taken back.
            for lead_id, call, goes_to in ((kept, event, other), (kept, mine, kept)):
                audio = uuid4()
                async with here.setup.sessions() as db, db.begin():
                    await LeadDesk(db, as_seller(here)).attach_recording(
                        UUID(lead_id), command_id=uuid4(), submission_id=audio, call_event_id=call
                    )
                on = {
                    str(row.lead_id)
                    for one in (kept, other)
                    for row in await here.events(one)
                    if row.data.get("submission_id") == str(audio)
                }
                assert on == {goes_to}
            # A call of the kept lead's own is not on the other one.
            with pytest.raises(DeskError):
                async with here.setup.sessions() as db:
                    await LeadDesk(db, as_seller(here)).attach_recording(
                        UUID(other), command_id=uuid4(), submission_id=uuid4(), call_event_id=mine
                    )

    run(exercise())


def test_instagram_messages_go_back_with_their_lead(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept, other = await two_leads(here, "7570")
            now = datetime.now(UTC)
            account = uuid4()
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    LeadSocialAccount(
                        id=account,
                        tenant_id=here.tenant_id,
                        page_id="5550001",
                        page_name="Fictional Homes",
                        ig_user_id="7770001",
                        ig_username="fictional.homes",
                        token={},
                        status="active",
                        config={},
                        connected_by_person_id=here.setup.state.person_id,
                        created_at=now,
                        updated_at=now,
                    )
                )

            async def writes(words: str, user_id: str, first_on: str | None = None) -> str:
                """A direct message, on the lead the server finds for it."""
                at = datetime.now(UTC)
                async with here.setup.sessions() as db, db.begin():
                    row = await db.get(LeadSocialAccount, account)
                    assert row is not None
                    lead = await db.get(Lead, UUID(first_on)) if first_on else None
                    if lead is None:
                        lead, _ = await social.lead_for(
                            db, row, "instagram", user_id, "Fictional", now=at
                        )
                    assert lead is not None
                    db.add(
                        LeadSocialMessage(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            account_id=account,
                            lead_id=lead.id,
                            channel="instagram",
                            user_id=user_id,
                            direction="in",
                            kind="text",
                            body=words,
                            status="received",
                            created_at=at,
                        )
                    )
                    return str(lead.id)

            async def heard(lead_id: str) -> list[str | None]:
                async with here.setup.sessions() as db:
                    said = select(LeadSocialMessage.body).where(
                        LeadSocialMessage.lead_id == UUID(lead_id)
                    )
                    return list(await db.scalars(said.order_by(LeadSocialMessage.created_at)))

            await writes("Is it free?", "88001", other)
            await writes("My own account", "88002", kept)
            merged = await merge(here, kept, other)
            assert await writes("Anyone there?", "88001") == kept
            assert await writes("Mine again", "88002") == kept
            assert (await undo(here, merged)).is_success
            assert await heard(other) == ["Is it free?", "Anyone there?"]
            assert await heard(kept) == ["My own account", "Mine again"]
            assert await writes("Thanks", "88001") == other

    run(exercise())


@pytest.mark.parametrize("path", ["reports/performance", "performance/sellers"])
def test_a_merge_and_its_take_back_are_nobodys_sale(
    postgres_harness: Any, tmp_path: Path, path: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            kept, sold = await two_leads(here, "7580")
            assert (await here.move(sold, "won", amount=50000)).is_success
            long_ago = datetime.now(UTC) - timedelta(days=20)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadEvent)
                    .where(LeadEvent.lead_id == UUID(sold))
                    .values(created_at=long_ago)
                )
            await change(here, sold, created_at=long_ago, stage_at=long_ago)

            async def won(days: int) -> int:
                here.as_admin()
                got = await here.client.get(f"{BASE}/{path}", params={"days": days})
                here.as_seller()
                assert got.status_code == 200, got.text
                body = got.json()
                return int(body["current" if path.startswith("reports") else "inbound"]["won"])

            assert (await won(7), await won(30)) == (0, 1)
            merged = await merge(here, kept, sold)
            assert (await won(7), await won(30)) == (0, 1)
            assert (await undo(here, merged)).is_success
            assert (await won(7), await won(30)) == (0, 1)

    run(exercise())
