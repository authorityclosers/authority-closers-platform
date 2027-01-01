"""Practice held against the approved answers: twenty talks, ten with one wrong thing each."""

import pytest

from ac_platform.lead_desk.say.check import Special, learn
from ac_platform.lead_desk.say.talk import again, facts_of, only_a_buyer

from .messages import ANSWERS, BOOKS, SHOP
from .talks import CLEAN, PLANTED, Turns


def said_by_seller(turns: Turns) -> str:
    return "\n".join(words for who, words in turns if who == "seller")


@pytest.mark.parametrize(("turns", "kind", "words", "key"), PLANTED)
def test_every_planted_error_is_caught_with_the_sellers_words_and_the_answer(
    turns: Turns, kind: str, words: str, key: str
) -> None:
    for known in (BOOKS, SHOP):
        wrong = [one for one in facts_of(turns, known) if one.state == "wrong"]
        assert [one.kind for one in wrong] == [kind], facts_of(turns, known)
        assert words in wrong[0].said and wrong[0].said in said_by_seller(turns)
        assert wrong[0].approved
    # A wrong must-know is practised again; the same talk without must-knows isn't.
    assert key in {one.key for one in ANSWERS}
    assert again(facts_of(turns, BOOKS, {one.key for one in ANSWERS}))
    assert not again(facts_of(turns, BOOKS))


def test_ten_planted_and_ten_clean() -> None:
    assert (len(PLANTED), len(CLEAN)) == (10, 10)


@pytest.mark.parametrize("turns", CLEAN)
def test_a_clean_talk_has_no_wrong_mark(turns: Turns) -> None:
    for known in (BOOKS, SHOP):
        found = facts_of(turns, known, {one.key for one in ANSWERS})
        assert [one for one in found if one.state == "wrong"] == []
        assert not again(found)
        # Every mark shows the seller's own words.
        assert all(one.said in said_by_seller(turns) for one in found)


def test_the_buyers_own_numbers_are_never_the_sellers() -> None:
    turns = (("buyer", "Make it ₹150 each."), ("seller", "Let me understand first, sir."))
    assert facts_of(turns, BOOKS) == ()


def test_a_price_allowed_for_one_lead_has_no_place_in_practice() -> None:
    turns = (("buyer", "Less?"), ("seller", "₹180 per copy for you."))
    assert [one.state for one in facts_of(turns, BOOKS)] == ["wrong"]
    # What such a price would do in a message to that lead.
    allowed = learn(ANSWERS, specials=(Special(18000, 1),))
    assert [one.state for one in facts_of(turns, allowed)] != ["wrong"]


def test_a_buyer_never_tells_a_company_fact_that_is_not_approved() -> None:
    for reply, left in (
        ("Your book is ₹250 per copy. Why should I buy it?", "Why should I buy it?"),
        ("The books come on 5 March 2027. Hmm.", "Hmm."),
        ("The book is approved by the government.", ""),
        # An approved fact may be said, and what the seller said may be said back.
        ("₹199 each. Hmm, that is a lot.", "₹199 each. Hmm, that is a lot."),
        # Bargaining, a budget and an own day are a buyer's.
        ("Give it for ₹150 each.", "Give it for ₹150 each."),
        ("Rate jast aahe, 150 madhe dya.", "Rate jast aahe, 150 madhe dya."),
        ("We need 100 by 10 January.", "We need 100 by 10 January."),
        ("I get it elsewhere for ₹120.", "I get it elsewhere for ₹120."),
    ):
        assert only_a_buyer(reply, BOOKS) == left, reply
    assert only_a_buyer("Hmm, ₹180 per copy.", BOOKS, ["It is ₹180 per copy"]) != ""
