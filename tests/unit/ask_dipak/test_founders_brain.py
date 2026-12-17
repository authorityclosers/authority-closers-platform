"""Founders Brain v0: the starter interview and the simple question-to-answer match."""

from ac_platform.ask_dipak import founders_brain


def test_starter_interview_has_unique_ids_and_short_questions():
    ids = [q.id for q in founders_brain.QUESTIONS]
    assert len(ids) == len(set(ids)) == 8
    assert all(len(q.text) <= 120 for q in founders_brain.QUESTIONS)
    assert set(founders_brain.BY_ID) == set(ids)


def test_a_sellers_question_matches_the_founders_answer_by_shared_words():
    passage = (
        "When a customer says the price is too high, what do you tell them?\n\n"
        "Show the cost of the problem first, then the price; never discount on the first call."
    )
    assert founders_brain.match_score("customer says price is too high", passage) > 0
    assert founders_brain.match_score("price bahut high hai, kya bolu", passage) > 0
    # Unrelated questions, stop words or a single common word never match.
    assert founders_brain.match_score("how do I book a demo", passage) == 0
    assert founders_brain.match_score("what is the", passage) == 0
    assert founders_brain.match_score("customer", passage) > 0  # one word, found
    assert founders_brain.match_score("customer budget approval timeline", passage) == 0


def test_the_founders_message_is_labelled_and_comes_with_its_question():
    message = founders_brain.founder_message(
        {"question_id": "fb04", "text": "Show value first."}, "2026-12-18T03:00:00+00:00"
    )
    assert message["role"] == "assistant"
    assert message["source"] == "founder"
    assert message["label"] == "Founder's answer"
    assert message["text"] == "Show value first."
    assert message["founder_question_id"] == "fb04"
    assert "language" not in message
    hindi = founders_brain.founder_message({"question_id": "fb04", "text": "x"}, "t", "hi")
    assert hindi["language"] == "hi"
