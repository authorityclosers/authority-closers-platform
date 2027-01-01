"""Sizes as people write them: "500 g", "1 litre", "३ महिने", "a three month course".

A size that stands in a product's own name is part of that name, so the price beside it is the
product's. Any other size beside a price is another quantity. Pure, by rule."""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from decimal import Decimal, InvalidOperation
from typing import Final, NamedTuple

_W: Final = r"[\w\u0900-\u0963\u0970-\u097f]"
_ENDS: Final = r"(?:ां?च[ाीे]|ांच्या|च्या|ला|साठी)?"
#: (what kind of size, how much of its smallest measure, how it is written)
_UNITS: Final[tuple[tuple[str, str, str], ...]] = (
    ("weight", "0.001", r"mg|मिग्रॅ"),
    ("weight", "1", rf"g|gms?|grams?|(?:ग्रॅम|ग्राम|ग्रा){_ENDS}"),
    ("weight", "1000", rf"kgs?|kilos?|kilograms?|(?:किलो(?:ग्रॅम|ग्राम)?|केजी){_ENDS}"),
    ("volume", "1", rf"mls?|millilit(?:re|er)s?|(?:मिली(?:लिटर|लीटर)?|एमएल){_ENDS}"),
    ("volume", "1000", rf"l|lt|lits?|ltrs?|lit(?:re|er)s?(?:ch[aie])?|(?:लिटर|लीटर){_ENDS}"),
    ("time", "1", rf"mins?|minutes?|minits?|मिनट|मिनिट{_W}*"),
    ("time", "60", rf"hrs?|hours?|ghant[aei]|taas|घंट[ाेी]|घंटों|तास{_W}*"),
    ("time", "1440", rf"days?|din|divas|दिन|दिवस{_W}*"),
    ("time", "10080", rf"weeks?|haft[ae]|athavde|हफ्त[ाे]|आठवड{_W}*"),
    ("months", "1", rf"months?|mahin[aei]|mahinya\w*|महिन{_W}*|महीन{_W}*"),
    ("months", "12", rf"years?|yrs?|saal|varsh[ae]?|साल|वर्ष{_W}*"),
    ("length", "1", rf"mm|मिमी{_ENDS}"),
    ("length", "10", rf"cms?|सेमी{_ENDS}"),
    ("length", "1000", rf"mtrs?|met(?:re|er)s?|मीटर{_ENDS}"),
    ("inches", "1", rf"inch(?:es)?|इंच{_ENDS}|इंची"),
    ("inches", "12", rf"feet|foot|ft|(?:फूट|फुट){_ENDS}"),
    ("power", "1", rf"w|watts?|(?:वॅट|वाट){_ENDS}"),
    ("power", "1000", rf"kws?|kilowatts?|(?:किलोवॅट|किलोवाट){_ENDS}"),
    ("horses", "1", r"hp"),
    ("storage", "1", r"gb"),
    ("storage", "1024", r"tb"),
    ("pages", "1", r"pages?|पान[ीें]*"),
    ("sheets", "1", r"sheets?"),
    ("tablets", "1", r"tablets?|capsules?"),
    ("sittings", "1", r"sessions?|class(?:es)?|sittings?|सेशन|क्लास"),
)
_WORDS: Final = {
    word: value
    for value, words in enumerate(
        (
            "one ek एक",
            "two do don दो दोन",
            "three teen tin तीन",
            "four char chaar चार",
            "five paanch panch paach पांच पाँच पाच",
            "six chhe saha छह सहा",
            "seven saat सात",
            "eight aath आठ",
            "nine nau नौ नऊ",
            "ten das daha दस दहा",
        ),
        1,
    )
    for word in words.split()
}
_ANY: Final = "|".join(f"(?P<u{at}>{words})" for at, (_, _, words) in enumerate(_UNITS))
_SIZE: Final = re.compile(
    rf"(?<!{_W})(?<![\d.,₹])(?P<n>\d{{1,3}}(?:,\d{{2,3}})+|\d+(?:\.\d+)?|{'|'.join(_WORDS)})"
    rf"\s*-?\s*(?:{_ANY})(?!{_W})"
)
# "Per litre", "mahine ka", "a month": for so much of it. One letter alone is no unit.
_LONG: Final = "|".join(
    f"(?P<k{at}>{re.sub(r'^[a-z][|]', '', words)})"
    for at, (_, _, words) in enumerate(_UNITS)
    if len(words) > 1
)
_FOR_ONE: Final = re.compile(
    rf"(?<!{_W})(?:(?:per|an?|each|every|one|half|quarter|har|prati|pratyek|ek|aadh[ae]|ardh[ae]|"
    rf"pav|प्रति|प्रत्येक|हर|एक|आध[ाे]|अर्ध[ाे]|पाव)\s+|/\s*)(?:{_LONG})(?!{_W})"
)
_OF_ONE: Final = re.compile(
    rf"(?<!{_W})(?:{_LONG})"
    rf"(?=\s*(?:ka|ke|ki|la|ko|cha|chi|che|mage|के|का|की|को|ला|चा|ची|चे|मागे)(?!{_W}))|"
    rf"(?<!{_W})(?:monthly|weekly|yearly|daily|hourly|mahinya(?:la|cha|chi|che)|"
    rf"(?:महिन्या|दिवसा|आठवड्या|वर्षा|तासा|लिटर|किलो)(?:ला|चा|ची|चे|मागे))(?!{_W})"
)


class Size(NamedTuple):
    start: int
    end: int
    #: The same for "1 kg" and "1000 gm".
    key: str
    kind: str


def _kind(name: str) -> str:
    return "time" if name == "months" else "length" if name == "inches" else name


def sizes(low: str) -> Iterator[Size]:
    """Every size in a text of small letters and plain digits."""
    for found in _SIZE.finditer(low):
        name, factor, _ = _UNITS[int(str(found.lastgroup)[1:])]
        number = found["n"]
        try:
            many = Decimal(_WORDS.get(number) or number.replace(",", ""))
        except InvalidOperation:  # pragma: no cover - the pattern takes numbers only
            continue
        value = (many * Decimal(factor)).normalize()
        yield Size(found.start(), found.end(), f"{name} {value:f}", _kind(name))


def kinds(keys: frozenset[str]) -> frozenset[str]:
    return frozenset(_kind(key.split()[0]) for key in keys)


#: The units a price is counted by (``check``), as kinds of sizes.
_BY: Final = {
    **dict.fromkeys(("kg", "gram", "ton"), "weight"),
    "litre": "volume",
    **dict.fromkeys(("month", "week", "day", "year", "hour"), "time"),
    **dict.fromkeys(("metre", "foot"), "length"),
}


def kinds_of(units: Iterable[str]) -> frozenset[str]:
    return frozenset(_BY[unit] for unit in units if unit in _BY)


def another(low: str, among: frozenset[str]) -> bool:
    """Whether these words speak of so much of something: "per litre", "250 g", "a month"."""
    if any(one.kind in among for one in sizes(low)):
        return True
    for pattern in (_FOR_ONE, _OF_ONE):
        for found in pattern.finditer(low):
            unit = found.lastgroup
            if unit is None or _kind(_UNITS[int(unit[1:])][0]) in among:
                return True
    return False
