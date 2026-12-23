"""What a seller said about a call that isn't one to count: append-only markers beside it.

A marker is an ``edited`` event naming the call (``private_call``); the newest one wins and
nothing is ever removed. Three things can be said:

- ``private``: a personal call, shown to its seller only;
- ``not_placed``: "Didn't call", a Call-button dial that never became a call;
- ``mistake``: "Called by mistake" (owner and Dipak, 19 Dec 2026): the call was placed by
  accident and cut. It leaves every count, rate and try as the others do, but it stays on the
  lead's history for everyone who sees the lead, and the Calls report counts it per seller.
"""

from __future__ import annotations

from collections.abc import Collection
from datetime import datetime
from typing import Any, Final
from uuid import UUID

from sqlalchemy import String, cast, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ac_platform.lead_desk.models import LeadEvent

PRIVATE_CALL: Final[str] = "private_call"
PRIVATE: Final[str] = "private"
NOT_PLACED: Final[str] = "not_placed"
MISTAKE: Final[str] = "mistake"
# Never calls at all: off every list of calls, their own seller's too.
NO_CALL: Final[frozenset[str]] = frozenset({NOT_PLACED, MISTAKE})


def not_mistake(event: Any = LeadEvent) -> Any:
    """In a query over the history: any line but a call made by mistake (its newest marker
    says so). A call with no marker, or one its seller undid, stays."""
    marker, later = aliased(LeadEvent), aliased(LeadEvent)

    said = marker.data[PRIVATE_CALL].as_string()
    # ``later`` compares with ``marker``, not ``event``: SQLAlchemy ties a nested EXISTS to
    # the query right around it only.
    taken_back = exists().where(
        later.tenant_id == marker.tenant_id,
        later.lead_id == marker.lead_id,
        later.kind == "edited",
        later.data[PRIVATE_CALL].as_string() == said,
        later.created_at > marker.created_at,
    )
    return or_(
        event.kind != "call",
        ~exists().where(
            marker.tenant_id == event.tenant_id,
            marker.lead_id == event.lead_id,
            marker.kind == "edited",
            said == cast(event.id, String),
            marker.data["private"].as_boolean().is_(True),
            marker.data["reason"].as_string() == MISTAKE,
            ~taken_back,
        ),
    )


async def read(
    db: AsyncSession,
    tenant_id: UUID,
    *,
    since: datetime | None = None,
    until: datetime | None = None,
    lead_ids: Collection[UUID] | None = None,
) -> dict[str, str]:
    """Each marked call's id and what its seller said of it (``until``: had said by then). A
    marker always comes after its call, so the markers since ``since`` cover the calls since
    then."""
    query = select(LeadEvent.data).where(
        LeadEvent.tenant_id == tenant_id,
        LeadEvent.kind == "edited",
        LeadEvent.data[PRIVATE_CALL].as_string().is_not(None),
    )
    if since is not None:
        query = query.where(LeadEvent.created_at >= since)
    if until is not None:
        query = query.where(LeadEvent.created_at <= until)
    if lead_ids is not None:
        query = query.where(LeadEvent.lead_id.in_(lead_ids))
    state: dict[str, str] = {}
    for data in (await db.scalars(query.order_by(LeadEvent.created_at))).all():
        call = data.get(PRIVATE_CALL) if isinstance(data, dict) else None
        if not isinstance(call, str):
            continue
        if data.get("private") is True:
            said = data.get("reason")
            state[call] = said if said in NO_CALL else PRIVATE
        else:
            state.pop(call, None)
    return state


async def mistakes(
    db: AsyncSession,
    tenant_id: UUID,
    *,
    since: datetime | None = None,
    lead_ids: Collection[UUID] | None = None,
) -> frozenset[str]:
    """The calls made by mistake: nobody reached for the lead with them."""
    said = await read(db, tenant_id, since=since, lead_ids=lead_ids)
    return frozenset(call for call, what in said.items() if what == MISTAKE)
