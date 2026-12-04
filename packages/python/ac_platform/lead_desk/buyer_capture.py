"""Read explicit form answers into a candidate buyer profile, without changing a lead.

Only recognized question names are read. Invalid or contradictory answers stay
in the original payload and return a content-free diagnostic. Blank answers do
not clear a person's profile. Project names remain unresolved until P1-2.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from pydantic import ValidationError

from ac_platform.lead_desk.buyer_profile import (
    BuyerProfile,
    BuyerValueError,
    bhk_preferences,
    budget_range,
)
from ac_platform.lead_desk.capture import flatten, key

# Deliberately exact aliases: marketing spend, campaign budget, free-text messages
# and a salesperson's location must never become a buyer's requirements.
_ALIASES = {
    "bhk": "bhk_preferences",
    "bhk_preference": "bhk_preferences",
    "bhk_preferences": "bhk_preferences",
    "configuration": "bhk_preferences",
    "budget": "budget",
    "budget_range": "budget",
    "budget_min": "budget_min",
    "minimum_budget": "budget_min",
    "budget_max": "budget_max",
    "maximum_budget": "budget_max",
    "purchase_timeline": "purchase_timeline",
    "timeline": "purchase_timeline",
    "finance_readiness": "finance_readiness",
    "finance": "finance_readiness",
    "buyer_persona": "buyer_persona",
    "buyer_type": "buyer_persona",
    "buying_purpose": "buying_purpose",
    "preferred_location": "preferred_location",
    "current_location": "current_location",
    "occupation": "occupation",
    "project": "project_name",
    "project_name": "project_name",
}
_ENUM_ALIASES = {
    "purchase_timeline": {
        "immediate": "immediate",
        "0_15_days": "immediate",
        "within_30_days": "within_30_days",
        "30_days": "within_30_days",
        "1_month": "within_30_days",
        "30_60_days": "30_60_days",
        "2_months": "30_60_days",
        "60_90_days": "60_90_days",
        "3_months": "60_90_days",
        "more_than_90_days": "more_than_90_days",
        "90_days": "more_than_90_days",
        "exploring": "more_than_90_days",
    },
    "finance_readiness": {
        "pre_approved_loan": "pre_approved_loan",
        "loan_pre_approved": "pre_approved_loan",
        "self_funded": "self_funded",
        "cash_ready": "self_funded",
        "loan_required": "loan_required",
        "home_loan": "loan_required",
        "home_loan_required": "loan_required",
    },
    "buyer_persona": {
        "end_user": "end_user",
        "first_time_buyer": "end_user",
        "investor": "investor",
    },
    "buying_purpose": {
        "self_use": "self_use",
        "primary_residence": "self_use",
        "investment": "investment",
        "capital_appreciation": "investment",
        "rental_income": "rental_income",
    },
}


@dataclass(frozen=True, slots=True)
class Issue:
    field: str
    code: str


@dataclass(frozen=True, slots=True)
class CapturedProfile:
    values: dict[str, Any]
    # Canonical field -> source question names, for the eventual write history.
    sources: dict[str, tuple[str, ...]]
    issues: tuple[Issue, ...]
    project_name: str | None = None


def answer(field: str, raw: object) -> dict[str, Any]:
    """Normalize one explicit answer; all callers still validate the merged profile."""
    if field == "bhk_preferences":
        return {field: bhk_preferences(raw)}
    if field == "budget":
        low, high = budget_range(raw)
        return {"budget_min": low, "budget_max": high}
    if field in ("budget_min", "budget_max"):
        low, high = budget_range(raw)
        if low != high or low is None:
            raise BuyerValueError("budget_endpoint")
        return {field: low}
    if field in _ENUM_ALIASES:
        if not isinstance(raw, str):
            raise BuyerValueError("choice_shape")
        normalized = _ENUM_ALIASES[field].get(key(raw))
        if normalized is None:
            raise BuyerValueError("choice_unknown")
        # key() strips '+', which is material in 90+ days, but not in 90 days.
        if field == "purchase_timeline" and key(raw) == "90_days" and "+" not in raw:
            normalized = "60_90_days"
        return {field: normalized}
    if field not in BuyerProfile.model_fields or not isinstance(raw, str):
        raise BuyerValueError("field_unknown")
    return {field: BuyerProfile.model_validate({field: raw}).model_dump()[field]}


def from_form(payload: Mapping[str, Any]) -> CapturedProfile:
    values: dict[str, Any] = {}
    sources: dict[str, tuple[str, ...]] = {}
    issues: list[Issue] = []
    rejected: set[str] = set()
    projects: set[str] = set()
    for name, raw in flatten(payload).items():
        if name.startswith("_"):
            continue
        field = _ALIASES.get(key(re.sub(r"([a-z])([A-Z])", r"\1_\2", name)))
        if field is None or raw is None or raw == "" or (isinstance(raw, str) and not raw.strip()):
            continue
        if field == "project_name":
            if not isinstance(raw, str) or len(raw.strip()) > 200 or "\x00" in raw:
                issues.append(Issue(field, "project_name"))
                rejected.add(field)
            else:
                projects.add(" ".join(raw.split()))
            continue
        try:
            normalized = answer(field, raw)
            BuyerProfile.model_validate(normalized)
        except (BuyerValueError, ValidationError) as error:
            issues.append(
                Issue(field, error.code if isinstance(error, BuyerValueError) else "value")
            )
            rejected.update(("budget_min", "budget_max") if field == "budget" else (field,))
            continue
        for target, value in normalized.items():
            if target in values and values[target] != value:
                issues.append(Issue(target, "conflicting_answers"))
                rejected.add(target)
            else:
                values[target] = value
                sources[target] = (*sources.get(target, ()), name)
    for field in rejected:
        values.pop(field, None)
        sources.pop(field, None)
    # Each endpoint can be valid alone while their combined range is reversed.
    try:
        BuyerProfile.model_validate(values)
    except ValidationError:
        issues.append(Issue("budget", "budget_reversed"))
        for field in ("budget_min", "budget_max"):
            values.pop(field, None)
            sources.pop(field, None)
    if len(projects) > 1:
        issues.append(Issue("project_name", "conflicting_answers"))
    project = (
        next(iter(projects)) if len(projects) == 1 and "project_name" not in rejected else None
    )
    return CapturedProfile(values, sources, tuple(issues), project)
