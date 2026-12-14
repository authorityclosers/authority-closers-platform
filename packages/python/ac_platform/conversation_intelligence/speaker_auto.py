"""Automatic speaker labels: who sold and who bought, without asking (pure).

Owner, 11 Dec 2026, testing Dipak's calls: "Get the speaker right" (the seller's
confidence doesn't grow while every report asks "Did we get the speakers right?"). Only
19 calls ever had their speakers confirmed by hand, none in the last 30 days, so nearly
every report ran on guessed roles with the question still open.

Before the report, the processing plan labels the call's two voices itself when two
independent reads agree:

- the words (``speaker_map.predict_speaker_map``: an introduction, the account holder's
  name, the offer, or the voice that both talks and asks more), and
- the call's own one-pass read (C4), which already names the salesperson and the
  prospect for the call data engine (``call_data.extraction.parse_roles``).

When the one-pass read is not there (another facts route), a strong cue in the words is
enough; the weak talk-and-questions cue alone never is. Anything else (one voice, three,
a disagreement, a missing role) leaves the call as before: predicted roles, and the
speakers card asks. The label is saved as the call's first speaker revision, attributed
to the call's owner with every speaker marked ``source: auto`` and an audit event by the
system, so the card does not ask and a person can still change it (their change is a new
revision). On a seller's own phone capture the seller is "you".

Never on a call transcribed in parts (``joined_from_parts``; Dipak, 11 Dec 2026: in
places the report mixes up the prospect and the salesperson). A Flash-Lite transcript
longer than one request is ten-minute parts joined on 30-second overlaps, and a speaker id
carries across parts only on the overlap's words, never on the voice. On his 30-minute
call with a lead the last part's two voices came out swapped: both reads still agreed on
the call as a whole (its first twenty minutes), so the call was labelled, the card stopped
asking and the report was told its roles were confirmed, while the seller's words about
his own office became the prospect's personal context. Unsure, so not labelled: the card
asks.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, Final

from ac_platform.conversation_intelligence import gemini_audio

# Phone captures of the seller's own calls: the seller is the account holder ("you").
OWN_CALL_SOURCES: Final[frozenset[str]] = frozenset(
    {
        "android_dialer_pickup",
        "android_in_app_recorder",
        "android_call_recorder",
        "ios_recorder",
    }
)
# The predictor's only cue that is a guess from talk shape rather than words.
WEAK_CUES: Final[frozenset[str]] = frozenset({"led_talk_and_questions"})
SOURCE: Final = "auto"
SELLER_ROLES: Final[frozenset[str]] = frozenset({"you", "salesperson"})
LEGACY_GEMINI_SINGLE_MAX_MS: Final = 15 * 60_000


def joined_from_parts(transcript: Mapping[str, Any]) -> bool:
    """Whether C2 stitched speakers across separate Gemini requests."""
    if transcript.get("timebase_id") != gemini_audio.TIMEBASE:
        return False
    part_count = transcript.get("provider_part_count")
    if type(part_count) is int:
        return part_count > 1
    # Older checkpoints did not record the part count. Preserve their original cutoff.
    duration = transcript.get("duration_ms")
    if type(duration) is not int:
        ends: list[int] = [
            row["end_ms"]
            for row in transcript.get("segments") or []
            if isinstance(row, Mapping) and type(row.get("end_ms")) is int
        ]
        duration = max(ends, default=0)
    return bool(duration > LEGACY_GEMINI_SINGLE_MAX_MS)


def auto_decisions(
    predicted: Mapping[str, Any],
    model_roles: Mapping[str, str] | None,
    *,
    own_call: bool,
    joined_parts: bool = False,
) -> tuple[list[dict[str, Any]], str] | None:
    """(speaker decisions, basis) when the call's two voices can be labelled without
    asking, else None. ``basis`` is ``one_pass_agrees`` or ``strong_cue`` (audit only).

    ``predicted`` is ``predict_speaker_map``'s result for the transcript the person sees;
    ``model_roles`` the one-pass read's speaker id -> salesperson/prospect/other, or None
    when the call has no such read; ``joined_parts`` whether that transcript was heard in
    parts (``joined_from_parts``), which is never labelled."""
    if joined_parts:
        return None
    speakers: Sequence[Mapping[str, Any]] = [
        row for row in predicted.get("speakers") or [] if isinstance(row, Mapping)
    ]
    voices = [row for row in speakers if row.get("speaker_id") != "unattributed"]
    if len(voices) != 2:
        return None
    sellers = [row for row in voices if row.get("role") in SELLER_ROLES]
    prospects = [row for row in voices if row.get("role") == "prospect"]
    if len(sellers) != 1 or len(prospects) != 1:
        return None
    seller, prospect = sellers[0], prospects[0]
    if model_roles:
        if (
            model_roles.get(str(seller["speaker_id"])) != "salesperson"
            or model_roles.get(str(prospect["speaker_id"])) != "prospect"
        ):
            return None
        basis = "one_pass_agrees"
    else:
        cues = {
            str(cue.get("cue")) for cue in seller.get("role_cues") or [] if isinstance(cue, Mapping)
        }
        if not cues - WEAK_CUES:
            return None
        basis = "strong_cue"
    seller_role = "you" if seller.get("role") == "you" or own_call else "salesperson"
    decisions: list[dict[str, Any]] = []
    for row in speakers:
        speaker_id = str(row.get("speaker_id"))
        role = (
            seller_role
            if speaker_id == seller["speaker_id"]
            else "prospect"
            if speaker_id == prospect["speaker_id"]
            else "other"
        )
        decisions.append({"speaker_id": speaker_id, "role": role, "source": SOURCE})
    return sorted(decisions, key=lambda decision: decision["speaker_id"]), basis
