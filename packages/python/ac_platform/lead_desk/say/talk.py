"""A practice talk held against the approved answers, by rule alone (check.py): each price,
total, day and promise the seller said, with their own words and what is approved beside it.

What can't be read is "unsure", never wrong. A price allowed for one lead has no place in here:
a practice buyer pays what everybody pays."""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Final

from ac_platform.lead_desk.say.check import Known, Mark, check, pieces_in

PRODUCT: Final = "product:"


@dataclass(frozen=True, slots=True)
class Said:
    """One thing the seller said about the company."""

    kind: str
    state: str
    #: Their own words.
    said: str
    #: What is approved: the short right thing, else the founder's answer.
    approved: str
    question: str
    #: It belongs to a must-know, or is a price on the products page.
    must: bool


def _said(mark: Mark, must: Collection[str]) -> Said:
    first = mark.sources[0] if mark.sources else None
    return Said(
        mark.kind,
        mark.state,
        mark.said,
        mark.should or (first.answer if first else ""),
        first.question if first else "",
        any(one.key in must or one.key.startswith(PRODUCT) for one in mark.sources),
    )


def facts_of(
    turns: Iterable[tuple[str, str]],
    known: Known,
    must: Collection[str] = (),
    today: date | None = None,
) -> tuple[Said, ...]:
    """What the seller said in the talk, oldest first. The same words twice are one thing."""
    out: list[Said] = []
    asked, pieces = "", None
    for who, words in turns:
        if who != "seller":
            asked, pieces = words, pieces_in(words, known) or pieces
            continue
        out += [
            _said(mark, must)
            for mark in check(words, known, asked=asked, pieces=pieces, today=today)
        ]
        pieces = pieces_in(words, known) or pieces
    return tuple(dict.fromkeys(out))


def again(facts: Iterable[Said]) -> bool:
    """One wrong must-know, and the talk is practised once more."""
    return any(one.must and one.state == "wrong" for one in facts)


# ----- the buyer's side -------------------------------------------------------------------------

_SENTENCE: Final = re.compile(r"[^.!?।\n]*(?:\.(?=\d)[^.!?।\n]*)*[.!?।\n]*")
_SHORT: Final = re.compile(r"(?:₹|rs|inr|dr|no)\.\s*$", re.IGNORECASE)
# The buyer asks, bargains or speaks of their own side: no word about the company.
_OWN: Final = re.compile(
    r"\?|(?<!\w)(?:i|i'm|i'll|my|me|we|our|us|budget|give|make|reduce|lower|need|want|other|others|"
    r"another|elsewhere|cheaper|too|if|can|could|will you|"
    r"mujhe|muzhe|mera|meri|hum|humein|hame|hamara|kam|karo|kar|do|dijiye|chahiye|agar|"
    r"mala|mazha|majha|amhala|amcha|aamhi|amhi|kami|kara|dya|pahije|dusre|dusra|dusrikade|"
    r"मुझे|मेरा|मेरी|हम|हमें|हमारा|कम|करो|दो|दीजिए|चाहिए|अगर|"
    r"मला|माझा|माझी|आम्हाला|आमचा|आम्ही|कमी|करा|द्या|पाहिजे|दुसरे|दुसरीकडे)(?!\w)",
    re.IGNORECASE,
)


def _sentences(text: str) -> list[str]:
    out: list[str] = []
    for part in _SENTENCE.findall(text):
        if not part:
            continue
        if out and _SHORT.search(out[-1]):
            out[-1] += part
        else:
            out.append(part)
    return out


def only_a_buyer(reply: str, known: Known, told: Sequence[str] = ()) -> str:
    """The buyer's words without a sentence that names a price, a day or a promise of the
    company's which nobody approved and the seller didn't say. Empty when nothing is left."""
    heard = " ".join(told)
    kept = []
    for sentence in _sentences(reply):
        bad = [
            mark
            for mark in check(sentence, known)
            if mark.state == "wrong" and not _heard(mark.said, heard)
        ]
        if not bad or _OWN.search(sentence):
            kept.append(sentence)
    return "".join(kept).strip()


def _heard(said: str, talk: str) -> bool:
    """The seller named these numbers themselves: a buyer may say them back."""
    numbers = re.findall(r"\d+", said.replace(",", ""))
    return bool(numbers) and set(numbers) <= set(re.findall(r"\d+", talk.replace(",", "")))


__all__ = ["Said", "again", "facts_of", "only_a_buyer"]
