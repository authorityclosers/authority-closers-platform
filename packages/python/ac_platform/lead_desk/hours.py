"""Work hours for a workspace (Salestrail's business hours; UX study item 8, Salestrail rows).

A manager sets the days and hours the team works, in India time. Outside them:

- a call with a lead still counts and uploads (owner via the Mac orchestrator, 25 Nov 2026,
  SX-AUTOUPLOAD: "Calls to/from a LEAD upload at ANY hour. Work hours only filter non-lead
  calls"): the phone app only keeps non-lead calls out of "Save as lead?" (``offer_hours``);
- when "pause new leads" is on, a lead that arrives waits without an owner and
  goes out to a seller when work starts, so a lead at night is never stranded
  with someone asleep. Each seller's own "Taking new leads" switch is left as
  it is; the pause is the workspace's, and it ends by itself.

The rules are pure; ``release_held`` is the one database pass, run every
minute by the API (see ``push.attach``).
"""

from __future__ import annotations

import contextlib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Final, Protocol
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

IST = ZoneInfo("Asia/Kolkata")
KEY = "work_hours"
# The waiting reason starts with this, so the release finds exactly these leads.
HELD = "Outside work hours."
DAY_NAMES = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


@dataclass(frozen=True, slots=True)
class WorkHours:
    days: tuple[int, ...]  # 0 is Monday
    start: time
    end: time
    pause_leads: bool
    # Breaks the team takes every work day (lunch), inside the hours: a gap between a
    # seller's calls there is not red (Leads redesign section 6, 30 Oct 2026).
    breaks: tuple[tuple[time, time], ...] = ()
    # Holidays and other days the whole team is off: no work time, as a weekly day off.
    days_off: tuple[date, ...] = ()


# A year of holidays and more; the form offers fewer.
DAYS_OFF_KEPT: Final = 60


def _clock(value: Any) -> time | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = time.fromisoformat(value)
    except ValueError:
        return None
    return parsed.replace(second=0, microsecond=0)


def parse(config: Mapping[str, Any]) -> WorkHours | None:
    """The workspace's work hours, or None when none are set (every hour counts)."""
    raw = config.get(KEY)
    if not isinstance(raw, Mapping):
        return None
    days = raw.get("days")
    start, end = _clock(raw.get("start")), _clock(raw.get("end"))
    if not isinstance(days, list) or start is None or end is None or start >= end:
        return None
    picked = tuple(sorted({day for day in days if isinstance(day, int) and 0 <= day <= 6}))
    if not picked:
        return None
    breaks = []
    for item in raw.get("breaks") or ():
        if isinstance(item, Mapping):
            begins, ends = _clock(item.get("start")), _clock(item.get("end"))
            if begins is not None and ends is not None and start <= begins < ends <= end:
                breaks.append((begins, ends))
    return WorkHours(
        picked,
        start,
        end,
        raw.get("pause_leads") is True,
        tuple(sorted(breaks)),
        _dates(raw.get("days_off")),
    )


def _dates(value: Any) -> tuple[date, ...]:
    found: set[date] = set()
    for item in value if isinstance(value, list) else ():
        if isinstance(item, str):
            with contextlib.suppress(ValueError):
                found.add(date.fromisoformat(item))
    return tuple(sorted(found))[-DAYS_OFF_KEPT:]


def as_config(hours: WorkHours | None) -> dict[str, Any] | None:
    if hours is None:
        return None
    config: dict[str, Any] = {
        "days": list(hours.days),
        "start": hours.start.strftime("%H:%M"),
        "end": hours.end.strftime("%H:%M"),
        "pause_leads": hours.pause_leads,
    }
    if hours.breaks:
        config["breaks"] = [
            {"start": begins.strftime("%H:%M"), "end": ends.strftime("%H:%M")}
            for begins, ends in hours.breaks
        ]
    if hours.days_off:
        config["days_off"] = [day.isoformat() for day in hours.days_off]
    return config


class WorkDays(Protocol):
    """The weekdays worked (0 is Monday) and the single days off: the work hours, or the
    sending hours that follow them."""

    @property
    def days(self) -> tuple[int, ...]: ...

    @property
    def days_off(self) -> tuple[date, ...]: ...


def works(hours: WorkDays, day: date) -> bool:
    """Whether the team works that day at all. Everything that counts work days asks here."""
    return day.weekday() in hours.days and day not in hours.days_off


def day_spans(hours: WorkHours, day: date) -> list[tuple[time, time]]:
    """That day's work hours with the breaks cut out; none on a day off."""
    if not works(hours, day):
        return []
    spans = [(hours.start, hours.end)]
    for rest_start, rest_end in hours.breaks:
        cut: list[tuple[time, time]] = []
        for low, high in spans:
            if rest_end <= low or rest_start >= high:
                cut.append((low, high))
                continue
            if low < rest_start:
                cut.append((low, rest_start))
            if rest_end < high:
                cut.append((rest_end, high))
        spans = cut
    return spans


def inside(hours: WorkHours | None, at: datetime) -> bool:
    """True during work hours, and always when none are set."""
    if hours is None:
        return True
    local = at.astimezone(IST)
    return works(hours, local.date()) and hours.start <= local.time() < hours.end


def next_start(hours: WorkHours, at: datetime) -> datetime:
    """When work next starts after ``at`` (or ``at`` itself during work hours)."""
    if inside(hours, at):
        return at
    local = at.astimezone(IST)
    # Every week has a work day, and a day off takes away one of them at most.
    for ahead in range(8 + 7 * len(hours.days_off)):
        day = local.date() + timedelta(days=ahead)
        if not works(hours, day):
            continue
        begins = datetime.combine(day, hours.start, tzinfo=IST)
        if begins > local:
            return begins.astimezone(UTC)
    return at  # unreachable: some day soon is a work day


def working_minutes(hours: WorkHours | None, since: datetime, until: datetime) -> float:
    """Minutes of work time between two moments (auto-reassign's "no call in 30 minutes",
    owner, Wise Life, 19 Nov 2026): only the work days' hours count, never a break, a
    night or a day off, so a lead that came at night starts its clock when work starts.
    No work hours set: every minute counts."""
    if until <= since:
        return 0.0
    if hours is None:
        return (until - since).total_seconds() / 60
    begin, end = since.astimezone(IST), until.astimezone(IST)
    total = 0.0
    day = begin.date()
    # Two weeks is far past any wait the sweep asks about; older counts as that. Days off
    # come on top, so a wait over a long closing goes on when the team is back.
    for _ in range(15 + len(hours.days_off)):
        if day > end.date():
            break
        for low, high in day_spans(hours, day):
            opens = max(datetime.combine(day, low, tzinfo=IST), begin)
            shuts = min(datetime.combine(day, high, tzinfo=IST), end)
            if shuts > opens:
                total += (shuts - opens).total_seconds() / 60
        day += timedelta(days=1)
    return total


def opening_words(hours: WorkHours, at: datetime) -> str:
    """'at 9:30 AM', 'tomorrow at 9:30 AM' or 'on Monday at 9:30 AM', in India time; after a
    closing of more than a week the date, 'on 16 November at 9:30 AM'."""
    begins = next_start(hours, at).astimezone(IST)
    clock = begins.strftime("%I:%M %p").lstrip("0")
    days = (begins.date() - at.astimezone(IST).date()).days
    if days <= 0:
        return f"at {clock}"
    if days == 1:
        return f"tomorrow at {clock}"
    if days > 7:
        return f"on {begins.day} {begins:%B} at {clock}"
    return f"on {DAY_NAMES[begins.weekday()]} at {clock}"


def days_words(days: Sequence[int]) -> str:
    """ "Monday to Saturday", "Monday, Wednesday and Friday"."""
    order = sorted(set(days))
    names = [DAY_NAMES[day] for day in order]
    if len(order) == 7:
        return "Every day"
    if len(order) > 2 and order[-1] - order[0] == len(order) - 1:
        return f"{names[0]} to {names[-1]}"
    return " and ".join(part for part in (", ".join(names[:-1]), names[-1]) if part)


def clock_words(at: time) -> str:
    return f"{at.hour % 12 or 12}:{at:%M} {'pm' if at.hour >= 12 else 'am'}"


def open_words(days: Sequence[int], start: time, end: time) -> str:
    """ "Monday to Saturday, 10:00 am to 7:00 pm"."""
    return f"{days_words(days)}, {clock_words(start)} to {clock_words(end)}"


def closed_rows(hours: WorkHours, today: date) -> list[str]:
    """The days off of the next two weeks, as a customer reads them."""
    off = [day for day in hours.days_off if today <= day <= today + timedelta(days=14)][:3]
    return [f"Closed on {day.day} {day:%B}" for day in off]


def customer_words(config: Mapping[str, Any], today: date) -> str:
    """The work hours as a customer reads them, with the days off of the next two weeks."""
    hours = parse(config)
    if hours is None or not hours.days:
        return ""
    rows = ["We are open:", open_words(hours.days, hours.start, hours.end)]
    rows += [
        f"Closed {clock_words(begins)} to {clock_words(ends)}" for begins, ends in hours.breaks
    ]
    return "\n".join([*rows, *closed_rows(hours, today)])


def paused(hours: WorkHours | None, at: datetime) -> bool:
    """New leads wait now: work hours are set, the pause is on, and work is over."""
    return hours is not None and hours.pause_leads and not inside(hours, at)


async def release_held(database: AsyncSession, now: datetime) -> int:
    """Every workspace whose work hours have started gives its waiting leads to sellers."""
    from ac_platform.lead_desk.company_marks import open_company
    from ac_platform.lead_desk.models import LeadDeskSettings
    from ac_platform.lead_desk.store import LeadDesk, Viewer

    released = 0
    for row in (
        await database.scalars(
            select(LeadDeskSettings).where(open_company(LeadDeskSettings.tenant_id))
        )
    ).all():
        hours = parse(row.config if isinstance(row.config, dict) else {})
        if hours is None or not hours.pause_leads or not inside(hours, now):
            continue
        desk = LeadDesk(
            database,
            Viewer(person_id=UUID(int=0), tenant_id=row.tenant_id, role="owner", name="Work hours"),
            now=now,
        )
        released += await desk.release_held()
    return released
