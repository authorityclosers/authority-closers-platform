"""What a WhatsApp chat offers, keeps and counts, on PostgreSQL with Meta faked.

A ready message is offered only while it is true of the person; whoever writes is kept,
with or without a number; a stop is heard on every kind of answer; what is no new message
opens nothing and keeps nobody waiting.
"""

from datetime import timedelta
from itertools import count
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk import connected_apps
from ac_platform.lead_desk.ai_replies import service as ai_service
from ac_platform.lead_desk.models import Lead, LeadEvent, LeadMeeting, LeadWhatsAppMessage
from ac_platform.lead_desk.whatsapp import cloud, inbox
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_chat_send_postgresql import WA, WRITE, Desk, FakeCloud, scene

FOLLOW = "Hi {{1}}, you had asked {{2}} about our services. Are you still interested?"
MISSED = "Hi {{1}}, sorry we missed your call to {{2}}. Reply here with a good time."
REMINDER = "Hi {{1}}, a reminder of your meeting with {{2}} on {{3}}. Reply if you can't come."
DETAILS = "Hi {{1}}, here is what you asked {{2}} for: {{3}}. Reply if anything is not clear."


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def _add(desk: Desk, *rows: Any) -> None:
    async with desk.setup.sessions() as db, db.begin():
        db.add_all(rows)


async def _call(desk: Desk, lead: UUID, hours: float, **data: Any) -> None:
    await _add(
        desk,
        LeadEvent(
            id=uuid4(),
            tenant_id=desk.tenant,
            lead_id=lead,
            kind="call",
            actor_person_id=desk.person,
            data={"via": "phone", **data},
            created_at=desk.now - timedelta(hours=hours),
        ),
    )


def test_a_ready_message_is_offered_only_while_it_is_true(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 60 * 24 * 9, body="2 BHK, what is the price?")
        for name, words in (
            ("follow_up", FOLLOW),
            ("missed_call", MISSED),
            ("meeting_reminder", REMINDER),
            ("details", DETAILS),
        ):
            await desk.template(name, words)

        async def fits() -> dict[str, int | None]:
            chat = await desk.chat(lead)
            return {one["name"]: one["fit"] for one in chat["templates"]}

        nothing = {"missed_call": None, "meeting_reminder": None, "details": None}
        assert await fits() == {**nothing, "follow_up": 0}

        # They rang three days and more ago, then this morning; then somebody called back.
        await _call(desk, lead, 80, direction="missed")
        assert (await fits())["missed_call"] is None
        await _call(desk, lead, 5, direction="missed")
        assert (await fits())["missed_call"]
        await _call(desk, lead, 2, direction="outgoing", connected=True, duration_seconds=60)
        assert await fits() == {**nothing, "follow_up": 0}

        # A file asked for, until one went to them.
        await desk.message(lead, number, 60, body="please send brochure")
        assert (await fits())["details"]
        await desk.message(lead, number, 30, direction="out", kind="document", body=None)
        assert (await fits())["details"] is None

        assert (await desk.chat(lead))["fill"]["when"] is None
        await _add(
            desk,
            LeadMeeting(
                id=uuid4(),
                tenant_id=desk.tenant,
                lead_id=lead,
                revision=1,
                status="scheduled",
                starts_at=desk.now + timedelta(hours=20),
                duration_minutes=60,
                mode="in_person",
                created_by_person_id=desk.person,
                created_at=desk.now,
                updated_at=desk.now,
            ),
        )
        assert (await fits())["meeting_reminder"]
        assert ", " in (await desk.chat(lead))["fill"]["when"]

    scene(postgres_harness, tmp_path, monkeypatch, play)


_TICK = count()  # each delivery a second after the one before


async def _arrives(desk: Desk, *messages: dict[str, Any], **value: Any) -> inbox.Received:
    """One webhook delivery from Meta to the first number."""
    stamp = int(desk.now.timestamp()) - 600 + next(_TICK)
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "id": "1000000001",
                "changes": [
                    {
                        "field": "messages",
                        "value": {
                            "metadata": {"phone_number_id": "20001"},
                            "messages": [{"timestamp": str(stamp), **one} for one in messages],
                            **value,
                        },
                    }
                ],
            }
        ],
    }
    async with desk.setup.sessions() as db, db.begin():
        return await inbox.receive(db, cloud.parse(payload), now=desk.now)


def _text(wamid: str, body: str, **who: str) -> dict[str, Any]:
    return {"id": wamid, "type": "text", "text": {"body": body}, **(who or {"from": WA})}


def test_somebody_whose_number_whatsapp_hides_is_kept_and_shown(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        await desk.number("20001")
        contacts = [{"user_id": "IN.12ab", "profile": {"name": "Meera Fictional"}}]
        got = await _arrives(
            desk, _text("wamid.H1", "Price?", from_user_id="IN.12ab"), contacts=contacts
        )
        assert (got.messages, got.leads_created) == (1, 1)
        got = await _arrives(desk, _text("wamid.H2", "Hello?", from_user_id="IN.12ab"))
        assert (got.messages, got.leads_created) == (1, 0)

        (row,) = await desk.list()
        assert (row["leadName"], row["lastText"]) == ("Meera Fictional", "Hello?")
        lead = UUID(row["leadId"])
        async with desk.setup.sessions() as db:
            assert (await db.get(Lead, lead)).phone is None  # type: ignore[union-attr]
        chat = await desk.chat(lead)
        assert [m["text"] for m in chat["messages"]] == ["Price?", "Hello?"]
        assert chat["held"]["key"] == "number_hidden" and chat["windowOpen"] is False

        # Nothing goes to digits that are nobody's number.
        assert (await desk.say(lead, text="Hi")).status_code == 422
        answer = await desk.client.post(
            f"/v1/lead-desk/leads/{lead}/whatsapp/messages/{chat['messages'][0]['id']}/reaction",
            json={"commandId": str(uuid4()), "emoji": "👍"},
            headers=WRITE,
        )
        assert answer.status_code == 409
        assert FakeCloud.sent == []

        # Their stop is heard, and is theirs.
        got = await _arrives(desk, _text("wamid.H3", "STOP", from_user_id="IN.12ab"))
        assert got.stops == 1 and (await desk.chat(lead))["stopped"] is True

        # Somebody we know by number stays in their chat when the number is left out.
        known = await desk.lead()
        await _arrives(desk, _text("wamid.K1", "Hi", **{"from": WA, "from_user_id": "IN.77"}))
        got = await _arrives(desk, _text("wamid.K2", "Still there?", from_user_id="IN.77"))
        assert got.leads_created == 0
        chat = await desk.chat(known)
        assert [m["text"] for m in chat["messages"]] == ["Hi", "Still there?"]
        assert chat["windowOpen"] is True and chat["held"] is None

    scene(postgres_harness, tmp_path, monkeypatch, play)


@pytest.mark.parametrize(
    "reply",
    [
        {"type": "button_reply", "button_reply": {"id": "stop_offers", "title": "No, thanks"}},
        {"type": "button_reply", "button_reply": {"id": "b2", "title": "Stop"}},
        {"type": "list_reply", "list_reply": {"id": "r1", "title": "Stop"}},
    ],
)
def test_a_stop_on_a_button_is_a_stop(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, reply: dict[str, Any]
) -> None:
    async def play(desk: Desk) -> None:
        await desk.number("20001")
        lead = await desk.lead()
        got = await _arrives(
            desk, {"id": "wamid.B", "from": WA, "type": "interactive", "interactive": reply}
        )
        assert got.stops == 1
        assert (await desk.chat(lead))["stopped"] is True
        assert (await desk.say(lead, text="One more offer")).status_code == 409
        assert FakeCloud.sent == []
        async with desk.setup.sessions() as db:
            kept = (await db.scalar(select(LeadWhatsAppMessage))).media  # type: ignore[union-attr]
        assert kept["choice"] == reply[reply["type"]]["id"]

    scene(postgres_harness, tmp_path, monkeypatch, play)


@pytest.mark.parametrize(
    ("one", "text", "what"),
    [
        (
            {
                "type": "order",
                "order": {"product_items": [{"product_retailer_id": "CHAIR-1", "quantity": 2}]},
            },
            "2 × CHAIR-1",
            "order",
        ),
        (
            {
                "type": "interactive",
                "interactive": {
                    "type": "nfm_reply",
                    "nfm_reply": {"response_json": '{"visit_day": "Monday"}'},
                },
            },
            "Visit day: Monday",
            "form",
        ),
    ],
)
def test_an_order_and_a_forms_answers_open_the_24_hours_and_wait(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    one: dict[str, Any],
    text: str,
    what: str,
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 60 * 50, wamid="wamid.1", body="2 BHK")
        await desk.message(lead, number, 60 * 48, direction="out", body="Noted")
        assert (await desk.chat(lead))["windowOpen"] is False
        for _ in range(2):  # Meta sends some twice
            await _arrives(desk, {"id": "wamid.new", "from": WA, **one})
        chat = await desk.chat(lead)
        assert chat["windowOpen"] is True
        assert [(m["text"], m["what"]) for m in chat["messages"]][2:] == [(text, what)]
        (row,) = await desk.list()
        assert row["waitingSince"] and row["windowOpen"] is True and row["unread"] == 1
        assert (await desk.say(lead, text="Thank you")).status_code == 200
        (row,) = await desk.list()
        assert row["waitingSince"] is None

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_what_is_no_new_message_opens_nothing_and_keeps_nobody_waiting(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 60 * 50, wamid="wamid.1", body="2 BHK")
        await desk.message(lead, number, 60 * 49, wamid="wamid.2", body="Wrong chat")
        await desk.message(lead, number, 60 * 48, direction="out", body="Noted")

        def about(kind: str, target: str, **more: Any) -> dict[str, Any]:
            return {
                "id": f"wamid.{kind}.{target}",
                "from": WA,
                "type": kind,
                kind: {"original_message_id": target, **more},
            }

        def words(body: str) -> dict[str, Any]:
            return {"message": {"type": "text", "text": {"body": body}}}

        arrived = (
            about("edit", "wamid.1", **words("3 BHK")),
            about("revoke", "wamid.2"),
            about("edit", "wamid.never", **words("From before")),
        )
        await _arrives(desk, *arrived)
        await _arrives(desk, *arrived)  # Meta sends some twice

        chat = await desk.chat(lead)
        assert chat["windowOpen"] is False
        shown = [(m["text"], m["edited"], m["deleted"], m["what"]) for m in chat["messages"]]
        assert shown[:3] == [
            ("3 BHK", True, False, None),
            (None, False, True, None),
            ("Noted", False, False, None),
        ]
        assert shown[3:] == [("From before", False, False, "edit")]
        assert (await desk.say(lead, text="Hello")).status_code == 409
        # Other words for a message that was answered wait for a person; they open nothing.
        (row,) = await desk.list()
        assert row["waitingSince"] and row["turn"]["why"] == "changed"
        assert row["windowOpen"] is False
        async with desk.setup.sessions() as db:
            ready = await ai_service.prepare(
                db,
                await db.get(Lead, lead),  # type: ignore[arg-type]
                "whatsapp",
                now=desk.now,
            )
            assert not ready.answered and ready.last_in_text == "3 BHK"
            assert ready.window_open is False
            # The words from before are kept, not shown.
            first = await db.scalar(
                select(LeadWhatsAppMessage).where(LeadWhatsAppMessage.wamid == "wamid.2")
            )
            assert first is not None and (first.media or {})["before"] == ["Wrong chat"]

        # Changed back to the words that were answered: nobody waits.
        await _arrives(desk, about("edit", "wamid.1", **words("2 BHK.")))
        assert (await desk.list())[0]["waitingSince"] is None

        # A real message does open it; a stop written into it is a stop.
        await _arrives(desk, _text("wamid.3", "Hello"))
        assert (await desk.chat(lead))["windowOpen"] is True
        assert (await desk.list())[0]["waitingSince"]
        await _arrives(desk, about("revoke", "wamid.3"))
        (row,) = await desk.list()
        assert row["waitingSince"] is None and row["lastText"] == "This message was deleted"
        await _arrives(desk, _text("wamid.4", "Hello again"))
        assert (await desk.list())[0]["waitingSince"]
        got = await _arrives(desk, about("edit", "wamid.4", **words("Stop")))
        assert got.stops == 1 and (await desk.chat(lead))["stopped"] is True

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_voice_note_they_played_says_so(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 9)
        await desk.message(
            lead, number, 5, direction="out", kind="audio", body=None, wamid="wamid.V"
        )
        await desk.message(lead, number, 4, direction="out", wamid="wamid.T")
        at = str(int(desk.now.timestamp()))
        await _arrives(
            desk,
            statuses=[
                {"id": "wamid.V", "status": "played", "timestamp": at},
                {"id": "wamid.T", "status": "read", "timestamp": at},
                {"id": "wamid.V", "status": "delivered", "timestamp": at},
            ],
        )
        shown = (await desk.chat(lead))["messages"][1:]
        assert [(m["status"], m["played"]) for m in shown] == [("read", True), ("read", False)]

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_number_says_what_is_wrong_with_it_now_and_nothing_about_one_person(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()

        async def out(minutes: float, code: str | None = None, wa: str = WA) -> None:
            await desk.message(
                lead,
                number,
                minutes,
                wa=wa,
                direction="out",
                status="failed" if code else "delivered",
                error_code=code,
            )

        async def head() -> tuple[str, str | None, str | None, bool | None]:
            async with desk.setup.sessions() as db:
                card = await connected_apps._whatsapp(db, desk.tenant)
            found = card.last_error
            if found is None:
                return card.state, None, None, None
            return card.state, found.words[:33], found.action, found.connect

        fine = ("ready", None, None, None)
        # One mistyped number, tried twice, is that number's.
        await out(100, "100", "919000000077")
        await out(99, "100", "919000000077")
        await out(98, "131026", "919000000078")
        await out(97, "131047")
        assert await head() == fine
        # The same no to two people says something about the number, until one is delivered.
        await out(96, "100")
        assert await head() == ("problem", "WhatsApp refused the message. Try", None, False)
        await out(95)
        assert await head() == fine
        # The account itself: one is enough, with the page where it is cured.
        await out(94, "131042")
        assert await head() == (
            "problem",
            "WhatsApp needs a working payment ",
            "Add a payment method",
            False,
        )
        await out(93)
        await out(92, "190")
        assert await head() == ("problem", "WhatsApp ended this connection. C", None, True)
        await out(91)
        assert await head() == fine

    scene(postgres_harness, tmp_path, monkeypatch, play)
