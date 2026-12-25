"""A WhatsApp chat never says more than it knows, on PostgreSQL with Meta faked.

A send that Meta never answered is not called unsent; a caption reaches them whole or not at
all; a chat on a number connected again is read; somebody without a saved phone can still be
answered; a no is not undone by a word; a reaction answers nobody.
"""

from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk.ai_replies import service as ai_service
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.whatsapp import cloud
from tests.database import test_lead_desk_chat_send_postgresql as chats
from tests.database.test_lead_desk_chat_send_postgresql import (
    BASE,
    FILE,
    OTHER,
    PDF,
    WA,
    WRITE,
    Desk,
    FakeCloud,
    scene,
)

postgres_harness = chats.postgres_harness


def test_a_send_nobody_answered_is_not_called_unsent(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def silent(self: Any, number: str, token: str, **what: Any) -> str:
        raise cloud.WhatsAppError("WhatsApp didn't answer.", unsure=True)

    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 5)
        with monkeypatch.context() as patch:
            patch.setattr(FakeCloud, "send_text", silent)
            got = await desk.say(lead, text="Hello")
        assert got.status_code == 200, got.text
        mine = got.json()["messages"][-1]
        assert mine["status"] == "failed"
        assert mine["error"].startswith("Not confirmed") and "may have reached" in mine["error"]
        # Sending it once more is for somebody who has looked, never one tap in the list.
        assert mine["again"] is True
        [row] = await desk.list()
        assert row["lastError"].startswith("Not confirmed") and row["lastId"] is None

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_caption_goes_whole_or_not_at_all(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 5)
        for caption, status in (("a" * 1025, 422), ("a" * 1024, 200)):
            got = await desk.client.post(
                f"{BASE}/leads/{lead}/whatsapp/file",
                params={"commandId": str(uuid4()), "filename": "a.pdf"},
                content=PDF,
                headers={**FILE, "x-caption": caption},
            )
            assert got.status_code == status, got.text
        assert [one["caption"] for one in FakeCloud.sent] == ["a" * 1024]
        # A sound carries no words, so none are kept as if they had gone.
        sound = await desk.client.post(
            f"{BASE}/leads/{lead}/whatsapp/file",
            params={"commandId": str(uuid4()), "filename": "a.mp3"},
            content=b"ID3 fictional",
            headers={**FILE, "x-caption": "Listen"},
        )
        assert sound.status_code == 422, sound.text
        assert len(FakeCloud.sent) == 1

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_chat_from_before_the_number_was_connected_again_is_read(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        old = await desk.number("20001", status="disconnected", disconnected_at=desk.now)
        await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, old, 20, wamid="wamid.BEFORE")
        chat = await desk.chat(lead)
        read = await desk.client.post(
            f"{BASE}/chats/read",
            json={
                "channel": "whatsapp",
                "leadId": str(lead),
                "accountId": chat["numbers"][0]["id"],
            },
            headers=WRITE,
        )
        assert read.status_code == 200, read.text
        assert (await desk.list())[0]["unread"] == 0
        # A lead with no message at all still has no chat to read.
        empty = await desk.lead("Ravi Fictional", OTHER)
        none = await desk.client.post(
            f"{BASE}/chats/read",
            json={
                "channel": "whatsapp",
                "leadId": str(empty),
                "accountId": chat["numbers"][0]["id"],
            },
            headers=WRITE,
        )
        assert none.status_code == 404

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_somebody_without_a_saved_phone_can_be_answered(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 5)
        async with desk.setup.sessions() as db, db.begin():
            row = await db.get(Lead, lead)
            assert row is not None
            row.phone = None
        chat = await desk.chat(lead)
        assert chat["held"] is None and "files" in chat["can"]
        assert (await desk.say(lead, text="Hello")).status_code == 200
        assert FakeCloud.sent[-1]["to"] == WA

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_word_does_not_undo_their_no(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 5)
        async with desk.setup.sessions() as db, db.begin():
            db.add(
                LeadEvent(
                    id=uuid4(),
                    tenant_id=desk.tenant,
                    lead_id=lead,
                    kind="edited",
                    data={"whatsapp_opt_in": False, "how": "They wrote STOP on WhatsApp"},
                    created_at=desk.now,
                )
            )
        for how in ("k", "...", "Said yes on a call", "Ticked it on our form"):
            got = await desk.client.post(
                f"{BASE}/leads/{lead}/whatsapp/opt-in",
                json={"commandId": str(uuid4()), "agreed": True, "how": how},
                headers=WRITE,
            )
            assert got.status_code == 422, how
        assert (await desk.chat(lead))["stopped"] is True

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_reaction_is_no_answer_and_no_question_for_the_ai(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        asked = await desk.message(lead, number, 5, body="What is the price?", wamid="wamid.Q")
        on = {"kind": "reaction", "body": "👍", "media": {"target": "wamid.Q"}}
        await desk.message(lead, number, 3, direction="out", **on)
        await desk.message(lead, number, 2, **on)
        async with desk.setup.sessions() as db:
            row = await db.get(Lead, lead)
            assert row is not None
            chat = await ai_service.prepare(db, row, "whatsapp", now=desk.now)
        assert chat.answered is False
        assert chat.last_in_id == asked
        assert [turn.text for turn in chat.turns] == ["What is the price?"]

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_chat_says_what_matters_about_them_only_when_known(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 5)

        async def told(**what: Any) -> str | None:
            async with desk.setup.sessions() as db, db.begin():
                row = await db.get(Lead, lead)
                assert row is not None
                for key, value in what.items():
                    setattr(row, key, value)
            about: str | None = (await desk.chat(lead))["about"]
            return about

        assert await told(interest=None, next_action_note=None) is None
        assert await told(interest="2 BHK flat") == "Interested in: 2 BHK flat"
        assert await told(next_action_note="share the plan") == "Next: share the plan"

    scene(postgres_harness, tmp_path, monkeypatch, play)
