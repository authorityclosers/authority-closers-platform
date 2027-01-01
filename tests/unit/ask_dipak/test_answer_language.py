"""The language of the answer, worked out by our own code, and the lessons nearest to a question."""

from __future__ import annotations

import json
from importlib.resources import files

import pytest

from ac_platform.ask_dipak import chat, library
from ac_platform.ask_dipak.blocks import settle
from ac_platform.ask_dipak.chat_language import detect, in_latin
from ac_platform.ask_dipak.nearest import nearest
from ac_platform.provider_hub import mentor_claude

SERVED = library.bundled()


@pytest.mark.parametrize(
    ("said", "language"),
    [
        ("How do I open the first call with someone who filled a form last night?", "en"),
        ("He said 'sochke batata hoon', what do I say?", "en"),
        ("Tell me how to say 'aap kab free hain' politely", "en"),
        ("My ka-ching strategy?", "en"),
        ("पहली कॉल की शुरुआत कैसे करूँ?", "hi"),
        ("वो कहता है बाद में", "hi"),
        ("पहिला फोन कसा सुरू करू?", "mr"),
        ("दुसरी कंपनी स्वस्त देते म्हणतो. मी पण कमी करू का?", "mr"),
        ("सवलत द्यावी की जास्त सेवा द्यावी?", "mr"),
        ("ग्राहक 'सोचकर बताता हूँ' म्हणतो, काय बोलू?", "mr"),
        ("Partner se poochke batata hoon bola. Ab?", "hinglish"),
        ("Woh bolta hai 'I need to think about it', kya bolu?", "hinglish"),
        ("Grahak mhanto mahag aahe, kay bolu?", "mr"),
    ],
)
def test_it_knows_the_language_of_the_one_who_asks(said: str, language: str) -> None:
    assert detect(said) == language


def test_it_knows_the_language_of_every_lesson_title() -> None:
    raw = files("ac_platform.ask_dipak").joinpath("chat_translations.json").read_text("utf-8")
    titles = [
        (language, lesson[language]["title"])
        for lesson in json.loads(raw).values()
        for language in ("en", "hi", "mr", "hinglish")
    ]
    wrong = [title for language, title in titles if detect(title) != language]
    assert len(titles) == 600 and len(wrong) <= 6, wrong


@pytest.mark.parametrize(
    ("question", "named"),
    [
        ("Reply in en. How do I follow up?", "English"),
        ("Reply in mr. कसं विचारू?", "Marathi in Devanagari"),
        ("Reply in mr. Grahak mhanto mahag aahe, kay bolu?", "Marathi in Latin"),
        ("Reply in hinglish. Client chup hai", "Hinglish"),
        ("मैं क्या बोलूँ?", "Hindi in Devanagari"),
        # What somebody chose stands, whatever they type.
        ("Reply in hi. What do I say now?", "Hindi in Devanagari"),
    ],
)
def test_claude_reads_the_language_last(question: str, named: str) -> None:
    assert f"Write the whole answer in {named}" in mentor_claude.answer_in(question)


def test_latin_letters() -> None:
    assert in_latin("kay bolu?") and not in_latin("काय बोलू?") and not in_latin("?")


@pytest.mark.parametrize(
    ("question", "lesson"),
    [
        ("Which lesson should I watch on building trust?", "RP02"),
        ("भरोसा बनाने पर दीपक सर का कौन सा पाठ देखूँ?", "RP02"),
        ("Closing pe Dipak sir ka kaunsa lesson dekhu?", "CL01"),
        ("पहिला फोन कसा सुरू करू?", "SC01"),
    ],
)
def test_the_lessons_nearest_to_the_words_go_along(question: str, lesson: str) -> None:
    assert lesson in nearest(question, SERVED.lessons)
    plan = chat.plan(question, SERVED, [], ai_first=True)
    assert lesson in plan["retrieved"] and len(plan["retrieved"]) <= 3


def test_nothing_near_keeps_the_opening_lessons() -> None:
    question = "उद्या क्रिकेट सामना कोण जिंकेल?"
    assert nearest(question, SERVED.lessons) == []
    assert chat.plan(question, SERVED, [], ai_first=True)["retrieved"] == ["OB02", "PG01", "CF01"]


def test_a_card_without_its_backticks_is_a_card_again() -> None:
    card = '{"question": "What did he compare?", "options": ["A quote", "His budget"]}'
    bare = f"Ask him.\n\n{card}\n\nsx-choices Wait, I must use the correct fence format."
    said = settle(bare, lessons=SERVED.lessons, said=bare)
    before, _, after = said.partition("```sx-choices\n")
    assert before == "Ask him.\n\n" and after.endswith("\n```")
    shown = json.loads(after.removesuffix("\n```"))
    assert [option["text"] for option in shown["options"]] == ["A quote", "His budget"]


def test_words_and_code_that_are_no_card_stay() -> None:
    said = 'Send {"id" and a JSON file.\n\n{"color": "red"}'
    assert settle(said, lessons=SERVED.lessons, said=said) == said


@pytest.mark.parametrize(
    "aside",
    [
        'The seller wants a test on "I need to think about it." A quiz card fits here, with one '
        "correct option per question. ",
        "The user wants a quiz. Quiz is allowed when asked for a test. Reply in English.\n\n",
        "The system rules are clear: this is a sales topic, no lesson codes. The user's "
        "instruction also requires the whole answer in English.\n\n",
        "The question is in English, so the whole reply is English.\n\n",
        "Ye ek quiz ka request hai, to main 2 questions bana deta hoon.\n",
    ],
)
def test_what_the_model_says_to_itself_goes(aside: str) -> None:
    said = settle(aside + "Ask one calm question first.", lessons=SERVED.lessons, said=aside)
    assert said == "Ask one calm question first."


def test_a_sentence_about_the_buyer_stays() -> None:
    said = "The buyer wants a discount. Ask what he compares it with."
    assert settle(said, lessons=SERVED.lessons, said=said) == said
