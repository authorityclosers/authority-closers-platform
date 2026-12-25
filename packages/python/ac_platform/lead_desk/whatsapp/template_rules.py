"""What a message template may say, and what Meta answers, in plain words.

- ``problems``: Meta's rules checked before a template leaves, so the person hears it here
  and not hours later. The page checks the same while they type
  (``apps/sales-xray-web/app/leads/wa-templates/rules.ts``); both run the cases of
  ``tests/fixtures/whatsapp_template_checks.json``.
- ``blanks``: what each part to fill in stands for (their name, the business, something
  else): as it was written here, or worked out from the words around it.
- ``standing``: Meta's many status words as the few a person needs.
- ``why`` and ``refused``: Meta's reason for a refusal as something to do.

Pure functions; nothing here asks Meta or the database.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from typing import Any, Final

from ac_platform.lead_desk.whatsapp import cloud

BODY_LIMIT: Final[int] = 1024
BUTTON_LIMIT: Final[int] = 25
NAME: Final = "name"
BUSINESS: Final = "business"
OTHER: Final = "other"
MEANINGS: Final[tuple[str, ...]] = (NAME, BUSINESS, OTHER)
LABELS: Final[dict[str, str]] = {NAME: "Their name", BUSINESS: "Your business"}

# ----- before it is sent for approval -----------------------------------------------------

WORDS: Final[dict[str, str]] = {
    "empty": "Write the message first.",
    "long": "Make it shorter: WhatsApp takes 1,024 characters.",
    "braces": "Take out the curly brackets and add the part with its button.",
    "gaps": "Number the parts 1, 2, 3 without a gap.",
    "start": "Begin with a word, like “Hi”. WhatsApp refuses a part to fill in right at the start.",
    "end": "Add a few words after the last part. WhatsApp refuses a part to fill in at the end.",
    "together": "Put a word between the two parts.",
    "many": "Too many parts for so few words. Write a little more.",
    "link": "Write the full web address. WhatsApp refuses short links.",
    "private": "Don't ask for card numbers, passwords or codes. WhatsApp refuses that.",
    "example": "Give an example for each part. WhatsApp reads it when it checks.",
}
_PART: Final[re.Pattern[str]] = re.compile(r"\{\{\d{1,2}\}\}")
_EDGE: Final[str] = r"[\s\W_]*"
_SHORT_LINK: Final[re.Pattern[str]] = re.compile(
    r"(?:^|[\s/(])(?:wa\.me|bit\.ly|tinyurl\.com|t\.co|goo\.gl|cutt\.ly|rb\.gy|is\.gd)(?:/|\b)",
    re.IGNORECASE,
)
_PRIVATE: Final[re.Pattern[str]] = re.compile(
    r"\b(?:cvv|otp|password|(?:card|aadhaar|aadhar|pan|account) (?:number|no\b))", re.IGNORECASE
)


def problems(body: str, example: Sequence[str] = ()) -> list[str]:
    """What Meta would refuse in this body, as keys of ``WORDS``, the first to cure first."""
    text = body.strip()
    if not text:
        return ["empty"]
    found: list[str] = []
    if len(text) > BODY_LIMIT:
        found.append("long")
    rest = _PART.sub("", text)
    if "{" in rest or "}" in rest:
        found.append("braces")
    numbers = sorted({int(part[2:-2]) for part in _PART.findall(text)})
    if numbers and numbers != list(range(1, len(numbers) + 1)):
        found.append("gaps")
    if re.match(_EDGE + r"\{\{\d", text):
        found.append("start")
    if re.search(r"\}\}" + _EDGE + r"$", text):
        found.append("end")
    if re.search(r"\}\}\s*\{\{", text):
        found.append("together")
    if numbers and len(re.findall(r"\S*\w\S*", rest)) < 2 * len(numbers) + 1:
        found.append("many")
    if _SHORT_LINK.search(text):
        found.append("link")
    if _PRIVATE.search(text):
        found.append("private")
    if len([value for value in example if value.strip()]) < len(numbers):
        found.append("example")
    return found


# ----- what each part stands for ----------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Blank:
    means: str
    label: str
    example: str = ""


_GREETS: Final[re.Pattern[str]] = re.compile(
    r"(?:^|[\s,.!])(?:hi|hello|hey|dear|namaste|namaskar|नमस्ते|नमस्कार|प्रिय)[\s,!]*$",
    re.IGNORECASE,
)
_OURS_BEFORE: Final[re.Pattern[str]] = re.compile(
    r"(?:\b(?:from|with|choosing|contacting|visiting|this is|team|joining|thanks,|regards,)"
    r"|[-\u2013\u2014])\s*$",
    re.IGNORECASE,
)
_OURS_AFTER: Final[re.Pattern[str]] = re.compile(
    r"^\s*(?:team\b|से(?=\s|$)|की ओर से|की तरफ से|मधून|कडून|तर्फे|has an offer|has something)",
    re.IGNORECASE,
)
_WHEN_BEFORE: Final[re.Pattern[str]] = re.compile(
    r"\b(?:on|at|by|until|till|before|due|due on)\s*$", re.IGNORECASE
)
_WHEN_LIKE: Final[re.Pattern[str]] = re.compile(
    r"\d\s*(?:am|pm)\b|\d:\d\d|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|tomorrow|today"
    r"|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b",
    re.IGNORECASE,
)
_MONEY_BEFORE: Final[re.Pattern[str]] = re.compile(r"(?:₹|\brs\.?|\binr)\s*$", re.IGNORECASE)
_MONEY_LIKE: Final[re.Pattern[str]] = re.compile(r"^(?:₹|rs\.?\s|inr\s)", re.IGNORECASE)
_TOKEN_NAME: Final[re.Pattern[str]] = re.compile(
    r"^(?:first_?|full_?|customer_?|lead_?|client_?)?name$|^customer$", re.IGNORECASE
)
_TOKEN_OURS: Final[re.Pattern[str]] = re.compile(
    r"business|company|brand|store|shop", re.IGNORECASE
)


# Where the words before a part stop belonging to it: another part, or the sentence.
_BREAK: Final[re.Pattern[str]] = re.compile(r"\{\{[^{}]*\}\}|[,.!?:;*_~\n।]")


def _guess(text: str, token: str, example: str) -> Blank:
    where = re.search(r"\{\{\s*" + re.escape(token) + r"\s*\}\}", text)
    before = text[: where.start()] if where else ""
    after = text[where.end() :] if where else ""
    if _TOKEN_NAME.search(token) or _GREETS.search(before):
        return Blank(NAME, LABELS[NAME], example)
    if _TOKEN_OURS.search(token):
        return Blank(BUSINESS, LABELS[BUSINESS], example)
    if _WHEN_LIKE.search(example) or (not example and _WHEN_BEFORE.search(before)):
        return Blank(OTHER, "Day or time", example)
    if _MONEY_BEFORE.search(before) or _MONEY_LIKE.search(example):
        return Blank(OTHER, "Amount", example)
    if _OURS_BEFORE.search(before) or _OURS_AFTER.search(after):
        return Blank(BUSINESS, LABELS[BUSINESS], example)
    if not token.isdigit():
        words = token.replace("_", " ").strip()
        return Blank(OTHER, words[:1].upper() + words[1:], example)
    near = " ".join(_BREAK.split(before)[-1].split()[-3:])
    return Blank(OTHER, f"What comes after “{near}”" if near else "Detail", example)


def _body(components: Sequence[Any] | None) -> Mapping[str, Any]:
    for component in components or []:
        if isinstance(component, Mapping) and str(component.get("type")).upper() == "BODY":
            return component
    return {}


def _examples(component: Mapping[str, Any], tokens: Sequence[str], where: str) -> list[str]:
    """The examples Meta keeps with a template: a list, or by name."""
    raw = component.get("example")
    raw = raw if isinstance(raw, Mapping) else {}
    named = raw.get(f"{where}_named_params")
    if isinstance(named, list):
        by = {
            str(item.get("param_name")): str(item.get("example") or "")
            for item in named
            if isinstance(item, Mapping)
        }
        return [by.get(token, "") for token in tokens]
    listed = raw.get(where)
    if isinstance(listed, list) and listed and isinstance(listed[0], list):
        listed = listed[0]
    values = [str(value) for value in listed] if isinstance(listed, list) else []
    return [values[i] if i < len(values) else "" for i in range(len(tokens))]


def blanks(components: Sequence[Any] | None) -> list[Blank]:
    """The parts one send fills in, in the order its values come: the message's own, then
    the title's."""
    body = _body(components)
    text = str(body.get("text") or "")
    tokens = cloud.blanks(text)
    kept = body.get("parts")
    out: list[Blank] = []
    if isinstance(kept, list) and len(kept) == len(tokens):
        out = [
            Blank(
                str(part.get("means")) if part.get("means") in MEANINGS else OTHER,
                str(part.get("label") or "Detail")[:60],
                str(part.get("example") or "")[:200],
            )
            for part in kept
            if isinstance(part, Mapping)
        ]
    if len(out) != len(tokens):
        examples = _examples(body, tokens, "body_text")
        out = [_guess(text, token, examples[i]) for i, token in enumerate(tokens)]
    title = cloud.header_component(components)
    if title is not None:
        words = str(title.get("text") or "")
        found = cloud.blanks(words)
        given = _examples(title, found, "header_text")
        out += [_guess(words, token, given[i]) for i, token in enumerate(found)]
    return out


def told(components: Sequence[Any] | None) -> bool:
    """Whether whoever wrote it here said what each part stands for."""
    kept = _body(components).get("parts")
    text = str(_body(components).get("text") or "")
    return isinstance(kept, list) and bool(kept) and len(kept) == len(cloud.blanks(text))


def with_ours(
    components: Sequence[Any], *, parts: Sequence[Blank] | None = None, asked: str | None = None
) -> list[Any]:
    """The components with what only we know, kept on the body: what each part stands for and
    the kind that was asked for."""
    out: list[Any] = []
    for component in components:
        if isinstance(component, Mapping) and str(component.get("type")).upper() == "BODY":
            component = dict(component)
            if parts:
                component["parts"] = [asdict(part) for part in parts]
            if asked:
                component["asked"] = asked
        out.append(component)
    return out


def keep_ours(before: Sequence[Any] | None, after: Sequence[Any]) -> list[Any]:
    """Meta's newest components, with what we knew about the same words."""
    old, new = _body(before), _body(after)
    out: list[Any] = []
    for component in after:
        if component is new and new:
            component = dict(new)
            if old.get("asked"):
                component["asked"] = old["asked"]
            if old.get("parts") and old.get("text") == new.get("text"):
                component["parts"] = old["parts"]
        out.append(component)
    return out


def asked(components: Sequence[Any] | None) -> str | None:
    """The kind that was asked for, when it was made here."""
    return str(_body(components).get("asked") or "") or None


def auto_fits(components: Sequence[Any] | None) -> bool:
    """Whether an automatic message can fill it in: nothing but their name and the business,
    as far as the words tell."""
    known = bool(_body(components).get("parts"))
    return not any(
        part.means == OTHER and (known or part.label in ("Day or time", "Amount"))
        for part in blanks(components)
    )


def cannot_send(components: Sequence[Any] | None) -> str | None:
    """Why this app can't fill the template in, or None when it can."""
    for component in components or []:
        if not isinstance(component, Mapping):
            continue
        kind = str(component.get("type") or "").upper()
        if kind == "HEADER" and str(component.get("format") or "").upper() == "LOCATION":
            return "It sends a place on the map. Send it from WhatsApp Manager."
        if kind in {"CAROUSEL", "LIMITED_TIME_OFFER", "ORDER_DETAILS", "PRODUCT_LIST"}:
            return "It has cards or a countdown. Send it from WhatsApp Manager."
        if kind == "BUTTONS":
            for button in component.get("buttons") or []:
                if not isinstance(button, Mapping):
                    continue
                if "{{" in str(button.get("url") or ""):
                    return "Its link changes for each person. Send it from WhatsApp Manager."
                if str(button.get("type") or "").upper() in {"COPY_CODE", "OTP", "FLOW", "CATALOG"}:
                    return "It has a special button. Send it from WhatsApp Manager."
    return None


# ----- where it stands ---------------------------------------------------------------------

# Meta sends these when an approved template got a warning or came back: it can be sent.
SENDABLE: Final[tuple[str, ...]] = ("APPROVED", "FLAGGED", "REINSTATED", "UNARCHIVED")
WAITING: Final[tuple[str, ...]] = ("PENDING", "IN_APPEAL")
GONE: Final[tuple[str, ...]] = ("DELETED", "PENDING_DELETION")
EDITABLE: Final[tuple[str, ...]] = ("APPROVED", "REJECTED", "PAUSED")


def standing(status: str) -> str:
    word = (status or "").upper()
    if word in SENDABLE:
        return "APPROVED"
    return "PENDING" if word in WAITING else word


# ----- why Meta said no --------------------------------------------------------------------

_WHY: Final[dict[str, str]] = {
    "INVALID_FORMAT": "Something in the way it is written isn't allowed, often a part to fill in"
    " at the start or the end.",
    "TAG_CONTENT_MISMATCH": "The words don't match the language or the kind you picked.",
    "INCORRECT_CATEGORY": "WhatsApp sees this as an offer. Send it as an offer.",
    "PROMOTIONAL": "WhatsApp sees this as an offer. Send it as an offer.",
    "ABUSIVE_CONTENT": "WhatsApp found words that could offend or threaten someone.",
    "SCAM": "WhatsApp thinks it could mislead people. Say who you are and what it is about.",
    "NON_TRANSIENT_ERROR": "WhatsApp couldn't check it. Send it again.",
}
_STANDS: Final[dict[str, str]] = {
    "PAUSED": "Too many people blocked or ignored it, so WhatsApp is resting it for a few hours."
    " It comes back by itself, or change the words.",
    "DISABLED": "Too many people blocked or reported it. WhatsApp won't send it again: write a"
    " new one.",
    "LIMIT_EXCEEDED": "Your WhatsApp account has no room for more messages. Delete one you don't"
    " use.",
    "ARCHIVED": "It wasn't used for a year, so WhatsApp put it away.",
}


def keep_reason(code: str | None, note: str | None) -> str | None:
    """Meta's code and its own explanation in the one place there is for both."""
    code = (code or "").strip().upper()
    note = " ".join((note or "").split())
    if code in ("", "NONE") and not note:
        return None
    return f"{code or 'OTHER'}: {note}"[:200] if note else code[:200]


def reason_code(kept: str | None) -> str:
    return (kept or "").split(":", 1)[0].strip().upper()


def why(status: str, kept: str | None) -> str | None:
    """Why it can't be sent, as one plain sentence; None while there is nothing to cure."""
    word = standing(status)
    if word in _STANDS:
        return _STANDS[word]
    if word != "REJECTED":
        return None
    code = reason_code(kept)
    if code in _WHY and code != "INVALID_FORMAT":
        return _WHY[code]
    note = (kept or "").partition(":")[2].strip()
    if note:
        return f"WhatsApp says: {note}"
    return _WHY.get(
        code, "WhatsApp gave no reason. Say clearly who you are and why you are writing."
    )


# Meta's error subcodes when it refuses a template on the spot.
_AT_ONCE: Final[dict[int, str]] = {
    2388299: WORDS["end"].replace("at the end", "at the start or the end"),
    2388293: WORDS["many"],
    2388040: WORDS["long"],
    2388047: "The title isn't allowed. Take out line breaks, emoji and stars.",
    2388072: "Something in the text isn't allowed. Take out extra line breaks and stars.",
    2388073: "The small line at the bottom isn't allowed.",
    2388019: _STANDS["LIMIT_EXCEEDED"],
    2388023: "A message with this name is being deleted at WhatsApp. Use another name.",
    2388024: "You already have a message with this name in this language.",
    2388025: "You already have a message with this name of the other kind. Use another name.",
}
NAME_TAKEN: Final[frozenset[int]] = frozenset({2388023, 2388024, 2388025})


def refused(error: cloud.WhatsAppError) -> str:
    """What to tell a person whose template Meta didn't even take for review."""
    if error.subcode in _AT_ONCE:
        return _AT_ONCE[error.subcode]
    if error.said and error.code not in (None, 190, 102, 10, 200, 3):
        return f"WhatsApp didn't take it: {error.said}"
    return str(error).replace("refused the message", "didn't take it")


# ----- the button that stops offers --------------------------------------------------------

STOP_BUTTON: Final[dict[str, str]] = {
    "en": "Stop offers",
    "hi": "ऑफ़र बंद करें",
    "mr": "ऑफर बंद करा",
}
STOP_BUTTONS: Final[frozenset[str]] = frozenset(
    {word.casefold() for word in STOP_BUTTON.values()} | {"stop promotions"}
)


def stop_button(language: str) -> str:
    return STOP_BUTTON.get(language.split("_", 1)[0], STOP_BUTTON["en"])


def is_stop_button(words: str | None) -> bool:
    return (words or "").strip().casefold() in STOP_BUTTONS
