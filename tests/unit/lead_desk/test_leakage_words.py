"""What buyers say, in the three ways it is written down, and the concern it is.
Every sentence is made up."""

from __future__ import annotations

import pytest

from ac_platform.lead_desk.leakage.judge import CONCERNS
from ac_platform.lead_desk.leakage.words import concern_key


@pytest.mark.parametrize(
    ("said", "concern"),
    (
        ("The fees are too high for me", "price"),
        ("It is quite expensive", "price"),
        ("Can you give some discount?", "price"),
        ("Bahut mehenga hai", "price"),
        ("Yeh toh mahanga hai yaar", "price"),
        ("Fees thodi zyada hai", "price"),
        ("फीस बहुत ज़्यादा है", "price"),
        ("यह कोर्स महंगा है", "price"),
        ("Is it fine if I pay by parts, monthly?", "budget"),
        ("EMI ka option hai kya", "budget"),
        ("Kisht mein de sakte hain kya", "budget"),
        ("My budget is tight this month", "budget"),
        ("Abhi paise nahi hai", "budget"),
        ("I can't afford it this year", "budget"),
        ("किस्त में हो सकता है क्या", "budget"),
        ("अभी इतने पैसे नहीं हैं", "budget"),
        ("I'll think about it", "think"),
        ("Give me two days, I will decide then", "think"),
        ("Soch ke batata hoon", "think"),
        ("Main dekhta hoon phir bataunga", "think"),
        ("सोच के बताता हूँ", "think"),
        ("Vichar karun sangto", "think"),
        ("Can you mail me the syllabus first", "details"),
        ("Please share the brochure", "details"),
        ("Details bhej do", "details"),
        ("WhatsApp kar do, dekh lunga", "details"),
        ("डिटेल भेज दो", "details"),
        ("माहिती पाठवा", "details"),
        ("My father has to agree first", "family"),
        ("I will discuss with my husband", "family"),
        ("Ghar pe pooch ke batata hoon", "family"),
        ("Papa se baat karke bolunga", "family"),
        ("घर पर पूछना पड़ेगा", "family"),
        ("पत्नी से बात करूँगा", "family"),
        ("I have seen two other institutes this week", "compare"),
        ("Dusri company se bhi quote liya hai", "compare"),
        ("दूसरी कंपनी से भी बात चल रही है", "compare"),
        ("Are these reviews real?", "trust"),
        ("Placement ki guarantee hai kya", "trust"),
        ("Bharosa kaise karun", "trust"),
        ("मुझे भरोसा नहीं है", "trust"),
        ("I am too busy till March", "time"),
        ("I'll join next month", "time"),
        ("Abhi time nahi hai", "time"),
        ("Exam ke baad mein karunga", "time"),
        ("अभी समय नहीं है", "time"),
        ("This is not relevant for my field", "fit"),
        ("Iski zarurat nahi hai", "fit"),
        ("मुझे इसकी ज़रूरत नहीं है", "fit"),
    ),
)
def test_the_buyers_own_words_name_the_concern(said: str, concern: str) -> None:
    assert concern_key(said, "other") == concern
    assert concern in CONCERNS


@pytest.mark.parametrize(
    ("kind", "concern"),
    (
        ("price", "price"),
        ("timing", "time"),
        ("authority", "family"),
        ("need", "fit"),
        ("trust", "trust"),
        ("competition", "compare"),
        ("other", None),
        (None, None),
    ),
)
def test_the_saved_kind_decides_where_the_words_do_not(
    kind: str | None, concern: str | None
) -> None:
    assert concern_key("Hmm, haan, theek hai", kind) == concern


def test_money_stays_money_and_paying_in_parts_is_its_own_concern() -> None:
    assert concern_key("Too expensive, I'll think about it", "price") == "price"
    assert concern_key("Too expensive, can I pay by EMI?", "price") == "budget"
    assert concern_key("I'll think about it", "price") == "price"


def test_what_the_buyer_said_counts_with_the_readers_line() -> None:
    assert concern_key("Wants more time to decide", "timing", "ghar pe pooch ke batata hoon") == (
        "family"
    )
    assert concern_key(None, None, None) is None


def test_curly_quotes_and_a_dot_below_a_letter_change_nothing() -> None:
    assert concern_key("I\u2019ll think about it", None) == "think"
    assert concern_key("ज़रूरत नहीं", None) == concern_key("जरूरत नहीं", None) == "fit"


@pytest.mark.parametrize(
    "said",
    (
        "Yes, please go on",
        "Haan bilkul, boliye",
        "The class was nice",
        "जी हाँ, ठीक है",
    ),
)
def test_plain_talk_is_no_concern(said: str) -> None:
    assert concern_key(said, "other") is None
