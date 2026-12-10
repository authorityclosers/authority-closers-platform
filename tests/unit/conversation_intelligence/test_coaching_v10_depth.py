"""coaching-v10 (long-call depth, owner 11 Dec 2026): coaching-v3's request with its item
line made length-aware, in the same JSON shape, schema and item limits; plans, stage
requests and Admin settings accept it; v3 keeps its bytes. Fictional data only."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest

from ac_platform.conversation_intelligence.analysis_settings import (
    ANALYSIS_SETTINGS_BOUNDS,
    AnalysisSettings,
)
from ac_platform.conversation_intelligence.checkpoints import content_hash
from ac_platform.conversation_intelligence.coaching_validation_gate import (
    coaching_revision_runtime_block,
)
from ac_platform.conversation_intelligence.inference_tasks import prepare_coaching_input
from ac_platform.conversation_intelligence.openai_tasks import _schema_for_prompt
from ac_platform.conversation_intelligence.processing_plan import PlanManifest, maximum_plan_cost
from ac_platform.conversation_intelligence.reporting_pipeline import (
    COACHING_RECIPE,
    ONE_PASS_FACT_RECIPE,
    StageRequest,
)
from ac_platform.conversation_intelligence.reports import (
    COACHING_PROMPT_V3,
    COACHING_PROMPT_V10,
    COACHING_PROMPT_V10_MARKER,
    COACHING_V3_ITEM_LIMIT,
    FactPacket,
    ReportDraft,
    build_report_groq_prompt,
    coaching_template_sha256,
    coaching_v10_band,
    coaching_v10_instruction,
    load_report_profile,
    parse_fact_packet,
    parse_report_draft,
)
from ac_platform.one_pass import markers
from tests.unit.conversation_intelligence.test_activation_contract import (
    PERSON_ID,
    TENANT_ID,
    _stage,
)
from tests.unit.conversation_intelligence.test_coaching_v5_depth import _payload, _transcript
from tests.unit.one_pass.test_stage_plan import PROFILE, _one_pass_c4


def _packets(transcript: dict[str, Any]) -> list[FactPacket]:
    return [
        parse_fact_packet(
            {
                "overview": "The buyer asks about price and decision timing.",
                "observations": [
                    {
                        "statement": "The buyer asked about the price.",
                        "evidence": [
                            {
                                "segment_id": "s1",
                                "quote": "The buyer asks about the price",
                                "start_ms": 0,
                                "end_ms": 900,
                            }
                        ],
                    }
                ],
                "uncertainties": [],
            },
            transcript,
        )
    ]


def _long(duration_ms: int) -> dict[str, Any]:
    transcript = _transcript()
    transcript["duration_ms"] = duration_ms
    return transcript


def _prompt(
    revision: Any, provider: str = "openai", transcript: dict[str, Any] | None = None
) -> dict[str, Any]:
    transcript = _transcript() if transcript is None else transcript
    return build_report_groq_prompt(
        transcript,
        _packets(transcript),
        max_completion_tokens=8_000 if provider == "openai" else 1_800,
        model="gpt-6-luna" if provider == "openai" else "openai/gpt-oss-120b",
        provider=provider,
        coaching_prompt_revision=revision,
    )


def test_the_band_comes_from_the_calls_length() -> None:
    assert coaching_v10_band(1) == coaching_v10_band(299_999) == "short"
    assert coaching_v10_band(300_000) == coaching_v10_band(899_999) == "medium"
    assert coaching_v10_band(900_000) == coaching_v10_band(3_600_000) == "long"


@pytest.mark.parametrize(
    ("duration_ms", "band"), [(2_000, "short"), (600_000, "medium"), (1_680_000, "long")]
)
def test_v10_is_v3_with_only_its_item_line_replaced_by_the_band(
    duration_ms: int, band: Any
) -> None:
    transcript = _long(duration_ms)
    v3 = _prompt(COACHING_PROMPT_V3, transcript=transcript)
    v10 = _prompt(COACHING_PROMPT_V10, transcript=transcript)
    v3_system = v3["messages"][0]["content"]
    v10_system = v10["messages"][0]["content"]
    # v3 keeps its bytes: one "Max three" line and no depth marker.
    assert v3_system.count(COACHING_V3_ITEM_LIMIT) == 1
    assert COACHING_PROMPT_V10_MARKER not in v3_system
    # v10 is exactly v3 with that line replaced; the source (user) message is identical.
    assert v10_system == v3_system.replace(COACHING_V3_ITEM_LIMIT, coaching_v10_instruction(band))
    # A call under 5 minutes gets v3's request byte for byte; longer bands carry the marker.
    assert v10_system.count(COACHING_PROMPT_V10_MARKER) == (0 if band == "short" else 1)
    assert (v10_system == v3_system) == (band == "short")
    assert v10["messages"][1] == v3["messages"][1]
    # The trailing profile the broker checks is unchanged.
    assert v10_system.rsplit("Profile:\n", 1)[1] == v3_system.rsplit("Profile:\n", 1)[1]
    # One fixed template per band, whatever the call says.
    other = _long(duration_ms + 1_000)
    assert coaching_template_sha256(_prompt(COACHING_PROMPT_V10, transcript=other)) == (
        coaching_template_sha256(v10)
    )


def test_short_calls_keep_v3s_words_and_longer_calls_go_deeper() -> None:
    assert coaching_v10_instruction("short") == COACHING_V3_ITEM_LIMIT
    medium, long = coaching_v10_instruction("medium"), coaching_v10_instruction("long")
    assert "summary: 3-5 sentences" in medium and "up to 4." in medium
    assert "summary: 5-8 sentences" in long and "up to 6." in long
    for text in (medium, long):
        # The same item limits as the frozen screens read.
        assert text.startswith("Max three strengths/improvements each")
        assert "same JSON shape and item limits" in text
        assert "never pad" in text.lower()
        # Deeper prose keeps figures out of money sentences (report_claims backstop).
        assert "write any figure in words, not digits" in text


def test_v10_uses_v3s_openai_schema_and_the_same_three_item_contract() -> None:
    v3_revision, v3_schema = _schema_for_prompt(
        _prompt(COACHING_PROMPT_V3)["messages"][0]["content"]
    )
    v10_revision, v10_schema = _schema_for_prompt(
        _prompt(COACHING_PROMPT_V10)["messages"][0]["content"]
    )
    assert v10_revision == v3_revision == "coaching-v4"
    long_revision, long_schema = _schema_for_prompt(
        _prompt(COACHING_PROMPT_V10, transcript=_long(1_680_000))["messages"][0]["content"]
    )
    assert long_revision == "coaching-v4" and long_schema == v3_schema
    assert v10_schema == v3_schema
    # The canonical contract (and the frozen report screens' parser) keeps three each.
    for field in ("strengths", "improvements"):
        assert any(
            getattr(item, "max_length", None) == 3
            for item in ReportDraft.model_fields[field].metadata
        )


def test_v10_prepares_on_the_production_openai_route_and_parses_like_v3() -> None:
    transcript = _transcript()
    prepared = prepare_coaching_input(
        transcript,
        _packets(transcript),
        provider="openai",
        model="gpt-6-luna",
        max_completion_tokens=8_000,
        coaching_prompt_revision=COACHING_PROMPT_V10,
    )
    assert prepared.prompt_provenance is not None
    assert prepared.prompt_provenance.prompt_revision == COACHING_PROMPT_V10
    profile = load_report_profile()
    payload = _payload(transcript, profile=profile)
    for item in payload["dimensions"]:
        item.setdefault("evidence", [])
    v10 = parse_report_draft(
        payload, transcript, profile=profile, coaching_prompt_revision=COACHING_PROMPT_V10
    )
    v3 = parse_report_draft(
        payload, transcript, profile=profile, coaching_prompt_revision=COACHING_PROMPT_V3
    )
    assert v10 == v3


def test_v10_on_groq_still_respects_the_shared_token_envelope() -> None:
    system = _prompt(COACHING_PROMPT_V10, provider="groq", transcript=_long(1_680_000))["messages"][
        0
    ]["content"]
    assert COACHING_PROMPT_V10_MARKER in system


def test_v10_is_selectable_in_settings_english_only_and_not_runtime_blocked() -> None:
    base = dict(
        c4_max_requests=64,
        c4_max_completion_tokens=1_400,
        c5_max_completion_tokens=8_000,
        c5_output_profile="detailed",
    )
    settings = AnalysisSettings(**base, c5_coaching_prompt_revision="coaching-v10")
    assert settings.effective_values()["c5_coaching_prompt_revision"] == "coaching-v10"
    with pytest.raises(ValueError):
        AnalysisSettings(
            **base,
            c5_coaching_prompt_revision="coaching-v10",
            report_language_default="hi-Deva+en",
        )
    assert "coaching-v10" in ANALYSIS_SETTINGS_BOUNDS["c5_coaching_prompt_revision"]["values"]
    # Default stays v3: nothing changes until Admin saves a v10 revision.
    assert AnalysisSettings(**base).c5_coaching_prompt_revision == "coaching-v3"
    # v10 adds no new rules beyond v3's validated contract, so it is not a blocked candidate.
    assert coaching_revision_runtime_block("coaching-v10") is None


def _manifest(fact_prompt_revision: Any, coaching: Any, language: Any = None) -> PlanManifest:
    stages = (
        _stage(),
        _one_pass_c4(),
        _stage(
            stage="C5",
            entitlement_seconds=0,
            max_completion_tokens=1_400,
            profile_sha256=content_hash(PROFILE),
        ).model_copy(update={"recipe_revision": COACHING_RECIPE}),
    )
    return PlanManifest(
        schema_id="ac.sales-xray.processing-plan/1",
        recording_id=uuid4(),
        tenant_id=TENANT_ID,
        person_id=PERSON_ID,
        session_id=uuid4(),
        generation=1,
        source_sha256="a" * 64,
        source_revision=1,
        authority_sha256="b" * 64,
        transcription_cache_key="c" * 64,
        duration_ms=1_680_000,
        stages=stages,
        profile=PROFILE,
        fact_prompt_revision=fact_prompt_revision,
        coaching_prompt_revision=coaching,
        report_language=language,
        created_at_epoch=1_000,
        expires_at_epoch=1_800,
        max_entitlement_seconds=0,
        max_cost_paise=maximum_plan_cost(stages),
    )


def test_a_v10_plan_asks_the_depth_facts_on_the_same_sealed_recipe() -> None:
    plan = _manifest(markers.PROMPT_REVISION_DEPTH, "coaching-v10", "en")
    assert plan.stages[1].recipe_revision == markers.RECIPE == ONE_PASS_FACT_RECIPE
    assert plan.as_dict()["fact_prompt_revision"] == "one-pass-v1-depth"
    assert plan.as_dict()["coaching_prompt_revision"] == "coaching-v10"
    # v10 with v1's facts is also valid (a recipe without a depth prompt keeps its own).
    assert _manifest(markers.PROMPT_REVISION, "coaching-v10").coaching_prompt_revision
    # Depth facts come only with coaching-v10.
    with pytest.raises(ValueError, match="processing_plan_bounds_invalid"):
        _manifest(markers.PROMPT_REVISION_DEPTH, "coaching-v3")
    # English only, like v3.
    with pytest.raises(ValueError, match="processing_plan_coaching_options_invalid"):
        _manifest(markers.PROMPT_REVISION, "coaching-v10", "hi-Deva+en")


def test_stage_requests_carry_v10_and_the_depth_facts() -> None:
    c4 = StageRequest.model_validate(
        {
            "stage": "C4",
            "transcript_checkpoint_id": str(uuid4()),
            "provider": "openai",
            "model": "gpt-6-luna",
            "max_completion_tokens": 20_000,
            "fact_prompt_revision": markers.PROMPT_REVISION_DEPTH,
        }
    )
    assert c4.fact_prompt_revision == "one-pass-v1-depth"
    c5 = StageRequest.model_validate(
        {
            "stage": "C5",
            "transcript_checkpoint_id": str(uuid4()),
            "provider": "openai",
            "model": "gpt-6-luna",
            "max_completion_tokens": 8_000,
            "fact_checkpoint_ids": [str(uuid4())],
            "coaching_prompt_revision": "coaching-v10",
        }
    )
    assert c5.coaching_prompt_revision == "coaching-v10"
