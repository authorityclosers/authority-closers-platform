"""Statuses of messages nobody here knows, looked at once more a little later.

Meta may tell that a message arrived before the send that made it is saved here. Most of them are
another tool's, on the same number, and there may be thousands at once: so one queue for the whole
process, one batch after the other, and one short transaction for each.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Final

from sqlalchemy import select, union_all
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk.models import LeadTouch, LeadWhatsAppMessage
from ac_platform.lead_desk.whatsapp import cloud, inbox

log = logging.getLogger(__name__)

# So many seconds after it came, and after the look before.
LOOK_AGAIN: Final[tuple[float, ...]] = (3, 15)
# So many messages wait at most; the oldest go first.
MOST: Final = 500

Look = Callable[[list[cloud.Status]], Awaitable[set[str]]]


@dataclass(slots=True)
class _Waiting:
    statuses: list[cloud.Status]
    due: float
    looks: int = 0


class Again:
    """``look`` files what is known by now, in one transaction, and tells the ids it found."""

    def __init__(self, look: Look) -> None:
        self._look = look
        self._waiting: dict[str, _Waiting] = {}  # by message id, the oldest first
        self._dropped = 0
        self._task: asyncio.Task[None] | None = None

    def add(self, statuses: Iterable[cloud.Status]) -> None:
        """Never waits: Meta gets its answer at once."""
        due = asyncio.get_running_loop().time() + LOOK_AGAIN[0]
        for status in statuses:
            found = self._waiting.get(status.wamid)
            if found is None:
                self._waiting[status.wamid] = _Waiting([status], due)
            elif status.status not in [one.status for one in found.statuses]:
                found.statuses.append(status)
        while len(self._waiting) > MOST:
            del self._waiting[next(iter(self._waiting))]
            self._dropped += 1
        if self._waiting and (self._task is None or self._task.done()):
            self._task = asyncio.create_task(self._run(), name="whatsapp-look-again")

    async def _run(self) -> None:
        while self._waiting:
            # A pause before every batch, however many came meanwhile.
            await asyncio.sleep(LOOK_AGAIN[0])
            if self._dropped:
                log.warning("whatsapp: %d unknown statuses were not kept", self._dropped)
                self._dropped = 0
            now = asyncio.get_running_loop().time()
            batch = {key: one for key, one in self._waiting.items() if one.due <= now}
            if not batch:
                continue
            try:
                known = await self._look([told for one in batch.values() for told in one.statuses])
            except Exception as error:
                log.warning("whatsapp: unknown statuses not looked at: %s", type(error).__name__)
                known = set()
            for key, one in batch.items():
                one.looks += 1
                if key in known or one.looks >= len(LOOK_AGAIN):
                    self._waiting.pop(key, None)
                else:
                    one.due = now + LOOK_AGAIN[one.looks]


async def known(db: AsyncSession, wamids: Iterable[str]) -> set[str]:
    ids = list(set(wamids))
    rows = await db.scalars(
        union_all(
            select(LeadWhatsAppMessage.wamid).where(LeadWhatsAppMessage.wamid.in_(ids)),
            select(LeadTouch.provider_message_id).where(
                LeadTouch.provider == "meta_cloud", LeadTouch.provider_message_id.in_(ids)
            ),
        )
    )
    return {one for one in rows if one}


def filing(sessions: async_sessionmaker[AsyncSession]) -> Again:
    async def look(statuses: list[cloud.Status]) -> set[str]:
        async with sessions() as db, db.begin():
            found = await known(db, (one.wamid for one in statuses))
            told = [one for one in statuses if one.wamid in found]
            if told:
                await inbox.receive(db, cloud.Delivery(statuses=told), now=datetime.now(UTC))
        return found

    return Again(look)
