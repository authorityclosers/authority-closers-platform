"""Stored routing, source order, language switches and contextual suggestions."""

import re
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


def test_translation_catalogue_covers_every_lesson_and_keeps_canonical_content_separate():
    served = library.bundled()
    data = chat.translations()
    assert set(data) == set(served.lessons)
    for code, entry in data.items():
        assert set(entry) == {"source", "en", "hi", "mr", "hinglish"}, code
        assert entry["source"] == library.content_sha256(served.lessons[code]), code
        for language in ("en", "hi", "mr", "hinglish"):
            local = entry[language]
            # No translated exercise/answer key can override canonical practice.
            assert set(local) == {"title", "quick", "after"}, (code, language)
            assert all(isinstance(v, str) and v.strip() for v in local.values())
            if language in ("en", "hinglish"):
                assert not any(re.search(r"[\u0900-\u097f]", v) for v in local.values()), code
            else:
                assert all(re.search(r"[\u0900-\u097f]", v) for v in local.values()), code


@pytest.mark.parametrize("language", ["en", "hi", "mr", "hinglish"])
def test_every_localised_title_routes_in_auto_and_explicit_language(language):
    served = library.bundled()
    before = deepcopy(dict(served.lessons))
    titles = set()
    for code in served.lessons:
        local = chat.translated(code, language, served.lessons)
        title = local["title"]
        assert chat.normalize(title) not in titles, (code, language, title)
        titles.add(chat.normalize(title))
        for choice in ("auto", language):
            answer = chat.plan(title, served, [], choice=choice)
            assert answer["lesson_id"] == code, (code, language, choice)
            assert answer["language"] == language, (code, language, choice)
            assert answer["source"] == "approved"
            assert answer["translated"] is True
            assert answer["translation_reviewed"] is False
            assert answer["translation_unavailable"] is False
    assert served.lessons == before


@pytest.mark.parametrize("language", ["en", "hi", "mr", "hinglish"])
def test_every_catalogue_suggestion_is_translated_and_keeps_thread_language(language):
    served = library.bundled()
    for code, lesson in served.lessons.items():
        first = chat.lesson_reply(code, language, served, set())
        offered = first["suggestions"]
        expected_ids = [target for target in lesson["next"] if target != code][:3]
        assert [s["id"] for s in offered] == expected_ids, (code, language)
        for option in offered:
            target = option["id"]
            assert option["text"] == chat.translated(target, language, served.lessons)["title"]
            second = chat.plan(
                option["text"],
                served,
                [{"role": "assistant", **first}],
                suggestion_id=target,
            )
            assert second["lesson_id"] == target, (code, language, target)
            assert second["language"] == language, (code, language, target)
            assert second["translated"] is True
            assert code not in [s["id"] for s in second["suggestions"]]


def test_suggestion_language_can_be_overridden_without_trusting_forged_choices():
    served = library.bundled()
    first = chat.lesson_reply("CF01", "mr", served, set())
    option = first["suggestions"][0]
    history = [{"role": "assistant", **first}]
    answer = chat.plan(option["text"], served, history, suggestion_id=option["id"], choice="hi")
    assert answer["language"] == "hi"
    with pytest.raises(ValueError, match="no longer active"):
        chat.plan("changed choice text", served, history, suggestion_id=option["id"])


def test_exact_translated_title_switches_language_but_explicit_picker_wins():
    served = library.bundled()
    history = [{"role": "assistant", **chat.lesson_reply("PB03", "hi", served, set())}]
    title = chat.translated("CF02", "mr", served.lessons)["title"]
    assert chat.plan(title, served, history)["language"] == "mr"
    assert chat.plan(title, served, history, choice="en")["language"] == "en"
    # Ordinary free text remains capable of switching after a translated reply.
    history = [{"role": "assistant", **chat.lesson_reply("CF02", "mr", served, set())}]
    assert chat.plan("customer says price is high", served, history)["language"] == "en"


@pytest.mark.parametrize("language", ["en", "hi", "mr", "hinglish"])
def test_all_stale_translation_hashes_fall_back_without_claiming_translation(language):
    served = library.bundled()
    changed = deepcopy(dict(served.lessons))
    for lesson in changed.values():
        lesson["quick"] = "A newly approved revision."
    revised = library.Served(version=library.content_sha256(changed)[:16], lessons=changed)
    for code in changed:
        assert chat.translated(code, language, changed) is None
        reply = chat.lesson_reply(code, language, revised, set())
        assert reply["translation_unavailable"] is True
        assert reply["translated"] is False
        assert reply["translation_reviewed"] is None
        assert reply["text"].startswith("A newly approved revision.")


@pytest.mark.parametrize(
    "text",
    [
        "Our competitor is 5 lakh cheaper. What should I say?",
        "My insurance buyer wants a guaranteed return",
        "Write a two line follow-up about the budget",
        "हमारे प्रोजेक्ट की कीमत 5 लाख ज्यादा है, क्या बोलूँ?",
        "आमच्या software ची किंमत जास्त आहे. नेमकं काय बोलू?",
        "Practise closing with me",
        "Customer says price is high because payment is delayed",
        "Buyer says the budget is approved only next quarter",
        "ग्राहक बजट अगले महीने मिलेगा कह रहा है",
        "ग्राहक म्हणतो बजेट पुढच्या महिन्यात मंजूर होईल",
    ],
)
def test_short_specific_questions_need_grounded_adaptation(text):
    served = library.bundled()
    before = deepcopy(served.lessons)
    result = chat.plan(text, served, [])
    assert result["needs_ai"] is True
    assert result["source"] == "fallback"
    assert result["lesson_id"] in result["retrieved"]
    assert 1 <= len(result["retrieved"]) <= 3
    assert all(code in served.lessons for code in result["retrieved"])
    assert served.lessons == before


def test_contextual_follow_up_keeps_prior_grounding_instead_of_generic_lesson():
    served = library.bundled()
    first = chat.plan("PB03", served, [])
    answer = chat.plan(
        "What exactly should I say to them?", served, [{"role": "assistant", **first}]
    )
    assert answer["needs_ai"] is True
    assert answer["retrieved"][0] == "PB03"


@pytest.mark.parametrize(
    "question,code",
    [("competitor cheaper", "PB03"), ("budget issue", "PB04"), ("confidence", "CF01")],
)
def test_close_generic_match_still_uses_approved_text(question, code):
    answer = chat.plan(question, library.bundled(), [])
    assert answer["source"] == "approved"
    assert answer["lesson_id"] == code
    assert "needs_ai" not in answer


def test_practice_state_survives_keyword_replies_and_exact_titles_until_ended():
    served = library.bundled()
    prior = {"role": "assistant", **chat.lesson_reply("PB03", "en", served, set())}
    first = chat.plan(
        "Practise this with me. Play a fictional buyer, one turn at a time.", served, [prior]
    )
    assert first["practice"] is True
    assert first["retrieved"][0] == "PB03"
    # The persisted marker is sufficient even when older context has been lost.
    for text in ["I can offer a discount", "PB05", "budget issue", "Yes", "customer price is high"]:
        reply = chat.plan(text, served, [{"role": "assistant", **first, "source": "ai"}])
        assert reply["needs_ai"] is True
        assert reply["practice"] is True
        assert reply["retrieved"][0] == "PB03"
        assert reply["suggestions"] == []
    ended = chat.plan("End practice", served, [{"role": "assistant", **first}])
    assert not ended.get("practice")
    answer = chat.plan("I can offer a discount", served, [{"role": "assistant", **ended}])
    assert answer["source"] == "approved" and answer["lesson_id"] == "PB05"
    assert not answer.get("needs_ai")


@pytest.mark.parametrize(
    "question,code",
    [("competitor cheaper", "PB03"), ("budget issue", "PB04"), ("confidence", "CF01")],
)
def test_ai_on_sends_every_free_question_to_the_model_with_its_lessons(question, code):
    # Owner, 12 Dec 2026: with AI on, whatever you ask Dipak, it answers.
    answer = chat.plan(question, library.bundled(), [], ai_first=True)
    assert answer["needs_ai"] is True
    assert answer["retrieved"][0] == code


@pytest.mark.parametrize(
    "text",
    ["customer says price is high", "how do I sell to a doctor", "write a follow-up message"],
)
def test_ai_on_answers_price_and_off_topic_questions_through_the_model(text):
    answer = chat.plan(text, library.bundled(), [], ai_first=True)
    assert answer["needs_ai"] is True
    assert answer["retrieved"]


def test_ai_on_keeps_exact_titles_and_offered_choices_on_the_stored_lesson():
    served = library.bundled()
    assert chat.plan("PB03", served, [], ai_first=True)["source"] == "approved"
    title = served.lessons["PB03"]["title"]
    assert chat.plan(title, served, [], ai_first=True)["source"] == "approved"
    diagnosis = chat.plan("customer says price is high", served, [])
    option = diagnosis["suggestions"][0]
    reply = chat.plan(
        option["text"],
        served,
        [{"role": "assistant", **diagnosis}],
        suggestion_id=option["id"],
        ai_first=True,
    )
    assert reply["source"] == "approved"


def test_a_tip_keeps_the_lesson_its_choices_and_only_a_short_text():
    served = library.bundled()
    whole = chat.lesson_reply("PB03", "en", served, {"PB04"})
    tip = chat.tip_reply("PB03", "en", served, {"PB04"}, "Ask what they compare it with.")
    assert tip["tip"] is True and tip["text"] == "Ask what they compare it with."
    assert (tip["lesson_id"], tip["source"]) == ("PB03", "approved")
    assert tip["suggestions"] == whole["suggestions"]
    assert all(choice["id"] != "PB04" for choice in tip["suggestions"])
    assert chat.quick_answer("PB03", "en", served) in whole["text"]


def test_the_plan_names_the_lesson_a_question_is_about():
    served = library.bundled()
    assert chat.plan("zzqx vvkw", served, [], ai_first=True)["about"] is None
    # Price has no lesson of that name to match: its own diagnosis points to PB03.
    assert chat.plan("customer says price is high", served, [], ai_first=True)["about"] == "PB03"
    confident = chat.plan("how do I sound confident on a call", served, [], ai_first=True)
    assert confident["about"] == confident["lesson_id"] == "CF01"
