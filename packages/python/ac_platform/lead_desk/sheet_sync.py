"""Connected Google Sheets bring their new rows in by themselves (leads setup audit,
27 Oct 2026: a connected sheet changed only on "Sync", though "connected" reads as
automatic).

Every 10 minutes each active sheet source is read again and filed through the same
``Intake.file_sheet`` as "Sync": a row handled before changes nothing (sheet_rows.py).
Google is asked before anything is locked (it can be slow). The source is then locked with
SKIP LOCKED and checked again, so two API processes never file it twice. A sheet that
can't be read keeps the reason on its source ("problem", shown on its card) and is tried
again ten minutes later, and the sheets after it are read in the same pass. Run from the
API's minute loop (``push.run_hours_release``).
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import select

from ac_platform.lead_desk.sheet_rows import MORE

if TYPE_CHECKING:
    from ac_platform.lead_desk.models import LeadSource

log = logging.getLogger(__name__)

SYNC_EVERY = 600  # seconds between reads of one sheet
NOT_ADDED = "This sheet's new rows didn't come in. Sales XRay tries again every 10 minutes."


def _due(config: Any, now: datetime) -> bool:
    if isinstance(config, dict) and config.get(MORE):
        return True  # a long sheet's first passes: the next rows come in a minute later
    synced = (config or {}).get("synced_at") if isinstance(config, dict) else None
    return not isinstance(synced, (int, float)) or now.timestamp() - synced >= SYNC_EVERY


async def sync_due(
    sessions: Any,
    now: datetime,
    *,
    fetch: Callable[[str], Awaitable[bytes]] | None = None,
) -> int:
    """Read every due sheet and file its new rows; returns how many leads it made. Each sheet
    is read by itself: one that goes wrong says so on its card, and the next is read as ever."""
    from ac_platform.lead_desk.intake import Intake
    from ac_platform.lead_desk.models import LeadSource

    read = fetch or Intake._fetch_sheet
    async with sessions() as database:
        listed = (
            await database.execute(
                select(LeadSource.id, LeadSource.config).where(
                    LeadSource.kind == "sheet", LeadSource.active.is_(True)
                )
            )
        ).all()
    made = 0
    for source_id, config in listed:
        if not _due(config, now):
            continue
        try:
            made += await _sync(sessions, now, source_id, config, read)
        except Exception as error:  # noqa: BLE001 - one sheet never holds up the next
            log.warning("lead desk sheet %s not synced: %s", source_id, type(error).__name__)
            try:
                async with sessions() as database, database.begin():
                    source = await _locked(database, source_id, now)
                    if source is not None:
                        _say(source, now, NOT_ADDED)
            except Exception as again:  # noqa: BLE001 - read again in the next minute
                log.warning("lead desk sheet %s kept no word: %s", source_id, type(again).__name__)
    return made


async def _sync(
    sessions: Any,
    now: datetime,
    source_id: UUID,
    config: dict[str, Any],
    read: Callable[[str], Awaitable[bytes]],
) -> int:
    """One sheet: Google first, then its new rows under the source's lock."""
    from ac_platform.lead_desk.intake import Intake, sheet_csv_url
    from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer

    data: bytes | None = None
    problem: str | None = None
    try:
        data = await read(sheet_csv_url(config))
    except DeskError as error:
        problem = str(error)
    except KeyError:
        problem = "This sheet's link is incomplete. Connect it again."
    async with sessions() as database, database.begin():
        source = await _locked(database, source_id, now)
        if source is None:
            return 0
        if data is not None:
            desk = LeadDesk(
                database,
                Viewer(
                    person_id=source.created_by_person_id,
                    tenant_id=source.tenant_id,
                    role="system",
                    name=source.label,
                ),
                now=now,
            )
            try:
                return (await Intake(desk, app_url="").file_sheet(source, data)).created
            except DeskError as error:
                problem = str(error)
        _say(source, now, problem)
    return 0


async def _locked(database: Any, source_id: UUID, now: datetime) -> LeadSource | None:
    """The sheet's source for this pass alone; None when another process has it, or when it is
    switched off or no longer due."""
    from ac_platform.lead_desk.models import LeadSource

    source: LeadSource | None = await database.scalar(
        select(LeadSource)
        .where(LeadSource.id == source_id, LeadSource.active.is_(True))
        .with_for_update(skip_locked=True)
    )
    return source if source is not None and _due(source.config, now) else None


def _say(source: LeadSource, now: datetime, problem: str | None) -> None:
    source.config = {
        **(source.config or {}),
        "synced_at": now.timestamp(),
        "problem": problem,
        MORE: False,
    }
