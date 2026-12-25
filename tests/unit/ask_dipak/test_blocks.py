"""The cards inside an Ask Dipak answer: only ours, checked, and plain words otherwise."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.ask_dipak import blocks, library
from ac_platform.ask_dipak.memory import context_for
from ac_platform.provider_hub import mentor

LESSONS = {"PB03": library.bundled().lessons["PB03"]}


def fence(kind: str, data: Any) -> str:
    return f"```sx-{kind}\n{json.dumps(data, ensure_ascii=False)}\n```"


def settle(text: str, said: str = "") -> str:
    return blocks.settle(text, lessons=LESSONS, said=said, clean=mentor.clean)


GOOD: dict[str, dict[str, Any]] = {
    "choices": {"question": "Who decides?", "options": [{"text": "He does"}, {"text": "Family"}]},
    "message": {"title": "After a no-show", "text": "Hi [name],\nshall we speak on [day]?"},
    "cards": {
        "title": "First call",
        "cards": [{"title": "Greet", "text": "Say who you are."}, {"title": "Ask", "text": "Why?"}],
    },
    "objection": {"objection": "Too costly", "answer": "Compared with what?", "why": "Ask first."},
    "price": {"price": 45000, "discount": 10, "months": 3},
    "quiz": {
        "title": "Two quick ones",
        "questions": [
            {
                "question": f"Question {n}?",
                "options": [{"text": "Push"}, {"text": "Ask", "correct": True, "why": "Listen."}],
            }
            for n in (1, 2)
        ],
    },
    "table": {"columns": ["Call", "Message"], "rows": [{"label": "Best for", "cells": ["A", "B"]}]},
    "script": {"lines": [{"who": "buyer", "text": "Later"}, {"who": "you", "text": "When?"}]},
}


@pytest.mark.parametrize("kind", sorted(GOOD))
def test_each_card_is_saved_from_its_checked_values_only(kind: str) -> None:
    sent = {**GOOD[kind], "onclick": "steal()", "html": "<b>x</b>"}
    saved = settle(
        f"Short answer.\n\n{fence(kind, sent)}", "It is 45,000 rupees, 10% off, 3 months"
    )
    before, block = saved.split("\n\n", 1)
    assert before == "Short answer."
    assert json.loads(block.split("\n")[1]) == GOOD[kind]
    # Saved once more it stays the same, and as words it has no JSON left.
    assert settle(saved, "45000, 10 off, three parts") == saved
    assert "{" not in blocks.plain(saved) and "```" not in blocks.plain(saved)


@pytest.mark.parametrize(
    ("kind", "data"),
    [
        ("html", {"text": "Hello"}),
        ("action", {"id": "x1", "title": "Delete a lead"}),
        ("choices", {"question": "One?", "options": ["Only one"]}),
        ("choices", {"question": "Q", "options": [{"text": "a", "correct": True}] * 2}),
        ("quiz", {"questions": [GOOD["choices"], GOOD["choices"]]}),
        ("table", {"columns": ["A", "B"], "rows": [{"label": "x", "cells": ["only one"]}]}),
        ("price", {"price": -4}),
        ("lesson", {"id": "ZZ99"}),
    ],
)
def test_an_unknown_or_unfit_card_becomes_plain_words(kind: str, data: dict[str, Any]) -> None:
    saved = settle(f"Answer.\n\n{fence(kind, data)}\n\nLast.")
    assert saved.startswith("Answer.") and saved.endswith("Last.")
    assert "```" not in saved and "{" not in saved


def test_markup_links_and_half_written_cards_never_pass() -> None:
    hostile = {"objection": "<img src=x onerror=y>", "answer": "see https://example.invalid"}
    assert settle("Answer.\n\n" + fence("objection", hostile)) == "Answer."
    assert settle('Answer.\n\n```sx-quiz\n{"title":"Half') == "Answer."
    assert settle("Answer.\n\n```sx-cards\nnot json\n```") == "Answer.\n\nnot json"
    assert settle("```html\nplain\n```") == "plain"
    # One comma too many, the usual slip: the words stay, no signs of the JSON do.
    slip = '```sx-objection\n{"objection":"Too costly","answer":"Than what?",}\n```'
    assert settle(slip) == "Too costly\nThan what?"


def test_only_two_cards_stand_in_one_answer() -> None:
    three = "\n\n".join(fence("objection", GOOD["objection"]) for _ in range(3))
    assert settle(three).count("```sx-objection") == 2


def test_a_lesson_card_opens_only_a_lesson_this_answer_had() -> None:
    saved = settle("Practise it (PB03).\n\n" + fence("lesson", {"id": "PB03", "title": "Mine"}))
    assert saved.startswith("Practise it.\n")
    assert json.loads(saved.split("\n")[3]) == {"id": "PB03", "title": LESSONS["PB03"]["title"]}


@pytest.mark.parametrize("said", ["45,000", "45k", "0.45 lakh", "45 हजार", "Rs 45000/-"])
def test_a_price_is_only_the_one_the_seller_named(said: str) -> None:
    card = fence("price", {"price": 45000, "months": 3})
    assert '"price": 45000' in settle(card, f"My offer is {said}, buyer wants EMI")
    assert '"price"' not in settle(card, "Buyer wants EMI")


@pytest.mark.parametrize(
    ("said", "kept"),
    [
        ("45000, what can I do?", {"price": 45000}),
        ("45000 in 3 months", {"price": 45000, "months": 3}),
        ("45000 teen hisson mein, das percent kam", {"price": 45000, "discount": 10, "months": 3}),
        ("४५,००० तीन महीने में", {"price": 45000, "months": 3}),
        ("I have 3 leads", {"months": 3}),
    ],
)
def test_a_discount_and_the_months_are_the_sellers_too(said: str, kept: dict[str, Any]) -> None:
    saved = settle(fence("price", {"price": 45000, "discount": 10, "months": 3}), said)
    assert json.loads(saved.split("\n")[1]) == kept


def test_one_letter_for_lakh_counts_only_at_the_end_of_a_word() -> None:
    assert blocks.numbers_in("1.5L") == {1.5, 150_000}
    assert blocks.numbers_in("3 leads, 2 criteria") == {3, 2}


def test_a_lesson_code_never_shows_inside_a_card() -> None:
    data = {"objection": "Too costly (OB02)", "answer": "Compared with what? [PB03]"}
    saved = settle(fence("objection", data))
    assert json.loads(saved.split("\n")[1]) == {
        "objection": "Too costly",
        "answer": "Compared with what?",
    }


def test_the_model_is_told_the_cards_and_the_next_turn_reads_their_words() -> None:
    system = mentor.request_for("How do I follow up?", LESSONS).system
    assert all(f"sx-{kind}" in system for kind in blocks.KINDS if kind != "script")
    assert "sx-action" not in system
    old = "Ask first.\n\n" + fence("objection", GOOD["objection"])
    recent = context_for([{"role": "assistant", "text": old}, {"role": "user", "text": "```a```"}])
    assert recent["recent_messages"][0]["text"].endswith("Compared with what?\nAsk first.")
    assert recent["recent_messages"][1]["text"] == "```a```"


def test_reply_checks_the_card_before_anything_is_saved() -> None:
    answer = "Ask first (PB03).\n\n" + fence("price", {"price": 999}) + "\n\n```sx-new\n{}\n```"
    result = SimpleNamespace(answer=SimpleNamespace(text=answer))
    runtime: Any = SimpleNamespace(execute=lambda plan, request: result)
    prepared: Any = (object(), mentor.request_for("Discount?", LESSONS))
    done = mentor.reply(
        runtime,
        tenant=uuid4(),
        person=uuid4(),
        question="Discount?",
        lessons=LESSONS,
        version="v",
        prepared=prepared,
    )
    assert done is not None and done["answer"] == "Ask first.\n\n```sx-price\n{}\n```"
