"""Founders Brain v0: Dipak's interview guide and the simple question-to-answer match."""

from ac_platform.ask_dipak import founders_brain, founders_brain_questions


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
        {"question_id": "q118", "text": "Show value first."}, "2026-12-18T03:00:00+00:00"
    )
    assert message["role"] == "assistant"
    assert message["source"] == "founder"
    assert message["label"] == "Founder's answer"
    assert message["text"] == "Show value first."
    assert message["founder_question_id"] == "q118"
    assert "language" not in message
    hindi = founders_brain.founder_message({"question_id": "q118", "text": "x"}, "t", "hi")
    assert hindi["language"] == "hi"
