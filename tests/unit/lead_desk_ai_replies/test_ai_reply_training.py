"""Teaching the AI (``ai_replies/training.py``): what an older company keeps, what a taught one
tells its customers, and the step to Auto. Every name and number is made up."""

from __future__ import annotations

from dataclasses import replace
from datetime import date
from typing import Any

import pytest

from ac_platform.lead_desk.ai_replies import closing, rules, training
from ac_platform.lead_desk.ai_replies.booking import company
from ac_platform.lead_desk.company_profile.trades import trades
from ac_platform.lead_desk.store import DeskError
from ac_platform.lead_desk.whatsapp import thing_starters, things
from tests.unit.lead_desk_ai_replies.businesses import COACHING, HOMES

HOURS = {"days": [0, 1, 2, 3, 4, 5], "start": "10:00", "end": "19:00", "pause_leads": False}
TODAY = date(2026, 12, 26)


def config(value: rules.Settings, **more: Any) -> dict[str, Any]:
    return {rules.KEY: rules.as_config(value), **more}


TAUGHT: dict[str, Any] = {
    "about": "",
    "offerings": "We sell: 2 BHK, 3 BHK.",
    "quote_prices": True,
    "faqs": [
        {
            "question": "What is the price?",
            "answer": "2 BHK: ₹65 lakh to ₹85 lakh; 3 BHK: from ₹95 lakh",
        },
        {"question": "Is parking included?", "answer": "Yes, included"},
        {"question": "Is it ready to move in?", "answer": "Yes"},
    ],
    "reach": "leads",
    "next_step": "visit",
    "tells": ["hours", "place"],
    "place_kind": "here",
    "asks_person": ["Which banks give a loan for it?"],
}
SHELF = [{"id": "place", "place": {"address": "12 Fictional Road, Pune"}}]


def taught(**more: Any) -> dict[str, Any]:
    return {rules.KEY: {**TAUGHT, **more}, "work_hours": HOURS, "things": SHELF}


@pytest.mark.parametrize("value", [HOMES, COACHING])
def test_a_company_from_before_reads_and_says_the_same(value: rules.Settings) -> None:
    kept = rules.as_config(value)
    assert set(kept) == {
        "mode", "channels", "quote_prices", "business_name", "about", "offerings", "faqs",
        "notes", "back_in", "back_out", "reach",
    }  # fmt: skip
    # Its hours and its place are known elsewhere, but nobody said the AI may tell them.
    here = rules.read({**config(value), "work_hours": HOURS, "things": SHELF})
    assert here == value and here.knowledge() == value.knowledge()
    assert "Open:" not in here.knowledge() and "Place:" not in here.knowledge()


def test_what_was_taught_stands_in_the_facts_and_is_read_fresh() -> None:
    known = rules.read(taught(), TODAY).knowledge()
    assert "Open: Monday to Saturday, 10:00 am to 7:00 pm" in known
    assert "Place: 12 Fictional Road, Pune" in known
    later = {**taught(), "work_hours": {**HOURS, "end": "20:00", "days_off": ["2027-01-01"]}}
    assert "10:00 am to 8:00 pm. Closed on 1 January" in rules.read(later, TODAY).knowledge()
    # A question kept for a person is no fact, and neither text is ever saved.
    assert "banks" not in known
    kept = rules.as_config(rules.read(taught(), TODAY))
    assert "open_words" not in kept and "place_words" not in kept
    assert rules.read({**taught(), rules.KEY: kept}, TODAY) == rules.read(taught(), TODAY)


def test_a_place_that_was_put_away_is_not_told() -> None:
    off = {**taught(), "things": [{**SHELF[0], "off": True}, {"id": "hours", "off": True}]}
    here = rules.read(off, TODAY)
    assert (here.open_words, here.place_words) == ("", "")
    come = rules.read(taught(place_kind="we_come", areas="Pune <b>and</b> Nashik"), TODAY)
    assert come.place_words == "We come to the customer. Areas: Pune b and /b Nashik"


@pytest.mark.parametrize(
    "text",
    [
        "Which banks give a loan for it?",
        "Hi. Which banks give a loan for it?",
        "Is parking included? Which banks give a loan for it?",
    ],
)
def test_a_question_kept_for_a_person_goes_to_one(text: str) -> None:
    here = rules.read(taught(), TODAY)
    assert rules.before(text, here, window_open=True) == rules.Before(False, "unsure")
    assert rules.before("Is parking included?", here, window_open=True).go


def test_the_chosen_next_step_wins_over_the_trades_own() -> None:
    from datetime import UTC, datetime

    now = datetime(2026, 12, 26, tzinfo=UTC)
    answers = {"answers": {"sells": {"state": "typed", "value": {"trade": "property"}}}}
    assert company({"company_profile": answers}, now).what == "visit"
    chosen = {**taught(next_step="demo"), "company_profile": answers}
    assert company(chosen, now).what == "demo"


def test_a_saved_price_goes_to_the_product_they_ask_for() -> None:
    value = training._parsed(
        training.PriceValue,
        {
            "tell": True,
            "lines": [
                {"name": "2 BHK", "low": 6_500_000, "high": 8_500_000},
                {"name": "Shops, offices and plots", "low": 9_500_000},
            ],
        },
    )
    assert value is not None
    text = training.price_text(value)
    assert text == "2 BHK: ₹65 lakh to ₹85 lakh; Shops offices / plots: ₹95 lakh"
    pieces = rules.read(taught(faqs=[{"question": "What is the price?", "answer": text}])).priced()
    assert len(pieces) == 2
    said = "A 2 BHK is ₹65 lakh to ₹85 lakh."
    assert closing.price_as_written(said, pieces, ["What is the price of a 2 BHK?"])
    assert not closing.price_as_written(said, pieces, ["What is the price of a shop?"])
    low = training._parsed(
        training.PriceValue, {"tell": True, "from": True, "lines": [{"low": 45_000, "high": 9}]}
    )
    assert low is not None and training.price_text(low) == "from ₹45,000"


def test_six_places_open_the_gate() -> None:
    assert training.missing({}) == ["sells", "price", "hours", "place", "facts", "next"]
    assert training.missing(taught()) == []
    assert training.missing(taught(quote_prices=False)) == ["price"]
    person = {**taught(quote_prices=False), training.KEY: {"done": {"price": {"by": "x"}}}}
    assert training.missing(person) == []
    # The price is no answer to one of the three questions; one kept for a person is handled.
    assert training.missing(taught(asks_person=[])) == ["facts"]
    assert training.missing(taught(tells=["place"])) == ["hours"]
    assert training.missing(taught(reach="answers", next_step="")) == ["next"]


def _mode(value: dict[str, Any], mode: str) -> dict[str, Any]:
    return {**value, rules.KEY: {**value[rules.KEY], "mode": mode}}


def test_only_the_step_to_auto_is_checked() -> None:
    new = config(replace(HOMES, mode="suggest"))
    with pytest.raises(DeskError) as refused:
        training.moved(new, _mode(new, "auto"))
    assert refused.value.status == 409
    assert str(refused.value) == (
        "Teach the AI first: price, hours, place and the next step are missing."
    )
    with pytest.raises(DeskError, match="hours are missing"):
        value = taught(tells=["place"], mode="suggest")
        training.moved(value, _mode(value, "auto"))
    ready = taught(mode="suggest")
    assert rules.read(training.moved(ready, _mode(ready, "auto"))).mode == "auto"
    # One that runs on Auto stays on it, and may come back after a pause.
    old = config(HOMES)
    assert training.moved(old, old) == old
    paused = training.moved(old, _mode(old, "off"))
    assert paused[training.KEY]["ran_auto"] is True
    assert rules.read(training.moved(paused, _mode(paused, "auto"))).mode == "auto"


def test_every_trade_has_its_answers_to_tap() -> None:
    known = training.lessons()
    assert set(known) == {one.id for one in trades().every} == set(thing_starters._QUESTIONS)
    for trade, lesson in known.items():
        assert len(lesson.taps) == 5 == len(thing_starters.questions(trade)), trade
        assert len(lesson.trial) == 3 and (lesson.offers or trade == "other"), trade
        assert 2 <= len(lesson.steps) <= 4 and lesson.steps[-1][0] == "answers", trade
        assert all(len(one) <= 60 for one in lesson.offers), trade
        value = training._parsed(training.HoursValue, lesson.hours)
        assert value is not None and training._hours_text(value).startswith("We are open:")


def test_what_stays_small_stays_small() -> None:
    data = {
        "closed": [f"ask_{n:012x}" for n in range(900)],
        "no": [f"Question {n} {'x' * 140}?" for n in range(80)],
        "website": {"host": "fictionalhomes.example", "found": {"description": "d" * 3000}},
    }
    kept = training._kept(data)
    import json

    assert len(json.dumps(kept, ensure_ascii=False).encode()) <= training.MOST_BYTES
    assert kept["website"] == data["website"] and kept["closed"][-1] == data["closed"][-1]


@pytest.mark.parametrize(
    ("shape", "raw", "words"),
    [
        (training.SellsValue, {}, training.NOTHING),
        (training.SellsValue, {"offers": ["x"] * 13}, "12 fit here. Take one out."),
        (
            training.PlaceValue,
            {"kind": "we_come", "areas": "x" * 201},
            "Keep it under 200 letters.",
        ),
        (training.PriceValue, {"tell": True, "lines": [{"low": 0}]}, training.NOTHING),
        (training.NextValue, {"step": "order"}, training.NOTHING),
        (training.NextValue, {"step": "visit", "more": 1}, training.NOTHING),
    ],
)
def test_a_value_that_is_none_is_refused_in_plain_words(shape: Any, raw: Any, words: str) -> None:
    with pytest.raises(DeskError) as refused:
        training._parsed(shape, raw)
    assert (refused.value.status, str(refused.value)) == (422, words)


@pytest.mark.parametrize(
    "raw",
    [
        {"days": [], "start": "10:00", "end": "19:00"},
        {"days": [7], "start": "10:00", "end": "19:00"},
        {"days": [1], "start": "10:00", "end": "10:15"},
        {"days": [1], "start": "19:00", "end": "10:00"},
        {"days": [1], "start": "25:00", "end": "26:00"},
    ],
)
def test_hours_that_are_none(raw: Any) -> None:
    value = training._parsed(training.HoursValue, raw)
    assert value is not None
    with pytest.raises(DeskError):
        training._hours_text(value)


def test_the_shelf_says_the_hours_as_before() -> None:
    assert things.hours_words({"work_hours": HOURS}, TODAY) == (
        "We are open:\nMonday to Saturday, 10:00 am to 7:00 pm"
    )
