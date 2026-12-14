"""Automatic speaker labels (owner, 11 Dec 2026: "Get the speaker right"): the pure rule."""

from __future__ import annotations

from typing import Any

from ac_platform.conversation_intelligence import speaker_auto
from ac_platform.conversation_intelligence.speaker_map import predict_speaker_map


def _row(speaker_id: str, role: str | None, *cues: str) -> dict[str, Any]:
    return {
        "speaker_id": speaker_id,
        "role": role,
        "role_cues": [{"cue": cue} for cue in cues],
    }


def _map(*rows: dict[str, Any]) -> dict[str, Any]:
    return {"speakers": list(rows)}


def test_the_words_and_the_one_pass_read_agree() -> None:
    # Swaroop's call: the words (talk and questions) and the one-pass read both name
    # speaker_1 the seller.
    predicted = _map(
        _row("speaker_0", "prospect"), _row("speaker_1", "salesperson", "led_talk_and_questions")
    )
    roles = {"speaker_0": "prospect", "speaker_1": "salesperson"}
    decided = speaker_auto.auto_decisions(predicted, roles, own_call=True)
    assert decided == (
        [
            {"speaker_id": "speaker_0", "role": "prospect", "source": "auto"},
            {"speaker_id": "speaker_1", "role": "you", "source": "auto"},
        ],
        "one_pass_agrees",
    )
    # An upload of someone else's call: the seller is a salesperson, not "you".
    other = speaker_auto.auto_decisions(predicted, roles, own_call=False)
    assert other is not None and other[0][1]["role"] == "salesperson"


def test_any_doubt_leaves_the_question_to_the_person() -> None:
    predicted = _map(
        _row("speaker_0", "salesperson", "led_talk_and_questions"), _row("speaker_1", "prospect")
    )
    # The read disagrees.
    swapped = {"speaker_0": "prospect", "speaker_1": "salesperson"}
    assert speaker_auto.auto_decisions(predicted, swapped, own_call=True) is None
    # The read names only one side.
    assert (
        speaker_auto.auto_decisions(predicted, {"speaker_0": "salesperson"}, own_call=True) is None
    )
    # No read and only the weak talk-shape cue.
    assert speaker_auto.auto_decisions(predicted, None, own_call=True) is None
    # One voice, or three.
    assert speaker_auto.auto_decisions(_map(_row("speaker_0", None)), None, own_call=True) is None
    three = _map(
        _row("speaker_0", "salesperson", "introduced_own_company"),
        _row("speaker_1", "prospect"),
        _row("speaker_2", None),
    )
    assert speaker_auto.auto_decisions(three, None, own_call=True) is None
    # The words found no seller.
    unsure = _map(_row("speaker_0", None), _row("speaker_1", None))
    roles = {"speaker_0": "salesperson", "speaker_1": "prospect"}
    assert speaker_auto.auto_decisions(unsure, roles, own_call=True) is None


def test_a_strong_cue_is_enough_without_a_read_and_unattributed_speech_stays_other() -> None:
    predicted = _map(
        _row("speaker_0", "you", "stated_account_holder_name"),
        _row("speaker_1", "prospect"),
        _row("unattributed", None),
    )
    decided = speaker_auto.auto_decisions(predicted, None, own_call=False)
    assert decided == (
        [
            {"speaker_id": "speaker_0", "role": "you", "source": "auto"},
            {"speaker_id": "speaker_1", "role": "prospect", "source": "auto"},
            {"speaker_id": "unattributed", "role": "other", "source": "auto"},
        ],
        "strong_cue",
    )


def test_from_a_real_shaped_transcript() -> None:
    transcript = {
        "revision": "r1",
        "segments": [
            {
                "id": "s1",
                "speaker_id": "speaker_0",
                "start_ms": 0,
                "end_ms": 1_000,
                "text": "Hello?",
            },
            {
                "id": "s2",
                "speaker_id": "speaker_1",
                "start_ms": 1_000,
                "end_ms": 9_000,
                "text": "Hi, this is Asha from Setu Fieldware. Do you have a minute?",
            },
            {
                "id": "s3",
                "speaker_id": "speaker_0",
                "start_ms": 9_000,
                "end_ms": 11_000,
                "text": "Yes, tell me.",
            },
        ],
    }
    predicted = predict_speaker_map(transcript, account_holder_name="Asha Rao")
    decided = speaker_auto.auto_decisions(
        predicted, {"speaker_0": "prospect", "speaker_1": "salesperson"}, own_call=True
    )
    assert decided is not None
    assert {row["speaker_id"]: row["role"] for row in decided[0]} == {
        "speaker_0": "prospect",
        "speaker_1": "you",
    }


def _segment(number: int, speaker_id: str, start_ms: int, text: str) -> dict[str, Any]:
    return {
        "id": f"s{number}",
        "speaker_id": speaker_id,
        "start_ms": start_ms,
        "end_ms": start_ms + 4_000,
        "text": text,
    }


def _long_call(*, duration_ms: int | None, timebase_id: str) -> dict[str, Any]:
    """Dipak's 30-minute call (11 Dec 2026) in fictional words: speaker_0 sells for its
    first twenty minutes, then the joined third part swapped the two voices, so speaker_1
    carries the seller's own office and his thanks to the prospect by name."""
    lines = [
        ("speaker_0", 0, "Hi, this is Ravi from Setu Fieldware. Do you have a minute?"),
        ("speaker_1", 5_000, "Yes, tell me."),
        ("speaker_0", 60_000, "Tell me about your current sales team?"),
        ("speaker_1", 66_000, "We have two people, both new."),
        ("speaker_0", 700_000, "We offer hiring and a three-day training."),
        ("speaker_1", 760_000, "Okay, that helps."),
        ("speaker_0", 1_400_000, "Our company has fifty people."),
        ("speaker_1", 1_500_000, "I can help you in two ways."),
        ("speaker_0", 1_700_000, "Where in Pune is your office?"),
        ("speaker_1", 1_706_000, "My office is on Station Road."),
        ("speaker_1", 1_790_000, "Thank you, Manoj ji."),
    ]
    transcript: dict[str, Any] = {
        "revision": "r-long",
        "timebase_id": timebase_id,
        "segments": [
            _segment(number, speaker, start, text)
            for number, (speaker, start, text) in enumerate(lines, 1)
        ],
    }
    if duration_ms is not None:
        transcript["duration_ms"] = duration_ms
    return transcript


def test_a_call_heard_in_parts_is_never_labelled_even_when_both_reads_agree() -> None:
    """Regression (11 Dec 2026): both reads named speaker_0 the seller from the call's first
    twenty minutes, so the call was labelled and its report told the roles were confirmed,
    while its last part had the two voices swapped. Unsure, so the card asks."""
    call = _long_call(duration_ms=30 * 60_000, timebase_id="gemini-audio-mmss-v1")
    predicted = predict_speaker_map(call, account_holder_name="Ravi Kulkarni")
    assert [row["role"] for row in predicted["speakers"]] == ["you", "prospect"]
    roles = {"speaker_0": "salesperson", "speaker_1": "prospect"}
    assert speaker_auto.joined_from_parts(call)
    assert (
        speaker_auto.auto_decisions(
            predicted, roles, own_call=False, joined_parts=speaker_auto.joined_from_parts(call)
        )
        is None
    )
    # The same words heard in one request (or by Scribe's own voices) still label.
    assert speaker_auto.auto_decisions(predicted, roles, own_call=False) is not None


def test_which_transcripts_were_heard_in_parts() -> None:
    minute = 60_000
    gemini = "gemini-audio-mmss-v1"
    assert speaker_auto.joined_from_parts(_long_call(duration_ms=30 * minute, timebase_id=gemini))
    # Older checkpoints without an explicit part count keep their original cutoff.
    assert not speaker_auto.joined_from_parts(
        _long_call(duration_ms=15 * minute, timebase_id=gemini)
    )
    assert speaker_auto.joined_from_parts(
        {**_long_call(duration_ms=9 * minute, timebase_id=gemini), "provider_part_count": 2}
    )
    # Scribe hears the whole call at once.
    assert not speaker_auto.joined_from_parts(
        _long_call(duration_ms=30 * minute, timebase_id="elevenlabs-scribe-native-seconds")
    )
    # Without a duration, the last word's end.
    assert speaker_auto.joined_from_parts(_long_call(duration_ms=None, timebase_id=gemini))
    short = _long_call(duration_ms=None, timebase_id=gemini)
    short["segments"] = short["segments"][:4]
    assert not speaker_auto.joined_from_parts(short)
