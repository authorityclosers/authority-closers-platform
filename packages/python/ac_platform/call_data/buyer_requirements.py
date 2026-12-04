"""Opt-in real-estate call requirements for P1-1.

This pack is deliberately absent from the default fast/deep type lists. A caller
must explicitly select it. No provider is called here, no fact is auto-applied,
and no numeric buyer intent is invented. Every candidate carries a transcript
span and waits for a person's decision under the existing review/undo contract.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from pydantic import ValidationError

from ac_platform.call_data.extraction import Segment, validate_response
from ac_platform.call_data.taxonomy import ObjectType
from ac_platform.lead_desk.buyer_capture import Issue, answer
from ac_platform.lead_desk.buyer_profile import BuyerProfile, BuyerValueError

PACK_VERSION = "buyer-requirements/1"

BUYER_TYPES = (
    ObjectType(
        "pack.real_estate.bhk",
        "need",
        "BHK preference",
        "text",
        False,
        41,
        "The buyer's requested configuration: 1, 2, 3, 4+ BHK, plot/land or penthouse/villa. "
        "Only their preference, never a property offered by the seller.",
        review_only=True,
    ),
    ObjectType(
        "pack.real_estate.budget",
        "money",
        "Buyer budget",
        "text",
        False,
        42,
        "The buyer's stated purchase budget or range, with lakh/crore units as said. "
        "Never a seller's quote, EMI, loan amount, income or an inferred affordable price.",
        review_only=True,
    ),
    ObjectType(
        "pack.real_estate.timeline",
        "decision",
        "Purchase timeline",
        "enum",
        False,
        43,
        "When the buyer says they intend to purchase: immediate is 0-15 days, then "
        "within 30, 30-60, 60-90 or more than 90 days. Not a follow-up date.",
        enum_values=(
            "immediate",
            "within_30_days",
            "30_60_days",
            "60_90_days",
            "more_than_90_days",
        ),
        review_only=True,
    ),
    ObjectType(
        "pack.real_estate.finance",
        "money",
        "Finance readiness",
        "enum",
        False,
        44,
        "What the buyer explicitly says about finance: a pre-approved loan, self-funding "
        "or needing a home loan. A question about loans does not establish approval.",
        enum_values=("pre_approved_loan", "self_funded", "loan_required"),
        review_only=True,
    ),
    ObjectType(
        "pack.real_estate.persona",
        "need",
        "Buyer persona",
        "enum",
        False,
        45,
        "Whether the buyer explicitly describes themselves as an end user or investor.",
        enum_values=("end_user", "investor"),
        review_only=True,
    ),
    ObjectType(
        "pack.real_estate.purpose",
        "need",
        "Buying purpose",
        "enum",
        False,
        46,
        "The buyer's stated purpose: living there, capital appreciation or rental income. "
        "Do not guess from their occupation or the property price.",
        enum_values=("self_use", "investment", "rental_income"),
        review_only=True,
    ),
    ObjectType(
        "pack.real_estate.location",
        "need",
        "Preferred location",
        "text",
        False,
        47,
        "The area or city where the buyer wants a property, not where they live or work.",
        review_only=True,
    ),
)
_FIELDS = dict(
    zip(
        (t.key for t in BUYER_TYPES),
        (
            "bhk_preferences",
            "budget",
            "purchase_timeline",
            "finance_readiness",
            "buyer_persona",
            "buying_purpose",
            "preferred_location",
        ),
        strict=True,
    )
)


@dataclass(frozen=True, slots=True)
class Candidate:
    type_key: str
    values: dict[str, Any]
    confidence: float
    evidence: tuple[dict[str, Any], ...]
    # Even a high-confidence new requirement needs a recorded review at this stage.
    review_required: bool = True


@dataclass(frozen=True, slots=True)
class Requirements:
    candidates: tuple[Candidate, ...]
    dropped: dict[str, int]
    issues: tuple[Issue, ...]


def from_call(
    raw: object,
    segments: Sequence[Segment],
    *,
    withheld: frozenset[str] = frozenset(),
) -> Requirements:
    """Check a fixture/provider answer against saved segments; never mutate a lead.

    The caller must already have authorized access to this call and its saved
    transcript. This function is a pure adapter, not an API authorization check.
    """
    drafts, dropped = validate_response(raw, segments, types=BUYER_TYPES, withheld=withheld)
    candidates: list[Candidate] = []
    issues: list[Issue] = []
    for draft in drafts:
        field = _FIELDS[draft.type_key]
        if draft.basis != "observed" or not draft.evidence:
            issues.append(Issue(field, "observed_evidence_required"))
            continue
        raw_value = draft.value.get("enum", draft.value.get("text"))
        try:
            values = answer(field, raw_value)
            BuyerProfile.model_validate(values)
        except (BuyerValueError, ValidationError) as error:
            issues.append(
                Issue(field, error.code if isinstance(error, BuyerValueError) else "value")
            )
            continue
        candidates.append(
            Candidate(draft.type_key, values, draft.confidence, tuple(draft.evidence))
        )
    return Requirements(tuple(candidates), dropped, tuple(issues))
