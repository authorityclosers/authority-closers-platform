"""What is grouped, and what is better answered to one person. Made-up questions only."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import pytest

from ac_platform.ask_dipak import founders_brain_asks as asks
from ac_platform.ask_dipak.founders_brain_talk import Piece, _joined, holds


@pytest.mark.parametrize(
    ("text", "about"),
    [
        ("Can I give EMI on ten chairs?", ""),
        ("Is the fabric washable?", ""),
        ("Who fits the chairs?", ""),
        ("Where do I leave the sample?", ""),
        ("How much discount can I give?", "discount"),
        ("Kitna discount de sakta hoon?", "discount"),
        ("किती सवलत देऊ शकतो?", "discount"),
        ("Can I reduce the price for a school?", "discount"),
        ("When is my incentive paid?", "people"),
        ("Can I take leave on Friday?", "people"),
        ("मुझे शुक्रवार को छुट्टी मिलेगी?", "people"),
        ("Why does my manager take my leads?", "people"),
        ("Isha ko demo dena hai kya?", "people"),
    ],
)
def test_what_a_question_touches(text: str, about: str) -> None:
    assert asks.about(text, ["Isha", "Dev", "Al"]) == about


@pytest.mark.parametrize(
    ("one", "other", "same"),
    [
        ("Can I give EMI on ten chairs?", "EMI on ten chairs?", True),
        ("Is the fabric washable?", "fabric washable hai kya?", True),
        ("Is the fabric washable?", "Who fits the chairs?", False),
        ("Can I give 10% discount?", "Can I give 20% discount?", False),
        ("Refund milega kya?", "रिफंड मिलेगा क्या?", True),
    ],
)
def test_the_same_question_in_other_words(one: str, other: str, same: bool) -> None:
    assert asks.same(one, other) is same


def test_an_ask_comes_back_as_it_was_kept_with_many_askers() -> None:
    now = datetime.now(UTC)
    ask = asks.Ask(
        id=uuid4().hex,
        said=("Is the fabric washable?", "धुता येईल का?"),
        askers=tuple(asks.Asker(uuid4(), at % 3 + 1, now, now, at % 2) for at in range(120)),
        about="discount",
        to="askers",
        answer="Yes. " * 700,
        by=uuid4(),
        at=now,
    )
    kept = asks._passages(ask)
    assert all(0 < len(passage) <= 8000 for passage in kept.values())
    # Never at the open place: no reader of the brain's answers meets it.
    assert 0 not in kept and 1 not in kept
    assert asks._read(ask.id, kept) == ask


def test_worth_asking() -> None:
    assert asks.worth_asking("Is the fabric washable?")
    assert not asks.worth_asking("yes") and not asks.worth_asking("hi there")
    assert not asks.worth_asking("why " * 100)


def test_pieces_about_one_question_are_one_answer() -> None:
    one, two = Piece("In 2019.", "q002"), Piece("With two chairs.", "q002")
    other = Piece("Only for me.", "q002", owner_only=True)
    own = Piece("We take old chairs back.", question="Do we take old chairs back?")
    assert [piece.text for piece in _joined([one, own, other, two, own])] == [
        "In 2019.\n\nWith two chairs.",
        own.text,
        other.text,
        own.text,
    ]
    long = Piece("x" * 3000, "q002")
    assert len(_joined([long, long])) == 2
    assert holds("A\n\nB\n\nC", "B") and not holds("A\n\nBC", "B")
