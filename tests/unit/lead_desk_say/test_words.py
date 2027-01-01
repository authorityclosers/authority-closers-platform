"""The line to say, and a question that goes to the founder without the buyer in it."""

import pytest

from ac_platform.lead_desk.say.words import line_of, nameless


@pytest.mark.parametrize(
    ("answer", "line"),
    [
        ("It is ₹199 each. We print it once a year, so order early.", "It is ₹199 each."),
        ('Explain the paper first. "One rate for all, sir." Then stop.', "One rate for all, sir."),
        (
            "They will bargain.\nSay: The rate is the same for everyone.\nThen wait.",
            "The rate is the same for everyone.",
        ),
        # The whole answer already: nothing shorter to show.
        ("₹199 each.", None),
        ("One rate for all of them", None),
    ],
)
def test_the_line_is_a_piece_of_the_founders_own_words(answer: str, line: str | None) -> None:
    assert line_of(answer) == line
    assert line is None or line in " ".join(answer.split())


@pytest.mark.parametrize(
    ("asked", "goes"),
    [
        (
            "Ramesh Kale wants the cover in red, can we?",
            "The customer wants the cover in red, can we?",
        ),
        ("Can Ramesh ji pay in two parts?", "Can the customer pay in two parts?"),
        ("Call 98765 43210 and say what about gold print?", "Call and say what about gold print?"),
        ("Do we send to ramesh@example.com the photos?", "Do we send to the photos?"),
        ("Kale sir +91-98765-43210 asks who printed it", "The customer asks who printed it"),
        ("Can Lake Press get 500 by 5 March?", "Can the customer get 500 by 5 March?"),
        ("Is ₹1,99,000 fine for 1000 copies?", "Is ₹1,99,000 fine for 1000 copies?"),
    ],
)
def test_the_buyers_name_and_number_stay_here(asked: str, goes: str) -> None:
    assert nameless(asked, ("Ramesh Kale",), ("+919876543210",), ("Lake Press",)) == goes


@pytest.mark.parametrize(
    ("asked", "goes"),
    [
        ("Kiranji asks for red", "The customer asks for red"),
        ("Kiran-ji wants two", "The customer wants two"),
        ("Mr. Kiranbhai ko kab milega?", "The customer ko kab milega?"),
        ("किरण विचारतात, लाल मिळेल का?", "The customer विचारतात, लाल मिळेल का?"),
        ("किरणजींना लाल हवे", "The customer लाल हवे"),
        ("Do you give office gifts in Pune?", "Do you give office gifts in Pune?"),
        ("Pune Office Gifts wants fifty", "The customer wants fifty"),
    ],
)
def test_a_name_goes_in_every_spelling_and_a_company_only_whole(asked: str, goes: str) -> None:
    for name in ("Kiran Fictional", "किरण"):
        assert nameless(asked, (name,), (), ("Pune Office Gifts",)) == goes


def test_an_everyday_word_that_sounds_like_the_name_stays() -> None:
    assert nameless("असा रंग मिळेल का?", ("Asha Fictional",)) == "असा रंग मिळेल का?"
    assert nameless("आशाताई विचारतात", ("Asha Fictional",)) == "The customer विचारतात"
