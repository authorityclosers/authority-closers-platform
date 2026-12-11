"""Deterministic tests for qualitative report binding and bounded prompts."""

from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

import ac_platform.conversation_intelligence.reports as reports_module
from ac_platform.conversation_intelligence.reports import (
    GROQ_MODEL,
    MAX_AGGREGATE_OVERVIEW_CHARS,
    REPORT_VALIDATOR_REVISION,
    AggregateFactPacket,
    ReportError,
    build_fact_groq_prompts,
    build_groq_prompts,
    build_report_groq_prompt,
    extract_style_independent_facts,
    load_report_profile,
    merge_fact_packets,
    parse_fact_packet,
    parse_groq_response,
    parse_report_draft,
    plan_transcript_chunks,
)


def test_aggregate_overview_ceiling_includes_chunk_join_separators() -> None:
    transcript = _transcript(count=1)
    packet = parse_fact_packet(
        {
            "overview": "Literal facts.",
            "observations": [],
            "uncertainties": [],
        },
        transcript,
        chunk=plan_transcript_chunks(transcript, max_input_chars=220)[0],
    )
    aggregate = {
        "schema": "ac.sales-xray.style-independent-facts/1",
        "source_sha256": packet.source_sha256,
        "transcript_revision": packet.transcript_revision,
        "timebase_id": packet.timebase_id,
        "chunk_index": 1,
        "chunk_count": 1,
        "covered_segment_ids": packet.covered_segment_ids,
        "overview": "x" * MAX_AGGREGATE_OVERVIEW_CHARS,
        "observations": [],
        "uncertainties": [],
    }
    accepted = AggregateFactPacket.model_validate(aggregate)
    assert len(accepted.overview) == 256_063
    with pytest.raises(ValidationError):
        AggregateFactPacket.model_validate(
            {**aggregate, "overview": "x" * (MAX_AGGREGATE_OVERVIEW_CHARS + 1)}
        )


def _transcript(*, count: int = 3) -> dict[str, Any]:
    segments = []
    for index in range(count):
        start = index * 1_000
        segments.append(
            {
                "id": f"s{index + 1}",
                "speaker_id": "unattributed" if index % 2 else "speaker_1",
                "start_ms": start,
                "end_ms": start + 900,
                "text": f"Native line {index + 1}: the buyer asks about price and timing.",
            }
        )
    return {
        "source_sha256": "a" * 64,
        "revision": "scribe-response-r1",
        "timebase_id": "elevenlabs-scribe-native-seconds",
        "duration_ms": count * 1_000,
        "segments": segments,
    }


def _evidence(transcript: dict[str, Any], index: int = 0) -> dict[str, Any]:
    segment = transcript["segments"][index]
    return {
        "segment_id": segment["id"],
        "quote": segment["text"].split(":", 1)[1].strip(),
        "start_ms": segment["start_ms"],
        "end_ms": segment["end_ms"],
    }


def _compact_observation(statement: str, *, quote: str | None = None) -> dict[str, Any]:
    observation: dict[str, Any] = {"fact": statement, "segment_id": "s1"}
    if quote is not None:
        observation["quote"] = quote
    return observation


def test_compact_fact_clamps_overview_at_word_boundary() -> None:
    transcript = _transcript(count=1)
    packet = parse_fact_packet(
        {"overview": "buyer asks about timing " * 12, "observations": [], "uncertainties": []},
        transcript,
        compact=True,
    )

    assert len(packet.overview) <= 200
    assert packet.overview.endswith("…")
    assert (
        reports_module.compact_fact_clamps({"overview": "buyer asks about timing " * 12}, 1_400)[
            "overview_cut"
        ]
        == 1
    )


@pytest.mark.parametrize("statement", ["x" * 180, "buyer asks about timing " * 12])
def test_compact_fact_clamps_statement_with_ellipsis(statement: str) -> None:
    response = {
        "overview": "A source-bound overview.",
        "observations": [_compact_observation(statement)],
        "uncertainties": [],
    }
    packet = parse_fact_packet(
        response,
        _transcript(count=1),
        compact=True,
    )

    assert len(packet.observations[0].statement) <= 160
    assert packet.observations[0].statement.endswith("…")
    assert reports_module.compact_fact_clamps(response, 1_400)["statements_cut"] == 1


def test_compact_fact_clamps_and_drops_uncertainties_in_order() -> None:
    response = {
        "overview": "A source-bound overview.",
        "observations": [],
        "uncertainties": ["x" * 140, "Second uncertainty.", "Drop this uncertainty."],
    }
    original = deepcopy(response)
    counts = reports_module.compact_fact_clamps(response, 1_400)
    packet = parse_fact_packet(response, _transcript(count=1), compact=True)

    assert response == original
    assert all(type(value) is int for value in counts.values())
    assert counts["uncertainties_cut"] == 1
    assert counts["uncertainties_dropped"] == 1
    assert len(packet.uncertainties) == 2
    assert len(packet.uncertainties[0]) <= 100
    assert packet.uncertainties[0].endswith("…")
    assert packet.uncertainties[1] == "Second uncertainty."


def test_compact_fact_drops_extra_observations_and_keeps_first_eight() -> None:
    response = {
        "overview": "A source-bound overview.",
        "observations": [_compact_observation(f"Fact {index}") for index in range(9)],
        "uncertainties": [],
    }
    packet = parse_fact_packet(response, _transcript(count=1), compact=True)

    assert [observation.statement for observation in packet.observations] == [
        f"Fact {index}" for index in range(8)
    ]
    assert reports_module.compact_fact_clamps(response, 1_400)["observations_dropped"] == 1


def test_compact_fact_drops_long_quote_and_keeps_bound_observation() -> None:
    response = {
        "overview": "A source-bound overview.",
        "observations": [_compact_observation("A source-bound fact.", quote="x" * 321)],
        "uncertainties": [],
    }
    transcript = _transcript(count=1)
    packet = parse_fact_packet(response, transcript, compact=True)

    assert len(packet.observations) == 1
    assert packet.observations[0].evidence[0].quote == transcript["segments"][0]["text"]
    assert reports_module.compact_fact_clamps(response, 1_400)["quotes_dropped"] == 1


def test_compact_fact_values_at_limits_stay_untouched() -> None:
    overview = "o" * 200
    statement = "s" * 160
    uncertainty = "u" * 100
    packet = parse_fact_packet(
        {
            "overview": overview,
            "observations": [_compact_observation(statement)],
            "uncertainties": [uncertainty],
        },
        _transcript(count=1),
        compact=True,
    )

    assert (packet.overview, packet.observations[0].statement, packet.uncertainties) == (
        overview,
        statement,
        [uncertainty],
    )


@pytest.mark.parametrize(
    ("updates", "code"),
    [
        ({"overview": None}, "fact_compact_overview_exceeded"),
        ({"overview": ""}, "fact_overview_invalid"),
        ({"overview": " " * 201}, "fact_overview_invalid"),
        ({"uncertainties": None}, "fact_compact_uncertainties_exceeded"),
        ({"uncertainties": [" " * 101]}, "fact_uncertainties_invalid"),
        ({"uncertainties": [1]}, "fact_compact_uncertainty_exceeded"),
        ({"observations": [None]}, "fact_observation_invalid"),
        ({"observations": [{"fact": None, "segment_id": "s1"}]}, "fact_compact_statement_exceeded"),
        (
            {"observations": [{"fact": "A fact.", "segment_id": "s1", "quote": 3}]},
            "fact_compact_quote_exceeded",
        ),
    ],
)
def test_compact_fact_type_errors_keep_their_codes(updates: dict[str, Any], code: str) -> None:
    response = {
        "overview": "A source-bound overview.",
        "observations": [],
        "uncertainties": [],
        **updates,
    }
    with pytest.raises(ReportError, match=code):
        parse_fact_packet(response, _transcript(count=1), compact=True)


@pytest.mark.parametrize(
    ("updates", "count_key"),
    [
        (
            {
                "overview": "x" * 230,
                "observations": [_compact_observation(f"Fact {index}") for index in range(8)],
                "uncertainties": [],
            },
            "overview_cut",
        ),
        (
            {
                "overview": "A source-bound overview.",
                "observations": [],
                "uncertainties": ["x" * 140],
            },
            "uncertainties_cut",
        ),
    ],
)
def test_compact_fact_clamps_replayed_aut493_overruns(
    updates: dict[str, Any], count_key: str
) -> None:
    counts = reports_module.compact_fact_clamps(updates, 1_400)
    packet = parse_fact_packet(updates, _transcript(count=1), compact=True)

    assert counts[count_key] == 1
    if count_key == "overview_cut":
        assert len(packet.overview) <= 200
        assert packet.overview.endswith("…")
    else:
        assert len(packet.uncertainties[0]) <= 100
        assert packet.uncertainties[0].endswith("…")


def _payload(transcript: dict[str, Any]) -> dict[str, Any]:
    evidence = [_evidence(transcript)]
    finding = {
        "title": "Clarify the stated barrier",
        "explanation": "The line gives a source bound reason to explore the barrier.",
        "evidence": evidence,
    }
    return {
        "summary": "The draft describes observable conversation behavior and its uncertainty.",
        "strengths": [finding],
        "missed_opportunities": [finding],
        "improvements": [finding],
        "objection_analysis": [finding],
        "closing_analysis": [finding],
        "verdict": "Qualitative draft for human review.",
        "review_status": "draft_not_dipak_adjudicated",
        "source_label": "model supplied label must not control provenance",
    }


def test_parser_binds_source_and_derives_profile_metadata() -> None:
    transcript = _transcript()
    draft = parse_report_draft(_payload(transcript), transcript, source_label="server call label")

    assert draft.source_label == "server call label"
    assert draft.source_sha256 == transcript["source_sha256"]
    assert draft.transcript_revision == transcript["revision"]
    assert draft.review_status == "draft_not_dipak_adjudicated"
    assert len(draft.dimensions) == 8
    assert len(draft.report_sections) == 9
    assert draft.report_sections[0].title == "EXECUTIVE SUMMARY"
    assert draft.report_sections[1].title == "SCORECARD"
    assert draft.strengths[0].evidence[0].start_ms == 0


def test_parser_losslessly_binds_the_retained_legacy_feedback_shape() -> None:
    transcript = _transcript()
    profile = load_report_profile()
    legacy_finding = {
        "behavior": "Asked about timing before the next step.",
        "why_it_matters": "This gives a source-bound coaching moment.",
        "uncertainty": "The line alone does not establish intent.",
        "evidence": [{"segment_id": "s1", "quote_start": 0, "quote_end": 13}],
    }
    nested_legacy_finding = {
        "behavior": legacy_finding["behavior"],
        "why_it_matters": legacy_finding["why_it_matters"],
        "evidence": legacy_finding["evidence"],
    }
    payload = _payload(transcript)
    payload["strengths"] = [legacy_finding]
    payload["dimension_assessments"] = [
        {
            "dimension_id": dimension["id"],
            "status": "observed",
            "strengths": [nested_legacy_finding] if index == 0 else [],
            "missed_opportunities": [],
            "improvements": [],
            "uncertainty": "The supplied words are the available evidence.",
        }
        for index, dimension in enumerate(profile["dimensions"])
    ]

    draft = parse_report_draft(payload, transcript, profile=profile)

    assert draft.strengths[0].title == legacy_finding["behavior"]
    assert legacy_finding["behavior"] in draft.strengths[0].explanation
    assert legacy_finding["why_it_matters"] in draft.strengths[0].explanation
    assert legacy_finding["uncertainty"] in draft.strengths[0].explanation
    assert draft.strengths[0].evidence[0].quote == "Native line 1"
    assert legacy_finding["behavior"] in draft.dimensions[0].observation
    assert legacy_finding["why_it_matters"] in draft.dimensions[0].observation
    assert "The supplied words are the available evidence." in draft.dimensions[0].observation
    assert "s1[0,900]" in draft.dimensions[0].observation


def test_parser_rejects_mixed_or_incomplete_legacy_feedback_shapes() -> None:
    transcript = _transcript()
    payload = _payload(transcript)
    legacy = {
        "behavior": "A source-bound behavior.",
        "why_it_matters": "It is relevant to the conversation.",
        "uncertainty": "The words do not establish motive.",
        "evidence": [{"segment_id": "s1"}],
    }
    payload["strengths"] = [legacy, _payload(transcript)["strengths"][0]]
    with pytest.raises(ReportError, match="report_legacy_finding_invalid"):
        parse_report_draft(payload, transcript)

    payload = _payload(transcript)
    incomplete = dict(legacy)
    incomplete.pop("uncertainty")
    payload["strengths"] = [incomplete]
    with pytest.raises(ReportError, match="report_legacy_finding_invalid"):
        parse_report_draft(payload, transcript)

    payload = _payload(transcript)
    payload["dimension_assessments"] = [
        {
            "dimension_id": "human_connection_trust",
            "status": "observed",
            "strengths": [],
            "missed_opportunities": [],
            "improvements": [],
            "uncertainty": "Source words only.",
            "unexpected": "ambiguous expansion",
        }
    ]
    with pytest.raises(ReportError, match="report_legacy_dimension_invalid"):
        parse_report_draft(payload, transcript)


def test_parser_rejects_numeric_and_unbound_evidence_but_keeps_provider_additions() -> None:
    transcript = _transcript()
    bad_quote = _payload(transcript)
    bad_quote["strengths"][0]["evidence"][0]["quote"] = "not in the segment"
    with pytest.raises(ReportError, match="report_evidence_quote_mismatch"):
        parse_report_draft(bad_quote, transcript)

    bad_timing = _payload(transcript)
    bad_timing["strengths"][0]["evidence"][0]["end_ms"] = 901
    with pytest.raises(ReportError, match="report_evidence_timing_mismatch"):
        parse_report_draft(bad_timing, transcript)

    score = _payload(transcript)
    score["score"] = 4
    with pytest.raises(ReportError, match="report_numeric_field_forbidden"):
        parse_report_draft(score, transcript)

    unknown = _payload(transcript)
    unknown["unexpected"] = "provider expansion"
    output = parse_report_draft(unknown, transcript)
    assert output.provider_extras == {"unexpected": "provider expansion"}


@pytest.mark.parametrize(
    "key",
    [
        "pain_points",
        "painPoints",
        "key_talking_points",
        "keyTalkingPoints",
        "turning_point",
        "turningPoint",
        "prank",
    ],
)
def test_numeric_key_guard_allows_only_reviewed_exact_language_labels(key: str) -> None:
    transcript = _transcript()
    payload = _payload(transcript)
    payload[key] = "bounded provider annotation"

    result = parse_report_draft(payload, transcript)

    assert result.provider_extras[key] == "bounded provider annotation"


@pytest.mark.parametrize(
    "key",
    [
        "score",
        "salesScore",
        "quality_score",
        "overall_score",
        "grade",
        "rating",
        "rank",
        "numeric",
        "percent",
        "percentage",
        "points",
        "total_points",
        "earned_points",
        "pain_points_count",
        "key_talking_points1",
        "turning_point_total",
        "sales_scores",
        "ratings",
        "rankings",
        "score1",
        "score2026",
        "overallgrade",
        "overallratings",
        "scorecard",
        "customerscore",
        "coachrating",
        "prospectrank",
        "foo_prank",
        "painful_points",
    ],
)
def test_numeric_key_guard_still_rejects_score_bearing_identifier_tokens(key: str) -> None:
    transcript = _transcript()
    payload = _payload(transcript)
    payload[key] = 1

    with pytest.raises(ReportError, match="report_numeric_field_forbidden"):
        parse_report_draft(payload, transcript)


def test_report_validator_revision_pins_reviewed_source_and_numeric_key_semantics() -> None:
    assert REPORT_VALIDATOR_REVISION == "ac.sales-xray.report-validator/15"
    # AUT-311 validator semantics remain /8; AUT-347 changes only dormant v7 generation.
    # AUT-553 enables the three P-A-confirmed dimensions and bumps the validator to /9.
    # AUT-348 adds dormant v7 storage validation; v4-v6 fixture bytes remain pinned.
    # AUT-504 adds dormant v7 claim evidence; legacy version/hash contracts remain pinned.
    # AUT-648 adds a fingerprint seam only; generated bytes remain pinned separately.
    # AUT-1677 adds optional evidence-checked call_state; legacy draft bytes stay unchanged.
    # AUT-1677 indexes profile citations once per parse; admission/legacy bytes are unchanged.
    # AUT-1801 adds source-bound canonical legacy pillars; provider rules stay separate.
    # AUT-1676 allows empty stock notes only in explicitly synthetic canonical v4 reads.
    # AUT-1801 rejects exact official outcome prefixes only in new v8 prose;
    # AUT-1783 adds the independent source-bound Report content candidate.
    # 3 Nov 2026 report regression adds only dormant coaching-v9 generation (v5's request
    # plus defined outcome kinds and names to spell); validator semantics are unchanged.
    # 16 Nov 2026 (/14): a next-call mission whose two fields name the same valid
    # improvement k > 0 moves that improvement first instead of being dropped.
    # 16 Nov 2026, also /14: content-free overview_drop_errors (path:type) beside
    # overview_drops; what is admitted or dropped is unchanged.
    # 16 Nov 2026 (/15): an OpenAI answer repeating a field with the same value is
    # admitted (openai_tasks._unique_object); any other repeat is still refused.
    # 11 Dec 2026: coaching-v10 generation only (v3's request with its item line replaced by
    # the call's length band) and a fact chunk taking up to 192 observations (the one-pass
    # long-call depth read); report validator semantics are unchanged.
    source = Path(reports_module.__file__).read_text(encoding="utf-8")
    assert hashlib.sha256(source.encode("utf-8")).hexdigest() == (
        "4e413dbf365c148d4d5cd5f5577482894a8df2517754d04eab0977cd2160ea7a"
    )


@pytest.mark.parametrize(
    ("reference", "expected_quote"),
    [
        (
            {"segment_id": "s1"},
            "Native line 1: the buyer asks about price and timing.",
        ),
        (
            {"segment_id": "s1", "quote_start": 0, "quote_end": 13},
            "Native line 1",
        ),
    ],
)
def test_c5_references_resolve_canonical_quote_and_native_times(
    reference: dict[str, Any], expected_quote: str
) -> None:
    transcript = _transcript()
    payload = _payload(transcript)
    payload["strengths"][0]["evidence"][0] = reference

    draft = parse_report_draft(payload, transcript)
    evidence = draft.strengths[0].evidence[0]
    assert evidence.quote == expected_quote
    assert (evidence.start_ms, evidence.end_ms) == (0, 900)


def test_c5_offsets_are_python_codepoint_ranges_for_unicode_text() -> None:
    transcript = _transcript(count=1)
    payload = _payload(transcript)
    transcript["segments"][0]["text"] = "😀price — timing"
    payload["strengths"][0]["evidence"][0] = {
        "segment_id": "s1",
        "quote_start": 1,
        "quote_end": 6,
    }

    draft = parse_report_draft(payload, transcript)
    assert draft.strengths[0].evidence[0].quote == "price"


@pytest.mark.parametrize(
    "reference",
    [
        {"segment_id": "s1", "quote": "Native line 1", "start_ms": 0},
        {
            "segment_id": "s1",
            "quote": "Native line 1",
            "start_ms": 0,
            "end_ms": 900,
            "quote_start": 0,
            "quote_end": 11,
        },
        {"segment_id": "s1", "quote_start": 0, "quote_end": 0},
        {"segment_id": "s1", "quote_start": -1, "quote_end": 4},
        {"segment_id": "s1", "quote_start": 1, "quote_end": 10_000},
    ],
)
def test_c5_references_reject_mixed_fields_and_invalid_bounds(
    reference: dict[str, Any],
) -> None:
    transcript = _transcript()
    payload = _payload(transcript)
    payload["strengths"][0]["evidence"][0] = reference

    with pytest.raises(ReportError, match="report_evidence_"):
        parse_report_draft(payload, transcript)


def test_c5_full_reference_rejects_casefolded_literal_without_repair() -> None:
    transcript = _transcript()
    payload = _payload(transcript)
    payload["strengths"][0]["evidence"][0] = {
        "segment_id": "s1",
        "quote": "native line 1",
        "start_ms": 0,
        "end_ms": 900,
    }

    with pytest.raises(ReportError, match="report_evidence_quote_mismatch"):
        parse_report_draft(payload, transcript)


def test_c4_evidence_keeps_the_strict_copied_quote_contract() -> None:
    transcript = _transcript()
    with pytest.raises(ReportError, match="report_evidence_quote_mismatch"):
        parse_fact_packet(
            {
                "overview": "A source-bound fact.",
                "observations": [{"fact": "A fact.", "evidence": [{"segment_id": "s1"}]}],
                "uncertainties": [],
            },
            transcript,
        )


def test_parser_rejects_unsupported_citation_and_empty_transcript() -> None:
    transcript = _transcript()
    profile = load_report_profile()
    payload = _payload(transcript)
    payload["dimensions"] = [
        {
            "dimension_id": profile["dimensions"][0]["id"],
            "label": profile["dimensions"][0]["label"],
            "status": "observed",
            "observation": "The transcript supports this qualitative observation.",
            "citations": [{"doc": "Doc-5", "sections": ["§999"]}],
        }
    ]
    with pytest.raises(ReportError, match="report_citation_unsupported"):
        parse_report_draft(payload, transcript, profile=profile)

    empty = deepcopy(transcript)
    empty["segments"] = []
    with pytest.raises(ReportError, match="report_transcript_empty"):
        parse_report_draft(_payload(transcript), empty)


def test_canonical_citation_index_uses_each_current_profile_without_cross_parse_state() -> None:
    transcript, profile = _transcript(), load_report_profile()
    payload = parse_report_draft(_payload(transcript), transcript, profile=profile).model_dump(
        mode="json"
    )
    assert parse_report_draft(payload, transcript, profile=profile, canonical_read=True)
    changed_profile = deepcopy(profile)
    new_citation = {"doc": "Doc-1", "sections": ["Fictional section"]}
    changed_profile["dimensions"][0]["citations"] = [new_citation]
    changed_payload = deepcopy(payload)
    changed_payload["dimensions"][0]["citations"] = [new_citation]
    changed = parse_report_draft(
        changed_payload, transcript, profile=changed_profile, canonical_read=True
    )
    assert changed.dimensions[0].citations[0].sections == ["Fictional section"]
    with pytest.raises(ReportError, match="report_citation_unsupported"):
        parse_report_draft(changed_payload, transcript, profile=profile, canonical_read=True)
    assert parse_report_draft(payload, transcript, profile=profile, canonical_read=True)


@pytest.mark.parametrize("target", ["dimension", "section"])
def test_canonical_citations_cannot_borrow_another_profiles_supported_scope(target: str) -> None:
    transcript, profile = _transcript(), load_report_profile()
    payload = parse_report_draft(_payload(transcript), transcript, profile=profile).model_dump(
        mode="json"
    )
    # A real supported citation from a different dimension stays out of scope.
    wrong_scope = deepcopy(profile["dimensions"][2]["citations"])
    if target == "dimension":
        payload["dimensions"][0]["citations"] = wrong_scope
    else:
        payload["report_sections"][0]["citations"] = wrong_scope
    with pytest.raises(ReportError, match="report_citation_unsupported"):
        parse_report_draft(payload, transcript, profile=profile, canonical_read=True)


def test_fact_packet_is_profile_independent() -> None:
    transcript = _transcript()
    first = extract_style_independent_facts(transcript)
    second = extract_style_independent_facts(transcript)
    assert first == second
    assert first["schema"] == "ac.sales-xray.style-independent-facts/1"
    assert [segment["text"] for segment in first["segments"]] == [
        segment["text"] for segment in transcript["segments"]
    ]


def test_chunking_preserves_all_segments_and_rejects_silent_truncation() -> None:
    transcript = _transcript(count=7)
    chunks = plan_transcript_chunks(transcript, max_input_chars=220)
    assert [segment_id for chunk in chunks for segment_id in chunk.segment_ids] == [
        segment["id"] for segment in transcript["segments"]
    ]
    assert all(chunk.total == len(chunks) for chunk in chunks)
    too_small = _transcript(count=1)
    with pytest.raises(ReportError, match="report_segment_exceeds_prompt_budget"):
        plan_transcript_chunks(too_small, max_input_chars=20)


def test_groq_prompt_is_bounded_and_has_complete_chunk_source() -> None:
    transcript = _transcript(count=40)
    prompts = build_groq_prompts(transcript, max_input_chars=1_800, max_completion_tokens=1_800)
    assert prompts
    assert all(prompt["model"] == GROQ_MODEL for prompt in prompts)
    assert all(prompt["max_completion_tokens"] == 1_800 for prompt in prompts)
    users = [prompt["messages"][1]["content"] for prompt in prompts]
    assert all(segment["text"] in "".join(users) for segment in transcript["segments"])
    assert all(
        len(prompt["messages"][0]["content"]) / 4
        + len(prompt["messages"][1]["content"]) / 4
        + prompt["max_completion_tokens"]
        + 128
        <= 8_000
        for prompt in prompts
    )


def test_fact_packet_accepts_compact_observations_and_requires_full_coverage() -> None:
    transcript = _transcript(count=2)
    chunks = plan_transcript_chunks(transcript, max_input_chars=220)
    assert len(chunks) == 2
    with pytest.raises(ReportError, match="fact_evidence_outside_chunk"):
        parse_fact_packet(
            {
                "overview": "Cross chunk evidence is not allowed.",
                "observations": [
                    {
                        "fact": "The second line is outside this chunk.",
                        "segment_id": "s2",
                        "quote": "price and timing",
                    }
                ],
                "uncertainties": [],
            },
            transcript,
            chunk=chunks[0],
        )
    packets = []
    for chunk in chunks:
        segment = chunk.segments[0]
        response = {
            "overview": "The chunk contains a literal buyer line.",
            "observations": [
                {
                    "fact": "The line mentions price and timing.",
                    "segment_id": segment["id"],
                    "quote": "price and timing",
                }
            ],
            "uncertainties": ["Speaker labels remain unverified."],
        }
        packets.append(parse_fact_packet(response, transcript, chunk=chunk))
    merged = merge_fact_packets(packets, transcript)
    assert set(merged.covered_segment_ids) == {"s1", "s2"}
    assert merged.observations[0].evidence[0].start_ms == 0


def test_merge_fact_packets_uses_whole_call_limits() -> None:
    transcript = _transcript(count=2)
    chunks = plan_transcript_chunks(transcript, max_input_chars=220)
    packets = []
    for chunk in chunks:
        segment = chunk.segments[0]
        packet = parse_fact_packet(
            {
                "overview": "Literal facts.",
                "observations": [
                    {
                        "fact": "The line mentions price and timing.",
                        "segment_id": segment["id"],
                        "quote": "price and timing",
                    }
                ],
                "uncertainties": [],
            },
            transcript,
            chunk=chunk,
        )
        packets.append(packet.model_copy(update={"observations": packet.observations * 40}))

    merged = merge_fact_packets(packets, transcript)

    assert len(merged.observations) == 80
    assert set(merged.covered_segment_ids) == {"s1", "s2"}


def test_merge_fact_packets_rejects_duplicate_coverage_and_timebase_drift() -> None:
    transcript = _transcript(count=2)
    chunks = plan_transcript_chunks(transcript, max_input_chars=220)
    packets = [
        parse_fact_packet(
            {
                "overview": "Literal facts.",
                "observations": [
                    {
                        "fact": "The line mentions price.",
                        "segment_id": chunk.segments[0]["id"],
                        "quote": "price and timing",
                    }
                ],
                "uncertainties": [],
            },
            transcript,
            chunk=chunk,
        )
        for chunk in chunks
    ]

    duplicate_coverage = packets[0].model_copy(update={"covered_segment_ids": ["s1", "s1"]})
    with pytest.raises(ReportError, match="fact_packet_coverage_duplicate"):
        merge_fact_packets([duplicate_coverage, packets[1]], transcript)

    wrong_timebase = packets[0].model_copy(update={"timebase_id": "other-clock"})
    with pytest.raises(ReportError, match="fact_packet_timebase_mismatch"):
        merge_fact_packets([wrong_timebase, packets[1]], transcript)


def test_merge_fact_packets_revalidates_evidence_against_transcript() -> None:
    transcript = _transcript(count=2)
    chunks = plan_transcript_chunks(transcript, max_input_chars=220)
    packets = [
        parse_fact_packet(
            {
                "overview": "Literal facts.",
                "observations": [
                    {
                        "fact": "The line mentions price.",
                        "segment_id": chunk.segments[0]["id"],
                        "quote": "price and timing",
                    }
                ],
                "uncertainties": [],
            },
            transcript,
            chunk=chunk,
        )
        for chunk in chunks
    ]
    forged_evidence = (
        packets[0]
        .observations[0]
        .evidence[0]
        .model_copy(update={"quote": "text that is not in the native segment"})
    )
    forged_fact = packets[0].observations[0].model_copy(update={"evidence": [forged_evidence]})
    forged_packet = packets[0].model_copy(update={"observations": [forged_fact]})

    with pytest.raises(ReportError, match="report_evidence_quote_mismatch"):
        merge_fact_packets([forged_packet, packets[1]], transcript)


def test_fact_prompt_has_no_profile_and_report_prompt_is_single_judge_call() -> None:
    transcript = _transcript(count=2)
    fact_prompts = build_fact_groq_prompts(transcript, max_input_chars=900)
    assert fact_prompts
    assert "Dipak" not in fact_prompts[0]["messages"][0]["content"]
    chunks = plan_transcript_chunks(transcript, max_input_chars=900)
    packets = [
        parse_fact_packet(
            {
                "overview": "Literal facts.",
                "observations": [
                    {
                        "fact": "The source line mentions price.",
                        "segment_id": segment["id"],
                        "quote": "price",
                    }
                    for segment in chunk.segments
                ],
                "uncertainties": [],
            },
            transcript,
            chunk=chunk,
        )
        for chunk in chunks
    ]
    prompt = build_report_groq_prompt(transcript, packets)
    assert prompt["model"] == GROQ_MODEL
    assert len(prompt["messages"]) == 2
    assert "dipak_report_v1" in prompt["messages"][0]["content"]


def test_groq_envelope_parser_keeps_raw_response_out_of_draft() -> None:
    transcript = _transcript()
    payload = _payload(transcript)
    response = {
        "choices": [{"message": {"content": json.dumps(payload)}}],
        "usage": {"prompt_tokens": 999},
    }
    draft = parse_groq_response(response, transcript)
    assert "usage" not in draft.model_dump()
    assert draft.source_label.startswith("Scribe transcript revision")


def test_report_prompt_locks_the_wire_schema_after_profile_instructions() -> None:
    transcript = _transcript(count=1)
    packet = parse_fact_packet(
        {
            "overview": "Literal facts.",
            "observations": [
                {"fact": "The source mentions price.", "segment_id": "s1", "quote": "price"}
            ],
            "uncertainties": [],
        },
        transcript,
    )
    system = build_report_groq_prompt(transcript, [packet])["messages"][0]["content"]

    assert "WIRE f:title/explanation/evidence" in system
    assert "d:dimension_id/status/observation/citations root:dimensions" in system
    assert '"feedback_fields"' in system
    assert "dimensions[] and overview{}" in system
    assert "dimension_assessments[] and overview{}" not in system


def test_fact_prompt_binds_evidence_to_canonical_segment_selectors() -> None:
    transcript = _transcript(count=1)
    prompt = build_fact_groq_prompts(transcript)[0]
    system = prompt["messages"][0]["content"]

    assert "return only segment_id" in system
    assert "server retrieves the canonical segment text" in system
    assert '"segment_id":"..."' in system


def test_fact_packet_derives_exact_canonical_evidence_from_segment_selector() -> None:
    transcript = _transcript(count=1)
    transcript["segments"][0]["text"] = "मला price — timing समजावून सांगा."
    packet = parse_fact_packet(
        {
            "overview": "The source contains a buyer question.",
            "observations": [
                {
                    "fact": "The buyer asks about timing.",
                    "segment_id": "s1",
                }
            ],
            "uncertainties": [],
        },
        transcript,
    )

    evidence = packet.observations[0].evidence[0]
    assert evidence.quote == transcript["segments"][0]["text"]
    assert (evidence.start_ms, evidence.end_ms) == (0, 900)


def test_fact_packet_keeps_fabricated_quotes_rejected() -> None:
    transcript = _transcript(count=1)
    with pytest.raises(ReportError, match="report_evidence_quote_mismatch"):
        parse_fact_packet(
            {
                "overview": "The source contains a buyer question.",
                "observations": [
                    {
                        "fact": "The buyer asks about timing.",
                        "segment_id": "s1",
                        "quote": "invented text",
                    }
                ],
                "uncertainties": [],
            },
            transcript,
        )


def test_fact_packet_requires_bounded_literal_for_long_segment_selector() -> None:
    transcript = _transcript(count=1)
    transcript["segments"][0]["text"] = "x" * 2_001
    with pytest.raises(ReportError, match="fact_observation_evidence_missing"):
        parse_fact_packet(
            {
                "overview": "The source contains a long segment.",
                "observations": [{"fact": "A bounded fact.", "segment_id": "s1"}],
                "uncertainties": [],
            },
            transcript,
        )


def test_fact_packet_selector_rejects_unknown_or_out_of_chunk_ids() -> None:
    transcript = _transcript(count=2)
    with pytest.raises(ReportError, match="report_evidence_segment_invalid"):
        parse_fact_packet(
            {
                "overview": "Unknown source selector.",
                "observations": [{"fact": "Unsupported.", "segment_id": "missing"}],
                "uncertainties": [],
            },
            transcript,
        )

    chunks = plan_transcript_chunks(transcript, max_input_chars=220)
    assert len(chunks) == 2
    with pytest.raises(ReportError, match="fact_evidence_outside_chunk"):
        parse_fact_packet(
            {
                "overview": "Cross chunk selector.",
                "observations": [{"fact": "Outside this chunk.", "segment_id": "s2"}],
                "uncertainties": [],
            },
            transcript,
            chunk=chunks[0],
        )


def test_c5_template_fingerprint_tracks_static_material_only(monkeypatch) -> None:
    def prompt(transcript, **options):
        packet = parse_fact_packet(
            {"overview": "Fictional fact.", "observations": [], "uncertainties": []},
            transcript,
            chunk=plan_transcript_chunks(transcript)[0],
        )
        return build_report_groq_prompt(transcript, [packet], **options)

    transcript = _transcript(count=1)
    first = prompt(transcript, coaching_prompt_revision="coaching-v3")
    fingerprint = reports_module.coaching_template_sha256(first)
    assert fingerprint == hashlib.sha256(first["messages"][0]["content"].encode()).hexdigest()
    second_call = deepcopy(transcript)
    second_call["source_sha256"] = "b" * 64
    second_call["segments"][0]["text"] = "A different fictional buyer asks about scheduling."
    second = prompt(second_call, coaching_prompt_revision="coaching-v3")
    assert second != first
    assert reports_module.coaching_template_sha256(second) == fingerprint
    assert reports_module.coaching_template_sha256(prompt(transcript)) != fingerprint
    profile = load_report_profile()
    profile["evaluation_prompt"] += " Fictional profile instruction."
    assert (
        reports_module.coaching_template_sha256(
            prompt(transcript, coaching_prompt_revision="coaching-v3", profile=profile)
        )
        != fingerprint
    )
    monkeypatch.setattr(
        reports_module,
        "COACHING_VOICE_INSTRUCTION",
        reports_module.COACHING_VOICE_INSTRUCTION + " Changed static material. ",
    )
    assert (
        reports_module.coaching_template_sha256(
            prompt(transcript, coaching_prompt_revision="coaching-v3")
        )
        != fingerprint
    )
