"""sx-wa-inbound-ignore: who never becomes a lead by writing to the WhatsApp number.

A team member (their profile phone) or a number on the workspace's Not leads list is not
filed as a new lead: their message is kept with no lead, so no first reply, allocation or
push follows. The explicit list applies even to a phone already linked to a lead.
The PostgreSQL test covers the webhook, the API and the first-reply job.
"""

import asyncio
import importlib.util
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import ModuleType
from typing import Any, cast
from unittest.mock import ANY, AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import outreach
from ac_platform.lead_desk.ai_replies import gate
from ac_platform.lead_desk.models import Lead, LeadWhatsAppMessage, LeadWhatsAppNumber
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud, dispatch, inbox, not_leads
from ac_platform.lead_desk.whatsapp.http import NotLeadsCommand

ROOT = Path(__file__).resolve().parents[3]
NOW = datetime(2027, 1, 18, 6, 0, tzinfo=UTC)
TENANT = uuid4()
MEMBER = "919811100011"  # fictional numbers throughout
PARTNER = "919811100022"
STRANGER = "919811100033"
PG: Any = postgresql.dialect()  # type: ignore[no-untyped-call]


def number() -> LeadWhatsAppNumber:
    return LeadWhatsAppNumber(
        id=uuid4(),
        tenant_id=TENANT,
        connected_by_person_id=uuid4(),
        display_number="+91 80000 00000",
        phone_number_id="10001",
        status="active",
        config={},
    )


def message(sender: str, wamid: str = "wamid.IN1") -> cloud.Inbound:
    return cloud.Inbound(
        phone_number_id="10001",
        wa_id=sender,
        wamid=wamid,
        kind="text",
        body="Hi, is the site open today?",
        media=None,
        at=NOW,
        profile_name="Someone",
    )


class FakeResult:
    def __init__(self, value: Any) -> None:
        self.value = value

    def first(self) -> Any:
        return self.value


class FakeDb:
    """Just enough of a session for ``lead_for`` and ``receive``: the leads by phone, and
    every insert's values (one row back, as PostgreSQL's RETURNING gives)."""

    def __init__(self, leads: dict[str, Lead] | None = None) -> None:
        self.leads = leads or {}
        self.inserted: list[dict[str, Any]] = []

    async def scalar(self, query: Any) -> Any:
        wanted = query.compile(dialect=PG).params
        if "phone_1" in wanted:  # inbox.lead_for: the lead with this phone
            return self.leads.get(wanted["phone_1"])
        return number()  # inbox.receive: the connected number

    async def execute(self, statement: Any) -> FakeResult:
        self.inserted.append(dict(statement.compile(dialect=PG).params))
        return FakeResult((uuid4(),))


@pytest.fixture
def filed(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Who ``LeadDesk.ingest`` was asked to file, and the not-a-lead numbers: a member's
    profile phone and one on the list."""
    calls: list[dict[str, Any]] = []

    async def ingest(self: Any, record: Any, **kwargs: Any) -> tuple[Lead, str]:
        calls.append({"record": dict(record), **kwargs})
        return Lead(id=uuid4(), tenant_id=TENANT, phone=record["phone"], name="x"), "created"

    async def ignored(db: Any, tenant_id: Any) -> dict[str, not_leads.Skip]:
        assert tenant_id == TENANT
        return {
            f"+{MEMBER}": not_leads.Skip("team", "Asha (seller)"),
            f"+{PARTNER}": not_leads.Skip("list", "Partner"),
        }

    async def link_reply(*args: Any, **kwargs: Any) -> None:
        calls.append({"linked": args[2]})

    async def heard(*args: Any, **kwargs: Any) -> None:
        return None  # what they want of our messages: test_ai_reply_soft_stops_postgresql

    async def arrival(*args: Any) -> datetime:
        return cast(datetime, args[-1])  # no other message is here: ..._late_stops_postgresql

    monkeypatch.setattr(gate, "heard", heard)
    monkeypatch.setattr(gate, "arrival", arrival)
    monkeypatch.setattr(LeadDesk, "ingest", ingest)
    monkeypatch.setattr(not_leads, "ignored", ignored)
    monkeypatch.setattr(outreach, "link_reply", link_reply)
    return calls


def lead_for(db: FakeDb, sender: str) -> tuple[Lead | None, bool]:
    return asyncio.run(inbox.lead_for(db, number(), message(sender), now=NOW))  # type: ignore[arg-type]


def test_a_team_members_number_is_not_filed_as_a_lead(filed: list[dict[str, Any]]) -> None:
    assert lead_for(FakeDb(), MEMBER) == (None, False)
    assert filed == []


def test_a_number_on_the_not_leads_list_is_not_filed_as_a_lead(
    filed: list[dict[str, Any]],
) -> None:
    assert lead_for(FakeDb(), PARTNER) == (None, False)
    assert filed == []


def test_anyone_else_is_still_filed_as_a_new_lead(filed: list[dict[str, Any]]) -> None:
    lead, created = lead_for(FakeDb(), STRANGER)
    assert created is True and lead is not None and lead.phone == f"+{STRANGER}"
    assert len(filed) == 1
    assert filed[0]["source"] == "webhook"
    assert filed[0]["source_label"] == "WhatsApp · +91 80000 00000"


def test_the_explicit_list_takes_priority_over_an_existing_lead(
    filed: list[dict[str, Any]],
) -> None:
    existing = Lead(id=uuid4(), tenant_id=TENANT, phone=f"+{PARTNER}", name="Old lead")
    assert lead_for(FakeDb({f"+{PARTNER}": existing}), PARTNER) == (None, False)
    assert filed == []


def test_a_skipped_sender_keeps_the_message_with_no_lead_and_no_first_reply(
    filed: list[dict[str, Any]],
) -> None:
    db = FakeDb()
    delivery = cloud.Delivery(inbound=[message(PARTNER, "wamid.P1"), message(MEMBER, "wamid.M1")])
    done = asyncio.run(inbox.receive(db, delivery, now=NOW))  # type: ignore[arg-type]
    assert (done.messages, done.leads_created, done.not_leads) == (2, 0, 2)
    assert [row["lead_id"] for row in db.inserted] == [None, None]
    assert [row["wa_id"] for row in db.inserted] == [PARTNER, MEMBER]
    # No lead: nothing filed, no reply linked, so the first-reply job (which picks new
    # leads only) has no one to greet.
    assert filed == []

    stranger = FakeDb()
    later = asyncio.run(
        inbox.receive(stranger, cloud.Delivery(inbound=[message(STRANGER)]), now=NOW)  # type: ignore[arg-type]
    )
    assert (later.leads_created, later.not_leads) == (1, 0)
    assert stranger.inserted[0]["lead_id"] is not None


# ----- the list: what an owner or admin saves -------------------------------------------------


def test_numbers_are_normalised_the_way_the_inbox_files_senders() -> None:
    saved = not_leads.clean(
        [
            {"number": "98111 00022", "label": "  Partner   Dipak "},
            {"number": "+91 98111-00022", "label": "same number again"},
            {"number": "0091 98111 00033"},
            {"number": "   ", "label": "blank rows are skipped"},
            {"number": "+44 20 7946 0000", "label": "x" * 100},
        ],
        "91",
    )
    assert saved == [
        {"number": "+919811100022", "label": "Partner Dipak"},
        {"number": "+919811100033", "label": None},
        {"number": "+442079460000", "label": "x" * not_leads.LABEL_MAX},
    ]
    # The same key the inbox builds from WhatsApp's id for that sender.
    assert saved[0]["number"] == cloud.e164(PARTNER)
    assert not_leads.phone_key("98111 00011", "91") == cloud.e164(MEMBER)


def test_a_bad_number_or_too_many_is_refused() -> None:
    with pytest.raises(DeskError) as bad:
        not_leads.clean([{"number": "call me"}], "91")
    assert bad.value.status == 422
    many = [{"number": f"+9198{index:08d}"} for index in range(not_leads.MOST + 1)]
    with pytest.raises(DeskError, match="200"):
        not_leads.clean(many, "91")


def test_the_saved_list_reads_back_safely() -> None:
    config = {
        not_leads.KEY: {
            "revision": 3,
            "entries": [
                {"number": "+919811100022", "label": "Partner"},
                {"number": "+919811100022", "label": "repeat"},
                {"number": "9811100033"},  # not normalised: never matches, left out
                "junk",
            ],
        }
    }
    assert not_leads.entries(config) == [{"number": "+919811100022", "label": "Partner"}]
    assert not_leads.revision_of(config) == 3
    assert not_leads.entries({}) == [] and not_leads.revision_of({}) == 0
    bare = {not_leads.KEY: [{"number": "+919811100022", "label": None}]}
    assert not_leads.entries(bare) == [{"number": "+919811100022", "label": None}]


def test_an_explicit_list_entry_wins_over_a_member_number(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def config(db: Any, tenant_id: Any) -> dict[str, Any]:
        return {
            not_leads.KEY: {
                "entries": [
                    {"number": f"+{MEMBER}", "label": "Listed"},
                    {"number": f"+{PARTNER}", "label": "Partner"},
                ]
            }
        }

    async def team(db: Any, tenant_id: Any, country: str) -> dict[str, str]:
        assert country == "91"
        return {f"+{MEMBER}": "Asha"}

    monkeypatch.setattr(not_leads, "_config", config)
    monkeypatch.setattr(not_leads, "team_phones", team)
    found = asyncio.run(not_leads.ignored(None, TENANT))  # type: ignore[arg-type]
    assert found == {
        f"+{MEMBER}": not_leads.Skip("list", "Listed"),
        f"+{PARTNER}": not_leads.Skip("list", "Partner"),
    }
    assert asyncio.run(not_leads.skip_for(None, TENANT, f"+{STRANGER}")) is None  # type: ignore[arg-type]


def test_the_api_command_takes_up_to_200_entries_with_a_revision_and_command_id() -> None:
    command = NotLeadsCommand.model_validate(
        {
            "entries": [{"number": "+919811100022", "label": "Partner"}],
            "expectedRevision": 0,
            "commandId": str(uuid4()),
        }
    )
    assert command.entries[0].number == "+919811100022"
    with pytest.raises(ValidationError):
        NotLeadsCommand.model_validate({"entries": [], "commandId": str(uuid4())})
    with pytest.raises(ValidationError):
        NotLeadsCommand.model_validate(
            {
                "entries": [{"number": "+919811100022"}] * (not_leads.MOST + 1),
                "expectedRevision": 0,
                "commandId": str(uuid4()),
            }
        )
    with pytest.raises(ValidationError):
        NotLeadsCommand.model_validate(
            {"entries": [], "expectedRevision": 0, "commandId": str(uuid4()), "extra": 1}
        )


# ----- the seeding data change ----------------------------------------------------------------


def load(path: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(Path(path).stem.replace("-", "_"), ROOT / path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_seed_script_reads_a_file_prints_last_4_and_needs_a_snapshot(
    tmp_path: Path,
) -> None:
    seed = load("scripts/data-changes/lead-desk-whatsapp-not-leads.py")
    numbers = tmp_path / "numbers.txt"
    numbers.write_text(
        "# partners\n+91 98111 00022, Partner\n\n98111 00033\tTest phone\n", encoding="utf-8"
    )
    assert seed.read_file(numbers) == [
        {"number": "+91 98111 00022", "label": "Partner"},
        {"number": "98111 00033", "label": "Test phone"},
    ]
    assert seed.last4("+919811100022") == "…0022"
    empty = tmp_path / "empty.txt"
    empty.write_text("# nothing\n", encoding="utf-8")
    with pytest.raises(SystemExit, match="no numbers"):
        seed.read_file(empty)
    with pytest.raises(SystemExit, match="snapshot"):
        asyncio.run(
            seed.change(
                None,
                environment="production",
                org=uuid4(),
                by="owner@example.test",
                rows=[{"number": "+919811100022", "label": ""}],
                replace=False,
                approver="owner",
                issue="AUT-0",
                snapshot=None,
                apply=True,
            )
        )


@pytest.mark.parametrize("case", ["closed", "paused", "manual"])
async def test_team_reply_checks_the_window_and_dispatch_before_sending(
    monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    row = number()
    viewer = Viewer(uuid4(), TENANT, "member", "Seller")
    connection = AsyncMock(spec=AsyncSession)
    desk = LeadDesk(connection, viewer, now=NOW)
    connection.get.side_effect = [row, None]
    stored = LeadWhatsAppMessage(status="queued")
    connection.scalar.return_value = stored
    last_inbound = AsyncMock(return_value=NOW - timedelta(hours=24 if case == "closed" else 1))
    monkeypatch.setattr(inbox, "last_inbound_for_number", last_inbound)
    guard = AsyncMock(
        side_effect=cloud.WhatsAppError("Sends are paused.") if case == "paused" else None
    )
    monkeypatch.setattr(dispatch, "guard", guard)
    monkeypatch.setattr(inbox, "token", lambda cfg, row: "fake")
    api = AsyncMock(spec=cloud.Cloud)
    api.send_text.return_value = "wamid.test"

    async def reply() -> LeadWhatsAppMessage:
        return await inbox.send_team_reply(
            desk,
            cast(cloud.WhatsAppConfig, None),
            api,
            row.id,
            PARTNER,
            command_id=uuid4(),
            body="  Hello team  ",
        )

    if case == "manual":
        assert await reply() is stored
        api.send_text.assert_awaited_once_with("10001", "fake", to=PARTNER, body="Hello team")
        assert stored.status == "sent" and stored.wamid == "wamid.test"
    else:
        with pytest.raises(DeskError, match="24 hours" if case == "closed" else "paused"):
            await reply()
        api.send_text.assert_not_called()
    last_inbound.assert_awaited_once_with(desk, row.id, PARTNER, team_only=True)
    if case == "closed":
        guard.assert_not_called()
        connection.scalar.assert_not_called()
    else:
        guard.assert_awaited_once_with(
            connection,
            tenant_id=TENANT,
            number_id=row.id,
            to=PARTNER,
            automatic=False,
            message_id=ANY,
        )
