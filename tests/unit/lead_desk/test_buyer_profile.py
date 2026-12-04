"""P1-1 profile contracts and explicit form answers; no database or real lead data."""

from __future__ import annotations

from copy import deepcopy
from decimal import Decimal

import pytest
from pydantic import ValidationError

from ac_platform.lead_desk.buyer_capture import from_form
from ac_platform.lead_desk.buyer_profile import (
    MAX_RUPEES,
    BuyerProfile,
    BuyerValueError,
    apply_patch,
    bhk_preferences,
    budget_range,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("80 lakh to 1 crore", (8_000_000, 10_000_000)),
        ("₹50 L – ₹1.2 Cr", (5_000_000, 12_000_000)),
        ("1 to 1.5 crore", (10_000_000, 15_000_000)),
        ("80-90 lakh", (8_000_000, 9_000_000)),
        ("INR 1,20,00,000", (12_000_000, 12_000_000)),
        ("Rs. 12,000,000", (12_000_000, 12_000_000)),
        ("Under 50 lakh", (None, 5_000_000)),
        ("up to 1.2 cr", (None, 12_000_000)),
        ("Above 3 Crore", (30_000_000, None)),
        ("1.5 cr+", (15_000_000, None)),
        ("80 लाख", (8_000_000, 8_000_000)),
        ("1 कोटी", (10_000_000, 10_000_000)),
        ("1 करोड़", (10_000_000, 10_000_000)),
        ("0.29 lakh", (29_000, 29_000)),
        ("₹0", (0, 0)),
        (Decimal("8000000"), (8_000_000, 8_000_000)),
        (MAX_RUPEES, (MAX_RUPEES, MAX_RUPEES)),
    ],
)
def test_budget_range_uses_exact_inr_and_open_bounds(raw: object, expected: tuple) -> None:
    assert budget_range(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        None,
        True,
        [],
        {},
        0.1,
        "",
        "Not decided",
        "I want a 2 BHK for 80 lakh",
        "USD 80 lakh",
        "-80 lakh",
        "80 lakh to 50 lakh",
        "1.2 crore to 80 lakh",
        "80-1 crore",
        "1 crore-80",
        "1e7",
        "NaN",
        "Infinity",
        "1,2,000",
        "80 lakh 2 BHK",
        "80 lakh to 1 crore to 2 crore",
        "80 lakh monthly",
        "1.11",
        MAX_RUPEES + 1,
        "9" * 121,
    ],
)
def test_budget_rejects_ambiguous_malformed_or_unbounded_input(raw: object) -> None:
    with pytest.raises(BuyerValueError):
        budget_range(raw)


def test_profile_partial_edit_validates_the_combined_range_and_preserves_original() -> None:
    current = BuyerProfile(budget_min=5_000_000, budget_max=8_000_000, occupation="Engineer")
    edited = apply_patch(current, {"budget_max": None, "preferred_location": "  Pune,  Baner "})
    assert edited.budget_min == 5_000_000 and edited.budget_max is None
    assert edited.preferred_location == "Pune, Baner" and edited.occupation == "Engineer"
    assert current.budget_max == 8_000_000 and current.preferred_location is None
    with pytest.raises(ValidationError):
        apply_patch(current, {"budget_min": 9_000_000})


@pytest.mark.parametrize(
    "values",
    [
        {"budget_min": True},
        {"budget_max": 1.5},
        {"budget_min": "8000000"},
        {"budget_max": -1},
        {"budget_max": MAX_RUPEES + 1},
        {"budget_min": 20, "budget_max": 10},
        {"finance_readiness": "probably_approved"},
        {"bhk_preferences": "2_bhk"},
        {"bhk_preferences": [{}]},
        {"preferred_location": "x" * 201},
        {"occupation": "Engineer\x00"},
        {"tenant_id": "other"},
        {"buyer_intent_score": 100},
        {"project_id": "guessed"},
    ],
)
def test_manual_profile_rejects_wrong_types_unknown_fields_and_invented_scores(
    values: dict,
) -> None:
    with pytest.raises(ValidationError):
        BuyerProfile.model_validate(values)


def test_profile_null_and_empty_clear_without_changing_omitted_fields() -> None:
    current = BuyerProfile(bhk_preferences=("2_bhk",), occupation="Engineer")
    cleared = apply_patch(current, {"bhk_preferences": None, "occupation": "  "})
    assert cleared.bhk_preferences == () and cleared.occupation is None
    assert apply_patch(current, {}) == current
    assert BuyerProfile(bhk_preferences=("2_bhk", "2_bhk")).bhk_preferences == ("2_bhk",)


def test_bhk_answers_are_choices_not_freetext_guesses() -> None:
    assert bhk_preferences("2 BHK, 3 BHK or 4+ BHK") == ("2_bhk", "3_bhk", "4_bhk")
    assert bhk_preferences(["Plot/Land", "Penthouse/Villa"]) == ("plot_land", "penthouse_villa")
    with pytest.raises(BuyerValueError):
        bhk_preferences("Anything with three bedrooms")


def test_form_fills_profile_with_source_lineage_and_unresolved_project() -> None:
    payload = {
        "name": "Fictional Buyer",
        "answers": {
            "BHK preference": ["2 BHK", "3 BHK"],
            "Budget": "80 lakh to 1 crore",
            "Purchase timeline": "3 months",
            "Finance": "Home loan",
            "Buyer type": "End user",
            "Buying purpose": "Self use",
            "Preferred location": " Pune,  Baner ",
            "Current location": "Mumbai",
            "Occupation": "Engineer",
            "Project": "Fictional Gardens",
        },
    }
    original = deepcopy(payload)
    result = from_form(payload)
    profile = BuyerProfile.model_validate(result.values)
    assert profile.bhk_preferences == ("2_bhk", "3_bhk")
    assert (profile.budget_min, profile.budget_max) == (8_000_000, 10_000_000)
    assert (
        profile.purchase_timeline == "60_90_days" and profile.finance_readiness == "loan_required"
    )
    assert profile.preferred_location == "Pune, Baner" and profile.current_location == "Mumbai"
    assert profile.buying_purpose == "self_use" and profile.buyer_persona == "end_user"
    assert result.project_name == "Fictional Gardens" and not result.issues
    assert result.sources["budget_min"] == ("Budget",)
    assert result.sources["budget_max"] == ("Budget",)
    assert payload == original


def test_meta_fields_camel_case_and_blank_answers() -> None:
    result = from_form(
        {"field_data": [{"name": "BHK", "values": ["2 BHK", "3 BHK"]}], "budgetMin": "80 L"}
    )
    assert result.values == {"bhk_preferences": ("2_bhk", "3_bhk"), "budget_min": 8_000_000}
    assert not from_form({"budget": " ", "finance": None, "occupation": ""}).values
    assert from_form({"timeline": "90 days"}).values == {"purchase_timeline": "60_90_days"}
    assert from_form({"timeline": "90+ days"}).values == {"purchase_timeline": "more_than_90_days"}


def test_conflicting_aliases_fail_closed_for_that_field_not_other_answers() -> None:
    result = from_form({"BHK": "2 BHK", "configuration": "3 BHK", "Budget": "80 lakh"})
    assert "bhk_preferences" not in result.values
    assert result.values["budget_max"] == 8_000_000
    assert any(i.code == "conflicting_answers" for i in result.issues)
    same = from_form({"BHK": "2 BHK", "configuration": "2 BHK"})
    assert same.sources["bhk_preferences"] == ("BHK", "configuration")


def test_invalid_and_reversed_budget_diagnostics_never_echo_answers() -> None:
    result = from_form({"budget_min": "1 cr", "budget_max": "80 lakh", "finance": "home loan"})
    assert result.values == {"finance_readiness": "loan_required"}
    assert [(i.field, i.code) for i in result.issues] == [("budget", "budget_reversed")]
    invalid = from_form({"Budget": "PRIVATE UNPARSABLE ANSWER", "Occupation": "Engineer"})
    assert invalid.values == {"occupation": "Engineer"}
    assert "PRIVATE" not in repr(invalid.issues)


def test_capture_never_reads_internal_fields_scores_own_city_or_free_text_as_profile() -> None:
    result = from_form(
        {
            "_buyer_profile": {"budget_min": 1},
            "_budget": 2,
            "buyer_intent_score": 100,
            "campaign_budget": 300,
            "city": "Seller city",
            "message": "2 BHK, 80 lakh, three months, home loan",
            "project_id": "untrusted-foreign-id",
        }
    )
    assert not result.values and not result.sources and result.project_name is None


def test_project_collision_is_unresolved_without_inventing_an_entity() -> None:
    result = from_form({"project": "Fictional One", "project_name": "Fictional Two"})
    assert result.project_name is None
    assert [(i.field, i.code) for i in result.issues] == [("project_name", "conflicting_answers")]
