"""The founder's own answers in a customer's chat: only open ones, only fitting ones, no prices."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.ask_dipak import founders_brain
from ac_platform.lead_desk.ai_replies import closing, founder_says, prompt, rules
from ac_platform.lead_desk.ai_replies.founder_says import Answer, Said
from ac_platform.lead_desk.store import DeskError
from tests.unit.lead_desk_ai_replies.businesses import HOMES

AT = datetime(2026, 12, 20, tzinfo=UTC)
ON = {"founders_brain": True, "ai_memory": {"brain": True}}


def own(question: str, answer: str, *, at: datetime = AT, owner_only: bool = False) -> Any:
    return founders_brain.Own(
        "x" + question[:8].replace(" ", ""), "", question, answer, owner_only, at
    )


@pytest.fixture
def brain(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """The brain's two readers. Asking either for owner-only answers fails the test."""
    has: dict[str, Any] = {"kept": {}, "own": []}

    async def kept(db: Any, tenant: Any, *, private: bool = False) -> Any:
        assert private is False
        return has["kept"]

    async def mine(db: Any, tenant: Any, *, private: bool = False) -> Any:
        assert private is False
        return has["own"]

    monkeypatch.setattr(founders_brain, "kept", kept)
    monkeypatch.setattr(founders_brain, "own", mine)
    return has


def answers(config: Mapping[str, Any] = ON) -> list[Answer]:
    return asyncio.run(founder_says.answers(None, uuid4(), config))  # type: ignore[arg-type]


def test_it_needs_both_the_brain_and_the_owners_switch() -> None:
    assert founder_says.on(ON)
    assert not founder_says.on({"ai_memory": {"brain": True}})
    assert not founder_says.on({"founders_brain": True})
    assert not founder_says.on({"founders_brain": True, "ai_memory": {"brain": "yes"}})


def test_every_question_named_here_is_one_of_the_interview() -> None:
    assert set(founder_says.CUSTOMERS_ASK) <= set(founders_brain.BY_ID)


class Desk:
    """What ``tell`` reads of a desk."""

    def __init__(self) -> None:
        self.db, self.tenant_id = self, uuid4()

    async def flush(self) -> None:
        return None


def tell(row: Any, answer_id: str, told: bool, seen: str | None = None) -> None:
    asyncio.run(founder_says.tell(Desk(), row, answer_id, told, seen))  # type: ignore[arg-type]


def test_nothing_is_told_before_somebody_says_yes_to_it(brain: dict[str, Any]) -> None:
    team = next(q for q in founders_brain.BY_ID if q not in founder_says.CUSTOMERS_ASK)
    brain["kept"] = {
        "q022": founders_brain.Kept("We design homes and finish them ourselves.", AT, False),
        team: founders_brain.Kept("Wait two days before you call again.", AT, False),
    }
    brain["own"] = [
        own("Do you use real teak?", "Yes, only seasoned teak from one mill."),
        own("When do we stop following up?", "After the third call, leave them alone."),
        own("What is our margin on kitchens?", "We keep a third."),
    ]
    assert not any(one.told for one in answers())
    assert founder_says.choose(["Do you use real teak?"], answers()) == ()
    fits = {one.question for one in answers() if one.fits}
    assert "Do you use real teak?" in fits and "What is our margin on kitchens?" not in fits

    row = SimpleNamespace(config=dict(ON))
    for one in answers():
        if one.words and one.id in {"q022", team}:
            tell(row, one.id, True, one.words)
    assert {one.id for one in answers(row.config) if one.told} == {"q022", team}
    tell(row, "q022", False)
    assert {one.id for one in answers(row.config) if one.told} == {team}


def test_a_yes_is_for_the_words_that_were_read(brain: dict[str, Any]) -> None:
    was = founders_brain.Kept("We finish every home in ninety days.", AT, False)
    now = founders_brain.Kept("We finish every home in thirty days.", AT, False)
    row = SimpleNamespace(config=dict(ON))
    brain["kept"] = {"q142": was}
    tell(row, "q142", True, was.text)
    assert [one.told for one in answers(row.config)] == [True]
    brain["kept"] = {"q142": now}
    assert [one.told for one in answers(row.config)] == [False]
    for seen in (was.text, None):
        with pytest.raises(DeskError) as refused:
            tell(row, "q142", True, seen)
        assert refused.value.status == 409
    tell(row, "q142", True, now.text)
    assert [one.told for one in answers(row.config)] == [True]
    # The old yes is gone: the old words coming back are not told by it.
    brain["kept"] = {"q142": was}
    assert [one.told for one in answers(row.config)] == [False]


@pytest.mark.parametrize(
    ("words", "left"),
    [
        ("We finish in 45 days. It costs Rs 4 lakh.", "We finish in 45 days."),
        ("Our price is 1,20,000. We never cut corners.", "We never cut corners."),
        ("You can go down 10% if they push. We use teak only.", "We use teak only."),
        ("Give a discount at month end.", ""),
        ("Rs 500 per square foot.", ""),
    ],
)
def test_amounts_and_discounts_never_go(words: str, left: str) -> None:
    assert founder_says.tellable(words) == left


@pytest.mark.parametrize(
    "words",
    [
        "It is half price for old customers.",
        "Buy one get one free.",
        "The first month free, always.",
        "We match any price.",
        "It starts 499 onwards.",
        "The package is 12999 for all.",
        "Bas 1500 lagta hai.",
        "Take the plan for 2,499.",
        "Ask for a coupon.",
        "Call my own phone, 98765 43210.",
        "The price is nine hundred only.",
    ],
)
def test_a_price_without_a_word_for_it_never_goes(words: str) -> None:
    assert founder_says.tellable(f"We build with care. {words}") == "We build with care."


@pytest.mark.parametrize(
    "words",
    [
        "We have built homes for 300 families.",
        "We began in 2014.",
        "Refund in 7 days.",
        "Each batch has 120 students and 4 teachers.",
        "Parking is free for guests.",
    ],
)
def test_a_number_that_is_no_price_stays(words: str) -> None:
    assert founder_says.tellable(words) == words


def test_a_long_answer_is_cut_at_a_sentence() -> None:
    said = founder_says.tellable("We finish every room before we start the next one. " * 30)
    assert 0 < len(said) <= founder_says.LONG and said.endswith("next one.")


KNOWN = [
    Answer(
        "own:1", "Do you use real teak?", ("Do you use real teak?",), "Only seasoned teak.", True
    ),
    Answer("q142", "When do they get it?", founder_says.CUSTOMERS_ASK["q142"], "In 45 days.", True),
    Answer("q141", "Warranty?", founder_says.CUSTOMERS_ASK["q141"], "Ten years on wood.", False),
    Answer("own:2", "Do you work on Sundays?", ("Do you work on Sundays?",), "", True),
]


@pytest.mark.parametrize(
    ("asked", "found"),
    [
        ("Do you use real teak?", ["own:1"]),
        ("Hi. Is it real teak you use?", ["own:1"]),
        ("How long does delivery take?", ["q142"]),
        ("Is there a warranty?", []),
        ("Do you work on Sundays?", []),
        ("What is the weather today?", []),
        ("ok", []),
        ("", []),
    ],
)
def test_the_question_chooses_the_answer(asked: str, found: list[str]) -> None:
    assert [one.id for one in founder_says.choose([asked], KNOWN)] == found


@pytest.mark.parametrize(
    ("asked", "found"),
    [
        ("delivery kitne din me milegi?", "q142"),
        ("kitne din lagenge delivery ko", "q142"),
        ("डिलिव्हरी किती दिवसात मिळेल?", "q142"),
        ("warranty hai kya?", "q141"),
        ("वारंटी मिलेगी क्या?", "q141"),
        ("EMI option hai kya?", "q136"),
        ("refund milega kya?", "q139"),
        ("GST included hai kya?", "q101"),
        ("payment kaise karna hai?", "q146"),
        ("company kab shuru hui?", "q002"),
    ],
)
def test_they_ask_as_people_write_here(asked: str, found: str) -> None:
    all_told = [
        Answer(qid, founders_brain.BY_ID[qid].text, ways, f"Words of {qid}.", True)
        for qid, ways in founder_says.CUSTOMERS_ASK.items()
    ]
    chosen = founder_says.choose([asked], all_told)
    assert chosen and chosen[0].id == found


def test_three_at_most() -> None:
    many = [
        Answer(f"own:{n}", "Do you use teak wood?", ("Do you use teak wood?",), f"Yes {n}.", True)
        for n in range(9)
    ]
    chosen = founder_says.choose(["Do you use teak wood?"], many)
    assert [one.id for one in chosen] == ["own:0", "own:1", "own:2"]


def test_the_prompt_holds_the_fitting_answer_and_not_the_others() -> None:
    chosen = founder_says.choose(["Do you use real teak?"], KNOWN)
    _, user = prompt.build(
        HOMES,
        channel="whatsapp",
        lead_name="",
        turns=[prompt.Turn("in", "Do you use real teak?")],
        known=founder_says.lines(chosen),
    )
    assert "Only seasoned teak." in user and "Ten years" not in user and "45 days" not in user


def test_what_he_says_counts_as_known_and_his_prices_do_not() -> None:
    settings = replace(HOMES, says="We finish in 45 days.")
    assert "45 days" in settings.known() and "45 days" not in settings.knowledge()
    assert closing.overstates("We finish in 45 days.", settings.known()) is None
    assert settings.priced() == HOMES.priced()
    assert "says" not in rules.as_config(settings)


def test_no_number_or_address_goes_along() -> None:
    said = founder_says.lines([Said("q022", "Who?", "Ask Ravi on 98765 43210 or a@b.example.")])
    assert "98765" not in "\n".join(said) and "a@b" not in "\n".join(said)


def test_the_newest_answer_comes_first(brain: dict[str, Any]) -> None:
    brain["own"] = [
        own("Old one here?", "Old."),
        own("New one here?", "New.", at=AT + timedelta(days=1)),
    ]
    assert [one.words for one in answers()] == ["New.", "Old."]
