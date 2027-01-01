"""What a found fact must pass before anybody sees it. All companies here are made up."""

from __future__ import annotations

from datetime import date

import pytest

from ac_platform.market_watch import rules
from ac_platform.market_watch.rules import Piece

TODAY = date(2026, 12, 26)


def piece(quote: str, *, url: str = "https://gokul.example/rates", aged: str = "", title: str = ""):
    return Piece(said=quote, url=url, title=title or "Gokul Interiors", quote=quote, aged=aged)


def company(**more):
    base = {
        "name": "Gokul Interiors",
        "area": "Baner",
        "piece": 1,
        "price_piece": 1,
        "price_low": 1450,
        "price_high": 1450,
        "price_unit": "sq_ft",
        "price_for": "a full home",
    }
    return {"companies": [{**base, **more}]}


@pytest.mark.parametrize(
    ("words", "found"),
    [
        ("Full home from ₹1,450 per sq ft", {1450}),
        ("Rs. 4,50,000 onwards", {450_000}),
        ("Rs.45,000/- only", {45_000}),
        ("INR45000", {45_000}),
        ("2BHK at 4.5 lakh", {450_000}),
        ("1.5 to 2 lakh", {150_000, 200_000}),
        ("₹3-5 lakhs", {300_000, 500_000}),
        ("₹1.2 Cr", {12_000_000}),
        ("45k a month", {45_000}),
        ("no number", set()),
    ],
)
def test_amounts_as_indian_pages_write_them(words, found) -> None:
    assert rules.amounts(words) == found


def test_a_price_stands_only_when_the_page_says_it() -> None:
    found = [
        piece("Gokul Interiors, Baner: full home from ₹1,450 per sq ft", aged="December 20, 2026")
    ]
    (one,) = rules.rivals(company(), found, own="Sharma Interiors", looked=TODAY)
    assert one["name"] == "Gokul Interiors" and one["area"] == "Baner"
    assert (one["price"]["low"], one["price"]["unit"]) == (1450, "sq_ft")
    source = one["price"]["source"]
    assert source["url"] == "https://gokul.example/rates" and source["site"] == "gokul.example"
    assert source["on"] == "2026-12-20" and source["seen"] == "2026-12-26"
    # Any other number: the company stays, without a price.
    for wrong in (
        {"price_low": 1400},
        {"price_high": 1900},
        {"price_piece": 0},
        {"price_unit": "x"},
    ):
        (one,) = rules.rivals(company(**wrong), found, own="", looked=TODAY)
        assert one["price"] is None


@pytest.mark.parametrize(
    ("words", "found"),
    [
        ("Full home from ₹1,450 per sq ft", {1450}),
        ("₹1,450 - 1,900 per sq ft", {1450, 1900}),
        ("₹1,450 to ₹1,900 per sq ft", {1450, 1900}),
        ("₹3-5 lakhs", {300_000, 500_000}),
        ("1.5 to 2 lakh", {150_000, 200_000}),
        ("Rs.45,000/- only", {45_000}),
        ("45,000/- only", {45_000}),
        ("₹4.5 lakh for 1,450 sq ft", {450_000}),
        ("Rs 45k a month", {45_000}),
        ("$1,450 per room", set()),
        ("AED 1,450, about ₹33,000", set()),
        ("1,450 homes done since 2015", set()),
        ("Call 98765 01234", set()),
    ],
)
def test_only_rupees_are_a_price(words, found) -> None:
    assert rules.in_rupees(words) == found


def test_a_price_is_never_another_companys() -> None:
    where = piece("Gokul Interiors, Baner")
    price = "Full home from ₹1,450 per sq ft"

    def asks(url, title="Rates"):
        found = [where, piece(price, url=url, title=title)]
        (one,) = rules.rivals(company(price_piece=2), found, own="", looked=TODAY)
        return one["price"]

    assert asks("https://tulsi.example/rates") is None
    assert asks("https://list.example/pune", "Interiors in Pune") is None
    where = piece("Gokul Interiors, Baner", url="https://list.example/pune", title="Pune")
    assert asks("https://list.example/pune", "Interiors in Pune") is None  # a neighbour's
    # A page that names it, and another page of its own named site.
    assert asks("https://list.example/pune", "Gokul Interiors, rates")["low"] == 1450
    where = piece("Gokul Interiors, Baner", url="https://www.gokul-interiors.example/")
    assert asks("https://gokul-interiors.example/price")["low"] == 1450


def test_no_page_no_company() -> None:
    found = [piece("Gokul Interiors, Baner")]
    for wrong in (
        {"piece": 0},
        {"piece": 2},
        {"piece": True},
        {"piece": "1"},
        {"name": "Mohini Decor"},
    ):
        assert rules.rivals(company(**wrong), found, own="", looked=TODAY) == []
    # The company itself is no competitor, and one company stands once.
    assert rules.rivals(company(), found, own="Gokul Interiors", looked=TODAY) == []
    twice = {"companies": [*company()["companies"], *company(name="gokul interiors")["companies"]]}
    assert len(rules.rivals(twice, found, own="", looked=TODAY)) == 1
    # An area the page does not name is not kept.
    (one,) = rules.rivals(company(area="Wakad"), found, own="", looked=TODAY)
    assert one["area"] == ""


@pytest.mark.parametrize(
    "url",
    [
        "http://gokul.example/",
        "https://user@gokul.example/",
        "https://192.168.0.1/x",
        "https://localhost/xxxx",
        "https://gokul.example:8443/",
        "javascript:alert(1)//",
        "https://gokul.example/<b>",
        "https://box.local/abc",
        None,
    ],
)
def test_only_a_plain_public_page_is_a_source(url) -> None:
    assert rules.clean([piece("Gokul Interiors", url=url)]) == []


def test_a_strangers_words_are_plain_data() -> None:
    assert rules.line("<b>Rates</b>\u202e up\n\n<script>x</script> now", 60) == "Rates up x now"
    assert rules.line("one two three", 9) == "one two"
    assert rules.line(None) == ""


def test_the_day_of_a_page() -> None:
    assert rules.day_of("December 20, 2026", TODAY) == date(2026, 12, 20)
    assert rules.day_of("2026-12-24", TODAY) == date(2026, 12, 24)
    assert rules.day_of("3 days ago", TODAY) == date(2026, 12, 23)
    assert rules.day_of("5 hours ago", TODAY) == TODAY
    assert rules.day_of("January 2, 2027", TODAY) is None  # not come yet
    assert rules.day_of("recently", TODAY) is None and rules.day_of("", TODAY) is None


def test_news_has_a_page_a_day_and_no_number_of_its_own() -> None:
    fresh = piece(
        "GST on ply cut to 12% from January", url="https://press.example/a", aged="2026-12-22"
    )
    old = piece("Ply rates up", url="https://press.example/b", aged="2026-11-01")
    undated = piece("Ply rates up 5%", url="https://press.example/c")
    found = [fresh, old, undated]
    good = {
        "piece": 1,
        "line": "GST on ply falls to 12%",
        "means": "Tell people who wait: ply gets cheaper.",
    }
    (one,) = rules.news({"news": [good]}, found, looked=TODAY)
    assert one["source"]["on"] == "2026-12-22"
    for wrong in (
        {**good, "piece": 2},
        {**good, "piece": 3},
        {**good, "line": "GST on ply falls to 5%"},
        {**good, "means": "Give 10% off now."},
        {**good, "means": ""},
    ):
        assert rules.news({"news": [wrong]}, found, looked=TODAY) == []
    # The same page once, and never more than three.
    assert len(rules.news({"news": [good, good]}, found, looked=TODAY)) == 1
    many = [
        piece(f"Thing {n}", url=f"https://press.example/{n}", aged="2026-12-25")
        for n in range(1, 6)
    ]
    said = [{"piece": n, "line": "A thing changed", "means": "Ask about it."} for n in range(1, 6)]
    assert len(rules.news({"news": said}, many, looked=TODAY)) == 3


def test_a_card_is_fair_and_says_only_what_is_known() -> None:
    rival = {
        "id": "g",
        "name": "Gokul Interiors",
        "price": {"low": 1450, "high": 1450, "unit": "sq_ft"},
    }
    known = {"g": rival}

    def cards(say, founder="We give 10 years warranty in writing."):
        value = {"cards": [{"company": "g", "say": say}]}
        return rules.says(value, known, founder_said=founder, own_price=[1600])

    fair = "Gokul does good work. We give 10 years warranty in writing. Shall I show you one home?"
    assert cards(fair)[0]["who"] == "Gokul Interiors"
    assert cards("They charge ₹1,450 and we charge ₹1,600. Shall I show you what is in it?")
    for wrong in (
        "Gokul is a fraud company. We are here for you. Shall we meet?",
        "Their quality is bad, sir. We are here for you. Shall we meet?",
        "We are the cheapest in Pune. Shall I send you the price?",
        "We give 15 years warranty in writing. Shall I show you one home?",
        "Too short.",
    ):
        assert cards(wrong) == [], wrong
    assert (
        rules.says({"cards": [{"company": "x", "say": fair}]}, known, founder_said="", own_price=[])
        == []
    )


def test_a_new_look_keeps_what_the_founder_did() -> None:
    def one(name, by="web", **more):
        return {"id": rules.key_of("rival", name), "name": name, "area": "", "by": by, **more}

    old = [
        one("Mine", by="you"),
        one("Gone"),
        one("Not this", away=True),
        one("Known", told={"low": 5}),
    ]
    stand = rules.merged(old, [one("Known"), one("New"), one("Mine")])
    assert [x["name"] for x in stand] == ["Mine", "Known", "New", "Not this"]
    assert stand[0]["by"] == "you" and stand[1]["told"] == {"low": 5} and stand[3]["away"] is True


def test_two_ways_to_write_one_company() -> None:
    assert rules.same_name("Gokul Interiors", "gokul interiors, pune")
    assert not rules.same_name("Gokul", "Gokuldham Interiors")
    assert not rules.same_name("Om", "Om Decor")
    assert not rules.same_name("", "Om Decor")


@pytest.mark.parametrize("value", [None, [], "x", {"companies": "x"}, {"companies": [1, None]}])
def test_a_broken_answer_is_nothing(value) -> None:
    assert rules.rivals(value, [], own="", looked=TODAY) == []
    assert rules.news(value, [], looked=TODAY) == []
    assert rules.says(value, {}, founder_said="", own_price=[]) == []
