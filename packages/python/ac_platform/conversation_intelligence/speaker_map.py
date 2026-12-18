"""Pure, display-only word attribution. Callers supply authorized projected C2 data.

Source interfaces accept already validated decisions; model parsing and channel capture
belong to later slices. Nothing here establishes identity or enforces report scoring.
"""

from __future__ import annotations

import re
import unicodedata as unicode
from typing import Any, Literal, NotRequired, TypedDict

from .call_metrics import compute_call_metrics
from .checkpoints import content_hash

Role = Literal["you", "salesperson", "prospect", "other"]


class SpeakerDecision(TypedDict):
    speaker_id: str
    role: NotRequired[Role | None]
    display_name: NotRequired[str | None]
    icon: NotRequired[str | None]
    spoken_name: NotRequired[str | None]
    evidence_segment_ids: NotRequired[list[str]]
    confidence: NotRequired[Literal["low", "medium", "high"] | None]


class SpeakerMapRevision(TypedDict):
    transcript_revision: str
    speakers: list[SpeakerDecision]
    revision: NotRequired[int]


class SavedChannelMap(SpeakerMapRevision):
    saved_you_side: Literal[0, 1]


_STOP_WORDS = (
    "है हूं हूँ से जी आप मैं हम हां सर मेरा मेरी sir ji madam the a an there my i i'm your "
    "calling speaking just happy glad looking sure sorry fine good great well ok okay not "
    "very really also interested busy going trying back available free here regarding about "
    "from for with dr dr. mr mr. mrs ms "
    # Greetings and yeses are never names: "Hello नमस्ते" named a prospect
    # "नमस्ते" (3 Nov 2026 regression, R3).
    "हाँ हा हो मी हे नमस्ते नमस्कार हेलो हैलो hello hi hey namaste namaskar "
    "पिछले कल आज घर अभी यहाँ यहां"
)
NOT_NAMES = set(_STOP_WORDS.split())
SUFFIX = (
    r"(?:here|speaking|this side|बोल रहा(?:\s+(?:हूं|हूँ))?|"
    r"बोल रही(?:\s+(?:हूं|हूँ))?|bol raha|bol rahi|बोलत(?:ोय|ेय|िये|ीये))"
)
# Yeses before a name: "हां जी, मनोज बोल रहा हूं".
YESES = r"(?:हां|हाँ|हा|हो|जी|yes|haan|han)"
# Never a surname: "मैं team से बोल रहा हूं" is no one's name.
FUNCTION_WORDS = r"(?:से|मधून|हूँ|हूं|है|हो|आहे)"
BOUNDARY = r"(?:(?<=[A-Za-z0-9_])(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?=[A-Za-z0-9_]))"
CUES = {
    "introduced_own_company": (
        r"\b(?:this is|i am|i'm|myself)\s+(?-i:[A-Z])[\w'’\-]*"
        r"(?:\s+[\w'’\-]+){0,3}\s+from\b|"
        r"\bmy name is\s+[\w'’\-]+(?:\s+[\w'’\-]+){0,3}\s+from\b|मैं team से|"
        r"\b[A-Za-z][A-Za-z'’\-]*(?:\s+[A-Za-z][A-Za-z'’\-]*){0,3}"
        r"\s+(?:here|speaking)\s+from\b|"
        r"(?:मैं|मी)\s+[^.!?।]{1,60},\s*[^.!?।]{1,100}\s+(?:से|मधून)(?=[\s।,.!?]|$)|"
        r"[\w'’\-]+(?:\s+[\w'’\-]+){0,3}\s+बोलत(?:ोय|ेय),\s*"
        r"[^.!?।]{1,100}\s+मधून(?=[\s।,.!?]|$)"
    ),
    "stated_call_purpose": (
        r"\b(?:calling about|calling to|reason for (?:my|this) call)\b|कॉल का कारण"
    ),
    "asked_discovery_question": (
        r"\b(?:tell me about your|what does that cost|what is your current)\b|आपका.*\?"
    ),
    "presented_offer_or_price": (
        r"\b(?:our (?:offer|price|plan)|we (?:offer|charge))\b|हमारा (?:ऑफर|प्लान)"
    ),
    "proposed_next_step": r"\b(?:shall we schedule|let's schedule|next step is)\b|अगला कदम",
}


def _evidence(segment: dict[str, Any]) -> dict[str, Any]:
    return {
        "segment_id": segment["id"],
        "start_ms": segment["start_ms"],
        "end_ms": segment["end_ms"],
    }


def _segments(transcript: dict[str, Any]) -> list[dict[str, Any]]:
    """Use C2's native evidence clocks even when playback clamped its final tail."""
    native = {
        row["id"]: row for row in transcript.get("playback_projection", {}).get("segments", [])
    }
    return [
        {**row, "end_ms": native.get(row["id"], {}).get("native_end_ms", row["end_ms"])}
        for row in transcript["segments"]
    ]


def _leader(scores: dict[str, int], minimum: int) -> str | None:
    ranked = sorted(scores, key=lambda key: scores[key], reverse=True)
    if not ranked or scores[ranked[0]] < minimum:
        return None
    return ranked[0] if len(ranked) == 1 or scores[ranked[0]] > scores[ranked[1]] else None


def is_account_name(spoken: str | None, account_name: str | None) -> bool:
    first = (account_name or "").split()
    return bool(spoken and first and re.sub(r"\s+जी$", "", spoken).lower() == first[0].lower())


def _names(
    segments: list[dict[str, Any]], voices: list[str]
) -> tuple[dict[str, str], dict[str, list[dict[str, Any]]]]:
    # Build exact Unicode L/M and punctuation classes from the input: stdlib re
    # lacks JS's property escapes. Do not fold or transliterate spoken spelling.
    chars = set("".join(row["text"] for row in segments))
    letters = re.escape("".join(sorted(c for c in chars if unicode.category(c)[0] in "LM"))) or "\0"
    punctuation = re.escape("".join(sorted(c for c in chars if unicode.category(c)[0] == "P")))
    name = rf"([{letters}][{letters}'’\-]*)(?![{letters}])"
    start = rf"(?<![{letters}])"
    # A surname may follow the first name: "मैं अमित वर्मा बोल रहा हूं".
    surname = rf"(?:\s+(?!{FUNCTION_WORDS}(?![{letters}]))[{letters}][{letters}'’\-]*)?"
    patterns = [
        (rf"{start}(?:मेरा नाम|my name is|myself|this is)\s+{name}", False),
        (rf"{start}(?:i am|i'm)\s+{name}", True),
        (
            rf"{start}(?:मैं|main)\s+{name}{surname}\s+(?:बोल रहा|बोल रही|bol raha|bol rahi)",
            False,
        ),
        (
            rf"^[\s{punctuation}]*(?:{YESES}[\s{punctuation}]+)*{name}\s+{SUFFIX}"
            rf"(?=\s|$|[,.!?])",
            True,
        ),
        (rf"{start}(?:hi|hello|hey)\s+{name}\s+{SUFFIX}(?=\s|$|[,.!?])", True),
        # Marathi: "मी पल्लवी जोशी बोलते".
        (rf"{start}मी\s+{name}{surname}\s+बोलत(?:ोय|ेय|े|ो|िये|ीये)(?![{letters}])", False),
        # A name, then where from: "मैं प्रिया मेहता Setu Fieldware से।",
        # "मी ऋतुजा काले, सह्याद्री सेल्स क्राफ्ट मधून बोलतिये".
        (
            rf"{start}(?:मैं|मी|main)\s+{name}{surname}\s*,?\s+(?:[^\s.!?।,]+\s+){{0,3}}"
            rf"[^\s.!?।,]+\s+(?:से|मधून)(?=\s*(?:$|[.!?।,]|बोल))",
            False,
        ),
    ]
    greetings = [
        rf"{start}{name}\s+जी\s*,?\s*(?:नमस्ते|नमस्कार)",
        rf"{start}(?:नमस्ते|नमस्कार|hello|hi|hey)\s+{name}(\s+जी)?(?!\s+{SUFFIX}(?=\s|$|[,.!?]))",
    ]
    names: dict[str, str] = {}
    evidence: dict[str, list[dict[str, Any]]] = {}
    for segment in segments:
        if segment["start_ms"] > 150_000:
            break
        voice = segment["speaker_id"]
        if voice not in voices:
            continue
        candidates = [(pattern, styled, voice, False) for pattern, styled in patterns]
        if len(voices) == 2:
            other = next(key for key in voices if key != voice)
            candidates += [(pattern, False, other, True) for pattern in greetings]
        for pattern, styled, target, greeting in candidates:
            match = re.search(pattern, segment["text"], re.I)
            if not match:
                continue
            word = match[1]
            script = unicode.name(word[0], "")
            style = ("LATIN" in script and word[0].isupper()) or (
                "DEVANAGARI" in script and unicode.category(word[0]).startswith("L")
            )
            if len(word) < 2 or word.lower() in NOT_NAMES or (styled and not style):
                continue
            if target not in names:
                honorific = greeting and re.search(r"जी\s*,?\s*(?:नमस्ते|नमस्कार)|\s+जी$", match[0])
                names[target] = word + (" जी" if honorific else "")
                evidence[target] = [_evidence(segment)]
    return names, evidence


def _you(segments: list[dict[str, Any]], voices: list[str], account: str | None) -> str | None:
    first = (account or "").split()
    if len(voices) < 2 or not first or len(first[0]) < 2:
        return None
    name = re.escape(first[0])
    intro = (
        rf"{BOUNDARY}(?:this is|i am|i'm|my name is|myself)\s+{name}{BOUNDARY}|"
        rf"{BOUNDARY}{name}\s+(?:here|speaking|this side){BOUNDARY}|(?:मैं|मेरा नाम)\s+{name}"
    )
    greet = (
        rf"{BOUNDARY}(?:hi|hello|hey|thanks|thank you|namaste|namaskar)\s+{name}{BOUNDARY}|"
        rf"{BOUNDARY}{name}\s+(?:ji|sir|bhai|bhaiya){BOUNDARY}"
    )
    scores: dict[str, int] = {}
    for segment in segments:
        voice = segment["speaker_id"]
        if voice not in voices:
            continue
        if re.search(intro, segment["text"], re.I):
            scores[voice] = scores.get(voice, 0) + 3
        elif len(voices) == 2 and re.search(greet, segment["text"], re.I):
            other = next(key for key in voices if key != voice)
            scores[other] = scores.get(other, 0) + 2
    return _leader(scores, 2)


def _talk_and_question_leader(segments: list[dict[str, Any]], voices: list[str]) -> str | None:
    """Two voices: the one that both talks more and asks more questions sells.

    Owner 18 Oct: guess who is who instead of asking. A weak cue, used only
    when the words name no seller; it stays a prediction the person confirms
    or changes on the speakers card. On the 330 two-voice synthetic calls it
    decided 251 and was right on all of them; it abstains when the two
    measures disagree or tie.
    """
    if len(voices) != 2:
        return None
    measured = compute_call_metrics(
        [
            {
                "id": row["id"],
                "speaker_id": row["speaker_id"],
                "start_ms": row["start_ms"],
                "end_ms": row["end_ms"],
                "text": row["text"],
            }
            for row in segments
        ],
        None,
    )["speakers"]
    first, second = (measured.get(key) for key in voices)
    if first is None or second is None:
        return None
    talk = first["talk_ms"] - second["talk_ms"]
    asked = first["questions"] - second["questions"]
    if talk > 0 and asked > 0:
        return voices[0]
    if talk < 0 and asked < 0:
        return voices[1]
    return None


# A voice beyond the seller and the main buyer counts as "other" only while it talks
# this little of the call, and all of them together this little: a bigger one could be a
# second buyer, and many together a seller or buyer split by diarization, whose talk the
# statistics would lose, so nothing is guessed. On production's 16 calls with three or more
# voices (18 Dec 2026) this fills the statistics of 6; the rest keep asking on the card.
EXTRA_SHARE = 0.10
EXTRAS_TOTAL = 0.15


def _main_pair(segments: list[dict[str, Any]], ids: list[str]) -> tuple[list[str], set[str]] | None:
    """Three or more voices: the two voices that talk most, and the quiet rest, or None
    when the rest (unattributed words counted too) is not quiet.

    Dipak's long calls (18 Dec 2026): diarization split a voice into a few seconds of its
    own, so no buyer was predicted (the rules read two voices only) and the call's
    statistics waited for someone to mark who is who. When every other voice (and the
    unattributed words) talks under EXTRA_SHARE of the call, and all of them under
    EXTRAS_TOTAL, the two main voices are read as a two-voice call (the seller and the
    buyer) and the rest are "other". A prediction the person confirms or changes on the
    speakers card, like the others; the automatic label still takes two voices only.
    """
    measured: dict[str, Any] = dict(
        compute_call_metrics(
            [
                {
                    "id": row["id"],
                    "speaker_id": row["speaker_id"],
                    "start_ms": row["start_ms"],
                    "end_ms": row["end_ms"],
                    "text": row["text"],
                }
                for row in segments
            ],
            None,
        )["speakers"]
    )
    talk = {key: int((measured.get(key) or {}).get("talk_ms") or 0) for key in ids}
    total = sum(talk.values())
    ranked = sorted(
        (key for key in ids if key != "unattributed"),
        key=lambda key: (-talk[key], ids.index(key)),
    )
    if total <= 0 or len(ranked) < 2:
        return None
    pair = ranked[:2]
    extras = {key for key in ids if key not in pair}
    if any(talk[key] >= EXTRA_SHARE * total for key in extras) or (
        sum(talk[key] for key in extras) >= EXTRAS_TOTAL * total
    ):
        return None
    return pair, extras


def predict_speaker_map(
    transcript: dict[str, Any] | None, *, account_holder_name: str | None
) -> dict[str, Any]:
    """Predict only from C2 words; coaching evidence cannot assert account ownership."""
    result: dict[str, Any] = {
        "schema": "ac.sales-xray.speaker-map/1",
        "status": "unavailable" if transcript is None else "predicted",
        "unavailable_reason": "transcript_not_ready" if transcript is None else None,
        "transcript_revision": transcript["revision"] if transcript is not None else None,
        "map_revision": None,
        "user_revision": 0,
        "speakers": [],
        "report_basis": None,
    }
    if transcript is None:
        return result
    segments = _segments(transcript)
    ids = list(
        dict.fromkeys(row["speaker_id"] for row in segments if row["speaker_id"] is not None)
    )
    voices = [key for key in ids if key != "unattributed"]
    names, evidence = _names(segments, voices)
    suggested = _you(segments, voices, account_holder_name)
    matches = [key for key in voices if is_account_name(names.get(key), account_holder_name)]
    you = (
        suggested
        if suggested in matches
        else (matches[0] if len(matches) == 1 and len(voices) > 1 else None)
    )
    cues: dict[str, list[dict[str, Any]]] = {key: [] for key in ids}
    pair = _main_pair(segments, ids) if len(voices) > 2 else None
    for segment in segments:
        voice = segment["speaker_id"]
        if voice not in voices:
            continue
        if voice == you and not cues[voice]:
            cues[voice].append({"cue": "stated_account_holder_name", **evidence[voice][0]})
        for cue, pattern in CUES.items():
            if len(cues[voice]) < 5 and re.search(pattern, segment["text"], re.I):
                cues[voice].append({"cue": cue, **_evidence(segment)})
    introductions = [
        key for key in voices if any(cue["cue"] == "introduced_own_company" for cue in cues[key])
    ]
    # A buyer may ask discovery/price questions repeatedly. Repetition cannot
    # outweigh the other voice's explicit self-introduction. Two introductions
    # are ambiguous; neither establishes which business is selling.
    seller = (
        introductions[0]
        if len(introductions) == 1
        else None
        if introductions
        else _leader({key: len(value) for key, value in cues.items() if key in voices}, 1)
    )
    if seller is None and you is None and not introductions:
        seller = _talk_and_question_leader(
            segments, voices if len(voices) == 2 else pair[0] if pair else []
        )
        if seller is not None and len(cues[seller]) < 5:
            asked = next(
                (row for row in segments if row["speaker_id"] == seller and "?" in row["text"]),
                None,
            )
            if asked is not None:
                cues[seller].append({"cue": "led_talk_and_questions", **_evidence(asked)})
    sellers = {key for key in (you, seller) if key}
    buyer: str | None = None
    quiet: set[str] = set()
    if pair is not None and sellers and sellers < set(pair[0]):
        buyer = next(key for key in pair[0] if key not in sellers)
        # Words with no speaker stay unlabelled: role totals never claim them (report_statistics).
        quiet = pair[1] - {"unattributed"}
    for number, key in enumerate(ids, 1):
        role = "you" if key == you else "salesperson" if key == seller else None
        if role is None and (
            ((seller or you) and len(voices) == 2 and key in voices) or key == buyer
        ):
            role = "prospect"
        elif role is None and key in quiet:
            role = "other"
        result["speakers"].append(
            {
                "speaker_id": key,
                "number": number,
                "role": role,
                "role_source": "predicted" if role else None,
                "display_name": account_holder_name.strip()
                if role == "you" and account_holder_name
                else names.get(key),
                "name_source": "account_profile"
                if role == "you"
                else "stated_in_call"
                if key in names
                else None,
                "name_evidence": evidence.get(key, []),
                "role_cues": cues[key],
                "channel": None,
                "confidence": None,
            }
        )
    result["map_revision"] = content_hash(
        {"transcript_revision": result["transcript_revision"], "speakers": result["speakers"]}
    )
    return result


def resolve_speaker_map(
    transcript: dict[str, Any] | None,
    *,
    account_holder_name: str | None,
    user_revision: SpeakerMapRevision | None = None,
    saved_channel: SavedChannelMap | None = None,
    model_revision: SpeakerMapRevision | None = None,
) -> dict[str, Any]:
    """Merge per field. Model data must already have passed S5 validation."""
    result = predict_speaker_map(transcript, account_holder_name=account_holder_name)
    if transcript is None:
        return result
    text = result["speakers"]
    known = {row["speaker_id"] for row in text}
    segments = _segments(transcript)
    names, evidence = _names(
        segments,
        [row["speaker_id"] for row in text if row["speaker_id"] != "unattributed"],
    )
    diagnostics = []
    for source, revision in (
        ("model", model_revision),
        ("channel", saved_channel),
        ("confirmed", user_revision),
    ):
        if revision is None:
            continue
        entries = revision["speakers"]
        ids = [row["speaker_id"] for row in entries]
        if (
            revision["transcript_revision"] != transcript["revision"]
            or len(set(ids)) != len(ids)
            or not set(ids) <= known
            or sum(row.get("role") == "you" for row in entries) > 1
        ):
            diagnostics.append("speaker_map_source_invalid_" + source)
            continue
        if (
            source == "channel"
            and saved_channel is not None
            and saved_channel.get("saved_you_side") not in (0, 1)
        ):
            diagnostics.append("speaker_map_source_invalid_channel")
            continue
        by_id = {row["speaker_id"]: row for row in entries}
        for speaker in result["speakers"]:
            decision: SpeakerDecision | dict[str, Any] = by_id.get(speaker["speaker_id"], {})
            if speaker["speaker_id"] == "unattributed":
                continue
            if "role" in decision:
                role = decision["role"]
                spoken = decision.get("spoken_name", decision.get("display_name")) or names.get(
                    speaker["speaker_id"]
                )
                if (
                    source == "model"
                    and role == "you"
                    and not is_account_name(spoken, account_holder_name)
                ):
                    role = "salesperson"
                speaker.update(role=role, role_source=source if role else None)
            if source != "channel" and ("display_name" in decision or "spoken_name" in decision):
                name = decision.get("display_name", decision.get("spoken_name"))
                speaker.update(
                    display_name=name or names.get(speaker["speaker_id"]),
                    name_source=("user" if source == "confirmed" else "model")
                    if name
                    else "stated_in_call"
                    if speaker["speaker_id"] in names
                    else None,
                )
                speaker["name_evidence"] = (
                    []
                    if name and source == "confirmed"
                    else evidence.get(speaker["speaker_id"], [])
                )
            if source == "model" and decision:
                speaker["confidence"] = decision.get("confidence")
                if decision.get("evidence_segment_ids"):
                    speaker["name_evidence"] = [
                        _evidence(row)
                        for row in segments
                        if row["id"] in decision["evidence_segment_ids"]
                    ]
        if source == "confirmed":
            for speaker in result["speakers"]:
                decision = by_id.get(speaker["speaker_id"], {})
                if speaker["speaker_id"] != "unattributed" and "icon" in decision:
                    speaker["icon"] = decision["icon"]
            result["user_revision"] = revision.get("revision", 0)
    priority = {None: 0, "predicted": 1, "model": 2, "channel": 3, "confirmed": 4}
    holders = sorted(
        (row for row in result["speakers"] if row["role"] == "you"),
        key=lambda row: priority[row["role_source"]],
        reverse=True,
    )
    for extra in holders[1:]:
        extra.update(role="salesperson")
    for speaker in result["speakers"]:
        if speaker["role"] == "you" and speaker["name_source"] != "user" and account_holder_name:
            speaker.update(display_name=account_holder_name.strip(), name_source="account_profile")
        elif speaker["role"] != "you" and speaker["name_source"] == "account_profile":
            speaker.update(
                display_name=names.get(speaker["speaker_id"]),
                name_source="stated_in_call" if speaker["speaker_id"] in names else None,
                name_evidence=evidence.get(speaker["speaker_id"], []),
            )
        if speaker["role_source"] != "model" and speaker["name_source"] != "model":
            speaker["confidence"] = None
    result["diagnostics"] = diagnostics
    result["map_revision"] = content_hash(
        {
            "transcript_revision": result["transcript_revision"],
            # Presentation choices must not change the map used by report provenance.
            "speakers": [
                {key: value for key, value in row.items() if key != "icon"}
                for row in result["speakers"]
            ],
        }
    )
    origin = project_speaker_roles(result)["origin"]
    result["status"] = {
        "user_confirmed_roles": "confirmed",
        "channel_mapped_roles": "channel",
        "model_named_roles": "model_named",
    }.get(origin, "predicted")
    if result["status"] == "predicted" and any(
        row["name_source"] == "model" for row in result["speakers"]
    ):
        result["status"] = "model_named"
    return result


def project_speaker_roles(speaker_map: dict[str, Any]) -> dict[str, Any]:
    """Names-free snapshot; mixed/unresolved attribution never gains authority."""
    rows = [row for row in speaker_map["speakers"] if row["speaker_id"] != "unattributed"]
    sources = {row["role_source"] for row in rows}
    origin = "unverified_provider_labels"
    if rows and None not in sources:
        origin = (
            "text_predicted_roles"
            if "predicted" in sources
            else "model_named_roles"
            if "model" in sources
            else "user_confirmed_roles"
            if "confirmed" in sources
            else "channel_mapped_roles"
        )
    return {
        "origin": origin,
        "transcript_revision": speaker_map["transcript_revision"],
        "map_revision": speaker_map["map_revision"],
        "speakers": [
            {
                "speaker_id": row["speaker_id"],
                "role": "seller" if row["role"] in ("you", "salesperson") else row["role"],
                "is_account_holder": row["role"] == "you",
            }
            for row in rows
            if row["role"] is not None
        ],
    }
