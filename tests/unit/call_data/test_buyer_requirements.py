"""Fictional P1-1 call fixture, explicit pack selection and review boundaries."""

from __future__ import annotations

from copy import deepcopy

from ac_platform.call_data import taxonomy
from ac_platform.call_data.buyer_requirements import BUYER_TYPES, from_call
from ac_platform.call_data.extraction import Segment, build_prompt, response_schema
from ac_platform.lead_desk.buyer_profile import BuyerProfile, apply_patch

SEGMENTS = [
    Segment("buyer1", "I want 2 BHK, 80 lakh, within 3 months, with a home loan.", 0, 6000, "b"),
    Segment("buyer2", "I prefer Baner for my own home.", 6000, 9000, "b"),
]


def fact(field: str, value: dict, *, confidence: float = 0.95, **extra: object) -> dict:
    return {
        "type": f"pack.real_estate.{field}",
        "value": value,
        "confidence": confidence,
        "basis": "observed",
        "segments": ["buyer1"],
        **extra,
    }


def test_fictional_call_prepares_reviewable_bhk_budget_timeline_and_loan_requirements() -> None:
    raw = {
        "facts": [
            fact("bhk", {"text": "2 BHK"}),
            fact("budget", {"text": "80 lakh"}),
            fact("timeline", {"enum": "60_90_days"}),
            fact("finance", {"enum": "loan_required"}, confidence=0.55),
        ]
    }
    original = deepcopy(raw)
    result = from_call(raw, SEGMENTS)
    assert len(result.candidates) == 4 and not result.dropped and not result.issues
    current = BuyerProfile(budget_min=9_000_000, budget_max=10_000_000)
    assert current.budget_min == 9_000_000  # extraction has not applied anything
    for candidate in result.candidates:
        assert candidate.review_required
        assert candidate.evidence[0]["quote"] == SEGMENTS[0].text
        assert candidate.evidence[0]["start_ms"] == 0 and candidate.evidence[0]["end_ms"] == 6000
        assert candidate.evidence[0]["speaker"] == "b"
        current = apply_patch(current, candidate.values)  # simulate explicit person acceptance
    assert current.bhk_preferences == ("2_bhk",)
    assert current.budget_min == current.budget_max == 8_000_000
    assert (
        current.purchase_timeline == "60_90_days" and current.finance_readiness == "loan_required"
    )
    assert raw == original


def test_pack_does_not_change_default_taxonomy_provider_or_official_scores() -> None:
    default_keys = {t.key for t in (*taxonomy.FAST_TYPES, *taxonomy.DEEP_EXTRACT_TYPES)}
    assert not default_keys.intersection(t.key for t in BUYER_TYPES)
    assert all(t.auto_fill is None and t.lead_field is None and t.ask for t in BUYER_TYPES)
    system, _ = build_prompt(SEGMENTS, types=BUYER_TYPES, call_date="2026-12-04")
    assert "Never a seller's quote" in system and "Not a follow-up date" in system
    assert "Never extract phone numbers" in system
    schema = response_schema(BUYER_TYPES)
    keys = schema["properties"]["facts"]["items"]["properties"]["type"]["enum"]
    assert set(keys) == {t.key for t in BUYER_TYPES}
    assert not any("score" in name or "intent" in name for name in keys)


def test_absent_withheld_or_inferred_evidence_never_becomes_a_candidate() -> None:
    no_evidence = from_call(
        {"facts": [fact("bhk", {"text": "2 BHK"}, segments=["unknown"])]}, SEGMENTS
    )
    assert not no_evidence.candidates and no_evidence.dropped == {"no_evidence": 1}
    hidden = from_call(
        {"facts": [fact("bhk", {"text": "2 BHK"})]}, SEGMENTS, withheld=frozenset({"buyer1"})
    )
    assert not hidden.candidates and hidden.dropped == {"no_evidence": 1}
    inferred = from_call({"facts": [fact("bhk", {"text": "2 BHK"}, basis="inferred")]}, SEGMENTS)
    assert not inferred.candidates and inferred.issues[0].code == "observed_evidence_required"


def test_unrecognized_score_and_invalid_choice_or_budget_are_not_trusted() -> None:
    result = from_call(
        {
            "facts": [
                fact("intent_score", {"text": "100"}),
                fact("finance", {"enum": "probably_approved"}),
                fact("budget", {"text": "PRIVATE INVALID VALUE"}),
                fact("bhk", {"text": "three bedrooms maybe"}),
            ]
        },
        SEGMENTS,
    )
    assert not result.candidates
    assert result.dropped == {"unknown_type": 1, "enum_value": 1}
    assert len(result.issues) == 2 and "PRIVATE" not in repr(result.issues)


def test_duplicate_pack_facts_use_selected_types_and_keep_highest_confidence() -> None:
    result = from_call(
        {
            "facts": [
                fact("budget", {"text": "80 lakh"}, confidence=0.7),
                fact("budget", {"text": "90 lakh"}),
            ]
        },
        SEGMENTS,
    )
    assert len(result.candidates) == 1 and result.dropped == {"duplicate": 1}
    assert result.candidates[0].values == {"budget_min": 9_000_000, "budget_max": 9_000_000}
