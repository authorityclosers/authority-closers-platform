"""What a company really has right now, for the picture its team's Home opens on (26 Dec 2026).

Home shows one large picture at a time. Which one is worth showing depends on the company: one
that began a minute ago has no month to climb, one with 120 sellers has no "first lead". The
rule itself is Home's own (``apps/sales-xray-web/app/dashboard/hero-rule.ts``); this read gives
it the few numbers no other read of Home has. Counts, and at most ``SALES`` sales of the running
month by the customer's name: the same leads and amounts the month's revenue counts
(``revenue.py``), for the same people. Reads only, one organisation, India's days.
"""

from __future__ import annotations

from collections import Counter
from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING, Final, Literal
from uuid import UUID

from pydantic import Field
from sqlalchemy import Date, and_, cast, exists, func, select

from ac_platform.lead_desk import revenue
from ac_platform.lead_desk.company_profile.told import trade_of
from ac_platform.lead_desk.contracts import SCHEMA, Model
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.months import ARRIVED
from ac_platform.lead_desk.vocabulary import OPEN_STAGES
from ac_platform.tenancy.models import Organisation

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

# Up to so many sales are a step each; more of them are the month's own days.
SALES: Final = 6
DAYS: Final = 7
# A week with more calls than this is not read for a picture: such a team has fuller ones.
WEEK_CALLS: Final = 6000


class SaleNow(Model):
    lead_id: UUID
    name: str
    day: date
    amount: int


class DayNow(Model):
    day: date
    calls: int = 0
    connected: int = 0
    won: int = 0
    leads: int = 0


class HomeNow(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    # When the organisation began here; None where it is not known.
    since: date | None
    # The kind of business it told us, as an id (``company_profile/trades.py``), or None.
    trade: str | None
    # Who works leads here.
    sellers: int
    # Every lead that is not binned, merged or a test one; those of them still open, and those
    # nobody has called yet: an archived one waits for nobody.
    leads: int
    open: int
    waiting: int
    # Somebody has ever called or answered for a lead here, a test one aside.
    called: bool
    # Leads that are Interested, in Follow-up or Won now, and all that are Won.
    warm: int
    sold: int
    # This month's sales that have an amount, the first one first; empty with more than SALES.
    sales: tuple[SaleNow, ...] = ()
    # The last seven days, the oldest first; empty where a week has too many calls to count.
    week: tuple[DayNow, ...] = ()


async def _stages(desk: LeadDesk) -> tuple[Counter[str], Counter[str]]:
    """Leads by stage: all the company ever had, and those on its desk now."""
    here = Lead.archived_at.is_(None)
    rows = await desk.db.execute(
        select(Lead.stage, func.count(), func.count().filter(here))
        .where(
            Lead.tenant_id == desk.tenant_id,
            Lead.binned_at.is_(None),
            Lead.merged_into_id.is_(None),
            *await desk.real_leads(),
        )
        .group_by(Lead.stage)
    )
    ever: Counter[str] = Counter()
    now: Counter[str] = Counter()
    for stage, count, at_desk in rows.all():
        ever[stage], now[stage] = count, at_desk
    return ever, now


async def _sales(desk: LeadDesk) -> tuple[SaleNow, ...]:
    start, end = revenue.bounds(revenue.month_of(desk.now))
    deals = await revenue._deals(desk, start, end)
    if not deals or len(deals) > SALES:
        return ()
    names = {
        lead_id: name
        for lead_id, name in (
            await desk.db.execute(
                select(Lead.id, Lead.name).where(
                    Lead.tenant_id == desk.tenant_id, Lead.id.in_(list(deals))
                )
            )
        ).all()
    }
    return tuple(
        SaleNow(
            lead_id=lead_id,
            name=names.get(lead_id, ""),
            day=row.won_at.astimezone(IST).date(),
            amount=row.amount,
        )
        for lead_id, row in sorted(deals.items(), key=lambda item: (item[1].won_at, str(item[0])))
    )


async def _week(desk: LeadDesk) -> tuple[DayNow, ...]:
    from ac_platform.lead_desk.store import business_day, call_answered, call_out

    today = desk.now.astimezone(IST).date()
    first = today - timedelta(days=DAYS - 1)
    begin = business_day(first)
    some = (
        select(LeadEvent.id)
        .where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.kind == "call",
            LeadEvent.created_at >= begin,
        )
        .limit(WEEK_CALLS + 1)
        .subquery()
    )
    if (await desk.db.scalar(select(func.count()).select_from(some)) or 0) > WEEK_CALLS:
        return ()
    calls: Counter[date] = Counter()
    connected: Counter[date] = Counter()
    # Counted as Home, Calls and Growth count them (store._call_rows).
    async for row in desk._every_call(begin, desk.now + timedelta(seconds=1), team=True):
        if not call_out(row.data):
            continue
        day = row.at.astimezone(IST).date()
        calls[day] += 1
        connected[day] += call_answered(row.data)
    deals = await revenue._deals(desk, begin, desk.now + timedelta(seconds=1))
    won = Counter(row.won_at.astimezone(IST).date() for row in deals.values())
    came_on = cast(func.timezone("Asia/Kolkata", ARRIVED), Date)
    came = {
        day: count
        for day, count in (
            await desk.db.execute(
                select(came_on, func.count())
                .where(
                    Lead.tenant_id == desk.tenant_id,
                    begin <= ARRIVED,
                    Lead.binned_at.is_(None),
                    Lead.merged_into_id.is_(None),
                    *await desk.real_leads(),
                )
                .group_by(came_on)
            )
        ).all()
    }
    return tuple(
        DayNow(
            day=day,
            calls=calls[day],
            connected=connected[day],
            won=won[day],
            leads=came.get(day, 0),
        )
        for day in (first + timedelta(days=n) for n in range(DAYS))
    )


def _day(moment: datetime | None) -> date | None:
    if moment is None:
        return None
    return (moment if moment.tzinfo else moment.replace(tzinfo=UTC)).astimezone(IST).date()


async def home_now(desk: LeadDesk) -> HomeNow:
    """The team's facts, for those who see the team."""
    desk._require_team_view()
    stages, on_desk = await _stages(desk)
    trade, _ = trade_of((await desk.settings())[1])
    began = await desk.db.scalar(
        select(Organisation.created_at).where(Organisation.tenant_id == desk.tenant_id)
    )
    called = await desk.db.scalar(
        select(
            exists(
                select(LeadEvent.id)
                .join(
                    Lead,
                    and_(Lead.id == LeadEvent.lead_id, Lead.tenant_id == LeadEvent.tenant_id),
                )
                .where(
                    LeadEvent.tenant_id == desk.tenant_id,
                    LeadEvent.kind.in_(("call", "result")),
                    LeadEvent.actor_person_id.is_not(None),
                    *await desk.real_leads(),
                )
            )
        )
    )
    return HomeNow(
        since=_day(began),
        trade=trade.id if trade else None,
        sellers=len(await revenue._sellers(desk)),
        leads=stages.total(),
        open=sum(on_desk[stage] for stage in OPEN_STAGES),
        waiting=on_desk["new"],
        called=bool(called),
        warm=stages["interested"] + stages["follow_up"] + stages["won"],
        sold=stages["won"],
        sales=await _sales(desk),
        week=await _week(desk),
    )


__all__ = ["DayNow", "HomeNow", "SaleNow", "home_now"]
