"""What a transcript leaves out while its report is still being made.

A report brings the marks that withhold parts of its transcript. Until they exist, the
early answer applies the same word rules itself and also leaves out every line that holds
a number, an amount, an e-mail or a link. Ids, voices and times stay as they are, so the
answer has the shape of the later one. Computed for the reader; nothing is saved.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any

from ac_platform.conversation_intelligence.sensitive_segments import (
    WITHHELD_MARKER,
    grams,
    withheld_plan,
    withhold,
)
from ac_platform.conversation_intelligence.sensitive_terms import detect_sensitive_terms, tokens

# Amounts said in words, in the languages calls are held in.
_AMOUNTS = frozenset(
    tokens(
        "hundred thousand lakh lakhs lac lacs crore crores million billion percent"
        " rupee rupees rupaye rupaiya rupay paise dollar dollars"
        " sau hazar hazaar hajar takke pratishat"
        " सौ हज़ार हजार लाख करोड़ कोटी अरब शंभर टक्के प्रतिशत"
        " रुपया रुपये रुपए रुपयों रुपयांना पैसे"
    )
)
# Digits read out one by one, as a phone number is.
_SPOKEN_DIGITS = frozenset(
    tokens(
        "zero one two three four five six seven eight nine double triple"
        " shunya ek do teen char chaar panch paanch chhe che saat aath nau"
        " शून्य एक दो दोन तीन चार पाँच पांच पाच छह सहा सात आठ नौ नऊ डबल ट्रिपल"
    )
)
_READ_OUT = 4
# An e-mail or a link, written or spelled out.
_ADDRESS = re.compile(
    r"@|://|\bwww\b|\w\.(?:com|in|org|net|co|io|ai|app|biz|info)\b"
    r"|\bdot\s+(?:com|in|org|net|co)\b|\bat\s+the\s+rate\b|\bg\s?mail\b",
    re.IGNORECASE,
)


def _waits_for_the_report(text: str) -> bool:
    if _ADDRESS.search(text) is not None or any(
        sign.isdigit() or sign.isnumeric() or unicodedata.category(sign) == "Sc" for sign in text
    ):
        return True
    words = tokens(text.replace("-", " "))
    return (
        not _AMOUNTS.isdisjoint(words) or sum(word in _SPOKEN_DIGITS for word in words) >= _READ_OUT
    )


def withheld_early(transcript: dict[str, Any]) -> dict[str, Any]:
    """`transcript` as it may be read before its report exists."""
    texts = [(segment["id"], segment["text"]) for segment in transcript["segments"]]
    marked = {segment_id for segment_id, _, _ in detect_sensitive_terms(texts)}
    marked_grams = {
        gram for segment_id, text in texts if segment_id in marked for gram in grams(text)
    }
    shown = withhold(transcript, withheld_plan(texts, marked, marked_grams))
    return {
        **shown,
        "segments": [
            {**segment, "text": WITHHELD_MARKER}
            if _waits_for_the_report(segment["text"])
            else segment
            for segment in shown["segments"]
        ],
    }
