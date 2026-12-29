"""The Messenger and Instagram loop, every 10 seconds inside the API.

- Sends: the messages people queued from Chats and Leads, in a loop of their own (a send
  wakes it, so it goes within a second or so, whatever the automatic replies are at).
- Comment to message: one private reply (and the rule's public answer) to each comment
  a Page's rule matched, at the pace Meta takes them.
- Auto replies: an instant first reply to someone writing for the first time, and a
  reply to messages after work hours.
- Erasure: a lead that leaves Lead Desk takes its Messenger and Instagram words with it.

Ten seconds, not thirty: Meta's review of Instagram messaging looks for an automated
answer within 30 seconds. One pass of each kind at a time across API processes (locks
1802/1304 for the sends, 1802/1268 for the rest).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from typing import Any

import httpx
import structlog
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.social import graph, inbox

# structlog: the stdlib logger's lines don't reach the journal, so a failing pass would
# go unseen (and people's queued messages would wait until they are too late to send).
events = structlog.get_logger(__name__)

_TICK = 10
_LOCK = (1802, 1268)  # one pass of automatic replies across API processes and slots
_SENDS_LOCK = (1802, 1304)  # one pass of people's sends
_SENDS_PER_PASS = 20
_nudges: list[asyncio.Event] = []  # this process's loop, woken by a person's send


def wake() -> None:
    """A person queued a message: start this process's next pass now."""
    for nudge in _nudges:
        nudge.set()


async def _pause(stop: asyncio.Event, nudge: asyncio.Event, seconds: float) -> None:
    waits = {asyncio.ensure_future(stop.wait()), asyncio.ensure_future(nudge.wait())}
    try:
        await asyncio.wait(waits, timeout=seconds, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for waiting in waits:
            waiting.cancel()


async def _locked(db: AsyncSession, lock: tuple[int, int] = _LOCK) -> bool:
    return bool(
        await db.scalar(
            text("SELECT pg_try_advisory_xact_lock(:a, :b)"), {"a": lock[0], "b": lock[1]}
        )
    )


async def sends_pass(
    sessions: async_sessionmaker[AsyncSession],
    cfg: graph.SocialConfig,
    api: graph.Graph,
    *,
    now: datetime,
) -> int:
    """The messages people queued, oldest first."""
    sent = 0
    for _ in range(_SENDS_PER_PASS):
        async with sessions() as db, db.begin():
            if not await _locked(db, _SENDS_LOCK):
                break
            done = await inbox.queued_sends(db, cfg, api, now=now)
        if not done:
            break
        sent += done
    return sent


async def automatic_pass(
    sessions: async_sessionmaker[AsyncSession],
    cfg: graph.SocialConfig,
    api: graph.Graph,
    *,
    now: datetime,
) -> dict[str, int]:
    """What goes by itself: comments, first replies, after hours; and the erasures."""
    out = {"comments": 0, "first": 0, "late": 0, "erased": 0}
    # Each automatic reply is saved on its own, before it leaves and after, so the lock is
    # held by a session of its own.
    async with sessions() as pass_lock, pass_lock.begin():
        if not await _locked(pass_lock):
            return out
        async with sessions() as db, db.begin():
            await inbox.settle_interrupted(db, now)
        async with sessions() as db:
            out["comments"] = await inbox.comment_replies(db, cfg, api, now=now, save=db.commit)
            await db.commit()
        async with sessions() as db:
            out["first"] = await inbox.first_replies(db, cfg, api, now=now, save=db.commit)
            await db.commit()
        async with sessions() as db:
            out["late"] = await inbox.out_of_hours_replies(db, cfg, api, now=now, save=db.commit)
            await db.commit()
    async with sessions() as db, db.begin():
        out["erased"] = await inbox.erasure_sweep(db, now)
    return out


async def social_pass(
    sessions: async_sessionmaker[AsyncSession],
    cfg: graph.SocialConfig,
    api: graph.Graph,
    *,
    now: datetime,
) -> dict[str, int]:
    """One of each, one after the other."""
    sent = await sends_pass(sessions, cfg, api, now=now)
    return {"sent": sent, **await automatic_pass(sessions, cfg, api, now=now)}


async def run(
    sessions: async_sessionmaker[AsyncSession], stop: asyncio.Event, *, first_delay: int = _TICK
) -> None:
    nudge = asyncio.Event()
    _nudges.append(nudge)
    try:
        await _pause(stop, nudge, first_delay)
        await _loop(sessions, stop, nudge)
    finally:
        _nudges.remove(nudge)


async def _loop(
    sessions: async_sessionmaker[AsyncSession], stop: asyncio.Event, nudge: asyncio.Event
) -> None:
    async with httpx.AsyncClient(timeout=10, verify=await outbound.trusted()) as client:

        async def ticks(one: Callable[..., Awaitable[Any]], woken: asyncio.Event) -> None:
            while not stop.is_set():
                woken.clear()  # a send during this pass starts the next one at once
                cfg = graph.config()
                if cfg is not None:
                    try:
                        api = graph.Graph(cfg, client, timeout=8)
                        await one(sessions, cfg, api, now=datetime.now(UTC))
                    except Exception:  # noqa: BLE001 - the loop must survive a bad tick
                        events.warning("lead_desk_social_tick_failed", exc_info=True)
                await _pause(stop, woken, _TICK)

        # Side by side: a busy post's comments never keep a person's message waiting.
        await asyncio.gather(ticks(sends_pass, nudge), ticks(automatic_pass, asyncio.Event()))


def attach(
    application: FastAPI, sessions: async_sessionmaker[AsyncSession], environment: str
) -> None:
    """Run the loop for the API's lifetime by wrapping the app's own lifespan."""
    if environment in {"local", "test"}:
        return
    inner = application.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[Any]:
        async with inner(app) as state:
            stop = asyncio.Event()
            task = asyncio.create_task(run(sessions, stop), name="lead-desk-social")
            try:
                yield state
            finally:
                stop.set()
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    application.router.lifespan_context = lifespan
