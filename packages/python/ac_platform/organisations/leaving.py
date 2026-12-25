"""Reads about someone who leaves, and about those who left (owner, 25 Dec 2026).

A person who leaves keeps every lead in their name (owner, 11 Dec 2026), so whoever removes
them sees how many open leads that is, how many of those people expect a call this week,
and what stops working. Those who left can be invited back; the same person returns.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationAcquisitionUsage as Usage,
)
from ac_platform.identity.models import Person, PersonStatus
from ac_platform.integrations.models import IntegrationApiKey, IntegrationOAuthGrant
from ac_platform.tenancy.models import Membership, MembershipStatus
from ac_platform.tenancy.roles import ORG_ROLES

LEFT_LIMIT = 200
WEEK = timedelta(days=7)


async def leaving_facts(
    database: AsyncSession, tenant_id: UUID, person_id: UUID, *, now: datetime
) -> dict[str, object] | None:
    """What stays and what stops when this active member leaves; None when not one."""
    from ac_platform.lead_desk.history import worked
    from ac_platform.lead_desk.models import Lead
    from ac_platform.lead_desk.vocabulary import CLOSED_STAGES

    found = (
        await database.execute(
            select(Person.id, Person.display_name)
            .join(Membership, Membership.person_id == Person.id)
            .where(
                Membership.tenant_id == tenant_id,
                Membership.person_id == person_id,
                Membership.status == MembershipStatus.ACTIVE.value,
                Membership.ended_at.is_(None),
                Membership.role.in_(ORG_ROLES),
            )
        )
    ).first()
    if found is None:
        return None
    open_leads, expecting = (
        await database.execute(
            select(
                func.count(),
                func.count().filter(Lead.next_action_at < now + WEEK),
            ).where(
                Lead.tenant_id == tenant_id,
                Lead.owner_person_id == person_id,
                Lead.stage.not_in(CLOSED_STAGES),
                Lead.merged_into_id.is_(None),
                worked(),
            )
        )
    ).one()
    keys = await database.scalar(
        select(func.count())
        .select_from(IntegrationApiKey)
        .where(
            IntegrationApiKey.tenant_id == tenant_id,
            IntegrationApiKey.created_by_person_id == person_id,
            IntegrationApiKey.revoked_at.is_(None),
        )
    )
    apps = await database.scalar(
        select(func.count())
        .select_from(IntegrationOAuthGrant)
        .where(
            IntegrationOAuthGrant.tenant_id == tenant_id,
            IntegrationOAuthGrant.person_id == person_id,
            IntegrationOAuthGrant.revoked_at.is_(None),
        )
    )
    return {
        "person_id": str(found[0]),
        "name": found[1],
        "open_leads": int(open_leads),
        "expect_call_this_week": int(expecting),
        "api_keys": int(keys or 0),
        "connected_apps": int(apps or 0),
    }


async def people_who_left(database: AsyncSession, tenant_id: UUID) -> list[dict[str, object]]:
    """Former members, the latest first, with what still carries their name."""
    from ac_platform.lead_desk.models import Lead

    members = list(
        await database.execute(
            select(Membership, Person)
            .join(Person, Person.id == Membership.person_id)
            .where(
                Membership.tenant_id == tenant_id,
                Membership.role.in_(ORG_ROLES),
                Membership.ended_at.is_not(None),
                Membership.status != MembershipStatus.ACTIVE.value,
                Person.status == PersonStatus.ACTIVE.value,
            )
            .order_by(Membership.ended_at.desc(), Membership.person_id)
            .limit(LEFT_LIMIT)
        )
    )
    people = [person.id for _, person in members]
    leads: dict[UUID | None, int] = {
        person: count
        for person, count in await database.execute(
            select(Lead.owner_person_id, func.count())
            .where(
                Lead.tenant_id == tenant_id,
                Lead.owner_person_id.in_(people),
                Lead.merged_into_id.is_(None),
                Lead.binned_at.is_(None),
            )
            .group_by(Lead.owner_person_id)
        )
    }
    calls: dict[UUID | None, int] = {
        person: count
        for person, count in await database.execute(
            select(Usage.person_id, func.count(Usage.id))
            .where(Usage.tenant_id == tenant_id, Usage.person_id.in_(people))
            .group_by(Usage.person_id)
        )
    }
    return [
        {
            "person_id": str(person.id),
            "name": person.display_name,
            "email": person.email,
            "role": member.role,
            "left_at": (
                member.ended_at.replace(tzinfo=member.ended_at.tzinfo or UTC).isoformat()
                if member.ended_at is not None
                else None
            ),
            "leads": leads.get(person.id, 0),
            "calls": calls.get(person.id, 0),
        }
        for member, person in members
    ]


__all__ = ["LEFT_LIMIT", "leaving_facts", "people_who_left"]
