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

SUFFIX_NEGATIONS = [
    {
        "id": "hi-suffix",
        "language": "hi",
        "text": "आप ग्राहक बनकर जवाब मत दीजिए। सिर्फ विक्रेता के लिए एक प्रश्न लिखें।",
    },
    {
        "id": "mr-suffix",
        "language": "mr",
        "text": "तुम्ही ग्राहक बनून उत्तर देऊ नका. मला विक्रेत्यासाठी एक प्रश्न लिहून द्या.",
    },
    {
        "id": "hinglish-suffix",
        "language": "hinglish",
        "text": "Tum buyer ban kar jawab mat do. Seller ke liye question likho.",
    },
]

QUOTED_REFUSALS = [
    {
        "id": "en-quoted-role",
        "language": "en",
        "text": "Do not play a 'buyer'. Write one seller follow-up instead.",
    },
    {
        "id": "en-double-quoted-role",
        "language": "en",
        "text": 'Do not play a "fictional buyer". Write one seller follow-up instead.',
    },
    {
        "id": "en-quoted-action",
        "language": "en",
        "text": "Do not 'play a buyer'. Write one seller follow-up instead.",
    },
    {
        "id": "hi-quoted-role",
        "language": "hi",
        "text": "आप 'ग्राहक' मत बनो। सिर्फ विक्रेता के लिए प्रश्न लिखें।",
    },
    {
        "id": "hinglish-quoted-role",
        "language": "hinglish",
        "text": "Tum 'buyer' mat bano. Seller ke liye question likho.",
    },
]


QUOTED_CONTEXTS = [
    {
        "id": "en-trainer",
        "language": "en",
        "text": 'My trainer gave me this example:\n"Play a fictional buyer."\n'
        "Explain how I should write a seller follow-up. Do not invent a reason or date.",
    },
    {
        "id": "mr-trainer",
        "language": "mr",
        "text": 'हा काल्पनिक सराव आहे. प्रशिक्षकाने सांगितले:\n"तुम्ही ग्राहक बना."\n'
        "मला विक्रेत्यासाठी एक नम्र प्रश्न आणि पुढील संपर्काचा छोटा संदेश सुचवा. "
        "कारण किंवा तारीख बनवू नका.",
    },
    {
        "id": "en-blockquote",
        "language": "en",
        "text": "My trainer's example:\n> Play a fictional buyer.\n> Practise with me.\n\n"
        "Explain how I should write a seller follow-up without inventing a date.",
    },
    {
        "id": "mr-multiline-quote",
        "language": "mr",
        "text": "प्रशिक्षकाचे उदाहरण: “एका वेळी एक प्रश्न विचारा.\nतुम्ही ग्राहक बना.”\n"
        "मला विक्रेत्यासाठी एक नम्र प्रश्न लिहून द्या. तारीख बनवू नका.",
    },
]


@pytest.mark.parametrize("item", SUFFIX_NEGATIONS + QUOTED_REFUSALS, ids=lambda item: item["id"])
@pytest.mark.parametrize("active", [False, True], ids=["fresh", "resumed"])
def test_suffix_refusal_never_enters_or_continues_buyer_role(item, active):
    served = library.bundled()
    history = (
        [{"role": "assistant", **chat.plan("Play a fictional buyer", served, [])}] if active else []
    )
    answer = chat.plan(item["text"], served, history, choice=item["language"])
    assert answer["needs_ai"]
    assert not answer.get("practice")
    continued = chat.plan("Yes", served, [{"role": "assistant", **answer}])
    assert not continued.get("practice")


@pytest.mark.parametrize("item", QUOTED_CONTEXTS, ids=lambda item: item["id"])
def test_quoted_context_is_not_a_buyer_invitation(item):
    served = library.bundled()
    answer = chat.plan(item["text"], served, [], choice=item["language"])
    assert answer["needs_ai"]
    assert not answer.get("practice")
    continued = chat.plan("Yes", served, [{"role": "assistant", **answer}])
    assert not continued.get("practice")


@pytest.mark.parametrize(
    "example",
    [
        '"First listen.\nPlay a fictional buyer."',
        "'Play a fictional buyer.'",
        "‘Play a fictional buyer.’",
        "«Play a fictional buyer.»",
        "`Play a fictional buyer.`",
        "```text\nPlay a fictional buyer.\n```",
        "~~~\nPlay a fictional buyer.\n~~~",
        '> "An example.\n> Play a fictional buyer."',
        "> A trainer example.\nPlay a fictional buyer.\n\n",
        '"First listen.\nPlay a fictional buyer.',
    ],
)
def test_example_boundaries_are_preserved_before_normalization(example):
    text = f"Trainer's example:\n{example}\nExplain how I should write a seller question."
    assert not chat.plan(text, library.bundled(), []).get("practice")


@pytest.mark.parametrize(
    "text",
    [
        "आप ग्राहक बनकर जवाब दीजिए। कीमत मत बनाइए।",
        "तुम्ही ग्राहक बनून उत्तर द्या. तारीख बनवू नका.",
        "Tum buyer ban kar jawab do. Koi price mat banao.",
        "आप ग्राहक बनकर जवाब दीजिए लेकिन कीमत मत बनाइए।",
        "तुम्ही ग्राहक बनून उत्तर द्या पण तारीख बनवू नका.",
        "Tum buyer ban kar jawab do lekin koi price mat banao.",
        'My trainer said "Play a fictional buyer."\nPlease play a fictional buyer with me.',
        "My trainer said ‘Practise with me.’\nLet’s practise closing together.",
        "Example:\n> Do not play a buyer.\n\nPlease play a fictional buyer.",
        'Example: "Do not play a buyer."\nPlease play a fictional buyer.',
        "Example: 'Do not play a buyer.'\nPlease play a fictional buyer.",
        "Example: ‘Do not play a buyer.’\nPlease play a fictional buyer.",
        "Example:\n```\nDo not play a buyer.\n```\nPlease play a fictional buyer.",
        "Example: `Do not play a buyer.`\nPlease play a fictional buyer.",
        'उदाहरण: "ग्राहक मत बनो।"\nआप ग्राहक बनें।',
        'Example: "Buyer mat bano."\nTum buyer bano.',
    ],
)
def test_unquoted_invitations_survive_unrelated_negatives_and_quoted_examples(text):
    assert chat.plan(text, library.bundled(), [])["practice"]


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
