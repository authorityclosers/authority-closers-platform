"""Visit calendar export and counted outcomes. No provider requests or sends."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Literal
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from sqlalchemy import distinct, func, select

from ac_platform.lead_desk.journey.engine import not_undone
from ac_platform.lead_desk.models import Lead, LeadEvent, LeadMeeting

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk


def calendar(row: LeadMeeting, name: str, now: datetime) -> dict[str, str]:
    """RFC 5545: UTC times, escaped text, 75-octet folded lines and stable UID."""

    def stamp(at: datetime) -> str:
        return at.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")

    def escape(value: str) -> str:
        return (
            value.replace("\\", "\\\\")
            .replace("\r\n", "\n")
            .replace("\r", "\n")
            .replace("\n", "\\n")
            .replace(";", "\\;")
            .replace(",", "\\,")
        )

    def fold(line: str) -> str:
        chunks: list[str] = []
        current = ""
        for char in line:
            if len((current + char).encode("utf-8")) > 75:
                chunks.append(current)
                current = " "
            current += char
        chunks.append(current)
        return "\r\n".join(chunks)

    start = stamp(row.starts_at)
    end = stamp(row.starts_at + timedelta(minutes=row.duration_minutes))
    title = f"Visit with {name}" if row.mode == "in_person" else f"Meeting with {name}"
    description = "\n".join(x for x in (row.agenda, row.link) if x)
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Sales X-Ray//Visits//EN",
        "CALSCALE:GREGORIAN",
        "BEGIN:VEVENT",
        f"UID:{row.id}@salesxray.in",
        f"SEQUENCE:{row.revision}",
        f"DTSTAMP:{stamp(now)}",
        f"DTSTART:{start}",
        f"DTEND:{end}",
        f"SUMMARY:{escape(title)}",
        f"LOCATION:{escape(row.location or '')}",
        f"DESCRIPTION:{escape(description)}",
        f"STATUS:{'CANCELLED' if row.status == 'cancelled' else 'CONFIRMED'}",
        "END:VEVENT",
        "END:VCALENDAR",
    ]
    return {
        "ics": "\r\n".join(fold(line) for line in lines) + "\r\n",
        "google_url": "https://calendar.google.com/calendar/render?"
        + urlencode(
            {
                "action": "TEMPLATE",
                "text": title,
                "dates": f"{start}/{end}",
                "location": row.location or "",
                "details": description,
            }
        ),
    }


def window(now: datetime, period: str) -> tuple[datetime, datetime]:
    """Calendar months in the product's India reporting zone; rolling 7/30 days."""
    local = now.astimezone(ZoneInfo("Asia/Kolkata"))
    if period in ("this_month", "last_month"):
        start = local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        if period == "last_month":
            return (start - timedelta(days=1)).replace(day=1).astimezone(UTC), start.astimezone(UTC)
        return start.astimezone(UTC), now
    return now - timedelta(days=int(period)), now


async def metrics(
    desk: LeadDesk, period: str, scope: Literal["mine", "team"] = "team"
) -> dict[str, int | str]:
    """Team reads follow read permissions; personal counts always follow ownership."""
    start, end = window(desk.now, period)
    boundaries = (
        desk._seen(),
        *((Lead.owner_person_id == desk.viewer.person_id,) if scope == "mine" else ()),
        Lead.binned_at.is_(None),
        Lead.merged_into_id.is_(None),
        *await desk._counted_leads(),
    )
    new = await desk.db.scalar(
        select(func.count())
        .select_from(Lead)
        .where(
            *boundaries,
            func.coalesce(Lead.received_at, Lead.created_at) >= start,
            func.coalesce(Lead.received_at, Lead.created_at) < end,
        )
    )
    visits = await desk.db.scalar(
        select(func.count())
        .select_from(LeadMeeting)
        .join(Lead, (Lead.id == LeadMeeting.lead_id) & (Lead.tenant_id == LeadMeeting.tenant_id))
        .where(
            *boundaries,
            LeadMeeting.mode == "in_person",
            LeadMeeting.status == "done",
            LeadMeeting.closed_at >= start,
            LeadMeeting.closed_at < end,
        )
    )
    bookings = await desk.db.scalar(
        select(func.count(distinct(LeadEvent.lead_id)))
        .select_from(LeadEvent)
        .join(Lead, (Lead.id == LeadEvent.lead_id) & (Lead.tenant_id == LeadEvent.tenant_id))
        .where(
            *boundaries,
            LeadEvent.kind.in_(("stage", "result")),
            not_undone(),
            LeadEvent.data["v"].as_integer() == 2,
            LeadEvent.data["to_kind"].as_string() == "won",
            LeadEvent.data["source"].as_string().not_in(("template", "merge", "import")),
            LeadEvent.created_at >= start,
            LeadEvent.created_at < end,
        )
    )
    return {
        "period": period,
        "new_leads": int(new or 0),
        "visits_done": int(visits or 0),
        "bookings": int(bookings or 0),
    }
