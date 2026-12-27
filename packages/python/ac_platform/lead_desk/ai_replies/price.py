"""The price asked again, where the AI leads and may say no amount. Who asks a second time has had
"that isn't written here" already: the same words a second time are no answer, and "somebody will
write" is said once in a chat at most. What is said the second time is why no figure stands here,
as far as the facts tell it, and the way on which they do hear it: the call.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Sequence
from typing import Final, Protocol

from ac_platform.lead_desk.ai_replies import intent

# Our words about the price, in whatever way they say that it isn't here.
OF_PRICE: Final = re.compile(
    r"price|rate\b|cost|charge|fees?\b|kimm?at|kharch|keemat|paise|कीमत|क़ीमत|किंमत|खर्च|ख़र्च|"
    r"रेट|फी|फ़ीस|दाम|"
    r"प्राइस|प्राईस|पैसे|discount|डिस्काउंट|छूट|सवलत",
    re.IGNORECASE,
)
# Where such a sentence is about ours: that none stands here, or where it is told.
_OURS: Final = re.compile(
    r"\b(?:here|exact|our|yahan|ithe|nakki|hamar\w+|a+mch\w+|consultation|free|team)\b|यहाँ|यहां|"
    r"इथे|नक्की|हमार\S*|आमच\S*|मोफत|मुफ्त|फ्री|टीम",
    re.IGNORECASE,
)


def of_ours(sentence: str) -> bool:
    return bool(OF_PRICE.search(sentence) and _OURS.search(sentence))


# So many of the words of a sentence stand in an earlier one: it says the same.
ALIKE: Final = 0.7


class Turn(Protocol):
    @property
    def direction(self) -> str: ...
    @property
    def text(self) -> str: ...
    @property
    def person(self) -> bool: ...


def asks(text: str | None) -> bool:
    """They ask what it costs, or for less."""
    said = text or ""
    return (intent.asks_price(said) and not intent.only_costly(said)) or intent.bargains(said)


def _before(turns: Sequence[Turn]) -> Sequence[Turn]:
    """The chat up to our last words: what waits now is left out."""
    last = max((n for n, turn in enumerate(turns) if turn.direction == "out"), default=-1)
    return turns[: last + 1]


def times(turns: Sequence[Turn]) -> int:
    """How often they asked for it before what waits now, and had an answer: some messages in a
    row are one time."""
    count, asked = 0, False
    for turn in _before(turns):
        if turn.direction == "in":
            asked = asked or asks(turn.text)
        elif asked:
            count, asked = count + 1, False
    return count


def told(turns: Sequence[Turn]) -> list[str]:
    """What stands in this chat about the price in our words, sentence by sentence."""
    return [
        sentence.strip()
        for turn in _before(turns)
        if turn.direction == "out"
        for sentence in intent.sentences(turn.text)
        if "?" not in sentence and OF_PRICE.search(sentence)
    ]


def _stems(sentence: str) -> frozenset[str]:
    words = re.findall(r"[^\W\d_][\w\u0900-\u097f]*", intent.plain(sentence))
    return frozenset(word[:5] for word in words if len(word) > 2)


def said_again(reply: str, turns: Sequence[Turn]) -> bool:
    """A sentence about the price that says what one of ours said before."""
    before = [stems for one in told(turns) if len(stems := _stems(one)) >= 4]
    for sentence in intent.sentences(reply):
        now = _stems(sentence)
        if "?" in sentence or len(now) < 4 or not OF_PRICE.search(sentence):
            continue
        if any(len(now & one) >= ALIKE * min(len(now), len(one)) for one in before):
            return True
    return False


def without(reply: str, *, but: str = "") -> str:
    """The reply without what it says about the price: the program says that part. ``but``: a
    sentence with one of the numbers they named stays, when it is no price line of ours."""
    named = set(re.findall(r"\d{2,}", but))
    return "".join(
        one
        for one in intent.sentences(reply)
        if not (OF_PRICE.search(one) or intent.promises(one) or _NO_FIGURE.search(one))
        or (named & set(re.findall(r"\d{2,}", one)) and not intent.promises(one))
    ).strip()


_NO_FIGURE: Final = re.compile(
    r"\b(?:figure|amount|number) (?:here|isn't|is not|stands)|\b(?:aakda|akda)\b|आकडा|"
    r"आंकड़ा|रक्कम|रकम",
    re.IGNORECASE,
)


def without_again(reply: str, turns: Sequence[Turn]) -> str:
    """The reply without the sentences that say it again."""
    kept = [one for one in intent.sentences(reply) if not said_again(one, turns)]
    return "".join(kept).strip()


# What the company wrote: in a talk they look at the business, and it shows what that one needs.
_A_TALK: Final = re.compile(
    r"\b(?:consultations?|calls?|meetings?|visits?|demos?|talk|1-1|site survey)\b|सल्ला|सलाह|"
    r"कॉल|मीटिंग|भेट",
    re.IGNORECASE,
)
_WHAT_IT_NEEDS: Final = re.compile(
    r"what (?:it|they|you|your \w+|the \w+|their \w+(?: \w+){0,3}|each \w+|every \w+) "
    r"(?:really )?(?:needs?|gets?)|"
    r"depends? on|(?:is|are) (?:decided|settled|worked out)|according to|as per|based on|"
    r"(?:zaroorat|jarurat|zarurat|garaj)\w*|ज़रूरत|जरूरत|गरज",
    re.IGNORECASE,
)
_THEIR_TEAM: Final = re.compile(
    r"\b(?:your|their) (?:\w+ )?team\b|(?:aapki|tumchi) team|(?:आपकी|तुमची) टीम", re.IGNORECASE
)


def goes_by(known: str) -> str | None:
    """What the company's own words say it depends on: "team" (theirs, and what they need),
    "needs", or None, when they say nothing of the kind and a person answers. A line that also
    names an amount tells its own price and is no reason to wait for a call."""
    lines = [one for one in re.split(r"(?<=[.!?\u0964])\s+|\n+", known) if one.strip()]
    # "Book a free talk. They tell us about their work and hear what they need": two are one.
    both = (f"{before} {one}" for before, one in zip(["", *lines], lines, strict=False))
    if not any(
        not intent.money(one) and _A_TALK.search(one) and _WHAT_IT_NEEDS.search(one) for one in both
    ):
        return None
    # "They tell us about their team; we tell them what their system needs": one thought, maybe
    # in two lines.
    talks = [
        line
        for line in re.split(r"\n+", known)
        if _THEIR_TEAM.search(line) and _WHAT_IT_NEEDS.search(line)
    ]
    return "team" if talks else "needs"


# They never saw "the facts": "ye facts me nahi hai" is a word from behind the counter.
_BEHIND: Final = re.compile(
    r"\b(?:the|my|our|given|business) facts\b|\bfacts? (?:me|mein|mai|madhe|madhye|ke|nusar)\b|"
    r"(?:फैक्ट्स?|फॅक्ट्स?|तथ्यों) ?(?:में|मध्ये|के)",
    re.IGNORECASE,
)


def speaks_of_facts(reply: str) -> bool:
    return bool(_BEHIND.search(reply))


FACTS: Final = 'speaks of "the facts", which they never saw. Say it in your own plain words'
SAME: Final = (
    "says about the price what this chat holds already. Say it another way: why no figure stands "
    "here as the facts tell it, what they do get, and the call as the way to the price"
)


def line(turns: Sequence[Turn], now: Iterable[str]) -> str | None:
    """What the model is told when they ask again: that part is the program's (``service``)."""
    now = list(now)
    if not any(map(asks, now)) or not (count := times(turns)) or not told(turns):
        return None
    amount = (
        " Whether the amount they name will do can't be settled here: say just that in one short "
        "sentence, neither yes nor no."
        if any(re.search(r"\d", text) for text in now)
        else ""
    )
    said = json.dumps(told(turns)[-4:], ensure_ascii=False)
    return (
        f"They ask about the price for the {'second' if count == 1 else 'third'} time or more, and "
        f"had this: {said}. When and why the price is told is added under your words: write "
        f"nothing about it yourself, and not that somebody will write.{amount} Answer what else "
        "they wrote, about their own case, in one or two short sentences without a question; "
        "where nothing else is there, one short kind sentence."
    )
