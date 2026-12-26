"""The quick lane of the AI replies: a new message is claimed the moment it is filed, and an
answer goes out the moment it is written, instead of with the next tick.

Every API process runs the loop, so the process that files a message can wake its own lane
(``nudge``): nothing has to be told to another process. The lane then watches only the replies
that are open, by their keys, twice a second, and nothing at all while none is. A long-lived
LISTEN connection was not chosen: it can fall silent without anybody noticing (a pooler, a
database restart), and what is missed here is picked up by the tick within ten seconds in any
case, in whichever process has it.

The rules are the tick's own: one claimer at a time (the advisory lock), one answer a message
(the audit row), each reply sent under its row's lock.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from typing import Any, Final
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk.models import LeadAiReply

log = logging.getLogger(__name__)

WATCH: Final[float] = 0.5  # seconds between two looks at the open replies
BUSY: Final[float] = 0.2  # another process claims now: look again after this
# After this an open reply is the tick's alone (a runner that stands still).
WATCH_FOR: Final[timedelta] = timedelta(minutes=2)
AT_ONCE: Final[int] = 4  # replies sent beside each other; the rest wait their turn
DECIDED: Final[tuple[str, ...]] = ("drafted", "handoff", "opted_out")

# None: another process holds the lock. Else the claimed replies the model is asked for.
Claim = Callable[[datetime], Awaitable[list[UUID] | None]]
Settle = Callable[[UUID, datetime], Awaitable[Any]]


class Lane:
    def __init__(
        self, sessions: async_sessionmaker[AsyncSession], claim: Claim, settle: Settle
    ) -> None:
        self.sessions, self.claim, self.settle = sessions, claim, settle
        self.bell = asyncio.Event()
        self.new = False  # a message was filed: claim
        self.look = False  # find what is open
        self.open: set[UUID] = set()
        self.tried: set[UUID] = set()
        self.sending: set[asyncio.Task[Any]] = set()
        self.room = asyncio.Semaphore(AT_ONCE)

    def ring(self, *, new: bool) -> None:
        self.new, self.look = self.new or new, True
        self.bell.set()

    async def turn(self, now: datetime) -> float | None:
        """One round; how long until the next one (None: until somebody rings)."""
        if self.new:
            self.new = False
            if await self.claim(now) is None:
                self.new = True
                return BUSY
        if self.look:
            self.look = False
            async with self.sessions() as db:
                self.open |= set(
                    (
                        await db.scalars(
                            select(LeadAiReply.id)
                            .where(
                                LeadAiReply.mode == "auto",
                                LeadAiReply.settled_at.is_(None),
                                LeadAiReply.outcome.in_(("queued", *DECIDED)),
                                LeadAiReply.created_at >= now - WATCH_FOR,
                            )
                            .limit(200)
                        )
                    ).all()
                )
        if not self.open:
            return None
        async with self.sessions() as db:
            rows = (
                await db.execute(
                    select(LeadAiReply.id, LeadAiReply.outcome).where(
                        LeadAiReply.id.in_(self.open),
                        LeadAiReply.settled_at.is_(None),
                        LeadAiReply.outcome.in_(("queued", *DECIDED)),
                        LeadAiReply.created_at >= now - WATCH_FOR,
                    )
                )
            ).all()
        self.open = {row.id for row in rows}
        ready = {row.id for row in rows if row.outcome in DECIDED}
        # One that waits (somebody types) is tried once here, then with every tick; asked for
        # again meanwhile, it counts as new.
        self.tried &= ready
        for reply_id in ready - self.tried:
            self.tried.add(reply_id)
            task = asyncio.create_task(self._send(reply_id), name="lead-desk-ai-send")
            self.sending.add(task)
            task.add_done_callback(self.sending.discard)
        return WATCH if self.open - self.tried else WATCH * 2

    async def _send(self, reply_id: UUID) -> None:
        async with self.room:
            try:
                await self.settle(reply_id, datetime.now(UTC))
            except Exception:  # noqa: BLE001 - the tick tries it again
                log.warning("ai reply not settled at once", exc_info=True)

    async def run(self, stop: asyncio.Event) -> None:
        pause: float | None = None
        while not stop.is_set():
            with suppress(TimeoutError):
                await asyncio.wait_for(self.bell.wait(), timeout=pause)
            self.bell.clear()
            try:
                pause = await self.turn(datetime.now(UTC))
            except Exception:  # noqa: BLE001 - the tick is the safety net
                log.warning("ai replies quick lane failed", exc_info=True)
                self.new = self.look = False
                pause = None

    async def close(self) -> None:
        """What is on its way gets its answer saved before the app goes down."""
        if self.sending:
            await asyncio.wait(self.sending, timeout=10)


_lanes: set[Lane] = set()


def nudge(*, new: bool = True) -> None:
    """After the commit: a message was filed (``new``), or an answer was asked for again."""
    for lane in _lanes:
        lane.ring(new=new)
