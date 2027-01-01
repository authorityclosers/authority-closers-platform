"""The maker behind its locks, the pages it brings back and what they cost. Nothing is sent."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import httpx
import pytest

from ac_platform.call_data.provider import ProviderFailure
from ac_platform.market_watch import asks, geo, maker, store
from ac_platform.market_watch.rules import Piece

ROOT = Path(__file__).resolve().parents[3]
KEY = "test-key"


@pytest.fixture
def sent(monkeypatch):
    calls: list[dict] = []
    answers: list[httpx.Response] = []

    def post(url, *, headers, json, timeout):
        calls.append(json)
        return answers.pop(0)

    monkeypatch.setattr(httpx, "post", post)
    return calls, answers


def test_no_company_is_asked_before_the_privacy_page_names_it(sent) -> None:
    claude = maker.Claude(KEY)
    assert maker.MARKET_ON_THE_PRIVACY_PAGE == () and claude.ready is False
    with pytest.raises(ProviderFailure):
        claude.search(system="s", user="u", city="Pune", searches=5)
    with pytest.raises(ProviderFailure):
        claude.arrange(system="s", user="u", schema={})
    assert sent[0] == []
    assert KEY not in repr(claude)


def test_the_name_and_the_privacy_page_go_together() -> None:
    page = (ROOT / "apps/sales-xray-web/app/policy-content.tsx").read_text()
    if maker.MARKET_ON_THE_PRIVACY_PAGE:
        assert "Your market" in page and "Anthropic" in page


def test_a_search_brings_back_only_cited_pages_it_returned(sent, monkeypatch) -> None:
    monkeypatch.setattr(maker, "MARKET_ON_THE_PRIVACY_PAGE", ("anthropic",))
    calls, answers = sent
    url = "https://gokul.example/rates"
    cited = {"url": url, "title": "Rates", "cited_text": "Full home ₹1,450"}
    answers.append(
        httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "usage": {
                    "input_tokens": 100_000,
                    "output_tokens": 1000,
                    "server_tool_use": {"web_search_requests": 4},
                },
                "content": [
                    {"type": "text", "text": "I will look."},
                    {
                        "type": "web_search_tool_result",
                        "content": [
                            {"url": url, "title": "Rates", "page_age": "December 20, 2026"}
                        ],
                    },
                    {"type": "web_search_tool_result", "content": {"error_code": "unavailable"}},
                    {"type": "text", "text": "Gokul asks ₹1,450.", "citations": [cited]},
                    {
                        "type": "text",
                        "text": "Made up.",
                        "citations": [{"url": "https://no.example/"}],
                    },
                ],
            },
        )
    )
    found = maker.Claude(KEY).search(system="s", user="u", city="Pune", searches=4)
    assert found.pieces == [
        Piece("Gokul asks ₹1,450.", url, "Rates", "Full home ₹1,450", "December 20, 2026")
    ]
    (tool,) = calls[0]["tools"]
    assert tool["max_uses"] == 4 and tool["user_location"]["city"] == "Pune"
    # 100k tokens in at $2, 1k out at $10, four searches at a cent: $0.25.
    line = maker.attempt(found.usage)
    assert Decimal(line["cost_inr"]) == Decimal("25") and line["searches"] == 4


def test_a_broken_search_is_not_nobody(sent, monkeypatch) -> None:
    """Else one bad minute at the maker would empty a founder's board for a month."""
    monkeypatch.setattr(maker, "MARKET_ON_THE_PRIVACY_PAGE", ("anthropic",))
    _, answers = sent
    broken = {"type": "web_search_tool_result", "content": {"error_code": "unavailable"}}
    empty = {"type": "web_search_tool_result", "content": []}

    def look(content, stop="end_turn"):
        said = {"stop_reason": stop, "usage": {"input_tokens": 5}, "content": content}
        answers.append(httpx.Response(200, json=said))
        return maker.Claude(KEY).search(system="s", user="u", city="", searches=4)

    assert look([empty]).pieces == []
    for content, stop in (([broken], "end_turn"), ([], "end_turn"), ([empty], "pause_turn")):
        with pytest.raises(ProviderFailure) as failed:
            look(content, stop)
        assert failed.value.usage == {"input_tokens": 5}  # it is on the bill all the same


def test_the_second_request_has_no_tools_and_a_cut_answer_is_none(sent, monkeypatch) -> None:
    monkeypatch.setattr(maker, "MARKET_ON_THE_PRIVACY_PAGE", ("anthropic",))
    calls, answers = sent
    said = {"content": [{"type": "text", "text": '{"news": []}'}], "usage": {"input_tokens": 5}}
    answers += [
        httpx.Response(200, json={**said, "stop_reason": "end_turn"}),
        httpx.Response(200, json={**said, "stop_reason": "max_tokens"}),
        httpx.Response(529, json={}),
    ]
    claude = maker.Claude(KEY)
    assert claude.arrange(system="s", user="u", schema=asks.NEWS_FORM).value == {"news": []}
    assert "tools" not in calls[0]
    assert calls[0]["output_config"]["effort"] == "low"
    with pytest.raises(ProviderFailure) as cut:
        claude.arrange(system="s", user="u", schema=asks.NEWS_FORM)
    assert cut.value.usage == {"input_tokens": 5}
    with pytest.raises(ProviderFailure):
        claude.arrange(system="s", user="u", schema=asks.NEWS_FORM)
    assert len(calls) == 3  # nothing is sent twice


def test_the_words_name_no_customer_and_say_the_price_plainly() -> None:
    ask = {
        "area": "Kothrud",
        "city": "Pune",
        "sells": "Home interiors",
        "price": {"low": 1600, "high": 1600, "unit": "sq_ft"},
        "names": ["Gokul Interiors"],
        "since": "x",
    }
    said = asks.about(ask, date(2026, 12, 26))
    assert "Kothrud, Pune" in said and "₹1600 a sq ft" in said and "since" not in said
    assert asks.price_words(None) == ""


def test_distance_and_direction() -> None:
    km, turn = geo.between((18.50, 73.80), (18.59, 73.80))
    assert km == pytest.approx(10.0, abs=0.1) and turn == 0
    assert geo.between((18.5, 73.8), (18.5, 73.9))[1] == pytest.approx(90, abs=1)


def test_no_map_server_unless_one_is_named(monkeypatch) -> None:
    monkeypatch.delenv(geo.SETTING, raising=False)
    assert geo.places() is None
    monkeypatch.setenv(geo.SETTING, "http://plain.example")
    assert geo.places() is None


NOW = datetime(2026, 12, 26, 6, 0, tzinfo=UTC)  # a Saturday


def page(items=(), at=NOW - timedelta(days=40)):
    return store.Page({"since": at.isoformat(), "placed": at.isoformat()}, list(items), at)


def looked(kind, days, outcome: str | None = "ok", cost="20"):
    return store.Looked(kind, NOW - timedelta(days=days), outcome, Decimal(cost))


def test_which_look_is_due() -> None:
    def due(*looks, again=(), rivals=({"id": "a"},), asks_page=None):
        seen = store.History(list(looks), list(again))
        return store.due(asks_page or page(), page(rivals), seen, NOW)

    assert store.due(store.EMPTY, store.EMPTY, store.History([], []), NOW) is None
    assert due() == "rivals"
    assert due(looked("rivals", 1)) == "news"
    assert due(looked("rivals", 1), looked("news", 1)) == "says"
    assert due(looked("rivals", 1), looked("news", 1), rivals=()) is None
    done = (looked("rivals", 5), looked("news", 1), looked("says", 1))
    assert due(*done) is None
    # Monday has passed since the last news; a month since the last board.
    assert due(looked("rivals", 5), looked("news", 6), looked("says", 1)) == "news"
    assert due(looked("rivals", 31), looked("news", 1), looked("says", 1)) == "rivals"
    # Asked for again, or something else is looked for now.
    assert due(*done, again=[("news", NOW)]) == "news"
    assert due(*done, asks_page=page(at=NOW - timedelta(days=2))) == "rivals"
    # A look that broke rests a day, and the others go on.
    assert due(looked("rivals", 0.5, "timeout")) == "news"
    assert due(looked("rivals", 1.5, "timeout")) == "rivals"
    assert due(looked("rivals", 0.5, None)) == "news"


def test_old_finds_are_not_shown_as_todays() -> None:
    def shown(kind, *looks, asks_page=None):
        return store.current(asks_page or page(), store.History(list(looks), []), kind, NOW)

    assert shown("rivals", looked("rivals", 20)) and shown("news", looked("news", 6))
    assert not shown("news", looked("news", 9))  # no news of this week any more
    assert not shown("rivals") and not shown("rivals", looked("rivals", 1, "timeout"))
    # Another trade or place since: what was found for the old one is gone at once.
    moved = page(at=NOW - timedelta(days=2))
    assert not shown("rivals", looked("rivals", 5), asks_page=moved)
    assert not shown("news", looked("news", 3), asks_page=moved)
    again = store.History([looked("rivals", 1), looked("news", 3)], [])
    assert store.due(moved, page([{"id": "a"}]), again, NOW) == "news"


def test_two_spellings_are_one_company_and_a_call_counts_once() -> None:
    one, two = uuid4(), uuid4()
    heard = [("Gokul Interiors", frozenset({one, two})), ("Mohini Decor", frozenset({one}))]
    assert store.heard_of("gokul interiors, pune", heard) == 2
    assert store.heard_of("Tulsi Homes", heard) == 0


def test_what_is_set_aside_holds_a_look_with_full_pages() -> None:
    """Ten thousand tokens a search, each read again in every search after it, both answers
    at their longest and the pieces once more: still inside what is set aside."""
    for kind, searches in store.SEARCHES.items():
        again = 10_000 * sum(range(1, searches + 1))
        first = {"input_tokens": again, "output_tokens": maker.MOST_TOKENS}
        first["server_tool_use"] = {"web_search_requests": searches}
        second = {"input_tokens": 15_000, "output_tokens": maker.MOST_TOKENS}
        cost = sum(Decimal(maker.attempt(usage)["cost_inr"]) for usage in (first, second))
        assert cost <= store.RESERVE_INR[kind]


def test_the_month_and_the_week_are_indias() -> None:
    assert store.month_start(datetime(2026, 12, 31, 19, 0, tzinfo=UTC)).month == 1
    assert store.week_start(NOW).isoformat() == "2026-12-21T06:00:00+05:30"
    monday = datetime(2026, 12, 21, 0, 0, tzinfo=UTC)  # 05:30 in India: not six yet
    assert store.week_start(monday).isoformat() == "2026-12-14T06:00:00+05:30"
    seen = store.History([looked("news", 1), looked("news", 2, None, "45"), looked("news", 40)], [])
    assert seen.spent(NOW) == Decimal(65)
