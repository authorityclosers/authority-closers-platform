"""One 19:00 IST in-app reminder per seller/day, using the existing bell ledger.

``analysis_paused`` is the existing notification category for analysis awaiting
attention. This message explains missing source, without changing analysis state.
No phone push, provider call, new permission or schema is required.

It counts Home's own calls (call_ai/missing_recordings.calls_today) and the answered calls
in beside them, the same as the line on Calls, and stays in the bell: never urgent, so it
never pops up, and named by its own day (capture_reminder.py; orchestrator, 31 Oct 2026,
persona QA reports).
"""

from __future__ import annotations

import asyncio
import logging
from contextlib import suppress
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import exists, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.call_ai.missing_recordings import calls_today
from ac_platform.lead_desk.capture_guard import IST
from ac_platform.lead_desk.capture_reminder import calls_href, reminder_key, words
from ac_platform.lead_desk.company_marks import open_company
from ac_platform.lead_desk.models import LeadEvent
from ac_platform.lead_desk.store import SELLER_ROLES
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership, Organisation

log = logging.getLogger(__name__)
_LOCK = (1802, 1271)  # one process does an evening's reminders, across API processes and slots


def slot(now: datetime) -> datetime | None:
    local = now.astimezone(IST)
    return local.replace(hour=19, minute=0, second=0, microsecond=0) if local.hour >= 19 else None


def pause(now: datetime) -> int:
    """Seconds to the next pass. Every minute until 19:00, so the reminder is on time; then
    every ten, for calls a phone sends in later: each pass reads every seller's day again."""
    return 60 if slot(now) is None else 10 * 60


async def collect(db: AsyncSession, now: datetime) -> int:
    """The worker can catch up until midnight (``pause``); retries and replicas dedupe in SQL.

    Only calls by 19:00 count, read as Home reads them (the same rows, privacy and undo
    rules). A receipt arriving before this pass removes its call from the
    missing count; nothing missing, nothing sent.
    """
    due = slot(now)
    if due is None:
        return 0
    start = due.replace(hour=0)
    # Each seller, and whether they called today: their own lines, by the index they have.
    people = (
        await db.execute(
            select(Membership.tenant_id, Membership.person_id)
            .join(Organisation, Organisation.tenant_id == Membership.tenant_id)
            .where(
                Membership.status == "active",
                Membership.ended_at.is_(None),
                open_company(Membership.tenant_id),
                Membership.role.in_(SELLER_ROLES),
                exists().where(
                    LeadEvent.tenant_id == Membership.tenant_id,
                    LeadEvent.actor_person_id == Membership.person_id,
                    LeadEvent.created_at >= start,
                    LeadEvent.created_at <= due,
                    LeadEvent.kind == "call",
                ),
            )
            .distinct()
        )
    ).all()
    written = 0
    for tenant, person in people:
        key = reminder_key(tenant, due.date())
        if await db.scalar(
            select(Notification.id).where(
                Notification.person_id == person, Notification.dedupe_key == key
            )
        ):
            continue
        today = await calls_today(db, tenant_id=tenant, person_id=person, role="member", now=due)
        count, incoming = today.missing.total, today.missing.incoming
        if not count and not incoming:
            continue
        title, body = words(count, due.date(), incoming)
        claimed = await db.scalar(
            insert(Notification)
            .values(
                id=uuid4(),
                person_id=person,
                tenant_id=tenant,
                kind="analysis_paused",
                dedupe_key=key,
                title=title,
                body=body,
                href=calls_href(due.date()),
                # In the bell only: the live corner card is the one that pops up.
                urgent=False,
                created_at=now,
            )
            .on_conflict_do_nothing(index_elements=["person_id", "dedupe_key"])
            .returning(Notification.id)
        )
        written += int(claimed is not None)
    return written


async def _rest(stop: asyncio.Event, now: datetime) -> None:
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=pause(now))


async def evening(sessions: async_sessionmaker[AsyncSession], stop: asyncio.Event) -> None:
    """The passes from 19:00 to midnight, by the one process that holds the lock, on a
    connection of its own. The others find it taken and look again in ten minutes, so when
    this one stops, one of them goes on."""
    async with sessions() as holder:
        # The connection is kept all evening; no transaction stays open on it.
        await holder.connection(execution_options={"isolation_level": "AUTOCOMMIT"})
        if not await holder.scalar(select(func.pg_try_advisory_lock(*_LOCK))):
            return
        try:
            while not stop.is_set() and slot(now := datetime.now(UTC)) is not None:
                # A connection that was lost took the lock with it: this fails, and the
                # evening is somebody's again at the next look.
                await holder.scalar(select(func.now()))
                async with sessions() as db, db.begin():
                    await collect(db, now)
                await _rest(stop, now)
        finally:
            await holder.scalar(select(func.pg_advisory_unlock(*_LOCK)))


async def run(sessions: async_sessionmaker[AsyncSession], stop: asyncio.Event) -> None:
    """Independent of FCM availability: these are in-app messages, not pushes."""
    while not stop.is_set():
        now = datetime.now(UTC)
        try:
            if slot(now) is not None:
                await evening(sessions, stop)
        except Exception:  # noqa: BLE001 -- one failed pass must not stop tomorrow's reminder
            log.warning("capture guard reminder pass failed")
        await _rest(stop, now)
