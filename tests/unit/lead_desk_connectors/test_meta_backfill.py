"""Bring in older Meta leads: all 90 days Meta keeps, a slice at a time, never twice."""

import asyncio
import base64
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.lead_desk.capture import normalise_phone
from ac_platform.lead_desk.connectors import meta, meta_backfill
from ac_platform.lead_desk.connectors.http import _covered

KEY = base64.urlsafe_b64encode(b"k" * 32).decode()
ENV = {
    "AC_META_APP_ID": "1234567890",
    "AC_META_APP_SECRET": "app-secret",
    "AC_META_LOGIN_CONFIG_ID": "987654321",
    "AC_META_WEBHOOK_VERIFY_TOKEN": "verify-me",
    "AC_LEAD_DESK_TOKEN_KEY": KEY,
}
NOW = 1_800_000_000
DAYS_90 = 90 * 86400


def cfg() -> meta.MetaConfig:
    value = meta.config(ENV)
    assert value is not None
    return value


@dataclass
class Source:
    config: dict[str, Any]
    label: str = "Meta · Test Page"
    received: int = 0
    last_received_at: datetime | None = None


def lead(form: str, n: int) -> dict[str, Any]:
    return {
        "id": f"{form}-{n}",
        "created_time": "2027-01-01T09:00:00+0000",
        "form_id": form,
        "field_data": [{"name": "full_name", "values": [f"Lead {form} {n}"]}],
    }


@dataclass
class Graph:
    """Two forms: f1 has 3 pages of 2 leads, f2 has 1 page of 1 lead."""

    pages: dict[str, list[list[dict[str, Any]]]] = field(
        default_factory=lambda: {
            "f1": [[lead("f1", 1), lead("f1", 2)], [lead("f1", 3), lead("f1", 4)], [lead("f1", 5)]],
            "f2": [[lead("f2", 1)]],
        }
    )
    calls: list[tuple[str, int, str | None]] = field(default_factory=list)
    fail: meta.MetaError | None = None

    async def forms(self, page_id: str, page_token: str) -> list[dict[str, str]]:
        return [{"id": form, "name": form.upper(), "status": "ACTIVE"} for form in self.pages]

    async def leads_page(
        self, form_id: str, page_token: str, *, since: int, after: str | None = None
    ) -> tuple[list[dict[str, Any]], str | None]:
        self.calls.append((form_id, since, after))
        if self.fail is not None:
            raise self.fail
        index = int(after or 0)
        pages = self.pages[form_id]
        return pages[index], str(index + 1) if index + 1 < len(pages) else None


@dataclass
class Db:
    """Leads already here, by phone or email, and the link notes written, by command id."""

    leads: dict[str, Any] = field(default_factory=dict)
    commands: set[UUID] = field(default_factory=set)

    async def scalar(self, statement: Any) -> Any:
        params = statement.compile().params
        if "command_id_1" in params:
            return uuid4() if params["command_id_1"] in self.commands else None
        asked = next(value for key, value in params.items() if key.startswith(("phone", "email")))
        return self.leads.get(asked)

    async def flush(self) -> None:
        pass

    async def refresh(self, lead: Any, *, with_for_update: bool = False) -> None:
        pass

    @asynccontextmanager
    async def begin_nested(self) -> AsyncIterator[None]:
        yield


@dataclass
class Desk:
    known: set[str] = field(default_factory=set)
    now: datetime = datetime(2027, 1, 15, 10, 0, tzinfo=UTC)
    filed: list[str] = field(default_factory=list)
    test_data: dict[str, bool] = field(default_factory=dict)
    received: dict[str, datetime | None] = field(default_factory=dict)
    db: Db = field(default_factory=Db)
    tenant_id: UUID = field(default_factory=uuid4)
    notes: list[tuple[Any, dict[str, Any]]] = field(default_factory=list)
    taken: set[str] = field(default_factory=set)

    async def settings(self) -> tuple[int, dict[str, Any]]:
        return 1, {"default_country": "91"}

    async def _live(self, lead: Any) -> Any:
        return getattr(lead, "kept", None) or lead

    async def number_taken(self, phone: str, lead_id: UUID) -> str | None:
        return "That number is already on another lead." if phone in self.taken else None

    async def number_from_merged(self, phone: str, lead_id: UUID) -> None:
        pass

    def _event(
        self, lead: Any, kind: str, data: dict[str, Any], *, actor: Any, command_id: UUID
    ) -> None:
        assert kind == "note" and actor is None
        self.notes.append((lead, data))
        self.db.commands.add(command_id)

    async def ingest(self, record: Any, **kwargs: Any) -> tuple[None, str]:
        ref = kwargs["source_ref"]
        assert kwargs["source"] == "meta" and kwargs["actor"] is None
        self.filed.append(ref)
        self.test_data[ref] = kwargs["test_data"]
        self.received[ref] = kwargs["received_at"]
        if ref in self.known:
            return None, "known"
        self.known.add(ref)
        return None, "created"


def source() -> Source:
    sealed = meta.seal(cfg().token_key, "page-token", page_id="p1")
    config = {"page_id": "p1", "page_name": "Test Page", "token": sealed, "forms": "all"}
    return Source(config=meta_backfill.begin(config, form_ids=["f1", "f2"], now=NOW))


def test_bringing_in_older_leads_covers_the_90_days_meta_keeps() -> None:
    state = meta_backfill.state(source().config)
    assert state is not None
    assert (state["state"], state["since"], state["forms"]) == (
        "running",
        NOW - DAYS_90,
        ["f1", "f2"],
    )
    assert meta.BACKFILL_DAYS == 90 and meta.PULL_DAYS == 7


def test_older_leads_are_those_sent_in_the_days_picked_before_the_page_went_on() -> None:
    # Owner, 2 Nov 2026: 7, 30 or 90 days, counted back from when the Page was switched
    # on; a Page switched on before that was kept counts back from now.
    on = {**source().config, "connected_at": NOW - 600}
    state = meta_backfill.state(meta_backfill.begin(on, form_ids=["f1"], now=NOW, days=7))
    assert state is not None
    assert (state["since"], state["until"], state["days"]) == (NOW - 600 - 7 * 86400, NOW - 600, 7)
    state = meta_backfill.state(source().config)
    assert state is not None and (state["until"], state["days"]) == (NOW, 90)
    assert meta.OLDER_DAYS == (7, 30, 90)


def test_one_step_reads_every_form_page_by_page_and_finishes() -> None:
    src, graph, desk = source(), Graph(), Desk()
    created = asyncio.run(meta_backfill.step(desk, src, graph, cfg(), now=NOW + 60))
    assert created == 6
    assert desk.filed == ["f1-1", "f1-2", "f1-3", "f1-4", "f1-5", "f2-1"]
    assert [(form, after) for form, _, after in graph.calls] == [
        ("f1", None),
        ("f1", "1"),
        ("f1", "2"),
        ("f2", None),
    ]
    assert all(since == NOW - DAYS_90 for _, since, _ in graph.calls)
    state = meta_backfill.state(src.config)
    assert state is not None
    assert (state["state"], state["created"], state["seen"], state["finished_at"]) == (
        "done",
        6,
        6,
        NOW + 60,
    )
    assert src.received == 6 and src.last_received_at == desk.now
    assert not meta_backfill.running(src.config)


def test_leads_metas_testing_tool_made_are_filed_as_test_data() -> None:
    made_up = {
        "id": "f1-9",
        "form_id": "f1",
        "field_data": [
            {"name": "email", "values": ["test@meta.com"]},
            {"name": "full_name", "values": ["<test lead: dummy data for full_name>"]},
        ],
    }
    desk = Desk()
    graph = Graph(pages={"f1": [[lead("f1", 1), made_up]], "f2": [[lead("f2", 1)]]})
    asyncio.run(meta_backfill.step(desk, source(), graph, cfg(), now=NOW))
    assert desk.test_data == {"f1-1": False, "f1-9": True, "f2-1": False}


def test_a_step_stops_at_its_budget_and_the_next_one_carries_on() -> None:
    src, graph, desk = source(), Graph(), Desk()
    first = asyncio.run(meta_backfill.step(desk, src, graph, cfg(), now=NOW, budget=3))
    state = meta_backfill.state(src.config)
    assert first == 4  # a page is filed whole: the budget is checked between pages
    assert state is not None and (state["form"], state["after"]) == (0, "2")
    assert meta_backfill.running(src.config)
    second = asyncio.run(meta_backfill.step(desk, src, graph, cfg(), now=NOW + 60, budget=3))
    assert second == 2 and not meta_backfill.running(src.config)
    assert desk.filed == ["f1-1", "f1-2", "f1-3", "f1-4", "f1-5", "f2-1"]


def test_asking_again_adds_nothing_new() -> None:
    desk = Desk()
    once = source()
    asyncio.run(meta_backfill.step(desk, once, Graph(), cfg(), now=NOW))
    again = source()
    created = asyncio.run(meta_backfill.step(desk, again, Graph(), cfg(), now=NOW + 60))
    state = meta_backfill.state(again.config)
    assert created == 0 and state is not None and (state["seen"], state["created"]) == (6, 0)
    assert again.received == 0


def test_leads_access_manager_blocks_until_the_customer_allows_the_app() -> None:
    src = source()
    graph = Graph(fail=meta.MetaError(meta.LEAD_ACCESS_TEXT, "lead_access"))
    assert asyncio.run(meta_backfill.step(Desk(), src, graph, cfg(), now=NOW)) == 0
    state = meta_backfill.state(src.config)
    assert state is not None
    assert (state["state"], state["error"]) == ("blocked", meta.LEAD_ACCESS_TEXT)
    assert not meta_backfill.running(src.config)


def test_a_passing_failure_keeps_the_place_and_tries_again() -> None:
    src = source()
    graph = Graph(fail=meta.MetaError("Meta didn't answer. Try again in a minute."))
    asyncio.run(meta_backfill.step(Desk(), src, graph, cfg(), now=NOW))
    state = meta_backfill.state(src.config)
    assert state is not None and state["state"] == "running" and state["error"]
    graph.fail = None
    asyncio.run(meta_backfill.step(Desk(), src, graph, cfg(), now=NOW + 60))
    state = meta_backfill.state(src.config)
    assert state is not None and (state["state"], state["error"]) == ("done", None)


def test_a_finished_or_missing_backfill_does_nothing() -> None:
    src = Source(config={"page_id": "p1"})
    graph = Graph()
    assert asyncio.run(meta_backfill.step(Desk(), src, graph, cfg(), now=NOW)) == 0
    assert graph.calls == []


def test_the_pages_forms_are_kept_with_their_names_and_status() -> None:
    kept = meta_backfill.remember_forms(
        {"page_id": "p1"},
        [
            {"id": "f1", "name": "Enquiry", "status": "ACTIVE", "leads": 31},
            {"id": "f2", "name": "Old"},
        ],
    )
    assert kept["form_list"] == [
        {"id": "f1", "name": "Enquiry", "status": "ACTIVE", "leads": 31},
        {"id": "f2", "name": "Old", "status": "", "leads": None},
    ]


def test_the_day_a_form_was_made_reaches_the_screen() -> None:
    made = "2026-12-01T04:30:00+00:00"
    kept = meta_backfill.remember_forms(
        {"page_id": "p1"},
        [
            {"id": "f1", "name": "Enquiry", "status": "ACTIVE", "leads": 31, "created_at": made},
            {"id": "f2", "name": "Old", "created_at": None},
        ],
    )
    # A list kept before the day was read has none until the Page is read again.
    before = {"id": "f3", "name": "Kept before", "status": "ACTIVE", "leads": 2}
    shown = _covered([*kept["form_list"], before], "all")
    assert [form.model_dump(by_alias=True)["createdAt"] for form in shown] == [made, None, None]


def phoned(n: int, sent: str) -> dict[str, Any]:
    return {
        "id": f"p-{n}",
        "created_time": sent,
        "form_id": "f1",
        "field_data": [
            {"name": "full_name", "values": [f"Lead {n}"]},
            {"name": "phone_number", "values": [f"+91 98765 4321{n}"]},
        ],
    }


SENT = "2027-01-01T09:00:00+0000"


def phone(n: int) -> str:
    value = normalise_phone(f"+91 987654321{n}")
    assert value is not None
    return value


def imported(made: datetime, **fields: Any) -> SimpleNamespace:
    """A lead brought in from a sheet or a file before the Page was connected."""
    return SimpleNamespace(
        **{
            "id": uuid4(),
            "name": "Lead",
            "created_at": made,
            "source": "csv",
            "source_ref": "h:row",
            "stage": "lost",
            "next_action_at": None,
            "repeats": 0,
            "revision": 3,
            "phone": None,
            "payload": {},
            **fields,
        }
    )


@pytest.mark.parametrize(
    "made", [datetime(2027, 1, 10, tzinfo=UTC), datetime(2027, 1, 1, 9, tzinfo=UTC)]
)
def test_a_form_sent_before_or_as_its_lead_was_made_is_linked_and_the_lead_left_alone(
    made: datetime,
) -> None:
    # Owner's demo prep, 25 Oct 2026: AC's team imported its Page's leads from a file
    # before connecting the Page; the backfill finds them again and must not make them
    # repeats (follow-up reset to now, Lost reopened, "asked again").
    desk, src = Desk(), source()
    lead = imported(made, phone=phone(0))
    desk.db.leads[phone(0)] = lead
    before = dict(vars(lead))
    outcome = asyncio.run(meta_backfill.file_lead(desk, src, phoned(0, SENT), page_name="P"))
    assert outcome == "linked" and desk.filed == [] and src.received == 0
    assert vars(lead) == before
    [(noted, data)] = desk.notes
    assert noted is lead
    assert (data["source"], data["source_ref"], data["source_label"]) == (
        "meta",
        "p-0",
        "Meta · Test Page",
    )
    assert data["submitted_at"] == "2027-01-01T09:00:00+00:00" and data["linked"] is True
    # Read again (the next backfill, the pull): known, and still one note.
    again = asyncio.run(meta_backfill.file_lead(desk, src, phoned(0, SENT), page_name="P"))
    assert again == "known" and len(desk.notes) == 1 and desk.filed == []


def test_a_link_to_a_merged_lead_goes_to_the_lead_it_went_into() -> None:
    desk = Desk()
    kept = imported(datetime(2027, 1, 5, tzinfo=UTC), phone=phone(8))
    desk.db.leads[phone(0)] = imported(datetime(2027, 1, 10, tzinfo=UTC), phone=phone(0), kept=kept)
    asyncio.run(meta_backfill.file_lead(desk, source(), phoned(0, SENT), page_name="P"))
    assert [noted for noted, _ in desk.notes] == [kept]


def test_a_form_sent_after_its_lead_was_made_is_still_a_repeat() -> None:
    desk = Desk()
    desk.db.leads[phone(1)] = imported(datetime(2026, 12, 1, tzinfo=UTC))
    outcome = asyncio.run(meta_backfill.file_lead(desk, source(), phoned(1, SENT), page_name="P"))
    assert outcome == "created" and desk.filed == ["p-1"] and desk.notes == []


def test_a_meta_lead_filed_as_its_own_lead_is_left_to_intake() -> None:
    desk = Desk(known={"p-2"})
    desk.db.leads[phone(2)] = imported(
        datetime(2027, 1, 1, 9, 0, 5, tzinfo=UTC), source="meta", source_ref="p-2", phone=phone(2)
    )
    outcome = asyncio.run(meta_backfill.file_lead(desk, source(), phoned(2, SENT), page_name="P"))
    assert outcome == "known" and desk.filed == ["p-2"] and desk.notes == []


def test_test_leads_and_unknown_send_times_go_through_intake_and_email_matches() -> None:
    desk = Desk()
    desk.db.leads[phone(2)] = imported(datetime(2027, 1, 10, tzinfo=UTC))
    undated = {**phoned(2, ""), "created_time": None}
    assert asyncio.run(meta_backfill.file_lead(desk, source(), undated, page_name="P")) == "created"
    made_up = {
        **phoned(3, SENT),
        "field_data": [{"name": "full_name", "values": ["<test lead: dummy data for full_name>"]}],
    }
    asyncio.run(meta_backfill.file_lead(desk, source(), made_up, page_name="P"))
    assert desk.filed == ["p-2", "p-3"] and desk.test_data["p-3"] is True
    # No phone: the email matches, as intake matches.
    emailed = {**phoned(4, SENT), "field_data": [{"name": "email", "values": ["asha@example.com"]}]}
    desk.db.leads["asha@example.com"] = imported(datetime(2027, 1, 10, tzinfo=UTC))
    assert asyncio.run(meta_backfill.file_lead(desk, source(), emailed, page_name="P")) == "linked"
    assert meta_backfill.submitted_at({"created_time": SENT}) == datetime(2027, 1, 1, 9, tzinfo=UTC)
    assert meta_backfill.submitted_at({"created_time": "yesterday"}) is None


def with_email(n: int) -> dict[str, Any]:
    form = phoned(n, SENT)
    form["field_data"].append({"name": "email", "values": ["office@example.com"]})
    return form


def test_one_email_with_another_number_is_a_lead_of_its_own() -> None:
    desk, made = Desk(), datetime(2027, 1, 10, tzinfo=UTC)
    first = imported(made, phone=phone(1))
    desk.db.leads["office@example.com"] = first
    outcome = asyncio.run(meta_backfill.file_lead(desk, source(), with_email(2), page_name="P"))
    assert outcome == "created" and desk.filed == ["p-2"] and desk.notes == []
    # The number is among that lead's more numbers, or on the lead it was merged into:
    # the same person, linked.
    first.payload = {"phone_numbers": [phone(3)]}
    first.kept = imported(made, phone=phone(4))
    for n in (3, 4):
        assert (
            asyncio.run(meta_backfill.file_lead(desk, source(), with_email(n), page_name="P"))
            == "linked"
        )
    assert [noted for noted, _ in desk.notes] == [first.kept] * 2 and desk.filed == ["p-2"]
    assert first.kept.phone == phone(4) and first.kept.revision == 3


def test_one_email_under_another_name_is_a_lead_of_its_own() -> None:
    desk, made = Desk(), datetime(2027, 1, 10, tzinfo=UTC)
    lead = imported(made, name="Suresh Demo")
    desk.db.leads["office@example.com"] = lead
    outcome = asyncio.run(meta_backfill.file_lead(desk, source(), with_email(2), page_name="P"))
    assert outcome == "created" and desk.filed == ["p-2"] and desk.notes == []
    assert (lead.phone, lead.revision) == (None, 3)


def test_a_linked_lead_with_no_number_gets_the_forms() -> None:
    desk, made = Desk(), datetime(2027, 1, 10, tzinfo=UTC)
    lead = imported(made)
    desk.db.leads["office@example.com"] = lead
    form = with_email(5)
    assert asyncio.run(meta_backfill.file_lead(desk, source(), form, page_name="P")) == "linked"
    # Its stage and follow-up stay: only the number is new, and the note says so.
    assert (lead.phone, lead.revision, lead.stage) == (phone(5), 4, "lost")
    assert lead.next_action_at is None and desk.filed == []
    assert desk.notes[0][1]["note"].endswith("Linked; their number was added.")
    assert asyncio.run(meta_backfill.file_lead(desk, source(), form, page_name="P")) == "known"
    assert lead.revision == 4 and len(desk.notes) == 1
    # A seller corrected the number since: the form read again is still this lead's.
    lead.phone = phone(7)
    assert asyncio.run(meta_backfill.file_lead(desk, source(), form, page_name="P")) == "known"
    assert desk.filed == [] and len(desk.notes) == 1

    # Another lead's number stays that lead's.
    desk = Desk(taken={phone(6)})
    lead = imported(made)
    desk.db.leads["office@example.com"] = lead
    asyncio.run(meta_backfill.file_lead(desk, source(), with_email(6), page_name="P"))
    assert lead.phone is None and lead.revision == 3
    assert desk.notes[0][1]["note"].endswith("Linked; nothing else changed.")


def test_bringing_in_older_leads_counts_what_it_linked() -> None:
    desk = Desk()
    for n in (0, 2):
        desk.db.leads[phone(n)] = imported(datetime(2027, 1, 10, tzinfo=UTC), phone=phone(n))
    graph = Graph(pages={"f1": [[phoned(0, SENT), phoned(1, SENT)]], "f2": [[phoned(2, SENT)]]})
    src = source()
    created = asyncio.run(meta_backfill.step(desk, src, graph, cfg(), now=NOW + 60))
    state = meta_backfill.state(src.config)
    assert state is not None
    assert created == 1 and desk.filed == ["p-1"]
    assert (state["state"], state["created"], state["linked"], state["seen"]) == ("done", 1, 2, 3)
    # Bug report #10: a second run says what it found, not "none added".
    again = source()
    asyncio.run(meta_backfill.step(desk, again, graph, cfg(), now=NOW + 120))
    state = meta_backfill.state(again.config)
    assert state is not None
    assert (state["created"], state["linked"], state["known"], state["seen"]) == (0, 0, 3, 3)


def test_a_new_lead_arrives_when_the_person_sent_the_form() -> None:
    # Owner's dev report #7 (26 Oct 2026): an old Meta lead brought in later showed as new.
    desk = Desk()
    asyncio.run(meta_backfill.file_lead(desk, source(), phoned(5, SENT), page_name="P"))
    undated = {**phoned(6, SENT), "created_time": None}
    asyncio.run(meta_backfill.file_lead(desk, source(), undated, page_name="P"))
    assert desk.received == {"p-5": datetime(2027, 1, 1, 9, tzinfo=UTC), "p-6": None}


def test_parked_leads_are_counted_per_form_and_summed() -> None:
    config = {"form_list": [{"id": "f2", "name": "Backup"}]}
    once = meta_backfill.note_parked(config, {"form_id": "f2"}, "created", now=100)
    twice = meta_backfill.note_parked(once, {"form_id": "f2"}, "created", now=200)
    other = meta_backfill.note_parked(twice, {"form_id": "f3"}, "created", now=300)
    assert twice["unpicked"]["f2"] == {
        "name": "Backup",
        "waiting": 2,
        "first_at": 100,
        "last_at": 200,
    }
    assert other["unpicked"]["f3"]["name"] == "f3"
    assert meta_backfill.waiting(other) == 3
    assert meta_backfill.note_parked(config, {"form_id": "f2"}, "repeat", now=1) == config
    assert meta_backfill.waiting({}) == 0 and meta_backfill.waiting({"unpicked": "x"}) == 0
