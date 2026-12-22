"""Founders Brain v0: Dipak's interview guide and the simple question-to-answer match."""

from typing import get_args

import pytest

from ac_platform.ask_dipak import founders_brain, founders_brain_questions, library
from ac_platform.ask_dipak.chat_language import Language


def test_dipaks_seven_day_interview_is_kept_in_his_order():
    questions = founders_brain.QUESTIONS
    assert [q.number for q in questions] == list(range(1, 172))
    assert len({q.id for q in questions}) == 171 and set(founders_brain.BY_ID) == {
        q.id for q in questions
    }
    days: dict[int, int] = {}
    for q in questions:
        days[q.day] = days.get(q.day, 0) + 1
    assert days == {1: 22, 2: 22, 3: 26, 4: 26, 5: 29, 6: 29, 7: 17}
    assert questions[0].text.startswith("It’s my first day on your team.")
    assert questions[-1].number == 171 and questions[-1].day == 7
    assert founders_brain_questions.FRAMING.startswith("Imagine I joined your sales team")
    assert set(founders_brain_questions.DAYS) == set(range(1, 8))
    assert {q.part for q in questions} == set(founders_brain_questions.INTROS)


def test_the_interview_picks_up_at_the_next_open_question():
    assert founders_brain.next_open({}, []) == "q001"
    assert founders_brain.next_open({"q001": "a", "q002": "b"}, []) == "q003"
    # Skipped questions wait until everything else is answered.
    assert founders_brain.next_open({"q001": "a"}, ["q002"]) == "q003"
    everything_else = {q.id: "x" for q in founders_brain.QUESTIONS if q.id != "q002"}
    assert founders_brain.next_open(everything_else, ["q002"]) == "q002"
    assert founders_brain.next_open({q.id: "x" for q in founders_brain.QUESTIONS}, []) is None


# An ordinary answer to the first question of the interview, made up.
ORDINARY = (
    "A customer first tells us the problem. We ask about the price they paid before, then show "
    "the right option and follow up the next day. If the customer says it is expensive we "
    "explain the value and never give a discount without asking me."
)


def best_of_all(asked: str) -> tuple[bool, str] | None:
    """The interview question a seller's words fit best, with every question answered."""
    found = [
        (fit.alone, fit.score, question.id)
        for question in founders_brain.QUESTIONS
        if (fit := founders_brain.fit(asked, question.text)) is not None
    ]
    return (max(found)[0], max(found)[2]) if found else None


@pytest.mark.parametrize(
    ("asked", "question_id"),
    [
        ("How much discount can I give on my own?", "q110"),
        ("The customer says another company is cheaper", "q118"),
        ("When should I send the first follow-up?", "q128"),
        ("Customer bola main sochkar bataunga, ab kya karu", "q119"),
        ("Customer khush nahi hai aur refund maang raha hai, kya bolu?", "q139"),
        ("Naye lead ko kitni jaldi contact karna chahiye?", "q073"),
        ("बिना मंजूरी के मैं कितनी छूट दे सकता हूँ?", "q110"),
        ("डिलीवरी की कौन सी तारीख का वादा कर सकता हूँ?", "q142"),
        ("ग्राहकाची तक्रार आली तर कोणाला सांगायचं?", "q152"),
        ("पहिला फॉलो-अप कधी करायचा?", "q128"),
    ],
)
def test_the_same_question_in_other_words_gets_the_founders_answer_alone(asked, question_id):
    assert best_of_all(asked) == (True, question_id)


def test_each_interview_question_asked_word_for_word_gets_its_own_answer():
    # "Try it" after an answer asks the chat exactly that.
    for question in founders_brain.QUESTIONS:
        assert best_of_all(question.text) == (True, question.id)


def test_dipaks_lessons_stay_his_unless_the_founder_was_asked_the_same():
    titles = [lesson["title"] for lesson in library.bundled().lessons.values()]
    assert len(titles) == 150
    found = {title: best_of_all(title) for title in titles}
    assert {title: best[1] for title, best in found.items() if best and best[0]} == {
        "What should I say when a customer says, 'I'll think about it'?": "q119",
        "What if the customer says they need to ask their wife, husband or partner?": "q120",
    }
    # And few of them carry a note.
    assert sum(best is not None for best in found.values()) < 10
    # One ordinary answer never spreads over his lessons.
    first = founders_brain.QUESTIONS[0].text
    assert not [title for title in titles if founders_brain.fit(title, first, ORDINARY)]


@pytest.mark.parametrize(
    "asked",
    [
        "What should I do when the customer suddenly becomes silent?",
        "Customer is not picking my call, what should I say",
        "My target this month is 5 sales, what should I do first",
        "ग्राहक महंगा बोल रहा है क्या करना चाहिए",
        "मुझे कॉल पर क्या नहीं बोलना चाहिए और कैसे शुरू करना है",
        # One word alone says too little, whatever it is.
        *("yes", "more", "example", "price", "discount", "customer", "ग्राहक", "what is the"),
    ],
)
def test_a_loose_match_changes_nothing(asked):
    assert best_of_all(asked) is None
    hindi = "हम पहले ग्राहक की बात सुनते हैं और फिर बताते हैं कि क्या करना है। कीमत साफ बताते हैं।"
    for answer in (ORDINARY, "Yes, for example: price first, one more discount.", hindi):
        assert founders_brain.fit(asked, founders_brain.QUESTIONS[0].text, answer) is None


def test_an_answer_that_only_touches_on_the_question_is_a_note():
    first = founders_brain.BY_ID["q001"].text
    answer = "Sound confident: say our name first, then ask one question."
    note = founders_brain.fit("How do I sound confident on the first call?", first, answer)
    assert note is not None and note.alone is False
    # The same subject, but when and who are different questions.
    biggest = founders_brain.BY_ID["q110"].text
    offer = founders_brain.fit(
        "When should I offer a discount?", biggest, "Offer five percent at most."
    )
    assert offer is not None and offer.alone is False
    decided = founders_brain.fit(
        "When do they make the final decision?", founders_brain.BY_ID["q039"].text
    )
    assert decided is not None and decided.alone is False


def test_the_founders_message_is_labelled_and_comes_with_its_question():
    message = founders_brain.founder_message(
        {"question_id": "q118", "text": "Show value first."}, "2026-12-18T03:00:00+00:00"
    )
    assert message["role"] == "assistant"
    assert message["source"] == "founder"
    assert message["label"] == "Founder's answer"
    assert message["text"] == "Show value first."
    assert message["founder_question_id"] == "q118"
    # The question these words answer, so a reader sees what they belong to.
    assert message["founder_question"] == founders_brain.BY_ID["q118"].text
    assert "language" not in message
    hindi = founders_brain.founder_message({"question_id": "q118", "text": "x"}, "t", "hi")
    assert hindi["language"] == "hi"


def test_a_tip_is_the_lessons_own_first_two_sentences():
    lesson = "Ask what changed. Then listen!  \nOffer the next step. Book it."
    # Day 1: a general tip helps beside the founder's words.
    assert founders_brain.BY_ID["q001"].day == 1
    assert founders_brain.tip_text("q001", lesson) == "Ask what changed. Then listen!"
    assert founders_brain.tip_text("q001", "One line without an end") == "One line without an end"
    assert founders_brain.tip_text("q001", "पहले सुनिए। फिर पूछिए। बाद में बोलिए।") == (
        "पहले सुनिए। फिर पूछिए।"
    )
    assert founders_brain.tip_text("q001", "") == ""


def test_prices_and_products_get_no_general_tip():
    for question in founders_brain.QUESTIONS:
        tip = founders_brain.tip_text(question.id, "Show the value first.")
        assert bool(tip) is (question.day not in {3, 5}), question.id
    assert founders_brain.tip_text("nope", "Show the value first.") == ""
    # A line stands in its place, in each language of the chat.
    assert set(founders_brain.GO_BY_FOUNDER) == set(get_args(Language))
    assert all(founders_brain.GO_BY_FOUNDER.values())
