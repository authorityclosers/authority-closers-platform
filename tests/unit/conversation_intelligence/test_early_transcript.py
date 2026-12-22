"""What a transcript leaves out while its report is still being made."""

from __future__ import annotations

from typing import Any

import pytest

from ac_platform.conversation_intelligence.early_transcript import withheld_early
from ac_platform.conversation_intelligence.sensitive_segments import WITHHELD_MARKER


def _transcript(*texts: str) -> dict[str, Any]:
    return {
        "source_sha256": "a" * 64,
        "revision": "listening-r1",
        "timebase_id": "listening-seconds",
        "duration_ms": 1_000 * len(texts),
        "segments": [
            {
                "id": f"s{index + 1}",
                "speaker_id": f"speaker_{index % 2}",
                "start_ms": index * 1_000,
                "end_ms": index * 1_000 + 900,
                "text": text,
            }
            for index, text in enumerate(texts)
        ],
    }


@pytest.mark.parametrize(
    "said",
    [
        "Hello, is this a good time to talk?",
        "So what do you do when a customer asks for more?",
        "आप अपना हिसाब कैसे रखते हैं?",
        "तुम्ही सध्या कोणतं सॉफ्टवेअर वापरता?",
        "One of my friends told me about you, in the morning.",
        "Send me the details, I will talk to my brother and come back.",
        # One or two of something is no amount.
        "Ek do din mein bata dunga, aapke saath baat karke.",
        "एक बार फिर से बताइए, हम दो लोग सुन रहे हैं।",
        "हा तिसरा प्रश्न आहे, आपण उद्या बोलू.",
        "Oh, that one is better for two of us.",
    ],
)
def test_ordinary_lines_stay_word_for_word(said: str) -> None:
    transcript = _transcript(said)

    assert withheld_early(transcript) == transcript


@pytest.mark.parametrize(
    "said",
    [
        # A digit in any script.
        "We have 12 people in the team.",
        "हमारे यहाँ १२ लोग हैं।",
        "আমাদের দলে ১২ জন আছে।",
        "Around ½ of them use it.",
        "It is on floor Ⅳ of the building.",
        # Money, with its sign or in words.
        "It is ₹ for the whole year.",
        "They asked for some $ in advance.",
        "It costs fifty thousand for the year.",
        "Do lakh ka budget hai humara.",
        "पचास हज़ार रुपये महीना।",
        "पन्नास हजार रुपये लागतील.",
        "It is about twenty-percent of the sale.",
        "It is fifty for the full year.",
        "Two fifty per user per month.",
        "Fifty k per month is our budget.",
        "INR for each seat, not dollars.",
        "Pachaas ka plan le lo.",
        "Dhai mein kar dijiye na.",
        "पचास का प्लान ले लो।",
        "साढ़े तीन में कर दीजिए।",
        "फिफ्टी थाउजेंड का बजट है।",
        "पन्नासला दिलं तर घेतो.",
        # A number read out digit by digit.
        "It is nine eight seven one, please note.",
        "Nau aath saat ek par call kijiye.",
        "नौ आठ सात एक पर फ़ोन कीजिए।",
        "नाइन एट सेवन पर मैसेज कर दो।",
        "Then six five four, that is the rest of it.",
        # An e-mail or a link, written or spelled out.
        "Write to owner@example.test please.",
        "It is owner at the rate gmail dot com.",
        "My g mail is open now.",
        "Look at https://example.test for it.",
        "Our site is example.com, have a look.",
        "Go to www.example.test and book.",
        "Have a look at example.shop for it.",
        "owner at yahoo is my mail.",
        "ओनर एट जीमेल डॉट कॉम पर भेज दो।",
        # A script whose number words the rule does not know.
        "மாதம் ஐம்பது ரூபாய்.",
        "ನಮಸ್ಕಾರ, ಹೇಗಿದ್ದೀರಿ?",
    ],
)
def test_a_line_with_a_number_money_or_an_address_waits_for_the_report(said: str) -> None:
    transcript = _transcript("Hello, is this a good time?", said, "Yes, please go ahead.")

    shown = withheld_early(transcript)

    assert [segment["text"] for segment in shown["segments"]] == [
        "Hello, is this a good time?",
        WITHHELD_MARKER,
        "Yes, please go ahead.",
    ]
    # Everything around the words is as it will be with the report.
    for before, after in zip(transcript["segments"], shown["segments"], strict=True):
        assert {**after, "text": before["text"]} == before
    assert {**shown, "segments": None} == {**transcript, "segments": None}
    assert transcript["segments"][1]["text"] == said


def test_the_word_rules_of_the_report_hold_from_the_first_line() -> None:
    shown = withheld_early(
        _transcript(
            "How do you do your accounts?",
            "We keep it off the books for the second shop in town.",
            "So for the second shop in town too?",
        )
    )

    # The part itself and a line that repeats four of its words; all else stays.
    assert [segment["text"] for segment in shown["segments"]] == [
        "How do you do your accounts?",
        WITHHELD_MARKER,
        WITHHELD_MARKER,
    ]
