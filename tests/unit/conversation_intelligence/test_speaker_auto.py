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
