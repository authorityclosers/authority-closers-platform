"""The fact check: what is held, and above all what is not."""

from time import perf_counter

import pytest

from ac_platform.lead_desk.say.check import (
    MOST_AMOUNTS,
    Known,
    Source,
    Special,
    check,
    disagree,
    learn,
    wrong,
)

from .messages import (
    ANSWERS,
    BOOKS,
    LAMPS,
    LAMPS_ORDINARY,
    LAMPS_WRONG,
    ORDINARY,
    SHOP,
    UNREAD,
    WRONG,
)


def held(text: str, known: Known = SHOP, **more: object) -> list[tuple[str, str]]:
    return [(mark.kind, mark.should) for mark in wrong(check(text, known, **more))]  # type: ignore[arg-type]


def test_ordinary_messages_are_not_held() -> None:
    """At least sixty of them, and the number held is written down here: none."""
    assert len(ORDINARY) >= 60
    false = [text for text in ORDINARY if held(text)]
    assert false == []


@pytest.mark.parametrize(("text", "kind"), WRONG)
def test_a_wrong_price_day_or_promise_is_held(text: str, kind: str) -> None:
    marks = wrong(check(text, SHOP))
    assert [mark.kind for mark in marks][:1] == [kind], check(text, SHOP)
    for mark in marks:
        assert mark.said in text
        assert mark.sources


def test_what_it_cannot_read_is_never_called_wrong() -> None:
    assert [text for text in UNREAD if held(text)] == []
    for text in (
        "₹150 to ₹200 per copy, depends.",
        "Something like 180-200 per copy.",
    ):
        marks = check(text, BOOKS)
        assert marks and {mark.state for mark in marks} == {"unsure"}, text


def test_amounts_in_words_are_read() -> None:
    for text in (
        "One copy is one hundred eighty rupees.",
        "Ek copy dedh sau rupaye.",
        "एक प्रत दीडशे रुपयांना आहे.",
    ):
        assert {mark.state for mark in check(text, BOOKS)} == {"wrong"}, text
    # Where the number goes on in words that aren't known, nothing is made of it.
    assert not held("One copy is one hundred ninety nine rupees.")
    assert not held("Ek copy ek sau ninyanve rupaye.")


def test_the_ordinary_messages_are_as_quiet_without_products() -> None:
    assert [text for text in ORDINARY if held(text, BOOKS)] == []


def test_a_right_price_and_total_are_marked_right_with_the_answer() -> None:
    price = check("The book is ₹199 each.", BOOKS)
    assert [(mark.kind, mark.state, mark.should) for mark in price] == [
        ("price", "right", "₹199 each")
    ]
    assert price[0].sources[0].key == "a-price"
    total = check("50 x 199 = 9,950", BOOKS)
    assert [(mark.kind, mark.state) for mark in total] == [("price", "right"), ("total", "right")]


def test_a_wrong_sum_says_the_right_sum() -> None:
    assert held("50 copies for ₹9,000.", BOOKS) == [("total", "50 × ₹199 = ₹9,950")]
    assert held("50 × ₹199 = ₹9,500", BOOKS) == [("total", "50 × ₹199 = ₹9,950")]


def test_a_price_for_many_is_no_price_for_one() -> None:
    assert held("Blue Mug: 50 pieces at ₹220 each.") == []
    assert held("Blue Mug: 5 pieces at ₹220 each.") == [("price", "₹250 each")]
    assert held("Blue Mug ₹240 each.") == [("price", "₹220 or ₹250 each")]


def test_the_name_over_a_price_says_whose_price_it_is() -> None:
    assert held("Blue Mug\n5 × ₹250 = ₹1,250") == []
    assert held("Blue Mug\n5 × ₹199 = ₹995") == [("price", "₹250 each")]
    assert held("Red Kettle\n5 × ₹180 = ₹900") == []


def test_a_number_alone_answers_the_question_before_it() -> None:
    assert held("180", BOOKS, asked="What is the price of one copy?") == [("price", "₹199 each")]
    assert held("180", BOOKS, asked="How many pages has it?") == []
    assert held("15 January", BOOKS, asked="When will the books be delivered?") == [
        ("date", "30 January 2027")
    ]


def test_a_price_allowed_for_this_lead_passes_from_so_many_on() -> None:
    allowed = learn(ANSWERS, specials=(Special(18000, 100),))
    assert held("100 copies at ₹180 each.", allowed) == []
    assert held("100 copies are ₹18,000.", allowed) == []
    # For fewer than was agreed it stays the usual price, and nothing says why.
    assert held("50 copies at ₹180 each.", allowed) == [("price", "₹199 each")]
    assert held("100 copies at ₹170 each.", allowed) == [("price", "₹199 each")]


def test_whatever_wrong_price_is_written_the_words_beside_it_are_the_same() -> None:
    said = {tuple(held(f"I can give it for ₹{at} each.", BOOKS)) for at in range(61, 199, 3)}
    assert said == {(("price", "₹199 each"),)}


def test_a_company_that_approved_nothing_holds_nothing() -> None:
    assert check("The book is ₹180 each.", learn(())) == ()
    assert learn((Source("k", "Who are we?", "A small press in the hills."),)).empty


def test_two_answers_disagree_only_about_the_same_thing() -> None:
    old = Source("old", "What does the book cost?", "₹199 each.")
    assert disagree(old, Source("new", "Price of one book?", "₹249 per copy."))
    lamp = Source("lamp", "What does one lamp cost?", "A lamp is ₹199. One or many.")
    assert disagree(lamp, Source("new", "How much is a lamp?", "One lamp is ₹179."))
    assert disagree(lamp, Source("new", "Price of a lamp?", "1 piece is ₹179."))
    assert not disagree(lamp, Source("new", "How much is the courier?", "It is ₹60."))
    assert not disagree(old, Source("new", "Price of one book?", "It is ₹199 per copy."))
    assert not disagree(old, Source("new", "What does the Leather Diary cost?", "₹450 each."))
    assert not disagree(old, Source("new", "When will it come?", "By 30 January."))
    assert not disagree(
        old, Source("new", "How is it sent?", "By courier, ₹60 a parcel in the city.")
    )


@pytest.mark.parametrize(
    ("one", "other", "clash"),
    [
        (("Small lamp price?", "₹199 each."), ("Big lamp price?", "₹499 each."), False),
        (("Price of a lamp?", "₹199 each."), ("Repair of a lamp?", "It is ₹50 each."), False),
        (("Price of a lamp?", "₹199 each."), ("What is a lamp box?", "A lamp box is ₹20."), False),
        (("Price of an A4 diary?", "₹200 each."), ("Price of an A5 diary?", "₹150 each."), False),
        (("What is the price?", "₹299 a copy."), ("Course fee?", "The course is ₹900."), False),
        (("Course fee?", "₹9,000 each."), ("Price of the book?", "₹299 a copy."), False),
        (("Wall calendar price?", "₹180 each."), ("Table calendar price?", "₹120 each."), False),
        (("Wall calendar price?", "₹180 each."), ("Wall calendar rate?", "₹210 each."), True),
        (("Wall calendar price?", "₹180 each."), ("वॉल कॅलेंडरची किंमत?", "₹२१० एक."), True),
        (("Brass lamp price?", "₹199 each."), ("Price of a lamp?", "₹229 each."), True),
    ],
)
def test_only_prices_of_one_thing_stand_against_each_other(
    one: tuple[str, str], other: tuple[str, str], clash: bool
) -> None:
    first, second = Source("one", *one), Source("other", *other)
    assert disagree(first, second) is disagree(second, first) is clash


def test_no_more_than_so_many_amounts_are_read() -> None:
    assert not wrong(check("Order 4417. " * MOST_AMOUNTS + "One copy is ₹150.", SHOP))
    assert wrong(check("Order 4417. " * 20 + "One copy is ₹150.", SHOP))


def test_a_very_long_text_is_read_quickly() -> None:
    started = perf_counter()
    for piece in ("1 ", "9 hazaar ", "50 copies ", "₹199 each, ", "you will "):
        check(piece * 4_000, SHOP)
    assert perf_counter() - started < 20


LAMP = (
    Source("lamp", "What does one lamp cost?", "A lamp is ₹199. It is the same for one or many."),
)


def test_a_shop_that_names_its_things_is_as_quiet_and_as_strict() -> None:
    assert [text for text in LAMPS_ORDINARY if held(text, LAMPS)] == []
    assert [text for text in LAMPS_WRONG if not held(text, LAMPS)] == []


def test_so_many_of_a_thing_by_its_own_name_is_a_count() -> None:
    known = learn(LAMP, specials=(Special(18000, 100),))
    assert held("For 100 lamps it is ₹180 each.", known) == []
    assert held("For 10 lamps it is ₹180 each.", known) == [("price", "₹199 each")]
    assert held("For 100 lamps it is ₹170 each.", known) == [("price", "₹199 each")]


def test_one_of_a_thing_is_held_at_any_wrong_price_with_the_same_words() -> None:
    for each in (198, 150, 137, 136, 20, 5):
        for words in (f"One lamp is ₹{each}.", f"A lamp costs ₹{each}."):
            assert held(words, learn(LAMP)) == [("price", "₹199 each")], words


@pytest.mark.parametrize(
    "words",
    [
        "One lamp is ₹199.",
        "10 lamps are ₹1,990.",
        "10 lamps will be ₹1,990 in all, delivery ₹20 extra.",
        "Your 25 lamps are packed.",
        "One lamp was broken, I refunded ₹20.",
        "We packed 12 lamps today, order 4417.",
        "Please pay ₹995 as advance for the 10 lamps.",
        "Lamp number 20 is on the shelf.",
        "Packing for one lamp is ₹20.",
        "A lamp box is ₹20.",
        "Call me on 90000 00001 about the 40 lamps.",
        "Courier for a lamp is ₹60.",
    ],
)
def test_ordinary_words_about_a_thing_by_its_name_go(words: str) -> None:
    assert held(words, learn(LAMP)) == []
