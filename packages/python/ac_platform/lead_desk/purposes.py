"""What a list is for (26 Dec 2026): Sales, or people a company deals with who will not buy
from it: partners, suppliers, experts or anyone else. Only Sales counts in the numbers.

A list is one of the company's pipelines (journey/pipelines.py). Its purpose is kept with the
company's settings, ``lead_desk_settings.config["lists"]``, by the pipeline's key:

    {"creators": {"purpose": "partners", "word": "creator", "people": ["<person id>"]}}

Only lists that are not sales are written there. A list with no entry, an entry nobody can
read and a purpose nobody knows are all Sales, so a sale is never hidden by mistake; and
``main`` is always Sales, because every lead no other list takes lands there.

This is the one place that says which leads are sales. A number takes ``sales()``, a list on
screen ``shown()``, and what one person may open ``open_to()``. Each is one condition on
``Lead``: the company's own lists are read once per query, never once per lead. Whoever adds
a query over leads says which of them it means (tests/unit/lead_desk/test_purpose_guard.py).
Reads only: nothing here writes."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Final, NamedTuple
from uuid import UUID

from sqlalchemy import (
    JSON,
    Select,
    case,
    cast,
    column,
    false,
    func,
    or_,
    select,
    true,
    tuple_,
)
from sqlalchemy.dialects.postgresql import JSONB

from ac_platform.lead_desk.journey.model import MAIN_PIPELINE, lead_in
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import roles_with

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from ac_platform.lead_desk.store import Viewer

SETTING: Final = "lists"
SALES: Final = "sales"
OTHERS: Final[tuple[str, ...]] = ("partners", "suppliers", "experts", "other")
# What one of its people is called until the company says its own word.
WORDS: Final[dict[str, str]] = {
    SALES: "lead",
    "partners": "creator",
    "suppliers": "supplier",
    "experts": "expert",
    "other": "contact",
}


class ListRule(NamedTuple):
    """One list that is not sales."""

    key: str
    purpose: str
    word: str
    # Who may open it beside owners, admins and managers.
    people: frozenset[UUID]


def _person(value: Any) -> UUID | None:
    try:
        found = UUID(value) if isinstance(value, str) else None
    except ValueError:
        return None
    # Written the one way the database compares it.
    return found if found is not None and str(found) == value else None


def read(config: Mapping[str, Any] | None) -> dict[str, ListRule]:
    """The company's lists that are not sales, by key; whatever can't be read is left out."""
    kept = (config or {}).get(SETTING)
    found: dict[str, ListRule] = {}
    for key, entry in kept.items() if isinstance(kept, Mapping) else ():
        purpose = entry.get("purpose") if isinstance(entry, Mapping) else None
        if key == MAIN_PIPELINE or not isinstance(purpose, str) or purpose not in OTHERS:
            continue
        word, people = entry.get("word"), entry.get("people")
        found[str(key)] = ListRule(
            str(key),
            purpose,
            " ".join(word.split())[:20]
            if isinstance(word, str) and word.strip()
            else WORDS[purpose],
            frozenset(
                person
                for value in (people if isinstance(people, list) else ())
                if (person := _person(value)) is not None
            ),
        )
    return found


def purpose_of(config: Mapping[str, Any] | None, key: str | None) -> str:
    """What this list is for; anything unknown is Sales."""
    rule = read(config).get(key or MAIN_PIPELINE)
    return rule.purpose if rule is not None else SALES


def buys(config: Mapping[str, Any] | None, lead: Lead) -> bool:
    """Whether the company sells to this person: they stand in Sales."""
    return purpose_of(config, lead.pipeline_key) == SALES


def may_open(
    config: Mapping[str, Any] | None, key: str | None, *, manages: bool, person_id: UUID
) -> bool:
    """Whether this person may open the list: Sales is everyone's; another list its people's,
    and owners', admins' and managers'."""
    rule = read(config).get(key or MAIN_PIPELINE)
    return rule is None or manages or person_id in rule.people


async def opens(
    db: AsyncSession,
    tenant_id: UUID,
    config: Mapping[str, Any] | None,
    key: str | None,
    person_id: UUID,
) -> bool:
    """``may_open`` for somebody whose role is not known here: a reminder, a lead to give."""
    if may_open(config, key, manages=False, person_id=person_id):
        return True
    role = await db.scalar(
        select(Membership.role).where(
            Membership.tenant_id == tenant_id,
            Membership.person_id == person_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    return role in roles_with("leads.manage")


def _others(tenant_id: UUID | None, *, closed_to: UUID | None = None) -> Select[Any]:
    """The keys of a company's lists that are not sales; ``closed_to``: only those this person
    may not open. With no company, every company's, each beside its company."""
    kept = LeadDeskSettings.__table__.alias("list_settings")
    lists = kept.c.config[SETTING]
    entry = func.json_each(
        case((func.json_typeof(lists) == "object", lists), else_=func.json_build_object())
    ).table_valued("key", column("value", JSON), name="list_entry")
    where = [
        entry.c.key != MAIN_PIPELINE,
        entry.c.value["purpose"].as_string().in_(OTHERS),
    ]
    if tenant_id is not None:
        where.append(kept.c.tenant_id == tenant_id)
    if closed_to is not None:
        people = cast(entry.c.value["people"], JSONB)
        listed = case(
            (func.jsonb_typeof(people) == "array", people.has_key(str(closed_to))), else_=false()
        )
        where.append(~listed)
    picked = (entry.c.key,) if tenant_id is not None else (kept.c.tenant_id, entry.c.key)
    return select(*picked).select_from(kept.join(entry, true())).where(*where).correlate(None)


def sales(tenant_id: UUID) -> Any:
    """SQL for the company's sales leads: what every sales number counts."""
    return or_(
        Lead.pipeline_key.is_(None),
        Lead.pipeline_key == MAIN_PIPELINE,
        Lead.pipeline_key.not_in(_others(tenant_id)),
    )


def sales_everywhere() -> Any:
    """``sales()`` for a sweep over many companies at once."""
    return or_(
        Lead.pipeline_key.is_(None),
        Lead.pipeline_key == MAIN_PIPELINE,
        tuple_(Lead.tenant_id, Lead.pipeline_key).not_in(_others(None)),
    )


def sales_events(tenant_id: UUID, event: Any = LeadEvent) -> Any:
    """``sales()`` for history lines read without their lead."""
    return event.lead_id.not_in(
        select(Lead.id)
        .where(Lead.tenant_id == tenant_id, Lead.pipeline_key.in_(_others(tenant_id)))
        .correlate(None)
    )


def shown(tenant_id: UUID, key: str | None) -> Any:
    """SQL for the list on screen: the one named, or all of Sales when none is."""
    return lead_in(key) if key is not None else sales(tenant_id)


def open_to(viewer: Viewer) -> Any:
    """SQL for the lists this person may open; nothing to say for those who open them all."""
    return true() if viewer.can_manage else open_to_person(viewer.tenant_id, viewer.person_id)


def open_to_person(tenant_id: UUID, person_id: UUID) -> Any:
    """``open_to()`` for somebody who does not manage, where nobody is looking."""
    return or_(
        Lead.pipeline_key.is_(None),
        Lead.pipeline_key == MAIN_PIPELINE,
        Lead.pipeline_key.not_in(_others(tenant_id, closed_to=person_id)),
    )


# ----- the same words for a query written as text -----------------------------------------


def _others_sql(tenant: str | None, extra: str = "") -> str:
    picked = "k.key" if tenant else "s.tenant_id, k.key"
    whose = f"s.tenant_id = {tenant} AND " if tenant else ""
    names = ", ".join(f"'{name}'" for name in OTHERS)
    # No braces, so that a query put together with str.format can hold it.
    return (
        f"SELECT {picked} FROM lead_desk_settings s CROSS JOIN LATERAL json_each("  # noqa: S608
        f"CASE WHEN json_typeof(s.config->'{SETTING}') = 'object' THEN s.config->'{SETTING}' "
        f"ELSE json_build_object() END) k WHERE {whose}k.key <> '{MAIN_PIPELINE}' "
        f"AND k.value->>'purpose' IN ({names}){extra}"
    )


def sales_sql(lead: str = "l", tenant: str | None = ":tenant") -> str:
    """``sales()`` as text: ``lead`` names the leads in the query and ``tenant`` its
    parameter; None for a sweep over every company. Only ever built from fixed words."""
    key = f"{lead}.pipeline_key"
    of = key if tenant else f"({lead}.tenant_id, {key})"
    return f"({key} IS NULL OR {key} = '{MAIN_PIPELINE}' OR {of} NOT IN ({_others_sql(tenant)}))"


def open_sql(lead: str = "l", tenant: str = ":tenant", person: str = ":person") -> str:
    """``open_to()`` as text for somebody who does not manage; ``person`` is their id as text."""
    key = f"{lead}.pipeline_key"
    shut = (
        " AND NOT (CASE WHEN json_typeof(k.value->'people') = 'array' "
        f"THEN jsonb_exists((k.value->'people')::jsonb, {person}) ELSE false END)"
    )
    lists = _others_sql(tenant, shut)
    return f"({key} IS NULL OR {key} = '{MAIN_PIPELINE}' OR {key} NOT IN ({lists}))"
