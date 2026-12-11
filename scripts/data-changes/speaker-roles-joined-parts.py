"""Calls whose two sides may be swapped across transcript parts (Dipak, 11 Dec 2026). READ-ONLY.

A Gemini Flash-Lite transcript longer than one request (15 minutes) is heard as ten-minute
parts joined on 30-second overlaps (``gemini_audio.stitched_rows``). Before
fix/sx-speaker-roles a part's voices took the earlier part's speakers even when the overlap
contradicted itself, or by order of first speech when it showed nothing, and the automatic
speaker labels (v1.115.0) then confirmed whole-call roles on such calls. On Dipak's
30-minute call with a lead the last part came out swapped, so the seller's own office
became the prospect's personal context.

This script lists those calls and changes nothing: it opens one read-only transaction and
rolls it back. Per call it reports:

- ``parts``: how many requests heard it, and its speaker ids;
- ``auto_labelled``: its speakers were saved automatically (every speaker ``source: auto``);
- per part, the call's own facts (deep call data) that belong to one side (the seller's
  offers and promises; the prospect's company, needs and promises) and whose every quote
  comes from the voice the call's speakers put on that side (``same_side``) or on the
  other side (``other_side``). A swapped part shows mostly ``other_side``.

The corrections it names are separate, owner-approved data changes (OWNER-APPROVED DATA
CHANGES), never applied here:

- ``withdraw_auto_label``: a call heard in parts keeps no automatic speaker revision (the
  speakers card asks again; the fix no longer makes one);
- ``retranscribe``: a part whose one-sided facts mostly come from the other side: a fresh
  C2 for the call (joined by the fixed rule) and its report again.

    docker exec -i <api> python - '<input JSON>' < speaker-roles-joined-parts.py
input: {"days": 30 (1-365), "tenant": optional workspace id}
Prints ids and counts only: no names, numbers, transcripts or audio.
"""

from __future__ import annotations

import asyncio
import json
import sys
from bisect import bisect_right
from collections import Counter
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from ac_platform.application.settings import get_settings
from ac_platform.call_data.models import CallObject
from ac_platform.conversation_intelligence import gemini_audio
from ac_platform.conversation_intelligence.models import ConversationCheckpoint
from ac_platform.conversation_intelligence.speaker_map import predict_speaker_map
from ac_platform.conversation_intelligence.speaker_map_models import (
    ConversationSpeakerMapRevision,
)

# Facts only one side states: the seller's offer and promises; the prospect's business,
# needs and promises.
SELLER_PREFIXES = ("offer.",)
SELLER_TYPES = frozenset({"commitment.seller_promise"})
PROSPECT_PREFIXES = ("need.", "company.")
PROSPECT_TYPES = frozenset({"commitment.prospect_promise"})
# A part is suspect when at least this many one-sided facts come only from the other side
# and they outnumber the ones from the right side.
SUSPECT_MIN = 2

# Each call's newest transcript, its recipe and length from the manifest (no payloads).
_LATEST = text(
    """
    SELECT DISTINCT ON (recording_id) id, tenant_id, recording_id,
           manifest->>'revision' AS recipe, manifest->'config'->>'duration_ms' AS duration
    FROM conversation_checkpoints
    WHERE stage = 'C2' AND created_at >= :since AND erased_at IS NULL
    ORDER BY recording_id, created_at DESC, id DESC
    """
)
RECIPES = frozenset(gemini_audio.FORMAT_RECIPES.values())
_SUBMISSIONS = text(
    """
    SELECT submission_id FROM conversation_guest_submissions
    WHERE tenant_id = :tenant AND recording_id = :recording
    """
)


def _side(type_key: str) -> str | None:
    if type_key in SELLER_TYPES or type_key.startswith(SELLER_PREFIXES):
        return "seller"
    if type_key in PROSPECT_TYPES or type_key.startswith(PROSPECT_PREFIXES):
        return "prospect"
    return None


def _role_side(role: object) -> str | None:
    return (
        "seller" if role in ("you", "salesperson") else "prospect" if role == "prospect" else None
    )


def _cuts(duration_ms: int) -> list[int]:
    """Where each later part's turns begin on the call's clock (each overlap's middle)."""
    return [
        offset + gemini_audio.OVERLAP_MS // 2 for offset, _ in gemini_audio.plan_parts(duration_ms)
    ][1:]


async def _roles(
    db: AsyncSession, tenant: UUID, recording: UUID, transcript: dict[str, Any]
) -> tuple[dict[str, str], bool]:
    """The call's speaker roles as its report reads them: the newest saved revision for
    this transcript, else the words' prediction; and whether that revision was automatic."""
    submissions = list(
        (await db.scalars(_SUBMISSIONS, {"tenant": tenant, "recording": recording})).all()
    )
    saved = None
    if submissions:
        saved = await db.scalar(
            select(ConversationSpeakerMapRevision)
            .where(
                ConversationSpeakerMapRevision.tenant_id == tenant,
                ConversationSpeakerMapRevision.submission_id.in_(submissions),
            )
            .order_by(ConversationSpeakerMapRevision.revision.desc())
            .limit(1)
        )
    if saved is not None and saved.transcript_revision == transcript.get("revision"):
        speakers = [row for row in saved.speakers if isinstance(row, dict)]
        auto = bool(speakers) and all(row.get("source") == "auto" for row in speakers)
        return {str(row["speaker_id"]): str(row.get("role")) for row in speakers}, auto
    predicted = predict_speaker_map(transcript, account_holder_name=None)
    return {
        str(row["speaker_id"]): str(row["role"]) for row in predicted["speakers"] if row["role"]
    }, False


async def _facts(db: AsyncSession, recording: UUID) -> list[CallObject]:
    rows = (
        await db.scalars(
            select(CallObject).where(
                CallObject.recording_id == recording,
                CallObject.pipeline == "deep",
                CallObject.retracted.is_(False),
                CallObject.erased_at.is_(None),
            )
        )
    ).all()
    superseded = {row.supersedes_id for row in rows if row.supersedes_id is not None}
    return [row for row in rows if row.id not in superseded]


async def survey(db: AsyncSession, *, days: int, tenant: UUID | None) -> dict[str, Any]:
    since = datetime.now(UTC) - timedelta(days=days)
    calls: list[dict[str, Any]] = []
    totals: Counter[str] = Counter()
    for checkpoint_id, workspace, recording, recipe, length in (
        await db.execute(_LATEST, {"since": since})
    ).all():
        if tenant is not None and workspace != tenant:
            continue
        totals["calls_transcribed"] += 1
        if recipe not in RECIPES or not str(length or "").isdigit():
            continue
        if int(str(length)) <= gemini_audio.SINGLE_MAX_MS:
            continue
        transcript = await db.scalar(
            select(ConversationCheckpoint.payload).where(ConversationCheckpoint.id == checkpoint_id)
        )
        if not isinstance(transcript, dict):
            continue
        duration = transcript.get("duration_ms")
        if (
            transcript.get("timebase_id") != gemini_audio.TIMEBASE
            or type(duration) is not int
            or duration <= gemini_audio.SINGLE_MAX_MS
        ):
            continue
        totals["heard_in_parts"] += 1
        cuts = _cuts(duration)
        voice_of = {
            str(row.get("id")): str(row.get("speaker_id"))
            for row in transcript.get("segments") or []
            if isinstance(row, dict)
        }
        roles, auto = await _roles(db, workspace, recording, transcript)
        per_part = [Counter[str]() for _ in range(len(cuts) + 1)]
        for fact in await _facts(db, recording):
            side = _side(fact.type_key)
            evidence = [row for row in fact.evidence or [] if isinstance(row, dict)]
            if side is None or not evidence:
                continue
            voices = {
                str(row.get("speaker") or voice_of.get(str(row.get("segment_id")), ""))
                for row in evidence
            }
            sides = {_role_side(roles.get(voice)) for voice in voices}
            if None in sides or len(sides) != 1:
                continue
            start = min(int(row.get("start_ms") or 0) for row in evidence)
            per_part[bisect_right(cuts, start)][
                "same_side" if sides == {side} else "other_side"
            ] += 1
        suspect = [
            number
            for number, counts in enumerate(per_part, 1)
            if counts["other_side"] >= SUSPECT_MIN and counts["other_side"] > counts["same_side"]
        ]
        would = (["withdraw_auto_label"] if auto else []) + (
            [f"retranscribe (part {', '.join(map(str, suspect))})"] if suspect else []
        )
        totals["auto_labelled"] += auto
        totals["with_suspect_part"] += bool(suspect)
        calls.append(
            {
                "tenant_id": str(workspace),
                "recording_id": str(recording),
                "minutes": round(duration / 60_000, 1),
                "parts": len(cuts) + 1,
                "speaker_ids": len(set(voice_of.values()) - {"unattributed"}),
                "auto_labelled": auto,
                "per_part": [
                    {"part": number, **{key: counts[key] for key in ("same_side", "other_side")}}
                    for number, counts in enumerate(per_part, 1)
                ],
                "would": would,
            }
        )
    return {
        "mode": "dry-run (read-only, nothing written)",
        "days": days,
        "totals": dict(totals),
        "calls": calls,
    }


async def main(raw: str) -> int:
    spec = json.loads(raw or "{}")
    days = int(spec.get("days", 30))
    if not 1 <= days <= 365:
        raise SystemExit(json.dumps({"refused": "days_out_of_range"}))
    tenant = UUID(str(spec["tenant"])) if spec.get("tenant") else None
    engine = create_async_engine(get_settings().database_url)
    try:
        async with AsyncSession(engine) as db:
            await db.execute(text("SET TRANSACTION READ ONLY"))
            try:
                print(json.dumps(await survey(db, days=days, tenant=tenant), indent=2))
            finally:
                await db.rollback()
    finally:
        await engine.dispose()
    return 0


if __name__ == "__main__":
    args = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
    raise SystemExit(asyncio.run(main(args[0] if args else "{}")))
