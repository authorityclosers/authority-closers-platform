"""Stored routing, source order, language switches and contextual suggestions."""

from copy import deepcopy

import pytest

from ac_platform.ask_dipak import chat, library
from ac_platform.ask_dipak.chat_language import detect


@pytest.mark.parametrize(
    ("text", "language"),
    [
        ("customer says price is high", "en"),
        ("ग्राहक कहता है कीमत बहुत ज्यादा है", "hi"),
        ("ग्राहक म्हणतो किंमत खूप महाग आहे", "mr"),
        ("customer bolta hai price bahut high hai", "hinglish"),
        ("customer mhanto price mahag aahe", "mr"),
    ],
)
def test_price_diagnosis_in_each_language(text, language):
    answer = chat.plan(text, library.bundled(), [])
    assert answer["source"] == "diagnosis"
    assert answer["language"] == language
    assert len(answer["suggestions"]) == 3
    assert "other" in answer
    for option, expected in zip(answer["suggestions"], ["PB04", "PB03", "EX02"], strict=True):
        reply = chat.plan(
            option["text"],
            library.bundled(),
            [{"role": "assistant", **answer}],
            suggestion_id=option["id"],
        )
        assert reply["source"] == "approved"
        assert reply["lesson_id"] == expected
        assert reply["language"] == language
        assert reply["translated"] is True


def test_exact_lesson_has_priority_and_preserves_canonical_words():
    served = library.bundled()
    before = deepcopy(served.lessons)
    answer = chat.plan("PB03", served, [])
    assert answer["source"] == "approved"
    assert answer["lesson_id"] == "PB03"
    assert "Better thinking:" in answer["text"]
    assert served.lessons == before
    assert chat.plan(served.lessons["PB03"]["title"], served, [])["source"] == "approved"


def test_suggestions_follow_latest_answer_without_repeating_answered_lessons():
    served = library.bundled()
    first = chat.plan("PB03", served, [])
    history = [{"role": "assistant", **first}]
    option = first["suggestions"][0]
    second = chat.plan(option["text"], served, history, suggestion_id=option["id"])
    assert second["lesson_id"] == "PB04"
    assert second["suggestions"] != first["suggestions"]
    assert "PB03" not in [s["id"] for s in second["suggestions"]]
    with pytest.raises(ValueError, match="no longer active"):
        chat.plan("forged", served, history, suggestion_id="CF01")


def test_language_follows_switches_override_and_short_replies():
    assert detect("मैं क्या करूँ?", "en") == "hi"
    assert detect("बिक्री कैसे होती है?", "en") == "hi"
    assert detect("kya karu", "en") == "hinglish"
    assert detect("customer ka price", "en") == "hinglish"
    assert detect("yes", "mr") == "mr"
    assert detect("What should I ask next?", "mr") == "en"
    assert detect("मला काय बोलायचं ते सांगा", "en") == "mr"
    assert detect("price high hai", "en", "hi") == "hi"
    assert detect("price high hai", "en", "auto") == "hinglish"


def test_unknown_and_personalised_questions_offer_grounded_no_key_fallback():
    for text in [
        "Quantum distribution banana",
        (
            "Our insurance buyer has three policies and asks for guaranteed returns but we do not "
            "know their needs or the actual benefits. How should I make this "
            "specific recommendation "
            "without checking their policy documents?"
        ),
    ]:
        result = chat.plan(text, library.bundled(), [])
        assert result["source"] == "fallback"
        assert result["needs_ai"] is True
        assert result["lesson_id"] in result["retrieved"]
        assert result["text"].endswith("What does the buyer say is the main concern?")
        assert "may not cover" in result["text"]


def test_translations_are_pinned_to_source_and_never_rewrite_lessons():
    served = library.bundled()
    changed = deepcopy(dict(served.lessons))
    changed["PB03"]["quick"] = "A newly approved revision."
    assert chat.translated("PB03", "mr", changed) is None
    assert chat.translated("PB03", "mr", served.lessons) is not None
    for code in chat.translations():
        assert code in served.lessons
        for lang in ("en", "hi", "mr", "hinglish"):
            local = chat.translated(code, lang, served.lessons)
            assert local and all(local[k] for k in ("title", "quick", "after"))
