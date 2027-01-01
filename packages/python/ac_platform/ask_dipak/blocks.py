"""The small set of cards an Ask Dipak answer may hold, checked on the server.

The model never writes HTML or code. It may close an answer with one fenced block,
```sx-<kind>`` with JSON inside. This module reads each block against the closed list
below and writes it again from the checked values only, so what is saved and sent to
the app is ours. A block that does not fit, or a kind nobody knows, becomes its plain
words. The app reads the same list once more (apps/sales-xray-web/app/ask-dipak/
answer-blocks.tsx), and cards live inside the saved text: an old chat reopens the same.

The pattern (data from an allow list, never markup) follows what OpenAI's Apps SDK
guidelines, Google's A2UI (Apache-2.0) and Vercel's json-render (Apache-2.0) describe;
no code of theirs is used.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping
from typing import Any, Final

#: At most this many cards in one answer; a further one becomes words.
MOST = 2
FENCE = re.compile(r"```([\w-]*)[^\S\n]*\n?(.*?)(```|\Z)", re.S)
_MARKUP = re.compile(r"<\s*/?\s*[a-zA-Z!?]|javascript:|https?://|www\.", re.I)
_BLANK = re.compile(r"\[([^\[\]\n]{1,24})\]")


class Misfit(ValueError):
    """The block is not one of ours."""


def _text(value: Any, limit: int) -> str:
    if not isinstance(value, str):
        raise Misfit
    words = " ".join(value.replace("```", "").split())
    if not words or len(words) > limit or _MARKUP.search(words):
        raise Misfit
    return words


def _maybe(data: Mapping[str, Any], key: str, limit: int) -> dict[str, str]:
    return {key: _text(data[key], limit)} if data.get(key) else {}


def _list(value: Any, least: int, most: int) -> list[Any]:
    if not isinstance(value, list) or not least <= len(value) <= most:
        raise Misfit
    return value


def _dict(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise Misfit
    return value


def _options(value: Any, *, graded: bool | None) -> list[dict[str, Any]]:
    options = []
    for item in _list(value, 2, 4):
        option = {"text": item} if isinstance(item, str) else _dict(item)
        options.append(
            {
                "text": _text(option.get("text"), 120),
                **({"correct": True} if option.get("correct") is True else {}),
                **_maybe(option, "why", 240),
            }
        )
    right = sum(1 for option in options if option.get("correct"))
    if right > 1 or (graded is True and right != 1):
        raise Misfit
    return options


def _choices(data: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "question": _text(data.get("question"), 160),
        "options": _options(data.get("options"), graded=None),
    }


def _message(data: Mapping[str, Any]) -> dict[str, Any]:
    text = data.get("text")
    if not isinstance(text, str):
        raise Misfit
    lines = [" ".join(line.split()) for line in text.strip().splitlines()]
    text = "\n".join(lines)
    if not text or len(text) > 700 or _MARKUP.search(text) or "```" in text:
        raise Misfit
    if len(set(_BLANK.findall(text))) > 4:
        raise Misfit
    return {**_maybe(data, "title", 60), "text": text}


def _cards(data: Mapping[str, Any]) -> dict[str, Any]:
    cards = [_dict(card) for card in _list(data.get("cards"), 2, 6)]
    return {
        **_maybe(data, "title", 60),
        "cards": [
            {"title": _text(card.get("title"), 60), "text": _text(card.get("text"), 220)}
            for card in cards
        ],
    }


def _objection(data: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "objection": _text(data.get("objection"), 160),
        "answer": _text(data.get("answer"), 420),
        **_maybe(data, "why", 200),
    }


def _number(value: Any, least: float, most: float) -> float | int:
    if isinstance(value, bool) or not isinstance(value, int | float) or not least <= value <= most:
        raise Misfit
    return int(value) if float(value).is_integer() else round(float(value), 2)


def _price(data: Mapping[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {**_maybe(data, "title", 60)}
    if data.get("price") is not None:
        out["price"] = _number(data["price"], 1, 1_000_000_000)
    if data.get("discount") is not None:
        out["discount"] = _number(data["discount"], 0, 50)
    if data.get("months") is not None:
        months = _number(data["months"], 1, 60)
        if not isinstance(months, int):
            raise Misfit
        out["months"] = months
    return out


def _lesson(data: Mapping[str, Any]) -> dict[str, Any]:
    return {"id": _text(data.get("id"), 12), **_maybe(data, "title", 200)}


def _quiz(data: Mapping[str, Any]) -> dict[str, Any]:
    questions = [_dict(item) for item in _list(data.get("questions"), 2, 4)]
    return {
        **_maybe(data, "title", 60),
        "questions": [
            {
                "question": _text(item.get("question"), 160),
                "options": _options(item.get("options"), graded=True),
            }
            for item in questions
        ],
    }


def _table(data: Mapping[str, Any]) -> dict[str, Any]:
    columns = [_text(cell, 40) for cell in _list(data.get("columns"), 2, 3)]
    rows = []
    for item in _list(data.get("rows"), 1, 6):
        row = _dict(item)
        cells = _list(row.get("cells"), len(columns), len(columns))
        rows.append(
            {"label": _text(row.get("label"), 40), "cells": [_text(cell, 120) for cell in cells]}
        )
    return {**_maybe(data, "title", 60), "columns": columns, "rows": rows}


def _script(data: Mapping[str, Any]) -> dict[str, Any]:
    lines = [_dict(line) for line in _list(data.get("lines"), 1, 8)]
    return {
        **_maybe(data, "title", 60),
        "lines": [
            {
                "who": "buyer" if line.get("who") == "buyer" else "you",
                "text": _text(line.get("text"), 300),
            }
            for line in lines
        ],
    }


#: Every card there is. The app's own confirm card is not here: a model cannot ask for it.
KINDS: dict[str, Callable[[Mapping[str, Any]], dict[str, Any]]] = {
    "choices": _choices,
    "message": _message,
    "cards": _cards,
    "objection": _objection,
    "price": _price,
    "lesson": _lesson,
    "quiz": _quiz,
    "table": _table,
    "script": _script,
}

_TIMES = {
    "k": 1_000,
    "hazaar": 1_000,
    "hazar": 1_000,
    "hajar": 1_000,
    "thousand": 1_000,
    "हजार": 1_000,
    "हज़ार": 1_000,
    "lakh": 100_000,
    "lac": 100_000,
    "लाख": 100_000,
    "crore": 10_000_000,
    "cr": 10_000_000,
    "l": 100_000,
    "करोड़": 10_000_000,
    "कोटी": 10_000_000,
}
_SAID = re.compile(
    # A letter alone counts only where the word ends: "1.5L", not "3 leads".
    r"(\d[\d,]*(?:\.\d+)?)\s*("
    + "|".join(
        word + (r"(?![a-z])" if len(word) < 3 else "")
        for word in sorted(_TIMES, key=len, reverse=True)
    )
    + r")?",
    re.I,
)


#: Months and small discounts are often said in words: "in three parts", "teen hisse".
_COUNTS = {
    2: "two do don दो दोन",
    3: "three teen tin तीन",
    4: "four char chaar चार",
    5: "five paanch panch पाँच पांच पाच",
    6: "six chhe chah saha छह छः सहा",
    7: "seven saat सात",
    8: "eight aath आठ",
    9: "nine nau नौ नऊ",
    10: "ten das daha दस दहा",
    12: "twelve barah bara बारह बारा",
    15: "fifteen pandrah pandhra पंद्रह पंधरा",
    20: "twenty bees vis बीस वीस",
}
_COUNT_OF = {word: number for number, names in _COUNTS.items() for word in names.split()}


def numbers_in(text: str) -> set[float]:
    """The amounts a seller wrote: ``45,000``, ``45k``, ``1.5 lakh``, ``45 हजार``, ``three``."""
    found = {
        float(_COUNT_OF[word])
        for word in re.split(r"[\s,.!?;:()/%–—-]+", text.lower())
        if word in _COUNT_OF
    }
    for digits, times in _SAID.findall(text):
        number = float(digits.replace(",", ""))
        found.add(number)
        if times:
            found.add(round(number * _TIMES[times.lower()], 2))
    return found


def _strings(value: Any) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, list):
        return [text for item in value for text in _strings(item)]
    if isinstance(value, dict):
        return [text for key, item in value.items() if key != "id" for text in _strings(item)]
    return []


def _loose(body: str) -> str:
    """The words of a block that did not fit; markup and links are never kept."""
    try:
        found = _strings(json.loads(body))
    except ValueError:
        # Each string in turn, so that a name's closing quote never opens the next one.
        named = re.findall(r'"((?:[^"\\]|\\.)*)"(\s*:)?', body)
        found = [text for text, colon in named if not colon] if "{" in body else [body]
    kept = [" ".join(text.replace("```", "").split()) for text in found]
    return "\n".join(text for text in kept if text and not _MARKUP.search(text))[:1500]


def words(kind: str, data: Mapping[str, Any]) -> str:
    """A card as a person would say it: for the thread's memory and for a plain reader."""
    if kind == "lesson":
        return str(data.get("title", ""))
    if kind == "price":
        named = (("price", "Price"), ("discount", "Discount %"), ("months", "Months"))
        return ", ".join(f"{label}: {data[key]}" for key, label in named if key in data)
    if kind == "script":
        return "\n".join(f"{line['who']}: {line['text']}" for line in data["lines"])
    if kind == "table":
        head = " | ".join(data["columns"])
        rows = [f"{row['label']}: {' | '.join(row['cells'])}" for row in data["rows"]]
        return "\n".join([head, *rows])
    return "\n".join(_strings(dict(data)))


def _each(value: Any, clean: Callable[[str], str]) -> Any:
    """The same card with every text of it cleaned like the words around it."""
    if isinstance(value, str):
        text = clean(value)
        if not text:
            raise Misfit
        return text
    if isinstance(value, list):
        return [_each(item, clean) for item in value]
    if isinstance(value, dict):
        return {key: item if key == "id" else _each(item, clean) for key, item in value.items()}
    return value


def _read(
    kind: str,
    body: str,
    *,
    lessons: Mapping[str, Any] | None,
    said: str | None,
    clean: Callable[[str], str] = str.strip,
) -> dict[str, Any]:
    if kind not in KINDS or len(body) > 6000:
        raise Misfit
    try:
        data: dict[str, Any] = _each(KINDS[kind](_dict(json.loads(body))), clean)
    except (ValueError, TypeError, RecursionError):
        raise Misfit from None
    if kind == "lesson" and lessons is not None:
        # Only a lesson this very answer was given; its title is the library's.
        lesson = lessons.get(data["id"])
        if lesson is None:
            raise Misfit
        data = {"id": data["id"], "title": str(lesson.get("title", ""))[:200]}
    if kind == "price" and said is not None:
        # A price, a discount and the months are the seller's to name. What nobody said is
        # left out: the card starts empty, at no discount and one payment.
        named = numbers_in(said)
        data = {
            key: value
            for key, value in data.items()
            if key not in ("price", "discount", "months") or value in named
        }
    return data


#: A line about the card itself: the model talking to itself.
_ABOUT_CARDS: Final = re.compile(r"\bsx-\w+|\bfence|\bJSON\b|^</?\w+/?>$", re.I)


def _bare_kind(line: str) -> str | None:
    """The kind of a card that came without its three backticks, by the names in it."""
    if not line.startswith("{") or not line.endswith("}"):
        return None
    try:
        names = set(_dict(json.loads(line)))
    except (ValueError, RecursionError):
        return None
    if {"id"} <= names <= {"id", "title"}:
        return "lesson"
    for name, kind in (
        ("options", "choices"),
        ("cards", "cards"),
        ("objection", "objection"),
        ("questions", "quiz"),
        ("rows", "table"),
        ("lines", "script"),
        ("price", "price"),
    ):
        if name in names:
            return kind
    return "message" if {"text"} <= names <= {"text", "title"} else None


#: A first sentence that speaks about the request instead of answering it.
_ASIDE: Final = re.compile(
    r"\s*(?:the (?:user|seller) (?:wants|asks|asked|is asking|needs|would like)\b"
    r"|(?:an? )?(?:quiz|choices|message|script|lesson|table|price|objection) card"
    r" (?:fits|is|works)\b"
    r"|(?:an? )?quiz is (?:allowed|requested|appropriate)\b|(?:use|using) sx-"
    r"|the reply language is\b|reply in (?:english|hindi|marathi|hinglish)\b"
    r"|y[ea]h? ek (?:quiz|test) k[aei] request\b)[^\n]*?(?:[.!?](?=\s)|(?=\n)|$)",
    re.I,
)


#: Words of our own instructions: a sentence with them answers no seller.
_OURS: Final = re.compile(
    r"\b(?:system rules|(?:the )?user's instructions?|card text|lesson codes|approved_lessons"
    r"|(?:the )?whole (?:answer|reply) (?:is|in|must|should)\b|the question is in (?:english|hindi"
    r"|marathi|hinglish)|i (?:should|must|need to) (?:reply|answer|write) in (?:english|hindi"
    r"|marathi|hinglish))",
    re.I,
)


def _answer_only(text: str) -> str:
    """The answer without the sentences before it in which the model talks to itself."""
    rest = text
    while match := _ASIDE.match(rest):
        rest = rest[match.end() :]
    first, gap, more = rest.partition("\n\n")
    if gap and "```" not in first and _OURS.search(first):
        said = re.split(r"(?<=[.!?])\s+", first)
        last = max((at for at, one in enumerate(said) if _OURS.search(one)), default=-1)
        rest = " ".join(said[last + 1 :]) + gap + more
    return rest if rest.strip() else text


def _fenced(text: str) -> str:
    """A card written without its backticks gets them back, and what the model says to itself
    about cards goes."""
    out: list[str] = []
    at = 0
    for match in [*FENCE.finditer(text), None]:
        between = text[at : match.start() if match else len(text)]
        lines = between.split("\n")
        kinds = [_bare_kind(line.strip()) for line in lines]
        if any(kinds):
            lines = [
                f"```sx-{kind}\n{line.strip()}\n```" if kind else line
                for line, kind in zip(lines, kinds, strict=True)
                if kind or not _ABOUT_CARDS.search(line.strip())
            ]
        out.append("\n".join(lines))
        if match:
            out.append(match[0])
            at = match.end()
    return "".join(out)


def settle(
    text: str,
    *,
    lessons: Mapping[str, Any],
    said: str,
    clean: Callable[[str], str] = str.strip,
) -> str:
    """The answer as it is saved: ``clean`` words, and only cards from the list above."""
    out: list[str] = []
    at = held = 0
    text = _fenced(_answer_only(text))
    for match in FENCE.finditer(text):
        out.append(clean(text[at : match.start()]))
        at = match.end()
        kind, body, end = match[1].lower(), match[2], match[3]
        if not kind.startswith("sx-"):
            out.append(clean(body))
            continue
        try:
            if not end or held == MOST:
                raise Misfit
            data = _read(kind[3:], body, lessons=lessons, said=said, clean=clean)
            held += 1
            out.append(f"```{kind}\n{json.dumps(data, ensure_ascii=False)}\n```")
        except Misfit:
            out.append(clean(_loose(body)) if end else "")
    out.append(clean(text[at:]))
    return "\n\n".join(part for part in out if part).strip()


def plain(text: str) -> str:
    """The same answer with every card as words. Text without cards is unchanged."""

    def said(match: re.Match[str]) -> str:
        if not match[1].lower().startswith("sx-"):
            return match[0]
        kind = match[1].lower()[3:]
        try:
            return words(kind, _read(kind, match[2], lessons=None, said=None))
        except Misfit:
            return _loose(match[2])

    return FENCE.sub(said, text) if "```" in text else text


#: What the model is told. One card at most, and only when it helps.
RULES = (
    "An answer may end with ONE card, and only when tapping helps more than reading; most "
    "answers need none, and a practice turn never has one. Write the short answer first, then "
    "the card as a fenced block: three backticks, the kind, a new line, JSON, a new line, "
    "three backticks. Do not repeat the card in the text or mention it. Its words follow the "
    "reply language; keep them few. Never put HTML, links or code in it. The kinds:\n"
    'sx-choices {"question":"","options":["",""]} to ask back 2 to 4 short answers the seller '
    "can tap.\n"
    'sx-message {"title":"","text":"Hi [name], ..."} for a message to send to a lead; put up '
    "to 4 blanks in square brackets for what you do not know.\n"
    'sx-cards {"title":"","cards":[{"title":"","text":""}]} for 2 to 6 steps to go through '
    "one by one.\n"
    'sx-objection {"objection":"the buyer\'s words","answer":"what to say","why":""} for one '
    "objection.\n"
    'sx-price {"price":45000,"discount":10,"months":3} to work out a discount or instalments; '
    "only numbers the seller gave, leave the others out.\n"
    'sx-lesson {"id":""} to open one of approved_lessons, by its key; the only place a key may '
    "stand.\n"
    'sx-quiz {"title":"","questions":[{"question":"","options":[{"text":"","correct":true,'
    '"why":""},{"text":"","why":""}]}]} only when asked for a test: 2 or 3 questions, one '
    "correct option each.\n"
    'sx-table {"columns":["",""],"rows":[{"label":"","cells":["",""]}]} to compare 2 or 3 '
    "things."
)

__all__ = ["FENCE", "KINDS", "MOST", "RULES", "numbers_in", "plain", "settle", "words"]
