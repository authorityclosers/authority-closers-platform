"""What a company sells: the kinds of business, what the talk button reads, and the card."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from ac_platform.lead_desk import choices as desk_choices
from ac_platform.lead_desk.company_profile import heard, profile
from ac_platform.lead_desk.company_profile.trades import OTHER, Branch, Trade, trade_name, trades
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey.model import Journey, Stage
from ac_platform.lead_desk.journey.templates import FUNNEL_ORDER, MILESTONE_KIND, slug, template

NOW = datetime(2026, 12, 25, 6, 0, tzinfo=UTC)
FIRST = (
    "property",
    "coaching",
    "insurance",
    "loans",
    "solar",
    "software",
    "agency",
    "clinic",
    "b2b_supply",
)


def every_way() -> list[tuple[Trade, Branch | None]]:
    return [(trade, branch) for trade in trades().every for branch in (None, *trade.branches)]


def answered(trade: str, branch: str | None = None, **more: Any) -> dict[str, Any]:
    answers: dict[str, Any] = {"sells": {"state": "typed", "value": {"trade": trade}}}
    if branch:
        answers["closest"] = {"state": "typed", "value": {"branch": branch}}
    return {profile.KEY: {"answers": answers, **more}}


# ----- the kinds of business ------------------------------------------------------------


def test_nine_first_and_something_else_last() -> None:
    known = trades()
    ids = [trade.id for trade in known.every]
    assert known.first == FIRST
    assert len(ids) == len(set(ids)) and ids[-1] == OTHER
    assert {trade.id for trade in known.every if trade.scene == trade.id} == set(FIRST)
    assert {trade.scene for trade in known.every if trade.id not in FIRST} == {"neutral"}
    # A licence number is needed there, and it is not asked for.
    assert "investment" not in ids


@pytest.mark.parametrize(
    ("trade", "branch"), every_way(), ids=lambda item: item.id if item else "all"
)
def test_every_trade_makes_a_right_stage_list(trade: Trade, branch: Branch | None) -> None:
    stages = journeys.from_profile(trade.stages_of(branch), journeys.default_journey(), {})
    live = [stage for stage in stages if not stage.archived]
    journeys.check(tuple(live))
    assert live[0].key == "new" and live[0].kind == "new"
    assert all(stage.kind == MILESTONE_KIND[stage.milestone] for stage in live)
    assert all(stage.label == journeys.clean_label(stage.label) for stage in live)
    assert all(stage.key == slug(stage.key) for stage in live)
    # Forward only: a later step is never an earlier milestone.
    ranks = [FUNNEL_ORDER[s.milestone] for s in live if s.kind in ("interested", "won")]
    assert ranks == sorted(ranks)
    assert sum(stage.kind == "won" for stage in live) == 1
    assert sum(stage.kind == "lost" for stage in live) == 1
    # The step that says a call went well is a real one of this list.
    assert profile.good_call_of(live, trade.good_call) == trade.good_call


def test_a_kind_can_be_asked_in_plain_rupees() -> None:
    property_ = trades().get("property")
    assert property_ is not None
    units = {branch.id: property_.sale_of(branch).unit for branch in property_.branches}
    # A flat is sold in lakh; one month's rent is not.
    assert units == {"builder": "lakh", "broker": "lakh", "rentals": None, "plots": "lakh"}


@pytest.mark.parametrize(
    ("trade", "branch"), every_way(), ids=lambda item: item.id if item else "all"
)
def test_every_question_is_short_and_names_the_right_money(
    trade: Trade, branch: Branch | None
) -> None:
    sale = trade.sale_of(branch)
    assert sale.ask.endswith("?") and len(sale.ask.split()) <= 9
    assert ("you earn" in sale.ask) is (sale.money == "earning")
    assert sale.counts[0] == "once"
    assert trade.after_call_of(branch).ask.endswith("?")


def test_a_trades_ready_list_is_a_listed_one_or_carries_its_own_name() -> None:
    for trade in trades().every:
        assert template(trade.template) or trade.template == trade.id
        assert len(trade.template) <= 40
    assert trade_name("logistics") == "Transport"
    assert trade_name("nothing like it") is None and trade_name(None) is None


def test_the_teams_page_names_a_trade_that_is_no_listed_profile() -> None:
    view = desk_choices.view([], days=30, industry="logistics")
    assert view.industry == desk_choices.Industry(id="logistics", name="Transport")


# ----- what the talk button reads -------------------------------------------------------


@pytest.mark.parametrize(
    ("said", "trade", "branch", "price"),
    [
        ("we build flats, 65 to 85 lakh", "property", "builder", (6_500_000, 8_500_000, "once")),
        ("flats for 65 lakh to 1.2 crore", "property", None, (6_500_000, 12_000_000, "once")),
        (
            "hum flat bechte hain 45 lakh se 60 lakh",
            "property",
            None,
            (4_500_000, 6_000_000, "once"),
        ),
        ("आम्ही फ्लॅट विकतो, पासष्ट ते पंच्याऐंशी लाख", "property", None, (6_500_000, 8_500_000, "once")),
        ("amhi flat vikto, 65 te 85 lakh", "property", None, (6_500_000, 8_500_000, "once")),
        ("beema ka kaam", "insurance", None, None),
        ("मैं प्रॉपर्टी ब्रोकर हूं", "property", "broker", None),
        ("between 65 and 85 lakh", None, None, (6_500_000, 8_500_000, "once")),
        ("car insurance", "insurance", "motor", None),
        ("home loan agent", "loans", "home", None),
        ("solar for homes and factories, 3 lakh", "solar", "both", (300_000, None, "once")),
        ("marketing agency 25,000 a month", "agency", "marketing", (25_000, None, "month")),
        ("one flat is 1 crore 20 lakh", "property", None, (12_000_000, None, "once")),
        ("school tuition fee 2,000 a month", "coaching", "school", (2_000, None, "month")),
        ("I sell pumps", None, None, None),
        ("", None, None, None),
    ],
)
def test_what_was_said_becomes_answers(
    said: str, trade: str | None, branch: str | None, price: tuple[int, int | None, str] | None
) -> None:
    found = heard.listen(said)
    assert (found.trade and found.trade.id) == trade
    assert (found.branch and found.branch.id) == branch
    assert (found.price and (found.price.low, found.price.high, found.price.count)) == price
    assert found.unsure == ()


@pytest.mark.parametrize(
    ("said", "unsure"),
    [
        ("up to 85 lakh", ("usual_sale",)),
        ("85 lakh tak", ("usual_sale",)),
        ("6000 per sq ft", ("usual_sale",)),
        ("45 lakh or maybe 60 lakh", ("usual_sale",)),
        ("flats and a shop", ("sells",)),
        # Property's price is asked once, never per month.
        ("we build flats, 25,000 a month", ("usual_sale",)),
    ],
)
def test_what_is_not_clear_is_no_answer(said: str, unsure: tuple[str, ...]) -> None:
    found = heard.listen(said)
    assert found.price is None and found.unsure == unsure


def test_a_branch_is_read_in_the_trade_already_picked() -> None:
    known = trades().get("property")
    found = heard.listen("I am a broker", trade=known)
    assert found.branch is not None and found.branch.id == "broker"


def test_amounts_are_written_exactly() -> None:
    assert heard.price_words(6_500_000, 8_500_000, "once") == "₹65 lakh to ₹85 lakh"
    assert heard.price_words(12_500_000, None, "once") == "₹1.25 crore"
    assert heard.price_words(25_000, None, "month") == "₹25,000 a month"
    assert heard.price_words(123_456_789, None, "year") == "₹12,34,56,789 a year"


# ----- where a company stands -----------------------------------------------------------


def test_the_next_question_follows_the_answers() -> None:
    assert profile.standing({}).next() == "sells"
    assert profile.standing(answered("property")).next() == "closest"
    assert profile.standing(answered("gym")).next() == "usual_sale"  # no closest one
    assert profile.standing(answered("property", "builder")).next() == "usual_sale"
    config = answered("property", "builder", path_choice={"choice": "use"})
    config[profile.KEY]["answers"]["usual_sale"] = {"state": "later", "value": None}
    assert profile.standing(config).next() == "ready"


@pytest.mark.parametrize(
    "broken",
    [
        {profile.KEY: "text"},
        {profile.KEY: {"answers": []}},
        answered("a trade that went away", "builder"),
        {profile.KEY: {"answers": {"sells": {"state": "typed", "value": 5}}}},
    ],
)
def test_an_answer_that_is_not_on_the_list_is_none(broken: dict[str, Any]) -> None:
    now = profile.standing(broken)
    assert now.trade is None and now.next() == "sells"
    assert now.sale.ask == "What is one usual sale worth?"


def test_the_suggested_stages_carry_the_companys_changes() -> None:
    config = answered("property", "builder")
    config[profile.KEY]["answers"]["path"] = {
        "state": "typed",
        "value": {
            "labels": {"site_visit_booked": "Visit fixed"},
            "removed": ["negotiation", "new"],
        },
    }
    change = profile.plan(profile.standing(config))
    assert change is not None and change.good_call == "site_visit_booked"
    labels = {stage.key: stage.label for stage in change.stages}
    assert labels["site_visit_booked"] == "Visit fixed"
    assert "negotiation" not in labels and "new" in labels  # the first stage always stays
    assert [stage.key for stage in change.removed] == ["negotiation"]


def test_who_may_take_the_suggested_stages() -> None:
    before = journeys.default_journey()
    given = journeys.from_template("recommended", before, {})
    fresh = Journey(1, "recommended", given)
    own = Journey(2, "recommended", (Stage("new", "Fictional lead", "new", "new"), *given[1:]))
    pick = profile.choices
    assert pick(before, installed=None, leads=False) == (("use",), None)
    assert pick(fresh, installed=None, leads=False) == (("use",), None)
    assert pick(own, installed=None, leads=False) == (("keep", "use"), "own_stages")
    assert pick(own, installed=2, leads=False) == (("use",), None)
    assert pick(own, installed=1, leads=False) == (("keep", "use"), "own_stages")
    for journey in (before, fresh, own):
        assert pick(journey, installed=2, leads=True) == (("keep",), "has_leads")


# ----- Home's card ----------------------------------------------------------------------


def test_the_card_is_for_whoever_may_answer_it() -> None:
    for role in ("owner", "admin"):
        assert profile.card_of({}, role, NOW) == profile.CardView(
            show=True, kind="start", ask="What do you sell?", next="sells"
        )
    for role in ("manager", "member", "viewer", "finance"):
        assert not profile.card_of({}, role, NOW).show


def test_the_card_goes_on_where_it_was_left_and_ends() -> None:
    half = profile.card_of(answered("property", "broker"), "owner", NOW)
    assert (half.kind, half.next, half.ask) == (
        "go_on",
        "usual_sale",
        "What do you earn on one sale?",
    )
    assert not profile.card_of(answered("property", done=True), "owner", NOW).show


def test_later_is_a_week_and_the_second_time_for_good() -> None:
    kept: dict[str, Any] = {}
    profile._skip(kept, NOW)
    profile._skip(kept, NOW + timedelta(minutes=1))  # the same tap again
    config = {profile.KEY: kept}
    assert not profile.card_of(config, "owner", NOW + timedelta(days=6)).show
    assert profile.card_of(config, "owner", NOW + timedelta(days=7)).show
    profile._skip(kept, NOW + timedelta(days=8))
    assert not profile.card_of(config, "owner", NOW + timedelta(days=400)).show


def test_an_answer_ends_the_wait_and_a_later_after_it_waits_again() -> None:
    kept = dict(answered("property", "broker")[profile.KEY])
    profile._skip(kept, NOW)
    assert not profile.card_of({profile.KEY: kept}, "owner", NOW + timedelta(minutes=5)).show
    assert profile._go_on(kept) and not profile._go_on(kept)
    card = profile.card_of({profile.KEY: kept}, "owner", NOW + timedelta(minutes=5))
    assert (card.show, card.kind, card.next) == (True, "go_on", "usual_sale")
    profile._skip(kept, NOW + timedelta(minutes=9))
    assert not profile.card_of({profile.KEY: kept}, "owner", NOW + timedelta(days=6)).show
    assert profile.card_of({profile.KEY: kept}, "owner", NOW + timedelta(days=8)).show


# ----- one sale's worth on Home ---------------------------------------------------------


def test_home_gets_its_own_figure_back() -> None:
    config: dict[str, Any] = {"revenue": {"typical_deal": 90_000, "wins_in_100": 4}}
    kept: dict[str, Any] = {}
    assert profile._fill_home(config, kept, 6_500_000)
    assert config["revenue"] == {"typical_deal": 6_500_000, "wins_in_100": 4}
    assert not profile._fill_home(config, kept, 6_500_000)
    assert profile._fill_home(config, kept, None)
    assert config["revenue"] == {"typical_deal": 90_000, "wins_in_100": 4}


def test_a_figure_set_since_is_left_alone() -> None:
    config: dict[str, Any] = {}
    kept: dict[str, Any] = {}
    profile._fill_home(config, kept, 6_500_000)
    config["revenue"] = {"typical_deal": 7_000_000}
    assert not profile._fill_home(config, kept, None)
    assert config["revenue"] == {"typical_deal": 7_000_000}


def test_the_kept_answers_stay_small() -> None:
    """The settings row is read on nearly every request."""
    entry = {
        "state": "confirmed",
        "source": "typed",
        "saved_at": NOW.isoformat(),
        "saved_by": "0" * 36,
    }
    most = {
        "answers": {
            "sells": {**entry, "value": {"trade": OTHER, "words": "क" * profile.WORDS_MAX}},
            "closest": {**entry, "value": {"branch": "b" * 40}},
            "usual_sale": {**entry, "value": {"low": 10**12, "high": 10**12, "count": "month"}},
            "good_call": {**entry, "value": {"key": "k" * 40}},
            "path": {
                **entry,
                "value": {
                    "labels": {
                        f"{n:040d}": "क" * journeys.MAX_LABEL for n in range(journeys.MAX_LIVE)
                    },
                    "removed": [f"{n:040d}" for n in range(journeys.MAX_LIVE)],
                },
            },
        },
        "path_choice": {"choice": "keep", "saved_at": NOW.isoformat(), "saved_by": "0" * 36},
        "installed_version": 10**6,
        "home_filled": 10**12,
        "home_before": 10**12,
        "skips": 2,
        "ask_after": NOW.isoformat(),
        "done": True,
    }
    assert len(json.dumps(most, ensure_ascii=False).encode()) < profile.MOST_BYTES


# ----- what was asked, and by whom it was changed meanwhile -----------------------------


def test_an_answer_names_the_question_it_was_given_to() -> None:
    now = profile.standing(answered("insurance", "business"))
    change = profile.plan(now)
    assert change is not None
    seen = [stage.label for stage in change.stages]
    fits = profile.AnswerCommand
    good: list[tuple[profile.Question, dict[str, Any]]] = [
        ("closest", {"trade": "insurance"}),
        ("usual_sale", {"asked": now.sale.ask}),
        ("path", {"stages": seen}),
        ("usual_sale", {}),  # an older page says nothing
    ]
    for question, body in good:
        profile._same_question(now, question, fits(**body))
    old: list[tuple[profile.Question, dict[str, Any]]] = [
        ("closest", {"trade": "loans"}),
        ("usual_sale", {"asked": "What does one flat sell for?"}),
        ("path", {"stages": seen[:-1]}),
        ("good_call", {"stages": []}),
    ]
    for question, body in old:
        with pytest.raises(profile.DeskError) as refused:
            profile._same_question(now, question, fits(**body))
        assert refused.value.status == 409


def test_every_trade_is_found_in_the_letters_people_type() -> None:
    shown = {trade.id: trade.search for trade in profile.trades_view().trades}
    assert "फ्लॅट" in shown["property"] and "बीमा" in shown["insurance"]
    assert all(len(words) == len(set(words)) for words in shown.values())
    # Hindi and Marathi in Latin letters, the ways people spell them.
    for trade, words in {
        "property": "makan makaan jameen zamin",
        "coaching": "shikavani tution",
        "loans": "karja karz udhar",
        "clinic": "davakhana dawakhana",
        "vehicles": "gadi gaadi",
        "events": "shadi shaadi",
        "shop": "dukan dukaan",
    }.items():
        assert set(words.split()) <= set(shown[trade]), trade


@pytest.mark.parametrize("words", ["a\x00b", "a\u0007", "\u200b", "\ud800"])
def test_letters_that_can_not_be_kept_or_seen_are_refused(words: str) -> None:
    with pytest.raises(profile.DeskError):
        profile._written(words)


def test_words_of_any_language_are_kept() -> None:
    for words in ("", "क्\u200dष", "شمع", "🕯️ candles"):
        assert profile._written(words) == words
