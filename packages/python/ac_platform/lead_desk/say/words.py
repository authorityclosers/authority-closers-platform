"""The short line of an answer, and a question without the buyer in it. Pure."""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Final

from ac_platform.ask_dipak.founders_brain_match import _STOP, _apart, _skeleton, _sound

#: What a seller may always say while the founder hasn't answered yet.
SAFE_LINE: Final = "I will confirm with our founder and message you."
_LONGEST: Final = 200
_SAY: Final = re.compile(
    r"(?:^|\n|\.\s)\s*(?:say|tell them|you say|bolo|kaho|sanga|म्हणा|सांगा|कहो|बोलो)\s*[:\-–]\s*"
    r"([^\n]{3,})",
    re.IGNORECASE,
)
_QUOTED: Final = re.compile(r"[\"“«]([^\"”»]{8,200})[\"”»]")
_FIRST: Final = re.compile(r"^(.{8,}?[.!?।])(?:\s|$)", re.DOTALL)
_MAIL: Final = re.compile(r"[\w.+\-]+@[\w\-]+(?:\.[\w\-]+)+")
_LINK: Final = re.compile(r"(?:https?://|www\.|wa\.me/)\S+", re.IGNORECASE)
_PHONE: Final = re.compile(r"(?<![\w₹])\+?[\d०-९](?:[\s\-().]*[\d०-९]){7,14}(?!\w)")
CUSTOMER: Final = "the customer"


def line_of(answer: str) -> str | None:
    """One line to say, in the founder's own words: what the answer puts in quotes or behind
    "Say:", else its first sentence. None where that is the whole answer already."""
    text = answer.strip()
    said = _SAY.search(text)
    quoted = _QUOTED.search(text)
    first = _FIRST.match(text)
    line = said[1] if said else quoted[1] if quoted else first[1] if first else text.split("\n")[0]
    line = " ".join(line.split()).strip('"“”«» ')
    if not line or line == " ".join(text.split()) or len(line) > _LONGEST:
        return None
    return line


_TITLE: Final = r"mr|mrs|ms|miss|dr|shri|shree|smt|श्री|श्रीमती|डॉ"
_JOINED: Final = (
    r"ji|jee|sir|madam|ma'?am|saheb|sahab|sahib|saab|bhai|bhau|bhaiya|bhaiyya|dada|didi|tai|ben|"
    r"behen|anna|kaka|uncle|aunty|जी|सर|मॅडम|मैडम|साहेब|साहब|भाई|भाऊ|भैया|दादा|दीदी|ताई|बेन|काका"
)
# "Kiranla", "Kiran's", "किरणला", "किरणने".
_ENDS: Final = (
    r"'?s|la|ne|cha|chi|che|chya|ko|ka|ki|ke|se|la|sathi|"
    r"ंना|ांना|ंनी|ंचा|ंची|ंचे|ंच्या|ंसाठी|ंकडून|ला|ने|नी|चा|ची|चे|च्या|ना|को|का|की|के|से|साठी|कडून|कडे"
)
_TAIL: Final = rf"(?:(?:{_JOINED}))?(?:{_ENDS})?"
_WORD: Final = re.compile(r"[\u0900-\u097f]+|[a-z][a-z'’]*", re.IGNORECASE)
#: Everyday words that sound like a name in the other script: "असा" and "Asha".
_NO_NAME: Final = frozenset(["असा", "अशा", "असे", "मन", "मान", "माना", "दिन", "सारा", "सारी", "नीट"])


def _cut(text: str, part: str) -> str:
    """One name out of the text, with what is said before, behind and joined to it."""
    tail = rf"(?:(?:\s+|-)?(?:{_JOINED}))?(?:{_ENDS})?"
    return re.sub(
        rf"(?<!\w)(?:(?:{_TITLE})\.?\s+)?{re.escape(part)}{tail}(?![\w\u0900-\u097f])",
        CUSTOMER,
        text,
        flags=re.IGNORECASE,
    )


def _same_name(word: str, name: str) -> bool:
    """One name in the two scripts: "किरण" and "Kiran"."""
    if (word >= "\u0900") == (name >= "\u0900"):
        return False
    one, two = _sound(word), _sound(name)
    return one == two or (
        len(_skeleton(word)) >= 4 and _skeleton(word) == _skeleton(name) and _apart(one, two) <= 1
    )


def _in_script(text: str, parts: Iterable[str]) -> str:
    """The name written in the other script goes too."""
    names = [part.lower() for part in parts]

    def swap(found: re.Match[str]) -> str:
        word = found.group()
        low = word.lower()
        forms = {low, *(re.sub(rf"{tail}$", "", low) for tail in (_TAIL, rf"(?:{_ENDS})"))}
        known = any(
            _same_name(form, name)
            for form in forms
            if len(form) >= 2 and form not in _STOP and form not in _NO_NAME
            for name in names
        )
        return CUSTOMER if known else word

    return _WORD.sub(swap, text)


def nameless(
    question: str,
    names: Iterable[str | None],
    phones: Iterable[str | None] = (),
    companies: Iterable[str | None] = (),
) -> str:
    """A question without the buyer: their name, number, address and links are taken out before
    it goes, since the answer may be one for the whole team. A company's name goes only as a
    whole: its words are everyday ones."""
    text = _LINK.sub(" ", _MAIL.sub(" ", question))
    text = _PHONE.sub(" ", text)
    for phone in phones:
        digits = re.sub(r"\D", "", phone or "")
        if len(digits) >= 6:
            text = re.sub(r"\D{0,3}".join(digits[-10:]), " ", text)
    parts: set[str] = set()
    single: set[str] = set()
    for name in names:
        whole = " ".join((name or "").split())
        if len(whole) >= 3:
            parts.add(whole)
            single |= {
                word
                for word in re.split(r"[\s.]+", whole)
                if len(word) >= 3 and word.lower() not in _STOP
            }
    for name in companies:
        whole = " ".join((name or "").split())
        if len(whole) >= 3 and whole.lower() not in _STOP:
            parts.add(whole)
    for part in sorted(parts | single, key=len, reverse=True):
        text = _cut(text, part)
    text = _in_script(text, single)
    again = re.escape(CUSTOMER)
    text = re.sub(
        rf"(?<!\w)(?:(?:{_TITLE})\.?\s+)?{again}(?:[\s-]+(?:{_JOINED})(?:{_ENDS})?"
        r"(?![\w\u0900-\u097f]))?",
        CUSTOMER,
        text,
        flags=re.IGNORECASE,
    )
    text = re.sub(rf"{again}(?:[\s,]+{again})+", CUSTOMER, text)
    text = re.sub(r"\s+([,.?!।])", r"\1", " ".join(text.split())).strip(" ,;:-")
    return text[:1].upper() + text[1:]
