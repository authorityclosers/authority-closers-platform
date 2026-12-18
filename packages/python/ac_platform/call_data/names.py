"""Whose name a call says: our own people's, or the prospect's.

Pure. A model sometimes takes the salesperson's own introduction, or the prospect asking
"what is your name?", for the prospect's name. Names are compared by how they sound, so
the spellings of one name (Deepak and Dipak, Pooja and Puja) and the two scripts a call
is written in are one key.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

_VOWELS = "a a i i u u ri e ai o au o e"
_INDEPENDENT = dict(zip("अआइईउऊऋएऐओऔऑॲ", _VOWELS.split(), strict=True))
_SIGNS = dict(zip("ािीुूृेैोौॉॅ", _VOWELS.split()[1:], strict=True))
_LETTERS = "k kh g gh n ch chh j jh n t th d dh n t th d dh n p ph b bh m y r l l v sh sh s h"
_CONSONANTS = dict(zip("कखगघङचछजझञटठडढणतथदधनपफबभमयरलळवशषसह", _LETTERS.split(), strict=True))
_VIRAMA = "\u094d"
_NASAL = "\u0901\u0902"  # chandrabindu, anusvara
# One spelling for each sound, in this order.
_SOUNDS = tuple(
    (re.compile(pattern), sound)
    for pattern, sound in (
        ("ee", "i"),
        ("oo", "u"),
        ("ph", "f"),
        ("th", "t"),
        ("ck|q", "k"),
        ("w", "v"),
        ("z", "j"),
        ("au|ou", "o"),
        (r"(.)\1+", r"\1"),
        ("y$", "i"),
    )
)
_SPLIT = re.compile(r"[\s.,/()\-।]+")


def _latin(word: str) -> str:
    """Devanagari in English letters as it sounds; a word's last consonant has no "a"."""
    out: list[str] = []
    bare = False  # the last letter is a consonant still carrying its own "a"
    for letter in unicodedata.normalize("NFKD", word.casefold()):
        if letter in _SIGNS:
            out.append(_SIGNS[letter])
        elif letter in _CONSONANTS or letter in _INDEPENDENT or letter in _NASAL:
            if bare:
                out.append("a")
            out.append(_CONSONANTS.get(letter) or _INDEPENDENT.get(letter) or "n")
        elif letter != _VIRAMA:
            if not unicodedata.combining(letter):
                out.append(letter)
            continue
        bare = letter in _CONSONANTS
    return "".join(out)


def _key(word: str) -> str:
    key = re.sub("[^a-z]", "", _latin(word))
    for pattern, sound in _SOUNDS:
        key = pattern.sub(sound, key)
    return key


def _keys(text: str) -> list[str]:
    return [key for word in _SPLIT.split(text) if (key := _key(word))]


_TITLES = frozenset(_keys("ji sir madam maam mam mr mrs ms shri smt dr saab sahab bhai सर मैडम"))


def name_keys(name: str | None) -> list[str]:
    """A name's words by sound, without "ji", "sir" or "Mr"."""
    return [key for key in _keys(name or "") if key not in _TITLES]


def same_person(heard: str | None, own: str | None) -> bool:
    """The heard name is this person's: the same first name, and no word against it.

    "Deepak" and "Deepak Vishwakarma" are Dipak Vishwakarma; "Deepak Sharma" is not
    (customers share first names), and neither is a surname alone.
    """
    said, ours = name_keys(heard), name_keys(own)
    if not said or not ours or said[0] != ours[0]:
        return False
    return set(said) <= set(ours) or (len(ours) > 1 and set(ours) <= set(said))


def is_ours(heard: str | None, team: Iterable[str]) -> bool:
    """The heard name is one of our own people's."""
    return any(same_person(heard, own) for own in team)


# What a name follows when people introduce themselves, in English, Hindi and Marathi (one
# key covers both scripts).
_INTRODUCES = tuple(
    tuple(_keys(words))
    for words in (
        "my name is",
        "this is",
        "i am",
        "i'm",
        "myself",
        "main",
        "mera naam",
        "mi",
        "maze naav",
        "majhe naav",
        "माझं नाव",
    )
)
# Soon after a name these make it somebody else's: "main Amit ji se baat kar raha hoon?"
_SOMEONE_ELSE = _TITLES | frozenset(_keys("se ko ka ke ki शी"))
_SPEAKING = _keys("bol")  # but "main Rohan Acme se bol raha hoon" is an introduction
_PAUSE = ","
_QUOTE = re.compile(r"[?,.।]|[^\s?,.।/()\-]+")


def _words(quote: str) -> list[str]:
    """The line's words by sound, with "?" and "," (any other stop) where they are said."""
    stops = {"?": "?", ",": _PAUSE, ".": _PAUSE, "।": _PAUSE}
    return [word for part in _QUOTE.findall(quote) if (word := stops.get(part) or _key(part))]


def _somebody_elses(after: Sequence[str], reach: int) -> bool:
    """What follows an introduced name says it is the listener's: a question, or "ji", "se"
    and the like before any pause."""
    if "?" in after[: reach + 1]:
        return True
    for at, word in enumerate(after[:reach]):
        if word == _PAUSE:
            return False
        if word in _SOMEONE_ELSE and after[at + 1 : at + 2] != _SPEAKING:
            return True
    return False


def introduces(quote: str, name: str | None) -> bool:
    """Whoever says this line gives this name as their own (its first word is enough:
    a surname is written in too many ways)."""
    said, words = name_keys(name), _words(quote)
    if not said:
        return False
    for marker in _INTRODUCES:
        wanted = [*marker, said[0]]
        for start in range(len(words) - len(wanted) + 1):
            end = start + len(wanted)
            if words[start:end] == wanted and not _somebody_elses(words[end:], len(said) + 1):
                return True
    return False


def own_introduction(
    name: str | None, evidence: Sequence[Mapping[str, Any]], mentions: int, roles: Mapping[str, str]
) -> bool:
    """Every line cited for this name is the salesperson introducing themself.

    Only when the read told the two speakers apart (it names a salesperson and a
    prospect) and every cited line is here to check.
    """
    return (
        bool(evidence)
        and mentions <= len(evidence)
        and "prospect" in roles.values()
        and all(
            roles.get(str(line.get("speaker"))) == "salesperson"
            and introduces(str(line.get("quote") or ""), name)
            for line in evidence
        )
    )
