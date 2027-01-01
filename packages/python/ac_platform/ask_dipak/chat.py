"""Stored-first chat planning. Pure routing; no model can modify canonical lessons."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from functools import cache
from importlib.resources import files
from typing import Any, cast

from ac_platform.ask_dipak import catalogue, library, objections
from ac_platform.ask_dipak.chat_language import COPY, Choice, Language, detect
from ac_platform.ask_dipak.nearest import nearest

AI_LABEL = "Dipak (AI) · Sample guidance"


@cache
def translations() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(
        files("ac_platform.ask_dipak").joinpath("chat_translations.json").read_text()
    )
    return data


def translated(code: str, language: Language, lessons: Mapping[str, Any]) -> dict[str, str] | None:
    entry = translations().get(code)
    if entry and entry["source"] == library.content_sha256(lessons[code]):
        return cast(dict[str, str] | None, entry.get(language))
    return None


def label(code: str, language: Language, lessons: Mapping[str, Any]) -> str:
    local = translated(code, language, lessons)
    if local:
        return local["title"]
    return str(lessons[code].get("title", code))


def suggestions(
    code: str, language: Language, lessons: Mapping[str, Any], answered: set[str]
) -> list[dict[str, str]]:
    return [
        {"id": target, "text": label(target, language, lessons)}
        for target in lessons[code]["next"]
        if target in lessons and target not in answered and target != code
    ][:3]


def lesson_reply(
    code: str, language: Language, served: library.Served, answered: set[str]
) -> dict[str, Any]:
    lesson = served.lessons[code]
    local = translated(code, language, served.lessons)
    # No silent machine translation or stale translations after a canonical edit.
    quick = local["quick"] if local else lesson["quick"]
    better = local["after"] if local else lesson.get("after", "")
    return {
        "text": quick + (f"\n\n{COPY[language]['better']}: {better}" if better else ""),
        "source": "approved",
        "lesson_id": code,
        "version": served.version,
        "language": language,
        "translated": bool(local),
        "translation_reviewed": False if local else None,
        "translation_unavailable": not bool(local),
        "suggestions": suggestions(code, language, served.lessons, answered | {code}),
    }


def quick_answer(code: str, language: Language, served: library.Served) -> str:
    """The lesson's own short answer, in the chat's language where that was written."""
    local = translated(code, language, served.lessons)
    return str(local["quick"] if local else served.lessons[code]["quick"])


def tip_reply(
    code: str, language: Language, served: library.Served, answered: set[str], text: str
) -> dict[str, Any]:
    """Dipak's part under a founder's own answer: a short tip in his lesson's words (or only
    the way to the lesson) and what to ask next, never a second full answer."""
    lesson = lesson_reply(code, language, served, answered)
    lesson.pop("translation_unavailable")
    return {**lesson, "text": text, "tip": True}


def normalize(text: str) -> str:
    return re.sub(r"[^\w\s\u0900-\u097f]", " ", text.casefold()).strip()


def needs_adaptation(text: str, *, previous: bool = False) -> bool:
    """A task or buyer-specific fact must not disappear behind one matching keyword."""
    return bool(
        re.search(
            r"\d|\b(our|my buyer|my customer|insurance|policy|policies|saas|software|projects?|"
            r"premiums?|two line|three questions|draft|write|dialogue|roleplay|practi[cs]e)\b|"
            r"\b(because|although|but|only|already|monthly|annually|quarter|deadline|"
            r"instalments?|installments?|procurement|cash flow|delayed)\b|"
            r"हमार|मेरे ग्राहक|आमच|माझ्या|प्रोजेक्ट|बीमा|पॉलिसी|सॉफ्टवेअर|सॉफ्टवेयर|"
            r"क्या बोल|काय बोल|नेमक|लिख|लिह|प्रैक्टिस|सराव|क्योंकि|लेकिन|केवल|सिर्फ|"
            r"अगले महीने|अगली तिमाही|पुढच्या महिन|पुढील तिमाही|कारण|परंतु|फक्त|हप्त|किस्त",
            text.casefold(),
        )
        or len(text.split()) >= 30
        or (previous and re.search(r"\b(it|that|they|them|this buyer|he|she)\b", text.casefold()))
    )


def fallback_reply(
    candidates: list[str], language: Language, served: library.Served, answered: set[str]
) -> dict[str, Any]:
    result = lesson_reply(candidates[0], language, served, answered)
    result.update({"source": "fallback", "needs_ai": True, "retrieved": candidates})
    result["text"] = (
        COPY[language]["unavailable"] + "\n\n" + result["text"] + "\n\n" + COPY[language]["clarify"]
    )
    return result


def unquoted_intent(text: str, *, refusal: bool = False) -> str:
    """Discard supplied examples before punctuation and quote marks are normalized."""
    # Include Markdown's lazy blockquote continuation up to the next blank line.
    text = re.sub(r"(?m)^ {0,3}>[^\n]*(?:\n(?![ \t]*$)[^\n]+)*", "\n", text)
    text = re.sub(
        r"(?ms)^ {0,3}(`{3,}|~{3,})[^\n]*\n.*?(?:^ {0,3}\1[ \t]*(?:\n|$)|\Z)",
        "\n",
        text,
    )

    # Straight apostrophes in don't/let's and curly apostrophes in let's are
    # word characters' neighbours, not quotation boundaries. Unclosed quoted
    # examples conservatively consume the remainder rather than invite a role.
    def replace_quote(match: re.Match[str]) -> str:
        if refusal:
            # A negating command outside the quote can govern a quoted role or
            # action fragment. Whole quoted trainer commands stay examples.
            before = " ".join(normalize(unquoted_intent(text[: match.start()])).split())
            after = " ".join(normalize(unquoted_intent(text[match.end() :])).split())
            if re.search(
                r"\b(?:don t|do not|never)(?: (?:play|act as|be)"
                r"(?: (?:a|the))?(?: fictional)?)?$",
                before,
            ) or re.match(r"(?:मत बन|न बन|बनू नका|mat ban|nahi ban)", after):
                quoted = match.group()
                closing = {'"': '"', "'": "'", "“": "”", "‘": "’", "«": "»", "`": "`"}
                fragment = quoted[1:]
                if fragment.endswith(closing[quoted[0]]):
                    fragment = fragment[:-1]
                return " " + fragment + " "
        return " "

    return re.sub(
        r'"[^"]*(?:"|$)|“[^”]*(?:”|$)|«[^»]*(?:»|$)|'
        r"(?<!\w)'(?:(?!'(?!\w)).)*(?:'(?!\w)|$)|"
        r"‘(?:(?!’(?!\w)).)*(?:’(?!\w)|$)|`[^`]*(?:`|$)",
        replace_quote,
        text,
        flags=re.DOTALL,
    )


def declines_buyer_role(text: str) -> bool:
    return bool(
        re.search(
            r"\b(don t|do not|never) (?:play|act as|be) "
            r"(?:a |the )?(?:fictional )?(?:buyer|customer)\b|"
            r"\b(don t|do not|never) (?:practi[cs]e|roleplay)\b|"
            r"(?:खरीदार|ग्राहक|buyer|customer) "
            r"(?:मत बन|न बन|बनू नका|mat ban|nahi ban)|"
            r"(?:खरीदार|ग्राहक) बनकर (?:(?:जवाब|उत्तर|बात) )?"
            r"मत (?:दीजिए|दीजिये|दो|दें|बोलिए|कीजिए|करो)|"
            r"ग्राहक बनून (?:(?:उत्तर|जवाब) )?(?:देऊ |बोलू )?नका|"
            r"\b(?:buyer|customer) ban kar (?:(?:jawab|reply|answer) )?"
            r"(?:mat|nahi) (?:do|dena|bolo)\b",
            " ".join(normalize(unquoted_intent(text, refusal=True)).split()),
        )
    )


def practice_requested(text: str) -> bool:
    """A fictional practice context is not an invitation to play the buyer."""
    if declines_buyer_role(text):
        return False
    patterns = (
        r"^(?:please |can you |could you )?(?:play|act as|be) "
        r"(?:a |the )?(?:clearly labelled )?(?:fictional )?(?:buyer|customer)\b",
        r"^(?:please )?(?:practi[cs]e|roleplay)\b.{0,60}\bwith me\b",
        r"^(?:let s|let us) (?:practi[cs]e|roleplay)\b",
        r"^(?:कृपया )?(?:आप |तुम )?(?:खरीदार|ग्राहक) (?:बनो|बनें|बनकर)",
        r"^(?:कृपया )?(?:तुम्ही |तू )?ग्राहक (?:बना|बनून|व्हा)",
        r"^(?:please )?(?:tum |aap )?(?:buyer|customer) (?:bano|ban kar)\b",
        r"^(?:please )?mere saath (?:practi[cs]e|roleplay)\b",
        r"^(?:कृपया )?(?:मेरे साथ प्रैक्टिस|माझ्यासोबत सराव)",
    )
    return any(
        re.search(pattern, " ".join(normalize(clause).split()))
        for clause in re.split(r"[.!?।\n]+", unquoted_intent(text))
        for pattern in patterns
    )


def plan(
    text: str,
    served: library.Served,
    history: list[dict[str, Any]],
    *,
    choice: Choice = "auto",
    suggestion_id: str | None = None,
    ai_first: bool = False,
) -> dict[str, Any]:
    """Exact titles, offered choices and the two everyday objections (objections.py)
    answer from the stored lesson. With AI on (ai_first), every other question goes to the
    model, grounded in the retrieved lessons (owner, 12 Dec 2026: "whatever you ask it, it
    must answer")."""
    previous = next((m for m in reversed(history) if m.get("role") == "assistant"), {})
    normalized = normalize(text)
    ending_practice = declines_buyer_role(text) or bool(
        re.search(
            r"\b(stop|end|finish|quit|exit)\b.*\b(practi[cs]e|roleplay)\b|"
            r"^(stop|end|finish|quit|exit)( for now)?$|"
            r"(प्रैक्टिस|सराव).*(बंद|समाप्त|थांब)|"
            r"\b(back|return|switch) to (?:seller )?(?:guidance|advice)\b|"
            r"मार्गदर्शन पर (?:वापस|लौट)|पुन्हा मार्गदर्शन",
            normalized,
        )
    )
    practising = not ending_practice and bool(previous.get("practice"))
    language = detect(text, previous.get("language", "en"), choice)
    answered = {m["lesson_id"] for m in history if m.get("lesson_id")}
    offered = {s["id"]: s for s in previous.get("suggestions", [])}
    code: str | None = None
    # Only a server-offered choice on the latest answer can select a hidden branch.
    if suggestion_id:
        if suggestion_id not in offered or text != offered[suggestion_id]["text"]:
            raise ValueError("That choice is no longer active. Read the latest reply.")
        # A server-authored choice is already in the last reply's language. Do not
        # reinterpret a short Marathi/Roman Hindi title as a user language switch.
        if choice == "auto":
            language = previous.get("language", language)
        if suggestion_id.startswith("price:"):
            code = {"price:budget": "PB04", "price:competitor": "PB03", "price:value": "EX02"}[
                suggestion_id
            ]
        else:
            code = suggestion_id
    if not code and not practising:
        code = next(
            (
                key
                for key, lesson in served.lessons.items()
                if normalized in {normalize(key), normalize(lesson.get("title", ""))}
            ),
            None,
        )
    if not suggestion_id and not practising:
        # Exact source-pinned titles are stronger language evidence than the
        # small general recognizer (Hindi and Marathi share the same script).
        title_matches = [
            (key, lang)
            for key, entry in translations().items()
            if key in served.lessons
            for lang in ("en", "hi", "mr", "hinglish")
            if (local := entry.get(lang))
            and normalized == normalize(local["title"])
            and translated(key, lang, served.lessons) is not None
        ]
        if title_matches:
            code = code or title_matches[0][0]
            title_languages = [lang for key, lang in title_matches if key == code]
            if choice == "auto" and language not in title_languages:
                language = cast(Language, title_languages[0])
    if code and not practising:
        return lesson_reply(code, language, served, answered)
    # Exact approved titles (including lessons about practice) stay stored-first.
    practising = practising or (not ending_practice and practice_requested(text))
    # The two objections of every day are answered at once in the lesson's own words, with
    # the AI on too. Asked again in the same chat, the AI goes further than the lesson.
    objection = None if practising or suggestion_id else objections.recognize(text)
    if (
        objection
        and objection.lesson in served.lessons
        and not (ai_first and objection.lesson in answered)
    ):
        spoken = objection.language if choice == "auto" else None
        return lesson_reply(objection.lesson, spoken or language, served, answered)
    price = re.search(
        r"price|expensive|costly|meh[ae]ng|mah[ae]ng|किंमत|मह[ँं]?ग|कीमत|महाग|प्राइस", normalized
    )
    specific = re.search(
        r"competitor|compare|comparison|budget|afford|value|प्रतिस्पर्ध|तुलना|परवड|बजट|बजेट|फायदा|स्वस्त|cheaper|सस्त",
        normalized,
    )
    adapt = practising or needs_adaptation(text, previous=bool(previous))
    if price and not specific and not adapt and not ai_first:
        return {
            "text": COPY[language]["diagnose"],
            "source": "diagnosis",
            "related_lesson_id": "PB03",
            "language": language,
            "version": served.version,
            "suggestions": [
                {"id": "price:" + key, "text": COPY[language][key]}
                for key in ("budget", "competitor", "value")
            ],
            "other": COPY[language]["other"],
        }
    # Multilingual intent aliases augment the existing library retrieval.
    intents = [
        (r"budget|afford|परवड|बजट|बजेट|खर्च उठाना", "PB04"),
        (r"competitor|cheaper|स्वस्त|सस्त|प्रतिस्पर्ध", "PB03"),
        (r"discount|सवलत|छूट", "PB05"),
        (r"value|फायदा|मूल्य", "EX02"),
        (r"think about|soch|सोचकर|विचार करून", "OB03"),
        (r"confiden|आत्मविश्वास", "CF01"),
        (r"partner|wife|husband|पत्नी|पती|साथीदार|पार्टनर", "DM02"),
        (r"closing|close|क्लोज|बंद.*सौदा", "CL01"),
        (r"next step|अगला कदम|पुढच.*पाऊल", "NX02"),
        (r"discovery|real problem|खरी अडचण|असली समस्या", "PG01"),
    ]
    intent_target: str | None = None
    for pattern, target in intents:
        if re.search(pattern, normalized):
            # Long personalised situations need conditional grounded adaptation.
            if not adapt and not ai_first:
                return lesson_reply(target, language, served, answered)
            intent_target = target
            break
    found = catalogue.search(text)[:3]
    candidates = list(
        dict.fromkeys(
            ([intent_target] if intent_target else [])
            + [q.id for q in found if q.id in served.lessons]
        )
    )[:3]
    # An arbitrary token shared with a title is insufficient for an exact match.
    if candidates and not adapt and not ai_first and len(text.split()) < 12:
        first = served.lessons[candidates[0]]
        query_words = set(normalized.split()) - {
            "how",
            "do",
            "i",
            "a",
            "the",
            "is",
            "to",
            "what",
            "my",
            "can",
            "in",
            "it",
            "of",
            "and",
        }
        title_words = set(normalize(first.get("title", "")).split())
        if (
            len(query_words & title_words) >= 2
            and len(query_words & title_words) / max(len(query_words), 1) >= 0.6
        ):
            return lesson_reply(candidates[0], language, served, answered)
    prior = previous.get("lesson_id") or previous.get("related_lesson_id")
    if not candidates and isinstance(prior, str) and prior in served.lessons:
        candidates = [prior, *served.lessons[prior]["next"][:2]]
    # No keyword names a lesson. The model still gets the ones nearest to these words, else the
    # opening lessons; a tip under a founder's answer does not go by them (``about``).
    unmatched = not candidates
    if ai_first and not practising and not previous.get("practice"):
        near = nearest(text, served.lessons)
        candidates = list(dict.fromkeys([*candidates, *near]))[:3]
    if not candidates:
        candidates = ["OB02", "PG01", "CF01"]
    if practising:
        # Keep the original practice lesson first even when a seller's line
        # happens to match another lesson. This state survives reloads and the
        # provider's bounded history window in the stored assistant message.
        if isinstance(prior, str) and prior in served.lessons:
            candidates = list(dict.fromkeys([prior, *candidates]))[:3]
        result = fallback_reply(candidates, language, served, answered)
        result.update(practice=True, suggestions=[])
        return result
    # Which lesson the question is about, for a tip under a founder's own answer.
    about = ("PB03" if price else None) if unmatched else candidates[0]
    return {**fallback_reply(candidates, language, served, answered), "about": about}
