"""The seller's phone rings when a customer writes on WhatsApp, once, and opens that chat.

Disposable loopback PostgreSQL, fictional people only; no phone and no Meta.
"""

import json
from datetime import timedelta
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest

from ac_platform.lead_desk import chat_push
from ac_platform.lead_desk.chats.models import LeadChatRead
from ac_platform.lead_desk.models import LeadDevice
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_chat_send_postgresql import BASE, OTHER, Desk, scene


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def _phone(desk: Desk) -> None:
    async with desk.setup.sessions() as db, db.begin():
        db.add(
            LeadDevice(
                id=uuid4(),
                tenant_id=desk.tenant,
                person_id=desk.person,
                platform="android",
                token=str(uuid4()),
                token_sha256="a" * 64,
                created_at=desk.now,
                last_seen_at=desk.now,
            )
        )


async def _rings(desk: Desk, minutes: float = 0) -> list[chat_push.ChatAlert]:
    async with desk.setup.sessions() as db, db.begin():
        return await chat_push.collect(db, desk.now + timedelta(minutes=minutes))


def test_a_customers_message_rings_once_and_opens_the_chat(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 0.5, body="Can I come on Saturday?")
        assert await _rings(desk) == []  # nobody here has a phone
        await _phone(desk)

        [alert] = await _rings(desk)
        assert (alert.person_id, alert.lead_id) == (desk.person, lead)
        assert alert.data()["kind"] == "chat"
        assert "Asha" not in json.dumps(alert.data())
        words = (await desk.client.get(f"{BASE}/leads/{lead}/alert")).json()
        assert words["title"] == "Asha Fictional"
        assert words["body"] == "“Can I come on Saturday?” · agree on a time"
        assert words["url"] == f"/leads#lead={lead}&chat=whatsapp"

        # The same message never rings again; the next line waits out its minute.
        assert await _rings(desk, 2) == []
        await desk.message(lead, number, 0.1, body="Around eleven")
        assert await _rings(desk, 0.2) == []
        assert len(await _rings(desk, 1.5)) == 1

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_no_ring_for_what_nobody_has_to_answer(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        await _phone(desk)
        # Answered by a person, a reaction, one read already, and a lead in the Bin.
        answered = await desk.lead()
        await desk.message(answered, number, 3)
        await desk.message(answered, number, 2, direction="out", status="sent")
        faces = await desk.lead("Ravi Fictional", OTHER)
        await desk.message(faces, number, 2, wa=OTHER, kind="reaction", body="👍")
        read = await desk.lead("Meera Fictional", "919000000003")
        await desk.message(read, number, 2, wa="919000000003")
        binned = await desk.lead("Karan Fictional", "919000000004", binned_at=desk.now)
        await desk.message(binned, number, 2, wa="919000000004")
        async with desk.setup.sessions() as db, db.begin():
            db.add(
                LeadChatRead(
                    id=uuid4(),
                    tenant_id=desk.tenant,
                    person_id=desk.person,
                    channel="whatsapp",
                    account_id=number,
                    lead_id=read,
                    read_to=desk.now,
                    created_at=desk.now,
                )
            )
        assert await _rings(desk) == []
        # Older than ten minutes: a late pass tells nobody.
        old = await desk.lead("Old Fictional", "919000000005")
        await desk.message(old, number, 11, wa="919000000005")
        assert await _rings(desk) == []
        # An automatic after-hours reply is no answer.
        late = await desk.lead("Late Fictional", "919000000006")
        await desk.message(late, number, 2, wa="919000000006")
        await desk.message(
            late, number, 1, wa="919000000006", direction="out", status="sent", auto="out_of_hours"
        )
        assert [one.lead_id for one in await _rings(desk)] == [late]

    scene(postgres_harness, tmp_path, monkeypatch, play)
