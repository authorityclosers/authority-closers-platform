"""Meta Lead Ads pull: leads arrive while Meta holds webhooks (apps in development mode)."""

import asyncio
import base64
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from ac_platform.lead_desk.connectors import meta, meta_pull

KEY = base64.urlsafe_b64encode(b"k" * 32).decode()
ENV = {
    "AC_META_APP_ID": "1234567890",
    "AC_META_APP_SECRET": "app-secret",
    "AC_META_LOGIN_CONFIG_ID": "987654321",
    "AC_META_WEBHOOK_VERIFY_TOKEN": "verify-me",
    "AC_LEAD_DESK_TOKEN_KEY": KEY,
}
NOW = 1_800_000_000
WEEK = meta.PULL_DAYS * 86400


def cfg() -> meta.MetaConfig:
    value = meta.config(ENV)
    assert value is not None
    return value


@dataclass
class Source:
    config: dict[str, Any]
    label: str = "Facebook: Test Page"
    received: int = 0
    last_received_at: datetime | None = None


@dataclass
class Graph:
    leads: list[dict[str, Any]]
    forms_called: int = 0
    calls: list[tuple[list[str], str, int]] = field(default_factory=list)

    async def forms(self, page_id: str, page_token: str) -> list[dict[str, str]]:
        self.forms_called += 1
        return [
            {"id": "f1", "name": "A", "status": "ACTIVE"},
            {"id": "f2", "name": "B", "status": "ACTIVE"},
        ]

    async def recent_leads(
        self, form_ids: list[str], page_token: str, *, since: int
    ) -> list[dict[str, Any]]:
        self.calls.append((list(form_ids), page_token, since))
        return self.leads


class NoLeads:
    """No lead here yet: every Meta lead goes to intake."""

    async def scalar(self, statement: Any) -> None:
        return None


@dataclass
class Desk:
    outcomes: list[str]
    now: datetime = datetime(2027, 1, 15, 10, 0, tzinfo=UTC)
    filed: list[dict[str, Any]] = field(default_factory=list)
    db: NoLeads = field(default_factory=NoLeads)
    tenant_id: UUID = field(default_factory=uuid4)

    async def settings(self) -> tuple[int, dict[str, Any]]:
        return 1, {"default_country": "91"}

    async def ingest(self, record: Any, **kwargs: Any) -> tuple[None, str]:
        self.filed.append({"record": record, **kwargs})
        return None, self.outcomes[len(self.filed) - 1]


def source(**config: Any) -> Source:
    sealed = meta.seal(cfg().token_key, "page-token", page_id="p1")
    return Source(config={"page_id": "p1", "page_name": "Test Page", "token": sealed, **config})


def lead(n: int) -> dict[str, Any]:
    return {
        "id": f"lead-{n}",
        "created_time": "2027-01-15T09:00:00+0000",
        "form_id": "f1",
        "field_data": [
            {"name": "full_name", "values": [f"Lead {n}"]},
            {"name": "phone_number", "values": [f"+91980000000{n}"]},
        ],
    }


def test_a_page_connected_before_its_time_was_kept_reads_a_week() -> None:
    assert meta_pull.since({}, NOW) == NOW - WEEK


def test_a_page_never_reads_from_before_it_was_switched_on() -> None:
    # Owner, 2 Nov 2026: connecting brings in only the leads sent after it.
    on = {"connected_at": NOW - 600}
    assert meta_pull.since(on, NOW) == NOW - 601
    assert meta_pull.since({**on, "last_pulled_at": NOW - 300}, NOW) == NOW - 601
    assert meta_pull.since({**on, "last_pulled_at": NOW + 3000}, NOW + 7200) == NOW - 600
    assert meta_pull.since({"connected_at": True}, NOW) == NOW - WEEK


def test_later_pulls_reread_the_last_hour_but_never_beyond_a_week() -> None:
    assert meta_pull.since({"last_pulled_at": NOW - 600}, NOW) == NOW - 600 - 3600
    assert meta_pull.since({"last_pulled_at": NOW - 30 * 86400}, NOW) == NOW - WEEK
    assert meta_pull.since({"last_pulled_at": True}, NOW) == NOW - WEEK


def test_a_page_is_due_every_ten_minutes() -> None:
    assert meta_pull.due({}, NOW)
    assert not meta_pull.due({"last_pulled_at": NOW - 120}, NOW)
    assert meta_pull.due({"last_pulled_at": NOW - 600}, NOW)


def test_a_pull_files_each_lead_like_the_webhook_and_records_the_time() -> None:
    src, graph = source(), Graph([lead(1), lead(2), lead(3)])
    desk = Desk(["created", "known", "repeat"])
    counts = asyncio.run(meta_pull.pull_source(desk, src, graph, cfg(), now=NOW))
    assert (counts.fetched, counts.created, counts.known, counts.repeat) == (3, 1, 1, 1)
    assert graph.calls == [(["f1", "f2"], "page-token", NOW - WEEK)]
    assert [f["source_ref"] for f in desk.filed] == ["lead-1", "lead-2", "lead-3"]
    assert all(f["source"] == "meta" and f["actor"] is None for f in desk.filed)
    assert src.received == 2 and src.last_received_at == desk.now
    assert src.config["last_pulled_at"] == NOW and src.config["token"]


def test_every_pull_keeps_the_pages_forms_so_the_page_can_show_them() -> None:
    src = source()
    asyncio.run(meta_pull.pull_source(Desk([]), src, Graph([]), cfg(), now=NOW))
    assert src.config["form_list"] == [
        {"id": "f1", "name": "A", "status": "ACTIVE", "leads": None, "first_seen_at": NOW},
        {"id": "f2", "name": "B", "status": "ACTIVE", "leads": None, "first_seen_at": NOW},
    ]


def test_a_form_keeps_when_it_was_first_seen_and_a_new_one_gets_now() -> None:
    src = source(form_list=[{"id": "f1", "name": "A", "first_seen_at": NOW - 86400}])
    asyncio.run(meta_pull.pull_source(Desk([]), src, Graph([]), cfg(), now=NOW))
    seen = {form["id"]: form["first_seen_at"] for form in src.config["form_list"]}
    assert seen == {"f1": NOW - 86400, "f2": NOW}


def test_a_good_pull_clears_metas_last_refusal() -> None:
    src = source(last_error={"at": NOW - 600, "kind": "other", "text": "Meta didn't answer."})
    asyncio.run(meta_pull.pull_source(Desk([]), src, Graph([]), cfg(), now=NOW))
    assert "last_error" not in src.config


def test_a_refused_pull_is_kept_for_the_manager() -> None:
    error = meta.MetaError(meta.LEAD_ACCESS_TEXT, "lead_access")
    kept = meta_pull.failed({"page_id": "p1"}, error, NOW)
    assert kept["last_error"] == {
        "at": NOW,
        "since": NOW,
        "kind": "lead_access",
        "text": meta.LEAD_ACCESS_TEXT,
    }


def test_leads_sent_while_meta_refused_are_read_once_it_answers_again() -> None:
    # 23 Dec 2026: every refusal was kept as a pull, so after a night of refusals only the
    # last hour was read, and what people sent before that never came in.
    good, error = NOW - 8 * 3600, meta.MetaError("Meta didn't answer.", "other")
    config: dict[str, Any] = source(last_pulled_at=good).config
    for at in range(good + 600, NOW, 600):
        assert meta_pull.due(config, at)
        config = meta_pull.failed(config, error, at)
        assert not meta_pull.due(config, at + 60)  # a Page that refuses is asked as rarely
    assert config["last_pulled_at"] == good
    assert config["last_error"]["since"] == good + 600 and config["last_error"]["at"] > good + 600

    src, graph = source(), Graph([lead(1)])
    src.config = config
    asyncio.run(meta_pull.pull_source(Desk(["created"]), src, graph, cfg(), now=NOW))
    assert graph.calls == [(["f1", "f2"], "page-token", good - 3600)]
    assert src.config["last_pulled_at"] == NOW
    assert not {"last_error", meta_pull.TRIED} & set(src.config)


def test_a_page_already_refused_when_this_came_reads_a_week_once() -> None:
    # Its last pull is the time of a refusal: nobody knows how long it has been.
    old = {"at": NOW - 600, "kind": "token", "text": "Connect this Page with Meta again."}
    before = {"last_pulled_at": NOW - 600, "last_error": old}
    assert meta_pull.since(before, NOW) == NOW - WEEK
    again = meta_pull.failed(before, meta.MetaError("No.", "token"), NOW)
    assert "last_pulled_at" not in again and again["last_error"]["since"] == NOW - 600
    assert meta_pull.since(again, NOW + 600) == NOW + 600 - WEEK
    # Never from before the Page was switched on.
    assert meta_pull.since({**again, "connected_at": NOW - 7200}, NOW) == NOW - 7201


def test_hundreds_of_leads_after_a_refusal_are_filed_in_parts() -> None:
    many = [lead(n) for n in range(meta_pull.PART + 5)]
    fetched = meta_pull.Fetched([{"id": "f1", "name": "A"}], many, [lead(9001)])
    first, last = fetched.parts()
    assert (len(first.leads), len(last.leads), len(last.parked)) == (meta_pull.PART, 5, 1)
    assert first.listed and last.listed is None and not first.parked
    empty = meta_pull.Fetched([], [], [])
    assert empty.parts() == [empty]


def test_fetching_now_files_the_first_part_and_leaves_the_rest_to_the_next_pull() -> None:
    refused = {"at": NOW - 600, "since": NOW - 86400, "kind": "other", "text": "No."}
    src = source(last_pulled_at=NOW - 86400, tried_at=NOW - 600, last_error=refused)
    graph = Graph([lead(n) for n in range(meta_pull.PART + 5)])
    desk = Desk(["created"] * meta_pull.PART)
    counts = asyncio.run(meta_pull.pull_source(desk, src, graph, cfg(), now=NOW))
    assert counts.created == meta_pull.PART
    # The refusal is over; the time of the last whole pull stands, so nothing is skipped.
    assert "last_error" not in src.config and src.config["last_pulled_at"] == NOW - 86400
    assert meta_pull.due(src.config, NOW)


@dataclass
class ByForm(Graph):
    """Each form's own leads, so picked and other forms can be told apart."""

    by_form: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    refuse_forms: bool = False

    async def forms(self, page_id: str, page_token: str) -> list[dict[str, str]]:
        if self.refuse_forms:
            raise meta.MetaError("Meta didn't answer.", "other")
        return await super().forms(page_id, page_token)

    async def recent_leads(
        self, form_ids: list[str], page_token: str, *, since: int
    ) -> list[dict[str, Any]]:
        self.calls.append((list(form_ids), page_token, since))
        return [row for form in form_ids for row in self.by_form.get(form, [])]


def from_form(n: int, form: str) -> dict[str, Any]:
    return {**lead(n), "form_id": form}


def test_picked_forms_are_still_the_only_ones_given_out() -> None:
    src, graph = source(forms=["f1"]), ByForm([])
    asyncio.run(meta_pull.pull_source(Desk([]), src, graph, cfg(), now=NOW))
    assert graph.calls[0][0] == ["f1"] and graph.calls[1][0] == ["f2"]


def test_a_picked_forms_page_keeps_other_forms_leads_parked_never_dropped() -> None:
    # 9 Dec 2026: a Page set to picked forms silently lost every other form's leads.
    graph = ByForm([], by_form={"f1": [from_form(1, "f1")], "f2": [from_form(2, "f2")]})
    src, desk = source(forms=["f1"]), Desk(["created", "created"])
    counts = asyncio.run(meta_pull.pull_source(desk, src, graph, cfg(), now=NOW))
    picked, kept = desk.filed
    assert picked["source_ref"] == "lead-1" and picked["assign"] == "rules"
    assert picked["as_is"] is False
    assert kept["source_ref"] == "lead-2" and kept["assign"] == "none" and kept["as_is"] is True
    assert (counts.fetched, counts.created, counts.parked) == (2, 2, 1)
    assert src.config["unpicked"] == {
        "f2": {"name": "B", "waiting": 1, "first_at": NOW, "last_at": NOW}
    }
    assert src.config["forms"] == ["f1"]  # the Page's pick list is never changed
    assert [form["id"] for form in src.config["form_list"]] == ["f1", "f2"]


def test_a_parked_lead_already_here_is_not_counted_as_waiting() -> None:
    graph = ByForm([], by_form={"f2": [from_form(2, "f2")]})
    src = source(forms=["f1"])
    asyncio.run(meta_pull.pull_source(Desk(["known"]), src, graph, cfg(), now=NOW))
    assert "unpicked" not in src.config


def test_a_page_meta_will_not_list_still_pulls_its_picked_forms() -> None:
    graph = ByForm([], by_form={"f1": [from_form(1, "f1")]}, refuse_forms=True)
    src, desk = source(forms=["f1"]), Desk(["created"])
    counts = asyncio.run(meta_pull.pull_source(desk, src, graph, cfg(), now=NOW))
    assert counts.created == 1 and graph.calls == [(["f1"], "page-token", NOW - WEEK)]
    assert src.config["last_pulled_at"] == NOW and "form_list" not in src.config


def test_pulling_twice_adds_nothing_the_second_time() -> None:
    src, graph = source(), Graph([lead(1)])
    first = asyncio.run(meta_pull.pull_source(Desk(["created"]), src, graph, cfg(), now=NOW))
    second = asyncio.run(meta_pull.pull_source(Desk(["known"]), src, graph, cfg(), now=NOW + 600))
    assert (first.created, second.created, second.known) == (1, 0, 1)
    assert graph.calls[1][2] == NOW - 3600
    assert src.received == 1


def test_tests_and_local_runs_do_not_start_the_puller() -> None:
    app = FastAPI()
    before = app.router.lifespan_context
    meta_pull.attach(app, None, "test")
    assert app.router.lifespan_context is before


def test_the_puller_starts_and_stops_with_the_api(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    async def fake(sessions: Any, stop: asyncio.Event, **_: Any) -> None:
        seen.append("started")
        await stop.wait()

    monkeypatch.setattr(meta_pull, "run_meta_puller", fake)
    app = FastAPI()
    meta_pull.attach(app, None, "development")
    with TestClient(app):
        pass
    assert seen == ["started"]


@dataclass
class Subscriptions:
    """Meta's answer on whether a Page still sends its leads to Sales XRay."""

    has_it: bool
    asked: list[tuple[str, str]] = field(default_factory=list)
    subscribed: list[tuple[str, str]] = field(default_factory=list)

    async def lead_subscribed(self, page_id: str, page_token: str) -> bool:
        self.asked.append((page_id, page_token))
        return self.has_it

    async def subscribe(self, page_id: str, page_token: str) -> None:
        self.subscribed.append((page_id, page_token))


def test_meta_is_asked_about_the_webhook_every_six_hours() -> None:
    assert meta_pull.check_due({}, NOW)
    assert not meta_pull.check_due({meta_pull.CHECKED: NOW - 3600}, NOW)
    assert meta_pull.check_due({meta_pull.CHECKED: NOW - meta_pull.CHECK_EVERY}, NOW)
    assert meta_pull.check_due({meta_pull.CHECKED: True}, NOW)


def test_a_page_that_lost_its_webhook_is_subscribed_again_and_one_that_has_it_is_left() -> None:
    # Wise Life, 18 Nov 2026: iSolar's Page lost its webhook and its leads waited for the pull.
    lost, kept = Subscriptions(has_it=False), Subscriptions(has_it=True)
    assert asyncio.run(meta_pull.keep_subscribed(source().config, lost, cfg())) is True
    assert lost.subscribed == [("p1", "page-token")]
    assert asyncio.run(meta_pull.keep_subscribed(source().config, kept, cfg())) is False
    assert kept.asked == [("p1", "page-token")] and kept.subscribed == []
