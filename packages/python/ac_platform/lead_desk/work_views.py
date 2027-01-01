"""The seller's work views and the stage filter on the Leads list (Dipak's Home + Leads
handoff, 31 Oct 2026, items 56-73). Work views are not stages: To Call is the side's
customers needing a call today, newest arrival first; Follow-ups is the leads with planned or
overdue contact (any open lead with a time: a follow-up, a retry, a booked call-back), split
into Due Today, Overdue and Upcoming; Interested is every open lead whose stage means the
buyer is interested, whatever the owner calls it: a demo booked or done too.
The stage filter takes the owner's own stage (a step key); a lead with no step, or one its
list no longer has, counts in its kind's stage, so nothing falls out of the list. Reads
only."""

from __future__ import annotations

from collections.abc import Collection, Iterable
from datetime import datetime, timedelta
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import and_, case, false, func, or_

from ac_platform.lead_desk.history import worked
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.vocabulary import OPEN_STAGES

# All Leads is every lead the person may see on the side picked, as To Call and Follow-ups
# are (orchestrator, 15 Nov 2026, Leads part 05 and L1 #166; it listed both sides from
# 2 Nov 2026 until then).
WorkView = Literal["to_call", "follow_ups", "interested", "all"]
CallView = Literal["to_call", "follow_ups", "interested"]
FollowUpWhen = Literal["today", "overdue", "upcoming"]


def in_view(
    view: CallView,
    day_end: datetime,
    waiting: Collection[UUID] = (),
    *,
    interested: Any = None,
) -> Any:
    """SQL for one work view. ``waiting``: the leads who called and weren't reached since
    (LeadDesk._waiting_call_back), which To Call holds too. ``interested``: who is, by the
    company's own rule (interest.py); none: whoever stands in a stage of interest."""
    if view == "to_call":
        # Due before today ends (late, retries, today's follow-ups), or new and never called,
        # or a missed call not yet called back (orchestrator, 1 Nov 2026, #9 option A: the
        # badge counts exactly these rows, so a missed call is a row, not a number alone).
        return and_(
            Lead.stage.in_(OPEN_STAGES),
            # An old lead kept as history is in no work view, even when a search finds it.
            worked(),
            or_(
                Lead.next_action_at < day_end,
                and_(Lead.stage == "new", Lead.next_action_at.is_(None)),
                Lead.id.in_(list(waiting)) if waiting else false(),
            ),
        )
    if view == "interested":
        # By the stage's kind, never its name: the owner's own words differ.
        return and_(Lead.stage == "interested" if interested is None else interested, worked())
    # Planned contact: any open lead with a time, on its side (phone personas, 1 Nov 2026:
    # ph2-14, a "No answer" retry showed nowhere but All Leads; ph2-18, a Cold lead's booked
    # call-back never reached Cold > Follow-ups). A retry due today is in To Call too.
    return and_(Lead.stage.in_(OPEN_STAGES), worked(), Lead.next_action_at.is_not(None))


def call_order(now: datetime, day_start: datetime) -> tuple[Any, ...]:
    """To Call's order: the newest arrival first, by when the lead came in as the person
    sent it (received_at, else when it was brought in), leads with neither last; the lead's
    id last, so a page never repeats one. The owner, 12 Dec 2026: no sort is needed on the
    list, the API puts the most recently arrived lead first in every view, Cold too. A missed
    call not yet returned still goes ahead of all of it (call_backs_first).
    Home's next lead is the first row of this order (phone personas, 1 Nov 2026: Home said
    Kiara while Leads dialled Krishna). ``now`` and ``day_start`` are kept for the callers;
    the order no longer depends on them."""
    del now, day_start
    arrived = func.coalesce(Lead.received_at, Lead.created_at)
    return (arrived.desc().nulls_last(), Lead.id)


def call_backs_first(waiting: Collection[UUID]) -> tuple[Any, ...]:
    """Ahead of call_order: the leads waiting for a call back, who rang while nobody
    picked up (#9 option A). Nothing when none wait."""
    return (case((Lead.id.in_(list(waiting)), 0), else_=1),) if waiting else ()


def in_when(when: FollowUpWhen, day_start: datetime) -> Any:
    """SQL for Due Today (planned today), Overdue (planned before today) or Upcoming."""
    day_end = day_start + timedelta(days=1)
    if when == "overdue":
        return Lead.next_action_at < day_start
    if when == "upcoming":
        return Lead.next_action_at >= day_end
    return and_(Lead.next_action_at >= day_start, Lead.next_action_at < day_end)


def in_step(journey: journeys.Journey, key: str) -> Any:
    """SQL for the leads in one of the owner's stages."""
    stage = journey.by_key.get(key)
    if stage is None:
        return false()
    own = Lead.step == key
    fallback = journey.resolve(stage.kind, None)
    if fallback is None or fallback.key != key:
        return own
    # This stage takes its kind's leads that have no step of this list.
    return or_(
        own,
        and_(
            Lead.stage == stage.kind,
            or_(Lead.step.is_(None), Lead.step.not_in(list(journey.by_key))),
        ),
    )


def count_steps(journey: journeys.Journey, rows: Iterable[Any]) -> dict[str, int]:
    """Leads per owner's stage from (kind, step, count) rows, filed as in_step files them:
    by their own step, else in their kind's stage."""
    counts: dict[str, int] = {}
    for kind, own, count in rows:
        stage = journey.by_key.get(own) if own else None
        if stage is None:
            stage = journey.resolve(kind, None)
        if stage is not None:
            counts[stage.key] = counts.get(stage.key, 0) + int(count)
    return counts
