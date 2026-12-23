"""Whose name a call says: our own people's, or the prospect's; and whose company and city.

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
_STOPS = {"?": "?", ",": _PAUSE, ".": _PAUSE, "।": _PAUSE}


def _words(quote: str) -> list[str]:
    """The line's words by sound, with "?" and "," (any other stop) where they are said."""
    return [word for part in _QUOTE.findall(quote) if (word := _STOPS.get(part) or _key(part))]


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


# ----- our own company and city -----------------------------------------------------------

_FORMS = re.compile(r"\b(?:the|pvt|private|ltd|limited|llp|inc|company)\b\.?", re.IGNORECASE)


def _said(words: str) -> frozenset[str]:
    return frozenset(words.split())


# The words that say whose a company or place is, as they are written in a line.
_US = _said(
    "i i'm im we we're our my myself this here calling"
    " main mera meri mere hum humara humari humare hamara hamari hamare hoon hu hun"
    " mi amhi aamhi amcha amchi amche aamcha aamchi aamche boltoy boltey"
    " मैं मेरा मेरी मेरे हम हमारा हमारी हमारे हूँ हूं"
    " मी आम्ही आमचा आमची आमचे आमचं आमच्या माझा माझी माझे माझं बोलतोय बोलतेय"
    " majha majhi majhe"
)
_THEM = _said(
    "you you're your yours aap aapka aapki aapke aapne tum tumhara tumhari tumhare tumne"
    " tumhi tumcha tumchi tumche tumchya"
    " आप आपका आपकी आपके आपने तुम तुम्हारा तुम्हारी तुम्हारे तुमने"
    " तुम्ही तुमचा तुमची तुमचे तुमच्या"
)
_ASKING = _said("kya kaay क्या काय")  # "kya main Sharma Traders se baat kar raha hoon"
_TOWARDS = _said("with to about regarding")  # "am I speaking with Sharma Traders"
_CALLING = _said("call calling called")  # "I am calling you from Acme"
# What says that we are, work or call from there. "Our engineer will visit Kothrud", "main kal
# Kothrud aa jaunga" and "I have saved Sharma Traders" say where we go and what we do: that is
# the customer's place and company.
_FROM = _said("from based calling")  # before it
_SE = _said("se से")  # right after it
_TALKING = _said("calling speaking here based bol boltoy boltey बोल बोलतोय बोलतेय")  # after it
# "Acme Homes ki taraf se baat kar raha hoon"; "... ki taraf se order aaya" is the customer's.
_BEHALF = {("taraf", "se"), ("तरफ", "से")}
_I_AM = _said("hoon hu hun हूँ हूं")
_BEING = _said("is are am i'm we're")  # "we are Acme Homes"
_BEING_IN = _said("are am i'm we're located")  # "we are in Pune", "located in Pune"
_IN = _said("in at")
_MEIN = _said("mein me mai madhye में मध्ये")  # "hum Pune mein hain"
_ARE = _said("hai hain hoon hu hun aahe aahot ahe ahot है हैं हूँ हूं आहे आहोत")
# "Main kal Kothrud mein hoon": a visit, so the customer's place.
_WHEN = _said(
    "tomorrow today next week monday tuesday wednesday thursday friday saturday sunday"
    " kal aaj parso udya parva agle hafte कल आज परसों उद्या परवा"
)
_PLACE = _said(
    "office branch showroom shop store clinic centre center institute academy"
    " project projects site property ऑफिस कार्यालय शाखा शोरूम दुकान प्रोजेक्ट"
)
_OFFICE = _said("office branch company firm ऑफिस कार्यालय शाखा कंपनी")
_OUR = _said(
    "our my mera meri mere humara humari humare hamara hamari hamare"
    " amcha amchi amche aamcha aamchi aamche"
    " मेरा मेरी मेरे हमारा हमारी हमारे आमचा आमची आमचे आमचं आमच्या"
    " majha majhi majhe माझा माझी माझे माझं"
)


def same_company(heard: str | None, own: str | None) -> bool:
    """The heard company is ours, with or without "Pvt Ltd", compared as people's names are."""
    return same_person(_FORMS.sub(" ", heard or ""), _FORMS.sub(" ", own or ""))


def _frame(word: str) -> str:
    """A word's consonants: enough to find "Nagpur" in a line that writes "नागपुर"."""
    return re.sub("[aeiouyh]", "", _key(word)).replace("c", "k").replace("m", "n")


def _whose(clause: Sequence[str]) -> bool | None:
    """True for ours, False for the customer's, None when these words don't say."""
    theirs = any(
        word in _THEM and (at == 0 or clause[at - 1] not in _CALLING)
        for at, word in enumerate(clause)
    )
    return False if theirs else True if _US & set(clause) else None


def _from_there(before: Sequence[str], after: Sequence[str], reach: int) -> bool:
    """Our words up to the value and after it say that we are, work or call from there."""
    line = {*before, *after}
    pairs = set(zip(before, before[1:], strict=False))
    # "We are in Pune", "located in Baner, Pune", "hum Pune mein hain".
    near = zip(before[-3:], before[-2:], strict=False)
    are_in = any(being in _BEING_IN and word in _IN for being, word in near) or (
        _MEIN & set(after[reach - 1 : reach]) and _ARE & set(after[reach : reach + 1])
    )
    # "Our showroom", "hamara Pune showroom": "our engineer will come to the clinic" is theirs.
    rooms = any(
        (word in _OUR or said[max(at - 1, 0) : at + 1] == ["we", "have"])
        and _PLACE & set(said[at + 1 : at + 3])
        for said in ([*before], [*after])
        for at, word in enumerate(said)
    ) or (_OUR & set(before[-1:]) and _PLACE & set(after[reach - 1 : reach]))
    behalf = _BEHALF & set(zip(after, after[1:], strict=False)) and _I_AM & set(after)
    return bool(
        _FROM & set(before)
        or _SE & set(after[:reach])
        or _TALKING & set(after)
        or (_OUR & line and _OFFICE & line)
        or {"have", "office"} <= line
        or rooms
        or behalf
        or {("work", "for"), ("work", "at")} & pairs
        or _BEING & set(before[-1:])
        or (are_in and not _WHEN & line)
        or ("this", "is") in pairs
    )


def _says_ours(quote: str, value: str | None) -> bool:
    """Our salesperson's line gives this company or place as our own ("I am calling from Acme,
    Pune"), not as the customer's ("aap Nagpur se hain", "Sharma Traders, right?")."""
    line = [
        part.strip("'\"!:;\u201c\u201d\u2026")
        for part in _QUOTE.findall(quote.casefold().replace("\u2019", "'"))
    ]
    named = _keys(value or "") or [""]
    first = named[0]
    at = next((n for n, word in enumerate(line) if first and _key(word) == first), None)
    if at is None:
        frame = _frame(first)
        at = next((n for n, word in enumerate(line) if frame and _frame(word) == frame), len(line))
    after = line[at + 1 :]
    stop = next((n for n, word in enumerate(after) if word in _STOPS), len(after))
    if "?" in after[: max(stop + 1, len(named) + 2)] or _TOWARDS & set(line[max(at - 1, 0) : at]):
        return False
    # Written in a way we can't find ("पुण्यातून" for Pune): the whole line speaks for it.
    rest = after[:stop] if at < len(line) else line
    # Back from the value, a clause at a time, to the first that says whose it is.
    clause: list[str] = []
    before: list[str] = []
    for word in [*reversed(line[:at]), _PAUSE]:
        if word not in _STOPS:
            clause.insert(0, word)
            before.insert(0, word)
            continue
        whose = _whose(clause)
        if whose is not None:
            ours = whose and not _ASKING & set(clause)
            return ours and _from_there(before, rest, len(named))
        if word == "?":
            break
        clause = []
    return _whose(after[:stop]) is True and _from_there([], rest, len(named))


def own_place(
    value: str | None,
    evidence: Sequence[Mapping[str, Any]],
    mentions: int,
    roles: Mapping[str, str],
) -> bool:
    """Every line cited for this company or place is the salesperson giving it as our own;
    known only as in :func:`own_introduction`."""
    return (
        bool(evidence)
        and mentions <= len(evidence)
        and "prospect" in roles.values()
        and all(
            roles.get(str(line.get("speaker"))) == "salesperson"
            and _says_ours(str(line.get("quote") or ""), value)
            for line in evidence
        )
    )
