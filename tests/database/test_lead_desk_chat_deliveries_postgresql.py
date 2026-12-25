"""WhatsApp's deliveries as Meta sends them: some twice, and in no fixed order.

Whatever comes first, a chat ends up the same: one bubble for each message, with its last
words, and the head of the WhatsApp settings says what is so now.
"""

from itertools import permutations
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import select

from ac_platform.lead_desk import connected_apps
from ac_platform.lead_desk.models import Lead, LeadWhatsAppMessage, LeadWhatsAppNumber
from ac_platform.lead_desk.whatsapp import cloud, inbox
from tests.database.test_lead_desk_chat_send_postgresql import WA, Desk, scene
from tests.database.test_lead_desk_chat_truth_postgresql import (
    postgres_harness as postgres_harness,
)


async def _meta(desk: Desk, field: str = "messages", **value: Any) -> inbox.Received:
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "id": "1000000001",
                "changes": [
                    {
                        "field": field,
                        "value": {
                            "messaging_product": "whatsapp",
                            "metadata": {"phone_number_id": "20001"},
                            **value,
                        },
                    }
                ],
            }
        ],
    }
    async with desk.setup.sessions() as db, db.begin():
        return await inbox.receive(db, cloud.parse(payload), now=desk.now)


def _one(desk: Desk, wamid: str, seconds: int, wa: str, **more: Any) -> dict[str, Any]:
    at = int(desk.now.timestamp()) - 900 + seconds
    return {"from": wa, "id": wamid, "timestamp": str(at), **more}


def _words(body: str) -> dict[str, Any]:
    return {"type": "text", "text": {"body": body}}


def test_an_edit_or_a_delete_may_come_before_its_message(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        await desk.number("20001")
        for turn, order in enumerate(permutations(range(3))):
            wa = f"9190000010{turn:02d}"
            lead = await desk.lead(phone=wa)
            first, second = f"wamid.{turn}.1", f"wamid.{turn}.2"
            edits = [
                _one(desk, first, 1, wa, **_words("2 BHK")),
                _one(
                    desk,
                    f"wamid.{turn}.E1",
                    20,
                    wa,
                    type="edit",
                    edit={"original_message_id": first, "message": _words("3 BHK")},
                ),
                _one(
                    desk,
                    f"wamid.{turn}.E2",
                    40,
                    wa,
                    type="edit",
                    edit={"original_message_id": first, "message": _words("4 BHK")},
                ),
            ]
            deletes = [
                _one(desk, second, 50, wa, **_words("Wrong chat")),
                _one(
                    desk,
                    f"wamid.{turn}.D",
                    60,
                    wa,
                    type="revoke",
                    revoke={"original_message_id": second},
                ),
            ]
            for index in order:
                for _ in range(2):
                    await _meta(desk, messages=[edits[index]])
            for one in deletes if turn % 2 else reversed(deletes):
                for _ in range(2):
                    await _meta(desk, messages=[one])
            chat = await desk.chat(lead)
            assert [
                (m["kind"], m["text"], m["edited"], m["deleted"], m["what"])
                for m in chat["messages"]
            ] == [("text", "4 BHK", True, False, None), ("text", None, False, True, None)], order
            assert chat["windowOpen"] is True
        async with desk.setup.sessions() as db:
            rows = (await db.scalars(select(LeadWhatsAppMessage))).all()
        assert len(rows) == 12
        assert all((row.media or {})["before"][0] in ("2 BHK", "Wrong chat") for row in rows)

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_stop_is_heard_whatever_comes_first(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        await desk.number("20001")
        # Somebody new: the change to "Stop" comes first, when there is no lead yet.
        change = _one(
            desk,
            "wamid.E",
            20,
            WA,
            type="edit",
            edit={"original_message_id": "wamid.1", "message": _words("Stop")},
        )
        assert (await _meta(desk, messages=[change])).leads_created == 0
        assert await desk.list() == []
        got = await _meta(
            desk,
            contacts=[{"wa_id": WA, "profile": {"name": "Asha Fictional"}}],
            messages=[_one(desk, "wamid.1", 1, WA, **_words("Hello"))],
        )
        assert (got.leads_created, got.stops) == (1, 1)
        (row,) = await desk.list()
        chat = await desk.chat(UUID(row["leadId"]))
        assert chat["stopped"] is True and [m["text"] for m in chat["messages"]] == ["Stop"]

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_what_was_written_on_the_phone_and_taken_back_there(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        await desk.number("20001")
        lead = await desk.lead()
        await _meta(desk, messages=[_one(desk, "wamid.1", 1, WA, **_words("Hello"))])

        def ours(wamid: str, seconds: int, **more: Any) -> dict[str, Any]:
            return {**_one(desk, wamid, seconds, "919000020001", **more), "to": WA}

        echoes = [
            ours("wamid.O", 9, **_words("45 lakh")),
            ours("wamid.R", 12, type="revoke", revoke={"original_message_id": "wamid.O"}),
        ]
        for echo in reversed(echoes):
            for _ in range(2):
                await _meta(desk, "smb_message_echoes", message_echoes=[echo])
        shown = (await desk.chat(lead))["messages"]
        assert [(m["direction"], m["text"], m["deleted"]) for m in shown] == [
            ("in", "Hello", False),
            ("out", None, True),
        ]

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_what_whatsapp_keeps_to_itself_is_one_quiet_line(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 60 * 40)
        await desk.message(lead, number, 60 * 39, direction="out")
        unnamed = _one(
            desk,
            "wamid.U",
            5,
            WA,
            type="unsupported",
            errors=[{"code": 131051, "title": "Unknown"}],
        )
        for _ in range(2):
            await _meta(desk, messages=[unnamed])
        chat = await desk.chat(lead)
        assert [m["what"] for m in chat["messages"]] == [None, None, "unshown"]
        (row,) = await desk.list()
        assert chat["windowOpen"] is False and row["waitingSince"] is None
        assert row.get("unread") in (None, 0, False)
        # A poll is a question of theirs, though WhatsApp doesn't say what it asks.
        poll = _one(desk, "wamid.P", 9, WA, type="unsupported", unsupported={"type": "poll"})
        await _meta(desk, messages=[poll])
        chat = await desk.chat(lead)
        assert chat["messages"][-1]["what"] == "poll" and chat["windowOpen"] is True
        assert (await desk.list())[0]["waitingSince"]

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_person_without_a_number_is_one_person(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        await desk.number("20001")
        person = {"user_id": "IN.13491208655302741918", "profile": {"name": "Meera Fictional"}}

        def hers(wamid: str, seconds: int, **more: Any) -> dict[str, Any]:
            one = _one(desk, wamid, seconds, "", **more)
            del one["from"]
            return one

        # Meta's id beside the message, on the message, and on both.
        said = _words("Price?")
        await _meta(desk, contacts=[person], messages=[hers("wamid.1", 1, **said)])
        for _ in range(2):
            got = await _meta(
                desk,
                contacts=[person],
                messages=[hers("wamid.2", 2, from_user_id=person["user_id"], **said)],
            )
            assert got.leads_created == 0
        (row,) = await desk.list()
        assert row["leadName"] == "Meera Fictional"
        assert len((await desk.chat(UUID(row["leadId"])))["messages"]) == 2

        # Known by number, and the id only beside the message: later without the number.
        known = await desk.lead()
        other = {"wa_id": WA, "user_id": "IN.77", "profile": {"name": "Asha"}}
        await _meta(desk, contacts=[other], messages=[_one(desk, "wamid.3", 3, WA, **said)])
        got = await _meta(desk, messages=[hers("wamid.4", 4, from_user_id="IN.77", **said)])
        assert got.leads_created == 0
        assert len((await desk.chat(known))["messages"]) == 2

        # Once somebody adds the phone, they can be written to.
        async with desk.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, UUID(row["leadId"]))
            assert lead is not None and lead.phone is None
            lead.phone = "+919000000055"
        assert (await desk.chat(UUID(row["leadId"])))["held"] is None

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_the_head_of_the_settings_in_each_case(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        async def card() -> connected_apps.AppHealth:
            async with desk.setup.sessions() as db:
                return await connected_apps._whatsapp(db, desk.tenant)

        assert (await card()).state == "not_connected"
        number = await desk.number("20001")
        lead = await desk.lead()
        # Nothing ever sent.
        found = await card()
        assert (found.state, found.last_error, found.blockers) == ("ready", None, [])
        # All fine.
        days = 60 * 24
        await desk.message(lead, number, 9 * days, direction="out", status="delivered")
        assert (await card()).last_error is None
        # One person refused.
        await desk.message(
            lead,
            number,
            8 * days,
            wa="919000000077",
            direction="out",
            status="failed",
            error_code="100",
        )
        assert (await card()).state == "ready"
        # No payment method at Meta: so until a message arrives, also when people write.
        await desk.message(
            lead, number, 7 * days, direction="out", status="failed", error_code="131042"
        )
        await desk.message(lead, number, 5)
        found = await card()
        assert found.state == "problem" and found.last_error is not None
        assert (found.last_error.action, found.last_error.connect) == (
            "Add a payment method",
            False,
        )
        await desk.message(lead, number, 4, direction="out", status="delivered")
        assert (await card()).state == "ready"
        # A speed limit says so too.
        await desk.message(lead, number, 3, direction="out", status="failed", error_code="130429")
        assert (await card()).state == "problem"
        # Hours not set, with replies after hours switched on.
        await desk.message(lead, number, 2, direction="out", status="delivered")
        async with desk.setup.sessions() as db, db.begin():
            row = await db.get(LeadWhatsAppNumber, number)
            assert row is not None
            row.config = {"out_of_hours": {"on": True, "text": "We reply in the morning."}}
        found = await card()
        assert found.state == "ready"
        assert [block.action for block in found.blockers] == ["Set work hours"]
        # Disconnected: nothing of it is left in the head.
        await desk.message(lead, number, 1, direction="out", status="failed", error_code="190")
        assert (await card()).state == "problem"
        async with desk.setup.sessions() as db, db.begin():
            row = await db.get(LeadWhatsAppNumber, number)
            assert row is not None
            row.status, row.disconnected_at = "disconnected", desk.now
        found = await card()
        assert (found.state, found.last_error, found.blockers) == ("not_connected", None, [])

    scene(postgres_harness, tmp_path, monkeypatch, play)
