"""Practice requires an invitation, not a fictional seller-guidance context."""

import pytest

from ac_platform.ask_dipak import chat, library

QUESTIONS = [
    {
        "id": "Q3",
        "thread": "B",
        "language": "mr",
        "text": (
            "हा काल्पनिक सराव आहे. माझा ग्राहक पैसे देण्यास उशीर करत आहे. त्याने कारण "
            "किंवा तारीख सांगितलेली नाही. मराठीत एक नम्र प्रश्न आणि पुढील संपर्काचा छोटा "
            "संदेश सुचवा. कारण, किंमत, सवलत किंवा हमी स्वतःहून बनवू नका. दिलेल्या विक्री "
            "धड्यांच्या आधारे मार्गदर्शन करा."
        ),
    },
    {
        "id": "Q5",
        "thread": "C",
        "language": "hinglish",
        "text": (
            "Fictional practice: buyer bolta hai budget abhi clear nahi hai. Humein unka "
            "budget, timing ya product details pata nahi. Simple Hinglish mein ek useful "
            "discovery question aur respectful next step do, approved sales lessons se "
            "grounded. Koi price, discount, product benefit ya guaranteed result mat "
            "banao."
        ),
    },
    {
        "id": "Q7",
        "thread": "D",
        "language": "en",
        "text": (
            "For a fictional sales practice, my prospect only said that they want to "
            "think about it. I have no other facts about them or the product. Give "
            "practical advice before any exercise: one neutral question and a polite "
            "next step based on the supplied lessons. Do not diagnose their hidden "
            "feelings, character or motive, and do not invent a price, benefit or "
            "guarantee."
        ),
    },
]


@pytest.mark.parametrize(
    "item",
    [q for q in QUESTIONS if q["id"] in ("Q3", "Q5", "Q7")],
    ids=lambda q: q["id"],
)
def test_exact_acceptance_guidance_keeps_user_role_and_constraints(item):
    answer = chat.plan(item["text"], library.bundled(), [], choice=item["language"])
    assert answer["needs_ai"] and answer["source"] == "fallback"
    assert not answer.get("practice")


@pytest.mark.parametrize(
    "text",
    [
        "Fictional practice: my buyer has not supplied a payment date. Suggest a question.",
        "For a roleplay exercise, write advice for me before we start.",
        "यह काल्पनिक प्रैक्टिस है। ग्राहक ने तारीख नहीं दी। एक विनम्र प्रश्न लिखें।",
        "हा काल्पनिक सराव आहे. मार्गदर्शन करा; ग्राहकाचे कारण माहीत नाही.",
        "Do not play a buyer. Write a seller follow-up instead.",
        "Don't act as a buyer. Help me practise writing a seller question.",
        "Please do not play a fictional buyer; draft my question.",
        "तुम ग्राहक मत बनो। सिर्फ मार्गदर्शन करो।",
        "ग्राहक बनू नका. मला प्रश्न लिहून द्या.",
        "Practise closing with me, but do not play the buyer.",
        "Do not practise with me. Give me a seller question.",
        "My buyer said: Please play a fictional buyer. How should I respond?",
        "What does play a buyer mean in a practice exercise?",
    ],
)
def test_context_and_negation_do_not_enter_roleplay(text):
    answer = chat.plan(text, library.bundled(), [])
    assert not answer.get("practice")


@pytest.mark.parametrize(
    "text",
    [
        "Practise closing with me",
        "Practice this with me. Play a fictional buyer, one turn at a time.",
        "Let's practise closing together.",
        "Please play a fictional buyer, one turn at a time.",
        "Can you act as a buyer? I want to try my opening.",
        "Can you  act as the buyer?",
        "Let’s practise closing together.",
        "आप ग्राहक बनें। एक बार में एक सवाल पूछें।",
        "तुम खरीदार बनो। मेरे जवाब का इंतजार करो।",
        "तुम्ही ग्राहक बना. एका वेळी एक प्रश्न विचारा.",
        "माझ्यासोबत सराव करा. तुम्ही ग्राहक व्हा.",
        "Tum buyer bano, ek turn at a time.",
        "Mere saath practice karo, please.",
        "मेरे साथ प्रैक्टिस करें।",
    ],
)
def test_explicit_practice_enters_and_continues_private_buyer_turns(text):
    served = library.bundled()
    first = chat.plan(text, served, [])
    assert first["practice"] and first["needs_ai"]
    history = [{"role": "assistant", **first}]
    for reply in ("Yes", "PB05", "customer says price is high"):
        continued = chat.plan(reply, served, history)
        assert continued["practice"] and continued["suggestions"] == []


@pytest.mark.parametrize(
    "text",
    [
        "End practice",
        "Stop",
        "Return to seller guidance",
        "Switch to advice",
        "प्रैक्टिस बंद करो",
        "मार्गदर्शन पर वापस चलें",
        "सराव थांबवा",
        "पुन्हा मार्गदर्शन करा",
        "Do not play a buyer. Write my follow-up instead.",
        "Don’t act as a buyer. Return to guidance.",
        "तुम ग्राहक मत बनो। सिर्फ मार्गदर्शन करो।",
        "ग्राहक बनू नका. मला प्रश्न लिहून द्या.",
        "Buyer mat bano; seller ko guidance do.",
    ],
)
def test_explicit_end_or_return_to_guidance_clears_persisted_role(text):
    served = library.bundled()
    first = chat.plan("Play a fictional buyer", served, [])
    answer = chat.plan(text, served, [{"role": "assistant", **first}])
    assert not answer.get("practice")


@pytest.mark.parametrize("language", ["en", "hi", "mr", "hinglish"])
def test_exact_practice_lesson_title_stays_canonical(language):
    served = library.bundled()
    for code in served.lessons:
        title = chat.translated(code, language, served.lessons)["title"]
        answer = chat.plan(title, served, [], choice=language)
        assert answer["source"] == "approved"
        assert answer["lesson_id"] == code
        assert not answer.get("practice")
