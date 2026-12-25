"""What customers asked and the AI could not answer (``ai_replies/asked.py``): what of a message
may be shown, and which messages ask the same. Every name and number is made up."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest

from ac_platform.lead_desk.ai_replies import asked

NOW = datetime(2026, 12, 26, 10, tzinfo=UTC)
NAME = "Asha Fictional"


@pytest.mark.parametrize(
    ("text", "question"),
    [
        ("Do you give EMI?", "Do you give EMI?"),
        ("emi milega kya", "Emi milega kya?"),
        ("Hello sir, my name is Asha. Do you give EMI?", "Do you give EMI?"),
        ("Hi, this is Ravi Formname, do you give EMI?", "Do you give EMI?"),
        ("My number is 98765 43210. Do you give EMI?", "Do you give EMI?"),
        ("Asha here, is there a lift?", "Here, is there a lift?"),
        ("Is it under 45 lakh?", "Is it under 45 lakh?"),
        ("Main kab aa sakta hoon?", "Main kab aa sakta hoon?"),
        ("Mi kadhi yeu shakto?", "Mi kadhi yeu shakto?"),
        ("यहाँ लिफ्ट है क्या?", "यहाँ लिफ्ट है क्या?"),
        # Other people's names and where somebody lives.
        ("My daughter Riya is 5, can she join?", "My daughter is 5, can she join?"),
        ("Meri beti Riya Formname ko admission milega kya?", "Meri beti ko admission milega kya?"),
        ("Hi Priya, is the 3 BHK still free?", "Is the 3 BHK still free?"),
        ("I live at B-12 Fictional Park, do you deliver there?", "Do you deliver there?"),
        ("Hello, we stay in Sample Nagar, is there a bus?", "Is there a bus?"),
        ("Main Sample Nagar me rehta hoon, delivery hogi kya?", "Delivery hogi kya?"),
        ("Mi Sample Nagar la rahto, tumhi yeta ka?", "Tumhi yeta ka?"),
        ("मैं नमूना नगर में रहता हूँ, डिलीवरी होगी क्या?", "डिलीवरी होगी क्या?"),
        ("Can I stay for two nights?", "Can I stay for two nights?"),
        ("Do you teach MS Office?", "Do you teach MS Office?"),
        ("Is Dr. Sample there on Sunday?", "Is Dr Sample there on Sunday?"),
    ],
)
def test_the_question_of_a_message(text: str, question: str) -> None:
    assert asked.question_of(text, NAME) == question


@pytest.mark.parametrize(
    "text",
    [
        None,
        "",
        "Ok thanks",
        "Price?",
        "Can you call me on 98765 43210?",
        "Can you call me on +91-98765-43210 today?",
        "Can you call 9 8 7 6 5 4 3 2 1 0 please?",
        "Can you mail it to asha@fictional.example?",
        "Have you seen www.fictional.example/flat?",
        "Can you come to flat no 12?",
        "Is my address with you?",
        "Is booking 48213 done?",
        "Can I talk to a person?",
        "I paid yesterday, did you get it?",
        "I am 15, can I join?",
        "Mr. Formname told me 5% off, is it true?",
        "STOP",
        "Is " + "very " * 40 + "big?",
    ],
)
def test_a_message_that_is_not_shown(text: str | None) -> None:
    assert asked.question_of(text, NAME) is None


def heard(text: str, lead: UUID | None = None, ago: int = 0, name: str = NAME) -> asked.Heard:
    return asked.Heard(
        uuid4(), lead or uuid4(), "whatsapp", name, text, NOW - timedelta(minutes=ago)
    )


def _open(rows: list[asked.Heard], settled: tuple[str, ...] = ()) -> list[asked.Group]:
    return asked.grouped(rows, settled=settled, put_away=lambda ids: False)


def test_the_same_question_in_other_words_is_one_card_counted_in_customers() -> None:
    twice = uuid4()
    groups = _open(
        [
            heard("Which floor is free?", ago=0),
            heard("EMI milega?", twice, ago=5),
            heard("Do you give EMI?", twice, ago=9),
            heard("can i pay in installments", ago=20),
        ]
    )
    assert [(one.question, one.leads) for one in groups] == [
        ("EMI milega?", 2),
        ("Which floor is free?", 1),
    ]
    assert len(groups[0].ids) == 3 and groups[0].id in groups[0].ids


def test_what_is_settled_or_put_away_is_not_asked_again() -> None:
    rows = [heard("EMI milega?"), heard("Which floor is free?", ago=3)]
    assert [one.question for one in _open(rows, ("Do you give EMI?",))] == ["Which floor is free?"]
    first = _open(rows)[0]
    left = asked.grouped(rows, settled=(), put_away=lambda ids: first.id in ids)
    assert first.question not in [one.question for one in left]


def test_a_teammates_words_as_the_answer_for_everybody() -> None:
    assert asked.answer_of("Yes Asha, up to 12 months.", NAME) == "Yes, up to 12 months."
    assert asked.answer_of("Call me on 98765 43210", NAME) is None
    assert asked.answer_of(None) is None


def test_three_hundred_messages_are_sorted_quickly() -> None:
    import time

    rows = [heard(f"Is there a {word}{n} near the school?") for n, word in enumerate(
        ["garden", "lift", "pool", "gym", "temple", "market"] * 50)]  # fmt: skip
    started = time.monotonic()
    assert len(_open(rows)) <= asked.MOST_GROUPS
    assert time.monotonic() - started < 5
