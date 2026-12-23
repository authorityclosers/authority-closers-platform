"""The two everyday objections, answered at once from Dipak's lessons in four languages."""

import re

import pytest

from ac_platform.ask_dipak import chat, library, objections

THINK = [
    ("I will get back to you", "en"),
    ("I'll get back to you.", "en"),
    ("I\u2019ll think about it", "en"),
    ("The buyer says “I will get back to you”. What do I say?", "en"),
    ("The buyer says “let me think about it”. How do I close?", "en"),
    ("soch ke batata hu", "hinglish"),
    ("customer bolta hai main sochkar bataunga", "hinglish"),
    ("baad mein batata hoon", "hinglish"),
    ("मैं सोचकर बताऊँगा", "hi"),
    ("ग्राहक कहता है मैं आपको बाद में बताता हूँ", "hi"),
    ("विचार करून सांगतो", "mr"),
    ("ग्राहक म्हणतो नंतर कळवतो, काय बोलू?", "mr"),
    ("vichar karun sangto", "mr"),
]
PRICE = [
    ("Your price is too high", "en"),
    ("The buyer says “Your price is too high”. What do I say?", "en"),
    ("They say our price is too high, what do I say", "en"),
    ("too expensive", "en"),
    ("price bahut zyada hai", "hinglish"),
    ("customer bolta hai bahut mehenga hai", "hinglish"),
    ("bahut mahanga hai", "hinglish"),
    ("आपकी कीमत बहुत ज्यादा है", "hi"),
    ("आपकी क़ीमत बहुत ज़्यादा है", "hi"),
    ("बहुत महँगा है", "hi"),
    ("बहुत महंगा है", "hi"),
    ("तुमची किंमत जास्त आहे", "mr"),
    ("खूप महाग आहे", "mr"),
    ("kimat jast aahe", "mr"),
]


@pytest.mark.parametrize("ai_first", [False, True])
@pytest.mark.parametrize(
    ("text", "language", "lesson"),
    [(*said, "OB03") for said in THINK] + [(*said, "PB03") for said in PRICE],
)
def test_an_everyday_objection_is_answered_from_its_lesson(text, language, lesson, ai_first):
    served = library.bundled()
    answer = chat.plan(text, served, [], ai_first=ai_first)
    assert (answer["source"], answer["lesson_id"]) == ("approved", lesson)
    assert "needs_ai" not in answer
    assert answer["language"] == language
    assert answer["translated"] is True
    # The words to say stand in the answer, quoted.
    assert re.search(r"‘[^’]+\?’", answer["text"])
    assert answer["text"].startswith(chat.quick_answer(lesson, language, served))
    assert answer["suggestions"]


@pytest.mark.parametrize(
    "text",
    [
        "customer says price is high",
        "Our competitor is 5 lakh cheaper. What should I say?",
        "Customer says price is too high because payment is delayed",
        "How do I follow up when he said he will get back to me but never did?",
        "Write a message for a buyer who says it is too expensive",
        "I'll think about it, your price is too high",
        "हमारे प्रोजेक्ट की कीमत 5 लाख ज्यादा है, क्या बोलूँ?",
        "आमच्या software ची किंमत जास्त आहे. नेमकं काय बोलू?",
        "customer ko price kaise batau",
        "मला काय बोलायचं ते सांगा",
        "a mega deal is on the table",
        "How do I think on my feet?",
        "",
    ],
)
def test_a_question_with_facts_of_its_own_is_not_the_plain_objection(text):
    assert objections.recognize(text) is None


@pytest.mark.parametrize(
    "text",
    [
        "My rejection rate is so high. What should I do?",
        "my conversion rate is too high to believe",
        "connect rate kaafi high hai",
        "meri rejection rate bahut high hai",
        "मेरी रिजेक्शन रेट बहुत ज्यादा है",
        "Is it expensive to use Sales XRay?",
        "How do I charge so much without losing the client",
        "Am I charging too much?",
        "What do you think about it?",
        "Can you tell me what you think about this",
        "What should I think about this call?",
        "what to think before a call",
        "how to think like a closer",
        "I want to think bigger",
        "I think about this deal all day",
        "I am not able to think about it clearly",
        "how much time to think should I give",
        "How can I get customers to think about it less and buy",
        "how do i come back to you",
        "soch samajh kar bolna kaise sikhu",
        "बोलने से पहले सोच कर बोलना कैसे सीखूं",
    ],
)
def test_the_sellers_own_numbers_and_thoughts_are_no_buyers_objection(text):
    assert objections.recognize(text) is None


@pytest.mark.parametrize(
    ("text", "lesson"),
    [
        ("let me think about it", "OB03"),
        ("He says he needs time to think. What do I say?", "OB03"),
        ("What do I say to I will think about it?", "OB03"),
        ("customer says i think about it", "OB03"),
        ("soch samajh kar batata hu", "OB03"),
        ("customer bolta hai soch ke batata hu, kya bolna hai", "OB03"),
        ("The customer says he will get back to me", "OB03"),
        ("your rate is too high", "PB03"),
        ("aapka rate bahut zyada hai", "PB03"),
        ("They say we charge too much", "PB03"),
    ],
)
def test_what_a_buyer_says_still_is(text, lesson):
    found = objections.recognize(text)
    assert found is not None and found.lesson == lesson


def test_asked_again_the_ai_goes_further_than_the_lesson():
    served = library.bundled()
    first = chat.plan("Your price is too high", served, [], ai_first=True)
    history = [{"role": "assistant", **first}]
    again = chat.plan("But they say it is too expensive", served, history, ai_first=True)
    assert again["needs_ai"] is True and again["retrieved"][0] == "PB03"
    same = chat.plan("It is too expensive", served, history, ai_first=True)
    assert same["needs_ai"] is True and same["retrieved"][0] == "PB03"
    # Without the AI the lesson is still the best there is.
    assert chat.plan("It is too expensive", served, history)["source"] == "approved"


def test_a_practice_buyer_who_hears_an_objection_stays_the_buyer():
    served = library.bundled()
    practice = chat.plan("Practise this with me", served, [], ai_first=True)
    assert practice["practice"] is True
    history = [{"role": "assistant", **practice, "source": "ai"}]
    reply = chat.plan("Your price is too high", served, history, ai_first=True)
    assert reply["practice"] is True and reply["needs_ai"] is True


def test_a_language_the_seller_chose_stays():
    answer = chat.plan("Your price is too high", library.bundled(), [], choice="mr")
    assert answer["language"] == "mr"
