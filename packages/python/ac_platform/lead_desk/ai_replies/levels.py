"""Which chats the stronger model answers: a fixed rule, never a question to a model.

What a person must answer is decided before this (``rules.before``, ``service.decide``) and
stays with a person whichever model writes. Here a message is "hard" when:

- the seller already had a draft for it and asked for another one;
- the talk is long;
- it asks two things at once;
- it sounds unclear or annoyed, but may still be answered;
- it mixes two languages or two scripts.

A first draft the rules refuse is written again by the stronger model too, when it may
(``registry``). Admin's share keeps the stronger model to at most so many of the last
hundred answers.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Final

from ac_platform.lead_desk.ai_replies.prompt import HISTORY, Turn

LONG_TALK: Final[int] = 8  # of the last ten messages the model reads


def _said(*words: str) -> re.Pattern[str]:
    # Spaces and marks around a word, not ``\b``: Hindi vowel signs are not letters to it.
    return re.compile(rf"(?<![\w\u0900-\u097f])(?:{'|'.join(words)})(?![\w\u0900-\u097f])")


_PARTS: Final = re.compile(
    r"[.?!।\n;,]+|(?<=\s)(?:and|also|plus|aur|ani|tatha|और|तथा|आणि|व)(?=\s)", re.IGNORECASE
)
_ASKS: Final = _said(
    r"what|what's|whats|when|where|which|how|who|why",
    r"(?:can|could|do|does|is|are|will) (?:you|i|we|it|there|this|that|the)",
    r"kya|kab|kahan?|kitn[aei]|kais[aei]|kaun(?:s[aei])?|kyun?",
    r"kay|kadhi|kuthe|kiti|kas[aei]|kashi|kon(?:ta|ti|te)?",
    r"क्या|कब|कहाँ|कहां|कितन[ाीे]|कैस[ाीे]|कौन(?:स[ाीे])?|क्यों",
    r"काय|कधी|कुठे|किती|कस[ाे]|कशी|कोण(?:त[ाीे])?",
)
_UNSURE: Final = re.compile(r"\?\s*\?|!\s*!")
_ANNOYED: Final = _said(
    r"(?:don't|dont|do not|didn't|didnt|did not|can't|cant) (?:understand|get it|follow)",
    r"not clear|unclear|confus(?:ed|ing)|what do you mean|makes no sense|matlab",
    r"(?:asked|told|said) (?:you )?(?:already|twice|again|before)",
    r"already (?:asked|told|said)|again and again|how many times|still waiting|no reply",
    r"annoy(?:ed|ing)|irritat(?:ed|ing)|frustrat(?:ed|ing)",
    r"(?:samajh|samjha|samjh) (?:nahi|nahin|nhi)(?: aaya)?|nahi samjha|kitni baar",
    r"(?:samajla|samjla|kalala|kalale|kalla) nahi|kiti vela",
    r"समझ (?:नहीं|नही)(?: आया)?|मतलब|कितनी बार|समजल[ेंा]? नाही|कळल[ेंा]? नाही|किती वेळा",
)
_LATIN_WORD: Final = re.compile(r"[a-z]{4,}", re.IGNORECASE)
_INDIAN_LETTER: Final = re.compile(r"[\u0900-\u0dff]")
_ENGLISH: Final = _said(
    r"the|is|are|was|have|has|you|your|please|want|need|would|with|for|this|that|there|but"
)
_HINGLISH: Final = _said(
    r"hai|hain|ka|ki|ke|ko|mein|mujhe|aap|kya|kitna|kitne|chahiye|nahi|aur|bhi|kab",
    r"aahe|ahe|mala|tumhi|kay|kiti|pahije|ani|cha|chi|che|kadhi|sanga",
)


def _two_questions(text: str) -> bool:
    return sum(1 for part in _PARTS.split(text) if part and _ASKS.search(part)) >= 2


def _shouts(text: str) -> bool:
    letters = [char for char in text if char.isalpha() and char.upper() != char.lower()]
    return len(letters) >= 12 and sum(char.isupper() for char in letters) >= len(letters) * 0.8


def _mixes(text: str) -> bool:
    if _INDIAN_LETTER.search(text):
        return len(_LATIN_WORD.findall(text)) >= 2
    return len(_ENGLISH.findall(text)) >= 2 and len(_HINGLISH.findall(text)) >= 2


def hard(turns: Sequence[Turn], last: str | None, *, again: bool = False) -> str | None:
    """Why this message goes to the stronger model, or None: the everyday one answers."""
    if again:
        return "another"
    raw = last or ""
    text = raw.casefold().replace("’", "'")
    if _UNSURE.search(text) or _shouts(raw) or _ANNOYED.search(text):
        return "tone"
    if _two_questions(text):
        return "two_questions"
    if _mixes(text):
        return "languages"
    return "long_talk" if len(turns[-HISTORY:]) >= LONG_TALK else None
