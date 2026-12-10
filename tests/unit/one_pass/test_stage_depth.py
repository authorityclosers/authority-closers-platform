"""Long-call depth (owner, 11 Dec 2026): the one-pass C4 request with its fact count scaled to
the call's length and higher notes/observations caps. The same recipe, schema and route as
v1; v1 keeps its bytes and caps. No database, no network, no key; fictional lines only."""

from __future__ import annotations

import hashlib
import json
from typing import Any

import pytest

from ac_platform.conversation_intelligence.checkpoints import canonical
from ac_platform.conversation_intelligence.inference_tasks import (
    prepare_fact_inputs,
    validate_fact_result,
)
from ac_platform.conversation_intelligence.openai_tasks import openai_prompt_view
from ac_platform.conversation_intelligence.providers import ProviderResult
from ac_platform.conversation_intelligence.reports import (
    MAX_CHUNK_OBSERVATIONS,
    FactPacket,
    ReportError,
    parse_fact_packet,
)
from ac_platform.one_pass import analysis, markers, stage
from tests.unit.one_pass.test_one_pass import _answer, _transcript
from tests.unit.one_pass.test_stage_luna import DATE, LUNA, _response


def _prepared(revision: str) -> Any:
    (prepared,) = prepare_fact_inputs(
        _transcript(),
        provider="openai",
        model=LUNA,
        max_completion_tokens=20_000,
        prompt_revision=revision,  # type: ignore[arg-type]
        call_date=DATE,
    )
    return prepared


def _result(prepared: Any, answer: dict[str, Any]) -> ProviderResult:
    raw = canonical(_response(answer))
    return ProviderResult(
        "openai",
        LUNA,
        None,
        hashlib.sha256(raw).hexdigest(),
        raw,
        json.loads(raw),
        {},
        prepared.input_sha256,
    )


def _many_notes(count: int) -> dict[str, Any]:
    answer = {key: value for key, value in _answer().items() if key != "report"}
    ids = [segment["id"] for segment in _transcript()["segments"]]
    answer["notes"] = [
        {"fact": f"Fictional detail number {index}", "segments": [ids[index % len(ids)]]}
        for index in range(count)
    ]
    return answer


def test_depth_is_v1_with_a_second_marker_line_and_a_length_scaled_count() -> None:
    v1 = stage.system_prompt()
    depth = stage.system_prompt(depth=True)
    assert markers.recipe_of(depth) == markers.recipe_of(v1) == markers.RECIPE
    assert markers.is_depth(depth) and not markers.is_depth(v1)
    assert stage.schema() == stage.schema(markers.RECIPE)
    # v1 keeps its bytes: its count anchor and no depth line.
    assert "A 15-minute call usually has 30-60 facts" in v1
    assert markers.DEPTH_MARKER not in v1
    # Depth is v1 with only the count sentence replaced (and its marker line).
    expected = v1.replace(
        markers.MARKER + "\n", markers.MARKER + "\n" + markers.DEPTH_MARKER + "\n", 1
    ).replace(analysis._NOTES_COUNT, analysis._NOTES_COUNT_DEPTH)
    assert depth == expected
    assert "a 3-minute call 15-25" in depth and "30-minute call 120 or more" in depth
    # Only v1's recipe has a depth prompt.
    with pytest.raises(stage.StageError, match="one_pass_depth_recipe_unsupported"):
        stage.system_prompt(markers.RECIPE_V2, depth=True)


def test_the_depth_request_is_v1s_route_schema_and_envelope() -> None:
    v1 = _prepared(markers.PROMPT_REVISION).as_provider_body()
    depth = _prepared(markers.PROMPT_REVISION_DEPTH).as_provider_body()
    assert markers.is_depth(depth["instructions"])
    assert {k: v for k, v in depth.items() if k != "instructions"} == {
        k: v for k, v in v1.items() if k != "instructions"
    }
    view = openai_prompt_view(depth, model=LUNA, maximum=20_000, task="facts")
    assert view["messages"][0]["content"] == depth["instructions"]


def test_depth_keeps_a_long_calls_later_notes_and_v1_keeps_its_cap() -> None:
    transcript = _transcript()
    answer = _many_notes(200)
    v1 = _prepared(markers.PROMPT_REVISION)
    depth = _prepared(markers.PROMPT_REVISION_DEPTH)
    v1_packet = validate_fact_result(_result(v1, answer), v1, transcript).data()
    depth_packet = validate_fact_result(_result(depth, answer), depth, transcript).data()
    drafts = len(stage.drafts(answer, transcript))
    assert len(v1_packet["observations"]) == min(
        analysis.MAX_OBSERVATIONS, drafts + analysis.MAX_NOTES
    )
    assert len(depth_packet["observations"]) == drafts + analysis.MAX_NOTES_DEPTH
    statements = [item["statement"] for item in depth_packet["observations"]]
    assert "Fictional detail number 159" in statements
    assert "Fictional detail number 160" not in statements
    # v1: its caps cut the later notes (what long production calls lost).
    kept = min(analysis.MAX_NOTES, analysis.MAX_OBSERVATIONS - drafts)
    v1_statements = [item["statement"] for item in v1_packet["observations"]]
    assert f"Fictional detail number {kept - 1}" in v1_statements
    assert f"Fictional detail number {kept}" not in v1_statements


def test_a_fact_chunk_takes_up_to_the_depth_cap() -> None:
    assert analysis.MAX_OBSERVATIONS_DEPTH == MAX_CHUNK_OBSERVATIONS == 192
    transcript = _transcript()
    segment = transcript["segments"][0]
    observation = {
        "statement": "A fictional fact.",
        "evidence": [
            {
                "segment_id": segment["id"],
                "quote": segment["text"],
                "start_ms": segment["start_ms"],
                "end_ms": segment["end_ms"],
            }
        ],
    }
    packet = parse_fact_packet(
        {"overview": "-", "observations": [observation] * 192, "uncertainties": []}, transcript
    )
    assert isinstance(packet, FactPacket) and len(packet.observations) == 192
    with pytest.raises(ReportError):
        parse_fact_packet(
            {"overview": "-", "observations": [observation] * 193, "uncertainties": []},
            transcript,
        )
