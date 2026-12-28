"""A WhatsApp chat from a seller's side, on PostgreSQL with Meta faked.

A file, a voice note, an answer to one message and a reaction reach the right person from
the number they wrote to; a failed message goes again once, in the same place; the words of
a STOP stand until they say yes again; what can't go is said before anyone writes; earlier
messages open; the list shows each person once.
"""

import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import func, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.lead_desk.chats.http import install_chats_http
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.whatsapp import chatfile, cloud, inbox
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _organisation
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import ENV

WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
FILE = {"Origin": ORIGIN, "Content-Type": "application/octet-stream"}
BASE = "/v1/lead-desk"
WA = "919000000001"  # fictional people
OTHER = "919000000002"
PDF = b"%PDF-1.7 fictional price list"


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class FakeCloud:
    sent: list[dict[str, Any]] = []
    uploads: list[dict[str, Any]] = []
    marked: list[tuple[str, str]] = []
    refuse: int | None = None

    def __init__(self, cfg: Any, client: Any = None, *, timeout: float = 15) -> None:
        self.cfg = cfg

    def _go(self, number: str, what: dict[str, Any]) -> str:
        if FakeCloud.refuse is not None:
            raise cloud.refusal({"code": FakeCloud.refuse})
        FakeCloud.sent.append({"from": number, **what})
        return f"wamid.OUT{len(FakeCloud.sent)}"

    async def send_text(self, number: str, token: str, **what: Any) -> str:
        return self._go(number, what)

    async def send_template(self, number: str, token: str, **what: Any) -> str:
        return self._go(number, what)

    async def send_media(self, number: str, token: str, **what: Any) -> str:
        return self._go(number, what)

    async def send_reaction(self, number: str, token: str, **what: Any) -> str:
        return self._go(number, what)

    async def upload_media(self, number: str, token: str, **what: Any) -> str:
        FakeCloud.uploads.append({"from": number, **what})
        return f"77{len(FakeCloud.uploads):06d}"

    async def mark_read(self, number: str, token: str, wamid: str) -> None:
        FakeCloud.marked.append((number, wamid))


class Desk:
    """One organisation with two numbers and a lead who wrote to the second one."""

    def __init__(self, setup: Any, client: httpx.AsyncClient, now: datetime) -> None:
        self.setup, self.client, self.now = setup, client, now
        self.tenant, self.person = setup.state.tenant_id, setup.state.person_id
        self.numbers: list[UUID] = []

    async def number(self, meta: str, **extra: Any) -> UUID:
        cfg = cloud.config()
        assert cfg is not None
        row = LeadWhatsAppNumber(
            id=uuid4(),
            tenant_id=self.tenant,
            waba_id="1000000001",
            phone_number_id=meta,
            display_number=f"+91 {meta}",
            token=cloud.seal(cfg, "number-token", phone_number_id=meta, what="token"),
            config={},
            connected_by_person_id=self.person,
            created_at=self.now - timedelta(days=40) + timedelta(minutes=len(self.numbers)),
            updated_at=self.now,
            **{"status": "active", **extra},
        )
        async with self.setup.sessions() as db, db.begin():
            db.add(row)
        self.numbers.append(row.id)
        return row.id

    async def lead(self, name: str = "Asha Fictional", phone: str = WA, **extra: Any) -> UUID:
        row = Lead(
            id=uuid4(),
            tenant_id=self.tenant,
            revision=1,
            source="manual",
            payload={},
            name=name,
            phone=f"+{phone}",
            stage="new",
            owner_person_id=self.person,
            assigned_at=self.now,
            attempts=0,
            calls=0,
            repeats=0,
            test_data=False,
            created_by_person_id=self.person,
            created_at=self.now - timedelta(days=30),
            updated_at=self.now,
            **extra,
        )
        async with self.setup.sessions() as db, db.begin():
            db.add(row)
        return row.id

    async def message(
        self, lead: UUID, number: UUID, minutes: float, *, wa: str = WA, **extra: Any
    ) -> UUID:
        at = self.now - timedelta(minutes=minutes)
        way = extra.get("direction", "in")
        row = LeadWhatsAppMessage(
            **{
                "id": uuid4(),
                "tenant_id": self.tenant,
                "number_id": number,
                "lead_id": lead,
                "wa_id": wa,
                "direction": way,
                "wamid": f"wamid.{uuid4().hex}",
                "kind": "text",
                "body": "Fictional words",
                "status": "received" if way == "in" else "sent",
                "meta_time": at,
                "created_at": at,
                **extra,
            }
        )
        async with self.setup.sessions() as db, db.begin():
            db.add(row)
        return row.id

    async def template(self, name: str, text: str) -> None:
        async with self.setup.sessions() as db, db.begin():
            db.add(
                LeadWhatsAppTemplate(
                    id=uuid4(),
                    tenant_id=self.tenant,
                    number_id=self.numbers[0],
                    waba_id="1000000001",
                    meta_id=str(uuid4().int)[:12],
                    name=name,
                    language="en",
                    category="UTILITY",
                    status="APPROVED",
                    components=[{"type": "BODY", "text": text}],
                    synced_at=self.now,
                    created_at=self.now,
                    updated_at=self.now,
                )
            )

    async def chat(self, lead: UUID, **params: Any) -> dict[str, Any]:
        got = await self.client.get(f"{BASE}/leads/{lead}/whatsapp", params=params)
        assert got.status_code == 200, got.text
        return cast(dict[str, Any], got.json())

    async def say(self, lead: UUID, **body: Any) -> httpx.Response:
        return await self.client.post(
            f"{BASE}/leads/{lead}/whatsapp",
            json={"commandId": str(uuid4()), **body},
            headers=WRITE,
        )

    async def list(self) -> list[dict[str, Any]]:
        got = await self.client.get(f"{BASE}/chats")
        assert got.status_code == 200, got.text
        return cast(list[dict[str, Any]], got.json()["threads"])


def scene(harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, play: Any) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(cloud, "Cloud", FakeCloud)
    FakeCloud.sent, FakeCloud.uploads, FakeCloud.marked = [], [], []
    FakeCloud.refuse = None

    async def exercise() -> None:
        setup = await _setup(harness, tmp_path)
        try:
            await _organisation(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            ctx = RouteContext(settings, setup.require_actor, setup.sessions)
            install_whatsapp_http(setup.app, ctx)
            install_chats_http(setup.app, ctx)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                await play(Desk(setup, client, datetime.now(UTC)))
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_files_voice_answers_and_reactions_go_from_the_number_they_wrote_to(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        await desk.number("20001")
        second = await desk.number("20002")
        lead = await desk.lead()
        question = await desk.message(lead, second, 10, wamid="wamid.Q", body="Price?")

        chat = await desk.chat(lead)
        assert chat["numbers"][0]["id"] == str(second)
        assert {"files", "replies", "reactions"} <= set(chat["can"])
        assert ("voice" in chat["can"]) is chatfile.voice_ready()
        assert chat["held"] is None and chat["stopped"] is False
        assert chat["fill"]["name"] == "Asha" and chat["fill"]["business"]

        # An answer to their question, from the number it came to.
        command = str(uuid4())
        for _ in range(2):  # the same request again is the same message
            got = await desk.say(
                lead, commandId=command, text="See the list", replyToId=str(question)
            )
            assert got.status_code == 200, got.text
        assert FakeCloud.sent == [
            {"from": "20002", "to": WA, "body": "See the list", "context": "wamid.Q"}
        ]
        mine = got.json()["messages"][-1]
        assert mine["commandId"] == command
        assert mine["replyTo"]["id"] == str(question) and mine["replyTo"]["text"] == "Price?"

        # A PDF from the phone, with its caption.
        sent = await desk.client.post(
            f"{BASE}/leads/{lead}/whatsapp/file",
            params={"commandId": str(uuid4()), "filename": "Price list.pdf"},
            content=PDF,
            headers={**FILE, "x-caption": "Our%20prices"},
        )
        assert sent.status_code == 200, sent.text
        assert FakeCloud.uploads[-1]["data"] == PDF
        assert FakeCloud.uploads[-1]["content_type"] == "application/pdf"
        assert FakeCloud.sent[-1]["kind"] == "document"
        assert FakeCloud.sent[-1]["filename"] == "Price list.pdf"
        assert FakeCloud.sent[-1]["caption"] == "Our prices"
        shown = sent.json()["messages"][-1]
        assert (shown["kind"], shown["filename"]) == ("document", "Price list.pdf")

        refused = await desk.client.post(
            f"{BASE}/leads/{lead}/whatsapp/file",
            params={"commandId": str(uuid4()), "filename": "a.exe"},
            content=b"MZ\x90\0",
            headers=FILE,
        )
        assert refused.status_code == 422 and "PDF" in refused.json()["detail"]
        elsewhere = await desk.client.post(
            f"{BASE}/leads/{lead}/whatsapp/file",
            params={"commandId": str(uuid4()), "filename": "a.pdf"},
            content=PDF,
            headers={"Content-Type": "application/octet-stream"},
        )
        assert elsewhere.status_code == 403

        # A reaction stands on its message, not as a message; an empty one takes it back.
        path = f"{BASE}/leads/{lead}/whatsapp/messages/{question}/reaction"
        for emoji, standing in (("👍", ["👍"]), ("❤️", ["❤️"]), ("", [])):
            got = await desk.client.post(
                path, json={"commandId": str(uuid4()), "emoji": emoji}, headers=WRITE
            )
            assert got.status_code == 200, got.text
            row = next(m for m in got.json()["messages"] if m["id"] == str(question))
            assert [one["emoji"] for one in row["reactions"]] == standing
            assert all(m["kind"] != "reaction" for m in got.json()["messages"])
        assert FakeCloud.sent[-1]["target"] == "wamid.Q" and FakeCloud.sent[-1]["emoji"] == ""

    scene(postgres_harness, tmp_path, monkeypatch, play)


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
def test_a_recording_goes_as_a_voice_note(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(chatfile, "voice_note", lambda source: b"OggS" + source)

    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 5)
        got = await desk.client.post(
            f"{BASE}/leads/{lead}/whatsapp/file",
            params={"commandId": str(uuid4()), "filename": "note.webm", "voice": "1"},
            content=b"webm",
            headers=FILE,
        )
        assert got.status_code == 200, got.text
        assert FakeCloud.uploads[-1]["content_type"] == "audio/ogg"
        assert FakeCloud.sent[-1]["kind"] == "audio" and FakeCloud.sent[-1]["voice"] is True
        assert got.json()["messages"][-1]["kind"] == "audio"

    scene(postgres_harness, tmp_path, monkeypatch, play)


@pytest.mark.parametrize(
    "code",
    [
        131026,  # not on WhatsApp
        131050,  # they want no offers
        131053,  # a file WhatsApp doesn't take
        132007,  # words WhatsApp doesn't allow
        132016,  # the template is switched off
    ],
)
def test_a_message_that_can_never_work_is_not_offered_again(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, code: int
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 5)
        await desk.message(
            lead, number, 3, direction="out", body="Hi", status="failed", error_code=str(code)
        )
        failed = (await desk.chat(lead))["messages"][-1]
        assert (failed["again"], failed["useless"]) == (False, True) and failed["error"]
        row = (await desk.list())[0]
        assert row["lastStatus"] == "failed" and row["lastError"] and row["lastId"] is None
        got = await desk.say(lead, again=failed["id"])
        assert got.status_code == 409 and FakeCloud.sent == []

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_failed_message_goes_again_once_in_its_own_place(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 5)
        await desk.template("call_back", "Hi {{1}}, {{2}} here. When can we call?")

        FakeCloud.refuse = 131048
        assert (await desk.say(lead, text="Hello")).status_code == 200
        words = {"template": "call_back", "language": "en", "values": ["Asha", "Fictional Homes"]}
        assert (await desk.say(lead, **words)).status_code == 200
        chat = await desk.chat(lead)
        failed = [m for m in chat["messages"] if m["status"] == "failed"]
        assert [m["again"] for m in failed] == [True, True] and failed[0]["error"]
        row = (await desk.list())[0]
        assert row["lastStatus"] == "failed" and row["lastError"] and row["lastId"]

        FakeCloud.refuse = None
        for message in failed:
            for _ in range(2):  # an impatient second tap
                got = await desk.say(lead, again=message["id"])
                assert got.status_code == 200, got.text
        assert len(FakeCloud.sent) == 2
        assert FakeCloud.sent[0]["body"] == "Hello"
        assert FakeCloud.sent[1]["name"] == "call_back"
        assert FakeCloud.sent[1]["values"] == ["Asha", "Fictional Homes"]
        after = got.json()["messages"]
        assert [m["status"] for m in after if m["direction"] == "out"] == ["sent", "sent"]
        assert not {m["id"] for m in failed} & {m["id"] for m in after}
        # One that went can't go again.
        gone = next(m for m in after if m["direction"] == "out")
        assert (await desk.say(lead, again=gone["id"])).status_code == 409

        # An older template message kept no values: they are read back from its words.
        old = await desk.message(
            lead,
            number,
            1,
            direction="out",
            kind="template",
            status="failed",
            template_name="call_back",
            template_language="en",
            body="Hi Ravi, Other Homes here. When can we call?",
        )
        assert (await desk.say(lead, again=str(old))).status_code == 200
        assert FakeCloud.sent[-1]["values"] == ["Ravi", "Other Homes"]

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_what_cannot_go_is_said_before_anyone_writes(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        lead = await desk.lead()
        assert (await desk.chat(lead))["held"]["key"] == "disconnected"
        number = await desk.number("20001")
        asked = await desk.message(lead, number, 5, wamid="wamid.STOPPED")
        assert (await desk.chat(lead))["held"] is None

        monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "1")
        held = await desk.chat(lead)
        assert held["held"]["key"] == "stopped" and held["held"]["words"] and held["can"] == []
        monkeypatch.delenv("AC_WHATSAPP_SEND_STOP")

        binned = await desk.lead("Ravi Fictional", OTHER, binned_at=desk.now)
        await desk.message(binned, number, 3, wa=OTHER)
        assert (await desk.chat(binned))["held"]["key"] == "bin"
        rows = {row["leadId"]: row for row in await desk.list()}
        assert rows[str(binned)]["binned"] is True and rows[str(binned)]["waiting"] is False
        assert rows[str(lead)]["waiting"] is True and rows[str(lead)]["phone"] == f"+{WA}"

        # Their STOP: nothing may go, and only a real new yes opens it again.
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
        chat = await desk.chat(lead)
        assert chat["stopped"] is True and chat["stoppedAt"] and chat["can"] == []
        react = await desk.client.post(
            f"{BASE}/leads/{lead}/whatsapp/messages/{asked}/reaction",
            json={"commandId": str(uuid4()), "emoji": "👍"},
            headers=WRITE,
        )
        assert react.status_code == 409
        assert (await desk.say(lead, text="Hello")).status_code == 409
        assert FakeCloud.sent == []
        for how, status in (("", 422), ("Told the seller", 422), ("Said yes on our call", 200)):
            got = await desk.client.post(
                f"{BASE}/leads/{lead}/whatsapp/opt-in",
                json={"commandId": str(uuid4()), "agreed": True, "how": how},
                headers=WRITE,
            )
            assert got.status_code == status, got.text
        assert got.json()["stopped"] is False

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_each_person_stands_once_and_earlier_messages_open(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        monkeypatch.setattr("ac_platform.lead_desk.whatsapp.inbox.CONVERSATION_LIMIT", 3)
        monkeypatch.setattr("ac_platform.lead_desk.whatsapp.inbox.OLDER_LIMIT", 2)
        old = await desk.number("20001", status="disconnected", disconnected_at=desk.now)
        new = await desk.number("20001")
        lead = await desk.lead(f"+{WA}")
        for minutes in (60, 50, 40):
            await desk.message(lead, old, minutes, body=f"m{minutes}")
        await desk.message(lead, new, 30, body="m30", media={"profile": "Asha P"})
        last = await desk.message(lead, new, 20, body="m20", wamid="wamid.LAST")
        thumb = {"kind": "reaction", "body": "👍", "media": {"target": "wamid.LAST"}}
        await desk.message(lead, new, 10, **thumb)

        rows = await desk.list()
        assert len(rows) == 1
        assert rows[0]["lastText"] == "m20" and rows[0]["unread"] == 5
        assert rows[0]["profile"] == "Asha P" and rows[0]["lastId"] == str(last)

        chat = await desk.chat(lead)
        assert [m["text"] for m in chat["messages"]] == ["m40", "m30", "m20"]
        assert chat["older"] is True and chat["profile"] == "Asha P"
        assert chat["messages"][-1]["reactions"][0]["emoji"] == "👍"
        earlier = await desk.chat(lead, before=chat["messages"][0]["id"])
        assert [m["text"] for m in earlier["messages"]] == ["m60", "m50"]
        assert earlier["older"] is False
        assert earlier["windowOpen"] is True  # the page never moves the 24 hours

        # A chat known by the number's row from before it was connected again.
        sent = await desk.say(lead, text="Hello", numberId=str(old))
        assert sent.status_code == 200, sent.text
        assert FakeCloud.sent[-1]["from"] == "20001"

        read = await desk.client.post(
            f"{BASE}/chats/read",
            json={"channel": "whatsapp", "leadId": str(lead), "accountId": str(new)},
            headers=WRITE,
        )
        assert read.status_code == 200, read.text
        assert (await desk.list())[0]["unread"] == 0
        # They see that a person read it.
        assert FakeCloud.marked == [("20001", "wamid.LAST")]
        again = await desk.client.post(
            f"{BASE}/chats/read",
            json={"channel": "whatsapp", "leadId": str(lead), "accountId": str(new)},
            headers=WRITE,
        )
        assert again.status_code == 200 and len(FakeCloud.marked) == 1
        async with desk.setup.sessions() as db:
            assert await db.scalar(select(func.count()).select_from(LeadWhatsAppMessage)) == 7

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_a_chat_with_nobodys_lead_opens_also_when_they_never_answered(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        stranger = "919000000077"
        await desk.message(None, number, 5, wa=stranger, direction="out", body="Written first")  # type: ignore[arg-type]
        [row] = (await desk.client.get(f"{BASE}/chats")).json()["threads"]
        assert (row["leadId"], row["waId"]) == (None, stranger)
        opened = await desk.client.get(f"{BASE}/whatsapp/chats/{number}/{stranger}")
        assert opened.status_code == 200, opened.text
        assert opened.json()["windowOpen"] is False

    scene(postgres_harness, tmp_path, monkeypatch, play)


@pytest.mark.parametrize(("known", "why"), [(False, "list"), (True, "list"), (False, "team")])
def test_a_chat_under_team_and_partners_becomes_a_lead(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, known: bool, why: str
) -> None:
    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        there = await desk.lead() if known else None
        if why == "team":
            async with desk.setup.sessions() as db, db.begin():
                mate = Person(
                    id=uuid4(),
                    email=f"team-{uuid4().hex}@example.test",
                    display_name="Meera Fictional",
                    whatsapp_number=f"+{WA}",
                    email_verified_at=desk.now,
                )
                db.add(mate)
                await db.flush()
                db.add(
                    Membership(
                        tenant_id=desk.tenant, person_id=mate.id, role="member", status="active"
                    )
                )
        else:
            listed = {"number": f"+{WA}", "label": "Meera Fictional"}
            saved = await desk.client.put(
                f"{BASE}/whatsapp/not-leads",
                json={"entries": [listed], "expectedRevision": 0, "commandId": str(uuid4())},
                headers=WRITE,
            )
            assert saved.status_code == 200, saved.text
        await desk.message(cast(Any, None), number, 5, body="Is the flat still free?")
        await desk.message(
            cast(Any, None), number, 4, body="Yes", direction="out", sent_by_person_id=desk.person
        )
        (row,) = [row for row in await desk.list() if row["waId"]]
        assert row["notLead"] == why and row["leadId"] is None

        make = f"{BASE}/whatsapp/chats/{number}/{WA}/lead"

        async def role(name: str) -> None:
            async with desk.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership).where(Membership.person_id == desk.person).values(role=name)
                )

        async with desk.setup.sessions() as db:
            was = await db.scalar(
                select(Membership.role).where(Membership.person_id == desk.person)
            )
        await role("member")
        refused = await desk.client.post(make, json={"commandId": str(uuid4())}, headers=WRITE)
        assert refused.status_code == 403
        await role(str(was))

        command = {"commandId": str(uuid4())}
        made = [await desk.client.post(make, json=command, headers=WRITE) for _ in range(2)]
        assert [got.status_code for got in made] == [200, 200], made[0].text
        assert made[0].json() == made[1].json()
        lead = UUID(made[0].json()["leadId"])
        assert there in (None, lead)
        chat = await desk.chat(lead)
        assert [m["text"] for m in chat["messages"]] == ["Is the flat still free?", "Yes"]
        (row,) = await desk.list()
        assert (row["leadId"], row["notLead"]) == (str(lead), None)
        assert row["leadName"] == ("Asha Fictional" if known else "Meera Fictional")
        kept = (await desk.client.get(f"{BASE}/whatsapp/not-leads")).json()
        assert (kept["entries"], kept["revision"]) == ([], 2 if why == "list" else 0)
        # What they write next is the lead's too.
        async with desk.setup.sessions() as db, db.begin():
            number_row = await db.get(LeadWhatsAppNumber, number)
            new = cloud.Inbound(
                phone_number_id="20001",
                wamid="wamid.next",
                wa_id=WA,
                profile_name=None,
                kind="text",
                body="Hello",
                media=None,
                at=desk.now,
            )
            assert number_row is not None
            found, _ = await inbox.lead_for(db, number_row, new, now=desk.now)
            assert found is not None and found.id == lead
        unknown = f"{BASE}/whatsapp/chats/{number}/{OTHER}/lead"
        gone = await desk.client.post(unknown, json={"commandId": str(uuid4())}, headers=WRITE)
        assert gone.status_code == 404

    scene(postgres_harness, tmp_path, monkeypatch, play)


def test_an_offer_is_sent_once_its_file_went(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def offer(offer_id: str, until: str) -> dict[str, Any]:
        said = {"id": offer_id, "product_id": "a" * 12, "product": "Quiet Book", "buyer": "Asha"}
        return {**said, "pieces": 10, "each": 200, "total": 2000, "until": until}

    async def play(desk: Desk) -> None:
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 10, wamid="wamid.Q", body="Price?")
        async with desk.setup.sessions() as db, db.begin():
            row = await db.get(Lead, lead)
            assert row is not None
            kept = [offer("1" * 12, "2020-01-01"), offer("2" * 12, "2099-01-01")]
            row.payload = {**(row.payload or {}), "_offers": kept}

        async def send(offer_id: str) -> httpx.Response:
            return await desk.client.post(
                f"{BASE}/leads/{lead}/whatsapp/file",
                params={
                    "commandId": str(uuid4()),
                    "filename": "Offer Quiet Book.pdf",
                    "offerId": offer_id,
                },
                content=PDF,
                headers=FILE,
            )

        ended = await send("1" * 12)
        assert ended.status_code == 409 and "ended on" in ended.json()["detail"]
        assert not FakeCloud.sent
        went = await send("2" * 12)
        assert went.status_code == 200, went.text
        assert len(FakeCloud.sent) == 1
        async with desk.setup.sessions() as db:
            row = await db.get(Lead, lead)
            assert row is not None
            old, new = row.payload["_offers"]
            assert "sent_at" not in old and new["sent_at"]

    scene(postgres_harness, tmp_path, monkeypatch, play)
