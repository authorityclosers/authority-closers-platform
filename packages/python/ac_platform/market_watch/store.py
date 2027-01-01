"""Each company's own market pages, its looks and what they cost. No table of its own.

Four documents a company, each a source in the knowledge store with a new version per change:
what to look for (``since``: when that last changed; ``placed``: when the trade or the place
did), the other companies, this week's news and the cards. Every passage stands behind an
access entry nobody holds, so the general knowledge search never meets it. Only the switch
is in the Lead Desk settings.

A look is two lines in the audit log: its highest cost set aside before anything is asked, and
what it came to. A line that was never closed keeps counting, so a crash can't spend twice.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any, Final, Literal
from uuid import UUID, uuid4, uuid5
from zoneinfo import ZoneInfo

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository
from ac_platform.call_data.models import CallObject
from ac_platform.knowledge.contracts import canonical_knowledge_version_digest
from ac_platform.knowledge.models import (
    KnowledgeChunk,
    KnowledgeChunkACL,
    KnowledgeSource,
    KnowledgeSourceVersion,
    KnowledgeVersionPurpose,
)
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.market_watch.rules import same_name

FLAG: Final = "market_watch"
KEY_PREFIX: Final = "market-watch:"
KIND: Final = "market_watch"
PURPOSE: Final = "support_assistance"
INDIA: Final = ZoneInfo("Asia/Kolkata")

Doc = Literal["asks", "rivals", "news", "says"]
Look = Literal["rivals", "news", "says"]

RESERVED: Final = "market_watch.look_reserved"
SETTLED: Final = "market_watch.look_settled"
AGAIN: Final = "market_watch.look_asked"

#: The most one company's looks may cost in a calendar month (India), in rupees.
MONTH_INR: Final = Decimal(300)
#: What each look may cost at most: set aside before it, so the month's stop always holds.
RESERVE_INR: Final[dict[str, Decimal]] = {
    "rivals": Decimal(110),
    "news": Decimal(45),
    "says": Decimal(12),
}
#: Every search is counted again in each search after it in the same look, so a few more cost
#: a lot more: six are read about 21 times over, ten about 55 times.
SEARCHES: Final[dict[str, int]] = {"rivals": 6, "news": 4}
RIVALS_EVERY: Final = timedelta(days=30)
#: A look on Monday stands until the next one; a day more, then it is no news of this week.
NEWS_STANDS: Final = timedelta(days=8)
AFTER_FAILURE: Final = timedelta(days=1)
AGAIN_A_MONTH: Final = 2


async def now_of(db: AsyncSession) -> datetime:
    value: datetime | None = await db.scalar(select(func.clock_timestamp()))
    assert value is not None
    return value


class ChangedMeanwhile(Exception):
    """A change that began later was kept first: this one starts again on what stands now."""


async def hold(db: AsyncSession, tenant: UUID) -> None:
    """One change to a company's market pages at a time."""
    await db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"{KEY_PREFIX}{tenant}"},
    )


async def enabled(db: AsyncSession, tenant: UUID) -> bool:
    row = await db.get(LeadDeskSettings, tenant)
    return bool((row.config if row else {}).get(FLAG))


async def set_enabled(db: AsyncSession, tenant: UUID, on: bool, by: UUID | None) -> bool:
    """Turns it on or off for one company; returns what it was."""
    row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
    config = dict(row.config if row else {})
    before = bool(config.get(FLAG))
    if before == on:
        return before
    if row is None:
        row = LeadDeskSettings(tenant_id=tenant, revision=0, config={})
        db.add(row)
    row.revision = (row.revision or 0) + 1
    row.config = {**config, FLAG: on}
    row.updated_by_person_id = by
    row.updated_at = await now_of(db)
    await db.flush()
    return before


# ----- the pages ------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Page:
    """A document as it stands: its head (when it was looked up), its items, since when."""

    head: dict[str, Any]
    items: list[dict[str, Any]]
    at: datetime | None


EMPTY: Final = Page({}, [], None)


async def _newest(db: AsyncSession, tenant: UUID, doc: Doc) -> Any:
    return (
        await db.execute(
            select(KnowledgeSource, KnowledgeSourceVersion)
            .join(KnowledgeSourceVersion, KnowledgeSourceVersion.source_id == KnowledgeSource.id)
            .where(
                KnowledgeSource.tenant_id == tenant,
                KnowledgeSourceVersion.tenant_id == tenant,
                KnowledgeSource.source_key == f"{KEY_PREFIX}{doc}",
            )
            .order_by(KnowledgeSourceVersion.version_no.desc())
            .limit(1)
        )
    ).first()


async def page(db: AsyncSession, tenant: UUID, doc: Doc) -> Page:
    found = await _newest(db, tenant, doc)
    if found is None or found[1].status != "active":
        return EMPTY
    passages = (
        await db.scalars(
            select(KnowledgeChunk.passage)
            .where(
                KnowledgeChunk.tenant_id == tenant,
                KnowledgeChunk.source_version_id == found[1].id,
            )
            .order_by(KnowledgeChunk.ordinal)
        )
    ).all()
    values = [json.loads(passage) for passage in passages]
    return Page(values[0], values[1:], found[1].valid_from) if values else EMPTY


async def write(
    db: AsyncSession,
    tenant: UUID,
    doc: Doc,
    head: Mapping[str, Any],
    items: Sequence[Mapping[str, Any]] = (),
) -> None:
    """The newest version of one document; the one before is superseded, never rewritten.
    ``hold`` first."""
    locator = f"market-watch/{doc}"
    passages = {
        place: json.dumps(value, ensure_ascii=False, sort_keys=True)
        for place, value in enumerate((head, *items), start=1)
    }
    found = await _newest(db, tenant, doc)
    # The transaction's own time: the store's guard takes no later one.
    now: datetime | None = await db.scalar(select(func.now()))
    assert now is not None
    if found is None:
        source = KnowledgeSource(
            id=uuid4(),
            tenant_id=tenant,
            source_key=f"{KEY_PREFIX}{doc}",
            title=f"Your market: {doc}",
            provenance_uri=f"sales-xray://{locator}",
            source_kind=KIND,
        )
        db.add(source)
        await db.flush()
        before = None
    else:
        source, before = found
        if before.valid_from >= now:
            raise ChangedMeanwhile
        if before.status == "active":
            before.status = "superseded"
            before.valid_until = now
            await db.flush()
    version = KnowledgeSourceVersion(
        id=uuid4(),
        source_id=source.id,
        tenant_id=tenant,
        version_no=before.version_no + 1 if before is not None else 1,
        status="active",
        valid_from=now,
        valid_until=None,
        content_sha256=canonical_knowledge_version_digest(
            [(place, locator, passage) for place, passage in passages.items()]
        ),
        supersedes_version_id=before.id if before is not None else None,
    )
    db.add(version)
    await db.flush()
    db.add(KnowledgeVersionPurpose(source_version_id=version.id, tenant_id=tenant, purpose=PURPOSE))
    chunks = [
        KnowledgeChunk(
            id=uuid4(),
            source_version_id=version.id,
            tenant_id=tenant,
            ordinal=place,
            locator=locator,
            passage=passage,
            content_sha256=hashlib.sha256(passage.encode("utf-8")).hexdigest(),
        )
        for place, passage in passages.items()
    ]
    db.add_all(chunks)
    await db.flush()
    db.add_all(
        KnowledgeChunkACL(
            chunk_id=chunk.id,
            tenant_id=tenant,
            # A subject nobody is ever given.
            acl_subject_id=uuid5(tenant, "market-watch-closed"),
        )
        for chunk in chunks
    )
    await db.flush()


# ----- the looks ------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Looked:
    kind: str
    at: datetime
    outcome: str | None  # None: set aside and never closed
    cost: Decimal


@dataclass(frozen=True, slots=True)
class History:
    looks: list[Looked]
    again: list[tuple[str, datetime]]

    def last(self, kind: str, *, good: bool = False) -> datetime | None:
        times = [
            one.at for one in self.looks if one.kind == kind and (not good or one.outcome == "ok")
        ]
        return max(times, default=None)

    def spent(self, now: datetime) -> Decimal:
        start = month_start(now)
        return sum((one.cost for one in self.looks if one.at >= start), Decimal(0))

    def again_left(self, now: datetime) -> int:
        start = month_start(now)
        return max(0, AGAIN_A_MONTH - sum(at >= start for _, at in self.again))


def month_start(now: datetime) -> datetime:
    day = now.astimezone(INDIA).date().replace(day=1)
    return datetime.combine(day, time(), INDIA)


def week_start(now: datetime) -> datetime:
    """Monday, six in the morning in India: before a founder's week begins."""
    here = now.astimezone(INDIA)
    monday = datetime.combine(here.date() - timedelta(days=here.weekday()), time(6), INDIA)
    return monday if here >= monday else monday - timedelta(days=7)


def today(now: datetime) -> date:
    return now.astimezone(INDIA).date()


async def history(db: AsyncSession, tenant: UUID, now: datetime) -> History:
    events = (
        await db.execute(
            select(AuditEvent.action, AuditEvent.payload, AuditEvent.occurred_at)
            .where(
                AuditEvent.tenant_id == tenant,
                AuditEvent.resource_type == KIND,
                AuditEvent.occurred_at >= now - timedelta(days=62),
            )
            .order_by(AuditEvent.sequence_no)
        )
    ).all()
    closed = {row.payload["look"]: row.payload for row in events if row.action == SETTLED}
    looks, again = [], []
    for row in events:
        at = row.occurred_at if row.occurred_at.tzinfo else row.occurred_at.replace(tzinfo=UTC)
        if row.action == AGAIN:
            again.append((str(row.payload["kind"]), at))
        elif row.action == RESERVED:
            end = closed.get(row.payload["look"])
            looks.append(
                Looked(
                    kind=str(row.payload["kind"]),
                    at=at,
                    outcome=str(end["outcome"]) if end else None,
                    cost=Decimal(str(end["cost_inr"] if end else row.payload["reserved_inr"])),
                )
            )
    return History(looks, again)


async def note(
    db: AsyncSession,
    tenant: UUID,
    action: str,
    payload: dict[str, Any],
    *,
    now: datetime,
    by: UUID | None = None,
) -> None:
    await AuditRepository(db).append(
        tenant_id=tenant,
        actor_person_id=by,
        actor_type="person" if by else "system",
        action=action,
        resource_type=KIND,
        resource_id=payload.get("look"),
        payload=payload,
        now=now,
    )


def current(asks: Page, seen: History, kind: Look, now: datetime) -> bool:
    """Whether what was found is about this trade and this place, and news of this week.
    After a change of either the old finds are not shown while the new look waits."""
    good = seen.last(kind, good=True)
    if good is None or asks.at is None or good < datetime.fromisoformat(asks.head["placed"]):
        return False
    return kind != "news" or now - good < NEWS_STANDS


def waits(seen: History, kind: Look) -> bool:
    """Somebody asked to look again and that look has not come yet."""
    good = seen.last(kind, good=True)
    return any(what == kind and (good is None or at > good) for what, at in seen.again)


def due(asks: Page, rivals: Page, seen: History, now: datetime) -> Look | None:
    """The one look this company needs now, else nothing."""
    if asks.at is None:
        return None
    since = datetime.fromisoformat(asks.head["since"])

    def resting(kind: str) -> bool:
        last = seen.last(kind)
        if last is None or seen.last(kind, good=True) == last:
            return False
        return now - last < AFTER_FAILURE

    good = seen.last("rivals", good=True)
    if not resting("rivals") and (
        good is None or good < since or now - good >= RIVALS_EVERY or waits(seen, "rivals")
    ):
        return "rivals"
    good = seen.last("news", good=True)
    if not resting("news") and (
        good is None
        or good < max(week_start(now), datetime.fromisoformat(asks.head["placed"]))
        or waits(seen, "news")
    ):
        return "news"
    good = seen.last("says", good=True)
    looked = seen.last("rivals", good=True)
    if (
        not resting("says")
        and looked is not None
        and any(not one.get("away") for one in rivals.items)
        and (good is None or good < looked)
    ):
        return "says"
    return None


# ----- who customers name ---------------------------------------------------------------


Heard = tuple[str, frozenset[UUID]]


async def named(
    db: AsyncSession, tenant: UUID, *, lead: UUID | None = None, since: datetime | None = None
) -> list[Heard]:
    """The other companies customers named on this company's own analysed calls, each with the
    calls it was named on. A fact that was replaced, taken back or erased does not count. Two
    ways to write one company are one, and a call counts once."""
    later = aliased(CallObject)
    where = [
        CallObject.tenant_id == tenant,
        CallObject.type_key == "market.competitor",
        CallObject.erased_at.is_(None),
        CallObject.retracted.is_(False),
        CallObject.display.is_not(None),
        ~select(later.id).where(later.supersedes_id == CallObject.id).exists(),
    ]
    if lead is not None:
        where.append(CallObject.lead_id == lead)
    if since is not None:
        where.append(CallObject.created_at >= since)
    rows = await db.execute(
        select(CallObject.display, CallObject.recording_id)
        .where(*where)
        .group_by(CallObject.display, CallObject.recording_id)
        .order_by(func.max(CallObject.created_at).desc())
        .limit(5000)
    )
    calls: dict[str, set[UUID]] = {}
    for name, recording in rows:
        calls.setdefault(str(name), set()).add(recording)
    one: list[tuple[str, set[UUID]]] = []
    for name, on in sorted(calls.items(), key=lambda item: (-len(item[1]), item[0]))[:200]:
        known = next((there for said, there in one if same_name(name, said)), None)
        if known is None:
            one.append((name, set(on)))
        else:
            known |= on
    one.sort(key=lambda item: -len(item[1]))
    return [(name, frozenset(on)) for name, on in one]


def heard_of(name: str, heard: Sequence[Heard]) -> int:
    """On how many calls it was named."""
    calls: set[UUID] = set()
    for said, on in heard:
        if same_name(name, said):
            calls |= on
    return len(calls)
