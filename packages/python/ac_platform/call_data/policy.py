"""What the fast pipeline does with each new object: fill, ask or just keep.

Pure. The owner's rule (19 Oct): high-confidence, repeated facts fill the lead
automatically; complex or uncertain ones are asked one at a time. A value a
person typed into the lead is never overwritten without asking.

The prospect profile (owner, 11 Dec 2026: "prospect profiles aren't being created;
updating isn't happening"): every call fills the profile's empty fields by itself
when the call says them plainly (heard, not guessed, confidence 0.8 or more), with
one-tap undo. Interest is what they want from us (the product discussed, else their
goal); budget, timeline, objections, the next step and family or personal notes are the
profile's own fields.
A heard name whose words are all in the stored name is never asked as a replace, and the
salesperson's own name, company and city (``sellers_own``) are never filled or asked.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType

from ac_platform.call_data import names, taxonomy
from ac_platform.call_data.extraction import Draft

MAX_QUESTIONS = 7
# An empty profile field fills from a call said this surely (owner, 11 Dec 2026).
FILL_MIN_CONFIDENCE = 0.8
# The lead's interest: what they want from us, the first of these heard plainly.
INTEREST_SOURCES = ("offer.product_mentioned", "need.goal")
# Profile fields with no lead column: the fact itself is the profile's value.
PROFILE_FIELDS = MappingProxyType(
    {
        "money.budget": "budget",
        "decision.timeline": "timeline",
        "friction.objection": "objections",
        "commitment.next_step": "next_step",
        # Family and other personal notes the prospect shared ("daughter's exam next week",
        # "travelling till Monday"): said, quoted, 0.8 or more (owner's after-call spec).
        "person.personal_context": "family",
    }
)


@dataclass(frozen=True, slots=True)
class Plan:
    index: int  # position in the drafts list
    action: str  # auto_fill | ask | keep
    question: str | None = None  # fill | replace | confirm (for ask)
    lead_field: str | None = None  # the lead column this writes, when it does
    lead_value: str | None = None  # the text written to that column
    profile_field: str | None = None  # the profile field (no lead column) it fills


def _same(a: str | None, b: str | None) -> bool:
    return " ".join((a or "").casefold().split()) == " ".join((b or "").casefold().split())


def auto_fill_allowed(draft: Draft) -> bool:
    kind_type = taxonomy.TYPES[draft.type_key]
    rule = kind_type.auto_fill
    if rule is None or draft.basis != "observed" or not draft.evidence:
        return False
    if draft.confidence < rule.min_confidence:
        return False
    return draft.mentions >= (1 if rule.simple else rule.min_mentions)


def lead_text(draft: Draft) -> str:
    """The plain text a lead column receives."""
    return draft.display


def heard_plainly(draft: Draft) -> bool:
    """Said in the call, quoted, and sure enough to fill an empty profile field."""
    return (
        draft.basis == "observed"
        and bool(draft.evidence)
        and draft.mentions >= 1
        and draft.confidence >= FILL_MIN_CONFIDENCE
    )


def fill_allowed(draft: Draft) -> bool:
    """May fill an empty lead field (or correct the engine's own earlier fill)."""
    return auto_fill_allowed(draft) or heard_plainly(draft)


def sellers_own_name(draft: Draft, *, team: Sequence[str], roles: Mapping[str, str]) -> bool:
    """A name fact that is one of our own people's, or only the salesperson introducing
    themself: never the lead's name. ``team``: our people's names; ``roles``: speaker id
    to role, as the same read named them."""
    return draft.type_key == taxonomy.LEAD_NAME and (
        names.is_ours(draft.display, team)
        or names.own_introduction(draft.display, draft.evidence, draft.mentions, roles)
    )


def sellers_own_company(draft: Draft, *, workspace: str | None, roles: Mapping[str, str]) -> bool:
    """A company fact that is our own company (``workspace``: its name), or a company or city
    only the salesperson said, as where they call from: never the lead's."""
    if draft.type_key == taxonomy.COMPANY_NAME and names.same_company(draft.display, workspace):
        return True
    return draft.type_key in (taxonomy.COMPANY_NAME, taxonomy.COMPANY_PLACE) and names.own_place(
        draft.display, draft.evidence, draft.mentions, roles
    )


def sellers_own(
    draft: Draft, *, team: Sequence[str], workspace: str | None, roles: Mapping[str, str]
) -> bool:
    """The fact is about us, not the lead: our name, our company or our city."""
    return sellers_own_name(draft, team=team, roles=roles) or sellers_own_company(
        draft, workspace=workspace, roles=roles
    )


_WORD = re.compile(r"[\w']+")


def name_within(heard: str | None, stored: str | None) -> bool:
    """Every word of the heard name is in the stored one ("Mandeep" in "Mandeep
    Paswan"): asking to replace it would only drop words."""
    words = set(_WORD.findall((heard or "").casefold()))
    return bool(words) and words <= set(_WORD.findall((stored or "").casefold()))


def plan(
    drafts: Sequence[Draft],
    *,
    lead: Mapping[str, str | None] | None,
    auto_filled: Mapping[str, str],
    rejected: frozenset[tuple[str, str]] = frozenset(),
    team: Sequence[str] = (),
    workspace: str | None = None,
    roles: Mapping[str, str] = MappingProxyType({}),
) -> list[Plan]:
    """One plan per draft.

    ``lead`` is the linked lead's current columns (None when the call has no
    lead); ``auto_filled`` maps a column to the value the engine itself last
    wrote there (so a later call may correct its own guess, never a person's);
    ``rejected`` holds (type, display) pairs a person already rejected on this
    lead, which are never asked again; ``team``, ``workspace`` (our company's name) and
    ``roles`` tell what is about us (``sellers_own``).
    """
    plans: list[Plan] = []
    used_fields: set[str] = set()

    def turned_down(draft: Draft) -> bool:
        return (draft.type_key, " ".join(draft.display.casefold().split())) in rejected

    # The interest comes from the first source heard plainly; with none, the product
    # discussed is asked as before.
    interest_from = None
    if lead is not None:
        interest_from = next(
            (
                index
                for source in INTEREST_SOURCES
                for index, draft in enumerate(drafts)
                if draft.type_key == source and heard_plainly(draft) and not turned_down(draft)
            ),
            None,
        )
    for index, draft in enumerate(drafts):
        kind_type = taxonomy.TYPES[draft.type_key]
        if turned_down(draft) or sellers_own(draft, team=team, workspace=workspace, roles=roles):
            plans.append(Plan(index, "keep"))
            continue
        column = kind_type.lead_field if lead is not None else None
        if index == interest_from:
            column = "interest"
        elif column == "interest" and interest_from is not None:
            column = None
        if column is not None and column not in used_fields:
            used_fields.add(column)
            current = lead.get(column) if lead is not None else None
            value = lead_text(draft)
            if current and _same(current, value):
                plans.append(Plan(index, "keep"))
            elif column == "name" and current and name_within(value, current):
                # Never a downgrade: "Mandeep" heard, "Mandeep Paswan" stored.
                plans.append(Plan(index, "keep"))
            elif not current or (column in auto_filled and _same(current, auto_filled[column])):
                if fill_allowed(draft):
                    plans.append(Plan(index, "auto_fill", lead_field=column, lead_value=value))
                else:
                    plans.append(Plan(index, "ask", "fill", column, value))
            else:
                plans.append(Plan(index, "ask", "replace", column, value))
            continue
        profile = PROFILE_FIELDS.get(draft.type_key) if lead is not None else None
        if profile is not None and heard_plainly(draft):
            plans.append(Plan(index, "auto_fill", profile_field=profile))
            continue
        if auto_fill_allowed(draft):
            plans.append(Plan(index, "auto_fill"))
        elif kind_type.ask and not kind_type.ai_read:
            plans.append(Plan(index, "ask", "confirm"))
        else:
            plans.append(Plan(index, "keep"))
    return _cap_questions(plans, drafts)


def _cap_questions(plans: list[Plan], drafts: Sequence[Draft]) -> list[Plan]:
    asks = sorted(
        (p for p in plans if p.action == "ask"),
        key=lambda p: (
            taxonomy.TYPES[drafts[p.index].type_key].priority,
            -drafts[p.index].confidence,
        ),
    )
    keep = {p.index for p in asks[:MAX_QUESTIONS]}
    return [p if p.action != "ask" or p.index in keep else Plan(p.index, "keep") for p in plans]
