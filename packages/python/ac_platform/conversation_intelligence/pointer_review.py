"""AI pointer review for the 15 Oct Report (owner decision, 16 Oct 2026).

The owner approved AI scores for the Report (rulebook 693645b0, superseding the
AC-SVAL scoring guardrail for this feature only). One provider call reads one
saved transcript and assesses each of the 27 pointers. The result is an AI
draft, not reviewed by Dipak, and is labelled so wherever it is shown.

The model cites evidence by transcript segment id only; quotes, speakers and
times are copied here from the saved transcript, never from the model. The
overall score is the rounded mean of the scored pointers, so it always matches
the rows. Pointer statuses for scored rows follow the doc's score legend.
"""

from __future__ import annotations

import hashlib
import json
import re
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from typing import Any

from ac_platform.conversation_intelligence.report_structure import POINTERS as STRUCTURE_POINTERS

VERSION = "pointer-review/1"
# /3 (19 Oct): adds buyer_qualification for Prospect's Information. Recorded in
# every saved payload as prompt_revision so Admin can compare before and after.
# /4 (19 Oct): adds prospect_profile for the redesigned Prospect's Information.
PROMPT_REVISION = "pointer-review-prompt/4"
MODEL_ID = "gemini-3.8-flash"
MAX_OUTPUT_TOKENS = 10000  # 19 Oct: room for prospect_profile (reviews use ~4-5k)

SCORED = ("excellent", "good", "average", "needs_improvement")
STAGES = ("Initial Contact", "Discovery", "Solution Presentation", "Negotiation", "Closing")
UNSCORED = ("not_observed", "not_applicable", "insufficient_evidence")
STATUSES = SCORED + UNSCORED
# Buyer qualification for Prospect's Information (orchestrator, 19 Oct): only what
# the transcript shows, with evidence; everything else stays unknown.
QUALIFICATION = ("need", "budget", "authority", "timing")
QUALIFICATION_STATES = ("confirmed", "concern", "unknown")
# Prospect's Information v2 (owner design, 19 Oct). Facts need a transcript
# segment or stay unknown; quality, fit and urgency are the AI's read.
PROFILE_FACTS = (
    "name",
    "role",
    "company",
    "revenue",
    "team_size",
    "industry",
    "biggest_problem",
    "wants",
    "stopping",
    "personal_context",
)
INSIGHT_KINDS = (
    "business",
    "goal",
    "team",
    "investment",
    "alternative",
    "timeline",
    "question",
    "promise",
    "other",
)
FIT_VALUES = ("strong", "possible", "weak", "unknown")
URGENCY_VALUES = ("high", "medium", "low", "unknown")
_PROFILE_LIMITS = {"value": 160, "insight": 200, "reason": 160, "when": 60, "about": 100}

# What each pointer evaluates, in the owner doc's words (image6, image9).
EVALUATES: dict[str, str] = {
    "call_opening_first_impression": "How you introduced yourself and created a positive start.",
    "purpose_agenda_setting": "Whether you set a clear purpose and structure for the call.",
    "tone_energy": "Your tone, confidence and enthusiasm during the call.",
    "active_listening": "Whether you listened without interrupting and showed interest.",
    "open_ended_questions": "Use of open-ended questions to explore the prospect's needs.",
    "enough_questions": "Whether you asked enough questions to understand the bigger picture.",
    "prospect_role": "How well you understood their role, authority and decision-making power.",
    "needs_challenges": "How deeply you explored their key needs and challenges.",
    "current_solution": "Whether you understood their current solution and gaps.",
    "business_impact": "Whether you explored the impact on revenue, cost, time or resources.",
    "decision_process": "How well you explored their decision-making process and timeline.",
    "stakeholders": "Whether you discussed other people involved in the decision.",
    "handling_objections": "How you addressed concerns or objections raised by the prospect.",
    # Kept distinct from presenting_solution (owner: keep all 27): value, not explanation.
    "solution_value": "How clearly you tied the value and results of your solution to their needs.",
    "discussing_pricing": "How confidently and transparently you handled pricing discussions.",
    "handling_competition": "How well you positioned your differentiation against competitors.",
    "checking_concerns": "Whether you asked if they had any other concerns before moving forward.",
    "next_steps": "How clearly you defined and agreed on the next steps.",
    "call_control": "Whether you kept the conversation focused and avoided tangents.",
    "question_talk_ratio": "The balance between the questions you asked and the time you spoke.",
    "handling_silence": "How well you handled pauses and used them effectively.",
    "professionalism": "Your overall professionalism, respect and courtesy.",
    "closing_attitude": "Your confidence and intent to move the deal forward.",
    "building_rapport": "Whether you built rapport and created a comfortable conversation.",
    "presenting_solution": (
        "Whether you explained what your solution is and how it works, in a clear order."
    ),
    "creating_value": "Whether you clearly communicated the value and benefits of your solution.",
    "overall_communication": "Whether your communication was clear, structured and easy to follow.",
}
POINTER_IDS: tuple[str, ...] = tuple(item[0] for item in STRUCTURE_POINTERS)
LABELS: dict[str, str] = {item[0]: item[1] for item in STRUCTURE_POINTERS}
if set(POINTER_IDS) != set(EVALUATES) or len(POINTER_IDS) != 27:
    raise RuntimeError("pointer catalogue mismatch")

BAND_LABEL = {
    "excellent": "Excellent",
    "good": "Good",
    "average": "Average",
    "needs_improvement": "Needs Improvement",
}

_LIMITS = {"what_happened": 360, "why_it_matters": 260, "tip": 180, "topic": 70, "line": 240}
_SPEAKER_LABEL = re.compile(r"\bspeaker[_ ]?\d+\b", re.IGNORECASE)


class PointerReviewError(ValueError):
    """Stable code only; never carries transcript or provider text."""


def band(score: int) -> str:
    if score >= 90:
        return "excellent"
    if score >= 70:
        return "good"
    if score >= 50:
        return "average"
    return "needs_improvement"


def _system_prompt(roles: dict[str, str]) -> str:
    seller = [speaker for speaker, role in roles.items() if role == "rep"]
    prospect = [speaker for speaker, role in roles.items() if role == "prospect"]
    who = (
        f"The salesperson is {', '.join(seller)}. The prospect is {', '.join(prospect)}."
        if seller and prospect
        else "Work out from the conversation who is the salesperson and who is the prospect."
    )
    rows = "\n".join(
        f"- {pointer_id}: {LABELS[pointer_id]}. {EVALUATES[pointer_id]}"
        for pointer_id in POINTER_IDS
    )
    return f"""{PROMPT_REVISION}
You are a senior sales coach at Authority Closers. Assess one sales call against
each of the 27 pointers below, using only what was said in the transcript.
{who}

Write to the salesperson as "you" and call the other person "the prospect".
Use plain, everyday English: short sentences a 14-year-old understands. No
jargon, no speaker labels, no made-up names, numbers or facts.

For every pointer return exactly one entry:
- status: excellent, good, average or needs_improvement when the call gives
  enough to judge; not_observed when the topic never came up; not_applicable
  when it does not fit this type or stage of call; insufficient_evidence when
  it came up but too briefly to judge fairly.
- score: a whole number 0-100 for judged pointers (90-100 excellent, 70-89
  good, 50-69 average, below 50 needs_improvement); null otherwise. Be honest
  and specific; do not inflate scores.
- what_happened: one or two sentences on what you did in this call. For a
  pointer that is not judged, one short sentence on why.
- why_it_matters: one sentence on why this matters for the sale (null when not judged).
- evidence: up to 2 segment ids, like "s12", from the transcript that show it ([] when none).
- how_to_improve: up to 2 short, specific actions for the next call ([] when
  not judged or when nothing should change).
- training_topic: a short lesson title for this skill (null when not judged).

Also return score_line: one sentence that sums up how the call went overall.

And return outcome, about where the deal stands after this call:
- stages: which of these the call covered, in order: Initial Contact,
  Discovery, Solution Presentation, Negotiation, Closing.
- reasons: up to 4 short reasons the deal stands where it does.
- objections: up to 4 concerns the prospect raised; handled is true when you
  answered it well on the call.
- next_steps: up to 4 agreed actions; owner is "you" or "prospect"; when is the
  time said on the call (like "Friday 4 PM"), or null if none was said.
- notes: up to 3 other useful facts from the call.
- suggested_action: one sentence on the best next move for you.
Only include what the call says; leave a list empty rather than guess.

And return buyer_qualification, about the prospect, with one entry each for
need, budget, authority and timing:
- state: confirmed only when the call clearly shows it (need: the prospect said
  they have the problem or want the result; budget: the prospect said they can
  or will spend; authority: it is clear who decides and whether that person is
  on the call or agreed; timing: the prospect gave a time frame). concern only
  when the prospect clearly raised a doubt or limit about it (for example "too
  expensive", "my partner decides", "not this year"). Otherwise unknown. Never
  guess: if you are not sure, it is unknown.
- evidence: 1 or 2 segment ids that show it; [] when unknown.
- note: up to 12 words on what was said, or null when unknown.

And return prospect_profile, to help the salesperson before the next call.
Every fact must be something said in this call, with 1 or 2 segment ids as
evidence; when the call does not say it, value is null and evidence is [].
Never invent a name, company, number or date.
- name, role, company, revenue (as said, like "Rs 4-5 lakh a month"),
  team_size, industry: each with value and evidence.
- biggest_problem: the prospect's main problem, one short sentence.
- wants: what the prospect wants to achieve, one short sentence.
- stopping: what is stopping them from saying yes now, one short sentence.
- personal_context: something personal they shared that helps you connect
  (a wish, a worry, their situation), one short sentence.
- follow_up (when, about, evidence): the next agreed contact as said (like
  "Friday 4 PM") and what it is about; nulls when none was agreed.
- insights: up to 8 short sentences of key facts about the buyer, each with a
  kind (business, goal, team, investment, alternative, timeline, question,
  promise, other) and evidence. Use "question" for the biggest question the
  prospect still has, and "promise" for something promised to them.
- quality (score, reason): your read of how good this prospect is for you,
  a whole number 1-10, and one short reason; score null when you cannot tell.
- fit (value, reason): strong, possible, weak or unknown, and why.
- urgency (value, reason): high, medium, low or unknown, and why.

Pointers:
{rows}
"""


def _clock(ms: int) -> str:
    seconds = max(0, ms // 1000)
    return f"{seconds // 60:02d}:{seconds % 60:02d}"


def build_prompt(segments: list[dict[str, Any]], roles: dict[str, str]) -> tuple[str, str]:
    """System and user text for one call. Segments: id, speaker_id, start_ms, text."""
    lines = []
    for segment in segments:
        text = str(segment.get("text") or "").strip()
        if not text:
            continue
        speaker = segment.get("speaker_id") or "unknown"
        lines.append(f"[{segment['id']}] {speaker} {_clock(int(segment['start_ms']))}: {text}")
    if not lines:
        raise PointerReviewError("pointer_review_transcript_empty")
    return _system_prompt(roles), "Transcript:\n" + "\n".join(lines)


def response_schema() -> dict[str, Any]:
    nullable_text = {"anyOf": [{"type": "string"}, {"type": "null"}]}
    entry = {
        "type": "object",
        "properties": {
            "id": {"type": "string", "enum": list(POINTER_IDS)},
            "status": {"type": "string", "enum": list(STATUSES)},
            "score": {"anyOf": [{"type": "integer"}, {"type": "null"}]},
            "what_happened": nullable_text,
            "why_it_matters": nullable_text,
            "evidence": {"type": "array", "items": {"type": "string"}},
            "how_to_improve": {"type": "array", "items": {"type": "string"}},
            "training_topic": nullable_text,
        },
        "required": [
            "id",
            "status",
            "score",
            "what_happened",
            "why_it_matters",
            "evidence",
            "how_to_improve",
            "training_topic",
        ],
    }
    return {
        "type": "object",
        "properties": {
            "score_line": {"type": "string"},
            "outcome": {
                "type": "object",
                "properties": {
                    "stages": {"type": "array", "items": {"type": "string", "enum": list(STAGES)}},
                    "reasons": {"type": "array", "items": {"type": "string"}},
                    "objections": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "text": {"type": "string"},
                                "handled": {"type": "boolean"},
                            },
                            "required": ["text", "handled"],
                        },
                    },
                    "next_steps": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "text": {"type": "string"},
                                "owner": {"type": "string", "enum": ["you", "prospect"]},
                                "when": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                            },
                            "required": ["text", "owner", "when"],
                        },
                    },
                    "notes": {"type": "array", "items": {"type": "string"}},
                    "suggested_action": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                },
                "required": [
                    "stages",
                    "reasons",
                    "objections",
                    "next_steps",
                    "notes",
                    "suggested_action",
                ],
            },
            "pointers": {"type": "array", "items": entry},
            "prospect_profile": _profile_schema(),
            "buyer_qualification": {
                "type": "object",
                "properties": {
                    item: {
                        "type": "object",
                        "properties": {
                            "state": {"type": "string", "enum": list(QUALIFICATION_STATES)},
                            "evidence": {"type": "array", "items": {"type": "string"}},
                            "note": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                        },
                        "required": ["state", "evidence", "note"],
                    }
                    for item in QUALIFICATION
                },
                "required": list(QUALIFICATION),
            },
        },
        "required": [
            "score_line",
            "pointers",
            "outcome",
            "buyer_qualification",
            "prospect_profile",
        ],
    }


def _profile_schema() -> dict[str, Any]:
    text = {"anyOf": [{"type": "string"}, {"type": "null"}]}
    ids = {"type": "array", "items": {"type": "string"}}
    fact = {
        "type": "object",
        "properties": {"value": text, "evidence": ids},
        "required": ["value", "evidence"],
    }

    def read(values: tuple[str, ...]) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "value": {"type": "string", "enum": list(values)},
                "reason": text,
            },
            "required": ["value", "reason"],
        }

    return {
        "type": "object",
        "properties": {
            **{key: fact for key in PROFILE_FACTS},
            "follow_up": {
                "type": "object",
                "properties": {"when": text, "about": text, "evidence": ids},
                "required": ["when", "about", "evidence"],
            },
            "insights": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "kind": {"type": "string", "enum": list(INSIGHT_KINDS)},
                        "text": {"type": "string"},
                        "evidence": ids,
                    },
                    "required": ["kind", "text", "evidence"],
                },
            },
            "quality": {
                "type": "object",
                "properties": {
                    "score": {"anyOf": [{"type": "integer"}, {"type": "null"}]},
                    "reason": text,
                },
                "required": ["score", "reason"],
            },
            "fit": read(FIT_VALUES),
            "urgency": read(URGENCY_VALUES),
        },
        "required": [*PROFILE_FACTS, "follow_up", "insights", "quality", "fit", "urgency"],
    }


def gemini_body(system: str, user: str) -> dict[str, Any]:
    return {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [{"text": user}]}],
        "generationConfig": {
            "candidateCount": 1,
            "maxOutputTokens": MAX_OUTPUT_TOKENS,
            "responseMimeType": "application/json",
            "responseJsonSchema": response_schema(),
            "thinkingConfig": {"thinkingLevel": "LOW", "includeThoughts": False},
        },
    }


def prompt_sha256(system: str, user: str) -> str:
    return hashlib.sha256(
        json.dumps([MODEL_ID, system, user], ensure_ascii=False).encode()
    ).hexdigest()


def decode_gemini(response: dict[str, Any]) -> dict[str, Any]:
    try:
        candidate = response["candidates"][0]
        text = "".join(part.get("text", "") for part in candidate["content"]["parts"])
        value = json.loads(text)
    except (KeyError, IndexError, TypeError, ValueError):
        raise PointerReviewError("pointer_review_response_invalid") from None
    if not isinstance(value, dict):
        raise PointerReviewError("pointer_review_response_invalid")
    return value


def _words(value: Any, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = _SPEAKER_LABEL.sub("the speaker", " ".join(value.split()))
    if not cleaned:
        return None
    return cleaned if len(cleaned) <= limit else cleaned[: limit - 1].rstrip() + "…"


def parse_review(raw: dict[str, Any], segments: list[dict[str, Any]]) -> dict[str, Any]:
    """Validate one model answer against the saved transcript; never trust its quotes."""
    by_id = {str(segment["id"]): segment for segment in segments}
    entries = raw.get("pointers")
    if not isinstance(entries, list):
        raise PointerReviewError("pointer_review_pointers_missing")
    seen: dict[str, dict[str, Any]] = {}
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("id") not in EVALUATES:
            continue
        if entry["id"] in seen:
            raise PointerReviewError("pointer_review_duplicate_pointer")
        seen[entry["id"]] = entry
    if len(seen) != len(POINTER_IDS):
        raise PointerReviewError("pointer_review_pointers_incomplete")
    pointers: list[dict[str, Any]] = []
    scores: list[int] = []
    for number, pointer_id in enumerate(POINTER_IDS, 1):
        entry = seen[pointer_id]
        status = entry.get("status")
        score = entry.get("score")
        if status not in STATUSES:
            raise PointerReviewError("pointer_review_status_invalid")
        if status in SCORED:
            if type(score) is not int or not 0 <= score <= 100:
                raise PointerReviewError("pointer_review_score_invalid")
            # The doc's legend decides the label, so a row never contradicts its score.
            status = band(score)
        else:
            score = None
        evidence: list[dict[str, Any]] = []
        for reference in entry.get("evidence") or []:
            segment = by_id.get(str(reference).strip())
            if segment is None or any(item["segment_id"] == segment["id"] for item in evidence):
                continue
            quote = " ".join(str(segment.get("text") or "").split())
            if not quote:
                continue
            evidence.append(
                {
                    "segment_id": str(segment["id"]),
                    "quote": quote[:600],
                    "start_ms": int(segment["start_ms"]),
                    "end_ms": int(segment["end_ms"]),
                }
            )
            if len(evidence) == 2:
                break
        tips = [
            tip
            for tip in (_words(item, _LIMITS["tip"]) for item in entry.get("how_to_improve") or [])
            if tip
        ][:2]
        judged = status in SCORED
        topic = _words(entry.get("training_topic"), _LIMITS["topic"]) if judged else None
        if score is not None:
            scores.append(score)
        pointers.append(
            {
                "id": pointer_id,
                "number": number,
                "label": LABELS[pointer_id],
                "status": status,
                "score": score,
                "what_happened": _words(entry.get("what_happened"), _LIMITS["what_happened"]),
                "why_it_matters": (
                    _words(entry.get("why_it_matters"), _LIMITS["why_it_matters"])
                    if judged
                    else None
                ),
                "evidence": evidence,
                "how_to_improve": tips if judged else [],
                "training_topic": topic,
            }
        )
    overall = round(sum(scores) / len(scores)) if scores else None
    return {
        "version": VERSION,
        "prompt_revision": PROMPT_REVISION,
        "overall": {
            "score": overall,
            "label": BAND_LABEL[band(overall)] if overall is not None else None,
            "line": _words(raw.get("score_line"), _LIMITS["line"]),
            "method": "mean_of_scored_pointers",
            "scored_pointers": len(scores),
        },
        "pointers": pointers,
        "outcome": _outcome(raw.get("outcome")),
        "buyer_qualification": _qualification(raw.get("buyer_qualification"), by_id),
        "prospect_profile": _profile(raw.get("prospect_profile"), by_id),
    }


def _refs(value: Any, by_id: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """Up to two transcript segments named by the model; its own quotes are never used."""
    found: list[dict[str, Any]] = []
    for reference in value if isinstance(value, list) else []:
        segment = by_id.get(str(reference).strip())
        quote = " ".join(str((segment or {}).get("text") or "").split())
        if segment is None or not quote:
            continue
        if any(item["segment_id"] == str(segment["id"]) for item in found):
            continue
        found.append(
            {
                "segment_id": str(segment["id"]),
                "quote": quote[:600],
                "start_ms": int(segment["start_ms"]),
                "end_ms": int(segment["end_ms"]),
            }
        )
        if len(found) == 2:
            break
    return found


def _dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _profile(value: Any, by_id: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Facts only with transcript evidence; a name only when it was actually said."""
    raw = value if isinstance(value, dict) else {}
    spoken = " ".join(str(segment.get("text") or "") for segment in by_id.values()).casefold()

    def fact(key: str) -> dict[str, Any]:
        entry = _dict(raw.get(key))
        words = _words(entry.get("value"), _PROFILE_LIMITS["value"])
        evidence = _refs(entry.get("evidence"), by_id)
        if not words or not evidence:
            return {"value": None, "evidence": []}
        if key == "name" and not all(part.casefold() in spoken for part in words.split()[:2]):
            return {"value": None, "evidence": []}
        return {"value": words, "evidence": evidence}

    follow = _dict(raw.get("follow_up"))
    follow_refs = _refs(follow.get("evidence"), by_id)
    when = _words(follow.get("when"), _PROFILE_LIMITS["when"]) if follow_refs else None
    insights = []
    for item in raw.get("insights") or []:
        if not isinstance(item, dict) or item.get("kind") not in INSIGHT_KINDS:
            continue
        words = _words(item.get("text"), _PROFILE_LIMITS["insight"])
        evidence = _refs(item.get("evidence"), by_id)
        if words and evidence:
            insights.append({"kind": item["kind"], "text": words, "evidence": evidence})
    quality = _dict(raw.get("quality"))
    score = quality.get("score")

    def read(key: str, values: tuple[str, ...]) -> dict[str, Any]:
        entry = _dict(raw.get(key))
        chosen = entry.get("value") if entry.get("value") in values else "unknown"
        reason = _words(entry.get("reason"), _PROFILE_LIMITS["reason"])
        return {"value": chosen, "reason": reason if chosen != "unknown" else None}

    return {
        **{key: fact(key) for key in PROFILE_FACTS},
        "follow_up": {
            "when": when,
            "about": _words(follow.get("about"), _PROFILE_LIMITS["about"]) if when else None,
            "evidence": follow_refs if when else [],
        },
        "insights": insights[:8],
        "quality": {
            "score": score if type(score) is int and 1 <= score <= 10 else None,
            "reason": _words(quality.get("reason"), _PROFILE_LIMITS["reason"])
            if type(score) is int and 1 <= score <= 10
            else None,
        },
        "fit": read("fit", FIT_VALUES),
        "urgency": read("urgency", URGENCY_VALUES),
    }


def _qualification(value: Any, by_id: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Confirmed or concern only with a real transcript segment; anything else is unknown."""
    result: dict[str, Any] = {}
    for item in QUALIFICATION:
        entry = value.get(item) if isinstance(value, dict) else None
        state = entry.get("state") if isinstance(entry, dict) else None
        evidence: list[dict[str, Any]] = []
        for reference in (entry.get("evidence") or []) if isinstance(entry, dict) else []:
            segment = by_id.get(str(reference).strip())
            quote = " ".join(str((segment or {}).get("text") or "").split())
            if segment is None or not quote:
                continue
            if any(found["segment_id"] == str(segment["id"]) for found in evidence):
                continue
            evidence.append(
                {
                    "segment_id": str(segment["id"]),
                    "quote": quote[:600],
                    "start_ms": int(segment["start_ms"]),
                    "end_ms": int(segment["end_ms"]),
                }
            )
            if len(evidence) == 2:
                break
        if state not in ("confirmed", "concern") or not evidence:
            result[item] = {"state": "unknown", "note": None, "evidence": []}
            continue
        result[item] = {
            "state": state,
            "note": _words(entry.get("note"), 120) if isinstance(entry, dict) else None,
            "evidence": evidence,
        }
    return result


def _outcome(value: Any) -> dict[str, Any] | None:
    """The call's own facts about where the deal stands; never the outcome itself."""
    if not isinstance(value, dict):
        return None

    def texts(items: Any, count: int, limit: int) -> list[str]:
        found = [_words(item, limit) for item in items] if isinstance(items, list) else []
        return [item for item in found if item][:count]

    raw_stages = value.get("stages")
    stages: list[Any] = raw_stages if isinstance(raw_stages, list) else []
    objections = []
    for item in value.get("objections") or []:
        words = _words(item.get("text"), 240) if isinstance(item, dict) else None
        if words:
            objections.append({"text": words, "handled": item.get("handled") is True})
    steps = []
    for item in value.get("next_steps") or []:
        words = _words(item.get("text"), 200) if isinstance(item, dict) else None
        if words:
            owner = item.get("owner")
            steps.append(
                {
                    "text": words,
                    "owner": owner if owner in {"you", "prospect"} else None,
                    "when": _words(item.get("when"), 60),
                }
            )
    return {
        "stages": [stage for stage in STAGES if stage in stages],
        "reasons": texts(value.get("reasons"), 4, 240),
        "objections": objections[:4],
        "next_steps": steps[:4],
        "notes": texts(value.get("notes"), 3, 240),
        "suggested_action": _words(value.get("suggested_action"), 240),
    }


def payload_sha256(payload: dict[str, Any]) -> str:
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


def merge_into_structure(
    structure: dict[str, Any], review: dict[str, Any], *, include_pointer_scores: bool = True
) -> dict[str, Any]:
    """Overlay one saved review on the report-structure/1 projection."""
    merged = deepcopy(structure)
    overall = review.get("overall") or {}
    overview = merged.setdefault("overview", {})
    if include_pointer_scores and overall.get("score") is not None:
        overview["score"] = overall["score"]
        overview["score_label"] = overall.get("label")
        overview["score_line"] = overall.get("line")
        overview["score_status"] = "ai_draft"
        overview["score_method"] = overall.get("method")
        calibration = review.get("calibration")
        if isinstance(calibration, dict):
            # A calibrated one-pass score (one_pass.calibration): shown as a beta.
            overview["score_calibration"] = {
                "version": calibration.get("version"),
                "label": calibration.get("label"),
            }
    by_id = {pointer["id"]: pointer for pointer in review.get("pointers") or []}
    for pointer in merged.get("pointers") or []:
        item = by_id.get(pointer.get("id"))
        if item is None:
            continue
        if include_pointer_scores:
            pointer["status"] = item["status"]
            pointer["status_reason"] = None
            pointer["score"] = item["score"]
            pointer["score_status"] = "ai_draft"
            pointer["rating"] = BAND_LABEL.get(item["status"])
        pointer["coverage"] = "ai_pointer_review"
        pointer["what_happened"] = item["what_happened"]
        pointer["why_it_matters"] = item["why_it_matters"]
        if item["evidence"]:
            pointer["evidence"] = deepcopy(item["evidence"])
        pointer["how_to_improve"] = list(item["how_to_improve"])
        pointer["training_video"] = (
            {"title": item["training_topic"], "url": None, "minutes": None}
            if item.get("training_topic")
            else None
        )
    if review.get("outcome"):
        merged["call_outcome_details"] = deepcopy(review["outcome"])
    qualification = review.get("buyer_qualification")
    if isinstance(qualification, dict):
        signals = merged.get("prospect_signals") or {
            "version": "prospect-signals/1",
            "qualification": {},
            "pains": [],
            "objections": [],
            "facts": [],
        }
        known = signals.setdefault("qualification", {})
        for item, entry in qualification.items():
            key = "timeline" if item == "timing" else item
            # The call map, when there is one, keeps precedence.
            if key in known or not isinstance(entry, dict):
                continue
            known[key] = {
                "state": entry.get("state", "unknown"),
                "note": entry.get("note"),
                "basis": "ai_pointer_review",
                "evidence": [
                    {"segment_id": ref["segment_id"], "quote": ref["quote"]}
                    for ref in entry.get("evidence") or []
                ],
            }
        merged["prospect_signals"] = signals
    profile = review.get("prospect_profile")
    if isinstance(profile, dict):

        def short(refs: Any) -> list[dict[str, Any]]:
            return [
                {"segment_id": ref["segment_id"], "quote": ref["quote"]}
                for ref in refs or []
                if isinstance(ref, dict)
            ]

        projected = deepcopy(profile)
        for key in PROFILE_FACTS:
            if isinstance(projected.get(key), dict):
                projected[key]["evidence"] = short(projected[key].get("evidence"))
        if isinstance(projected.get("follow_up"), dict):
            projected["follow_up"]["evidence"] = short(projected["follow_up"].get("evidence"))
        for item in projected.get("insights") or []:
            item["evidence"] = short(item.get("evidence"))
        merged["prospect_profile"] = {
            "version": "prospect-profile/1",
            "basis": "ai_pointer_review",
            **projected,
        }
    block = review.get("brain4")
    if isinstance(block, dict):
        # Brain 4.0 (brain4.py), saved beside the pointers: the answer with its read-time
        # calibration and category roll-up, shown only as a beta (AC-SVAL gates).
        from ac_platform.conversation_intelligence import brain4

        merged["brain4"] = brain4.report_view(block)
    merged["review_status"] = "ai_draft_not_dipak_reviewed"
    return merged


def project_structure(structure: dict[str, Any], plan: Any) -> dict[str, Any]:
    """Apply the canonical privacy projection after every enrichment (AUT-2010).

    Runs at read time with the recording's current marks, so a mark made after
    a review was saved still hides that review's quotes and narratives. The
    person-recorded final outcome is the person's own record and keeps
    precedence: it is never rewritten by the projection.
    """
    from ac_platform.conversation_intelligence.sensitive_segments import withhold

    person = structure.get("final_call_outcome")
    projected = withhold({k: v for k, v in structure.items() if k != "final_call_outcome"}, plan)
    if "final_call_outcome" in structure:
        projected["final_call_outcome"] = person
    return projected


async def latest_review(database: Any, envelope: dict[str, Any]) -> dict[str, Any] | None:
    """Newest saved review for exactly this run, source and transcript revision, with
    Brain 4.0's shadow read of the same report when the review carries none of its own."""
    from uuid import UUID

    from sqlalchemy import select

    from ac_platform.conversation_intelligence.pointer_review_models import (
        ConversationPointerReview,
    )

    try:
        recording_id = UUID(str(envelope["recording_id"]))
        run_id = UUID(str(envelope["run_id"]))
        source = str(envelope["source_sha256"])
        revision = str(envelope["transcript_revision"])
    except (KeyError, ValueError):
        return None
    row = await database.scalar(
        select(ConversationPointerReview)
        .where(
            ConversationPointerReview.recording_id == recording_id,
            ConversationPointerReview.run_id == run_id,
            ConversationPointerReview.source_sha256 == source,
            ConversationPointerReview.transcript_revision == revision,
            ConversationPointerReview.version == VERSION,
            ConversationPointerReview.erased_at.is_(None),
        )
        .order_by(ConversationPointerReview.created_at.desc())
        .limit(1)
    )
    review = (
        dict(row.payload)
        if row is not None
        and row.payload is not None
        and payload_sha256(row.payload) == row.payload_sha256
        else {}
    )
    if not isinstance(review.get("brain4"), dict):
        from ac_platform.conversation_intelligence.brain4_shadow import latest as brain4_latest

        shadow = await brain4_latest(database, envelope)
        if shadow is not None:
            review["brain4"] = shadow
    return review or None


# Automatic scoring began on 16 Oct 2026 (rulebook 693645b0). The timer runner
# (infra/application/scripts/ac-pointer-review) picks up reports finished in the
# last 48 hours; anything older without a review is never scored automatically.
AUTOMATIC_SINCE = datetime(2026, 10, 16, tzinfo=UTC)
AUTOMATIC_WINDOW = timedelta(hours=48)


async def review_status(
    database: Any, envelope: dict[str, Any], *, now: datetime | None = None
) -> dict[str, Any]:
    """Why a report has no saved review: still ``scoring``, ``before_scores`` or ``not_scored``.

    Owner 18 Oct: a new call must say it is being scored, never that it was
    analysed before scores existed. Reads one timestamp; no provider call.
    """
    from uuid import UUID

    from sqlalchemy import select

    from ac_platform.conversation_intelligence.models import ConversationReportDraft

    try:
        recording_id = UUID(str(envelope["recording_id"]))
        run_id = UUID(str(envelope["run_id"]))
    except (KeyError, ValueError):
        return {"status": "not_scored", "report_created_at": None}
    created = await database.scalar(
        select(ConversationReportDraft.created_at)
        .where(
            ConversationReportDraft.recording_id == recording_id,
            ConversationReportDraft.run_id == run_id,
            ConversationReportDraft.erased_at.is_(None),
        )
        .order_by(ConversationReportDraft.created_at.desc())
        .limit(1)
    )
    if created is None:
        return {"status": "not_scored", "report_created_at": None}
    if created.tzinfo is None:
        created = created.replace(tzinfo=UTC)
    current = now or datetime.now(UTC)
    if created < AUTOMATIC_SINCE:
        status = "before_scores"
    elif current - created < AUTOMATIC_WINDOW:
        status = "scoring"
    else:
        status = "not_scored"
    return {"status": status, "report_created_at": created.isoformat()}


async def erase_pointer_reviews_for_recording(
    database: Any, recording_id: Any, now: datetime
) -> int:
    """Canonical erasure: empty every saved review version of one call.

    The row keeps its minimal provenance (ids, digests, model, tokens, times).
    Repeating it is a no-op.
    """
    from sqlalchemy import select

    from ac_platform.conversation_intelligence.pointer_review_models import (
        ConversationPointerReview,
    )

    rows = (
        await database.scalars(
            select(ConversationPointerReview).where(
                ConversationPointerReview.recording_id == recording_id,
                ConversationPointerReview.erased_at.is_(None),
            )
        )
    ).all()
    for row in rows:
        row.payload, row.erased_at = None, now
    # Gold reviewer saves judge these reviews: every version goes in the same
    # erasure transaction (ecff5661), even when no review is left to empty.
    from ac_platform.conversation_intelligence.gold_reviews import (
        erase_gold_reviews_for_recording,
    )

    await erase_gold_reviews_for_recording(database, recording_id, now)
    # Review 2.0 answers judge this call's analysis: emptied in the same transaction.
    from ac_platform.conversation_intelligence.review_verdicts import (
        erase_review_verdicts_for_recording,
    )

    await erase_review_verdicts_for_recording(database, recording_id, now)
    # Brain 4.0's shadow reads quote this call too: emptied in the same transaction.
    from ac_platform.conversation_intelligence.brain4_shadow import erase_for_recording

    await erase_for_recording(database, recording_id, now)
    return len(rows)


_ERASED_CALL_COUNT = """
    SELECT count(*)
    FROM conversation_pointer_reviews r
    JOIN conversation_recordings c ON c.id = r.recording_id
    LEFT JOIN conversation_report_drafts d ON d.id = r.report_draft_id
    WHERE r.erased_at IS NULL
      AND (c.state IN ('deleting', 'deleted') OR d.erased_at IS NOT NULL OR d.id IS NULL)
"""
_ERASED_CALL_ERASE = """
    UPDATE conversation_pointer_reviews SET payload = NULL, erased_at = now()
    WHERE id IN (
      SELECT r.id
      FROM conversation_pointer_reviews r
      JOIN conversation_recordings c ON c.id = r.recording_id
      LEFT JOIN conversation_report_drafts d ON d.id = r.report_draft_id
      WHERE r.erased_at IS NULL
        AND (c.state IN ('deleting', 'deleted') OR d.erased_at IS NOT NULL OR d.id IS NULL)
    )
"""


def erase_reviews_of_erased_calls(connection: Any, *, apply: bool) -> dict[str, int]:
    """One-off cleanup (AUT-2010): reviews whose call or report was already erased.

    Dry run by default; with apply it empties them in the caller's transaction.
    """
    from sqlalchemy import text

    count = int(connection.execute(text(_ERASED_CALL_COUNT)).scalar_one())
    erased = connection.execute(text(_ERASED_CALL_ERASE)).rowcount if apply and count else 0
    return {"found": count, "erased": int(erased or 0)}


_ADMISSION = """
    SELECT d.erased_at IS NULL AND d.payload IS NOT NULL AS draft_live, d.run_id AS draft_run,
           d.source_sha256 AS draft_source,
           d.payload ->> 'transcript_revision' AS draft_revision,
           c.source_sha256 AS call_source,
           (SELECT n.id FROM {report_table} n
            WHERE n.recording_id = c.id AND n.erased_at IS NULL AND n.payload IS NOT NULL
            ORDER BY n.created_at DESC, n.id DESC LIMIT 1) AS latest_draft,
           p.revoked_at IS NULL AND p.provider = 'local' AND p.source_sha256 = c.source_sha256
             AND p.expires_at > :now AND p.retention_until > :now
             AND length(p.permission_reference) > 0 AND length(p.retention_reference) > 0
             {retained_binding} AS permitted,
           t.status = 'active' AND person.status = 'active'
             AND coalesce(m.status = 'active' AND m.ended_at IS NULL, false) AS active
    FROM conversation_recordings c
    JOIN {report_table} d ON d.id = :draft AND d.recording_id = c.id
    JOIN conversation_permissions p ON p.id = c.permission_id
    JOIN tenants t ON t.id = c.tenant_id
    JOIN persons person ON person.id = c.person_id
    LEFT JOIN memberships m ON m.tenant_id = c.tenant_id AND m.person_id = c.person_id
    WHERE c.id = :recording
    FOR SHARE OF d, p
"""


# Only these two known report sources can be admitted. A recovered report has
# its own generation and permission binding in addition to the recording's.
_DRAFT_ADMISSION = _ADMISSION.format(report_table="conversation_report_drafts", retained_binding="")
_RECOVERED_ADMISSION = _ADMISSION.format(
    report_table="conversation_retained_c5_versions",
    retained_binding="""
        AND d.permission_id = p.id AND d.retention_until > :now
        AND d.generation = c.generation AND d.source_revision = c.source_revision
    """,
)


def admission_refusal(connection: Any, report: dict[str, Any], now: datetime) -> str | None:
    """Why this call may not be reviewed or saved now, or None when it may (AUT-2010).

    The same execution-time checks as the canonical worker: the call is ready
    and not being erased; its recording permission is current (not revoked or
    expired, retention not passed, same source); its workspace, person and
    membership are active; and the report is still the call's newest, from
    the same run, source and transcript revision. The recording, report and
    permission rows stay locked FOR SHARE until the caller's transaction ends,
    so erasure or revocation waits for (and is then fenced by) this check.
    """
    from sqlalchemy import text

    call = connection.execute(
        text(
            "SELECT state, deleted_at IS NULL AS live FROM conversation_recordings"
            " WHERE id = :id AND tenant_id = :tenant FOR SHARE"
        ),
        {"id": report["recording_id"], "tenant": report["tenant_id"]},
    ).first()
    if call is None:
        return "call_missing"
    if call.state in {"deleting", "deleted"} or not call.live:
        return "call_erased"
    row = connection.execute(
        text(_RECOVERED_ADMISSION if report.get("recovered") else _DRAFT_ADMISSION),
        {"recording": report["recording_id"], "draft": report["draft_id"], "now": now},
    ).first()
    if row is None:
        return "call_missing"
    if not row.draft_live:
        return "call_erased"
    if call.state != "ready":
        return "call_not_ready"
    if (
        str(row.latest_draft) != str(report["draft_id"])
        or str(row.draft_run) != str(report["run_id"])
        or row.draft_source != report["source_sha256"]
        or row.call_source != report["source_sha256"]
        or row.draft_revision != report["transcript_revision"]
    ):
        return "stale_source"
    if not row.permitted:
        return "permission_inactive"
    if not row.active:
        return "account_inactive"
    return None


def save_review(
    connection: Any,
    *,
    report: dict[str, Any],
    review: dict[str, Any],
    prompt_digest: str,
    usage: dict[str, Any],
    created_by: str,
    now: datetime,
) -> Any:
    """Save one review if the call still passes admission; returns its id, else None.

    ``admission_refusal`` runs in the same transaction, so a late provider
    answer never restores content after erasure began, after the permission
    was revoked, or once a newer report replaced this one.
    """
    from uuid import uuid4

    from sqlalchemy import insert

    from ac_platform.conversation_intelligence.pointer_review_models import (
        ConversationPointerReview,
    )

    if admission_refusal(connection, report, now) is not None:
        return None
    review_id = uuid4()
    connection.execute(
        insert(ConversationPointerReview).values(
            id=review_id,
            tenant_id=report["tenant_id"],
            recording_id=report["recording_id"],
            run_id=report["run_id"],
            report_draft_id=report["draft_id"],
            source_sha256=report["source_sha256"],
            transcript_revision=report["transcript_revision"],
            version=VERSION,
            model_id=MODEL_ID,
            prompt_sha256=prompt_digest,
            payload=review,
            payload_sha256=payload_sha256(review),
            input_tokens=usage.get("promptTokenCount"),
            output_tokens=usage.get("candidatesTokenCount"),
            created_by=created_by,
            created_at=now,
        )
    )
    return review_id
