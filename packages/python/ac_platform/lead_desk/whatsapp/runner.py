"""The WhatsApp and first-response loop, every 30 seconds inside the API.

- Auto replies (an instant first reply to new ad leads who said yes on their form, and
  a reply to messages after work hours), while AC's WhatsApp app is set up.
- Campaigns (0162): leads join live sequences; due sequence steps and broadcasts go out
  at each campaign's pace (campaigns.py).
- Reminders of money that is due, for the companies that switched them on (money/remind.py).
- Templates: each connected number's templates are read from Meta once a day, and every 15
  minutes while one waits for its review (whose result also arrives by webhook).
- Setting up: a number whose page was closed half way is finished here (setup.py).
- First-response SLA: new breaches are kept and the seller (and managers, if wanted)
  get a phone alert; breaches answered since get their reply time.
- Erasure: a lead that leaves Lead Desk takes its WhatsApp words with it.
- A message whose sending a restart cut off is marked "not confirmed", never sent again.

One pass at a time across API processes (advisory lock 1802/1267).
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import outbound, push, sla
from ac_platform.lead_desk.models import LeadWhatsAppNumber, LeadWhatsAppTemplate
from ac_platform.lead_desk.money import remind
from ac_platform.lead_desk.whatsapp import campaigns, cloud, inbox, setup, template_rules
from ac_platform.lead_desk.whatsapp.media import MediaStore
from ac_platform.organisations.closing import settle_reopened

log = logging.getLogger(__name__)

_TICK = 30
_LAST_WORDS = 10  # seconds a message on its way gets when the app stops
_LOCK = (1802, 1267)  # one pass across API processes and slots
SYNC_EVERY = timedelta(days=1)
# While Meta is checking a template: its notice normally comes first, this is for a lost one.
SYNC_WAITING = timedelta(minutes=15)
SETTLE_EVERY = timedelta(hours=1)


async def _locked(db: AsyncSession) -> bool:
    return bool(
        await db.scalar(
            text("SELECT pg_try_advisory_xact_lock(:a, :b)"), {"a": _LOCK[0], "b": _LOCK[1]}
        )
    )


async def whatsapp_pass(
    sessions: async_sessionmaker[AsyncSession],
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    *,
    now: datetime,
    store: MediaStore | None = None,
    stop: asyncio.Event | None = None,
) -> dict[str, int]:
    out = {"first": 0, "late": 0, "synced": 0, "erased": 0, "joined": 0, "campaign": 0}
    out["money"] = 0
    # Each message is saved on its own, before it leaves and after, so the pass's lock is held
    # by a session of its own.
    async with sessions() as pass_lock, pass_lock.begin():
        if not await _locked(pass_lock):
            return out
        async with sessions() as db:
            out["first"] = await inbox.first_replies(
                db, cfg, api, now=now, store=store, save=db.commit
            )
            await db.commit()
        async with sessions() as db:
            out["late"] = await inbox.out_of_hours_replies(db, cfg, api, now=now, save=db.commit)
            await db.commit()
        async with sessions() as db, db.begin():
            out["joined"] = await campaigns.enrol(db, now=now)
        sent = await campaigns.send_due(sessions, cfg, api, now=now, store=store, stop=stop)
        out["campaign"] = sent["sent"]
        out["money"] = await remind.ladder_pass(sessions, cfg, api, now=now, stop=stop)
    async with sessions() as db:
        rows = (
            await db.scalars(
                select(LeadWhatsAppNumber).where(LeadWhatsAppNumber.status == "active")
            )
        ).all()
        last = {
            waba: at
            for waba, at in (
                await db.execute(
                    select(
                        LeadWhatsAppTemplate.waba_id, func.max(LeadWhatsAppTemplate.synced_at)
                    ).group_by(LeadWhatsAppTemplate.waba_id)
                )
            ).tuples()
        }
        waiting = set(
            (
                await db.scalars(
                    select(LeadWhatsAppTemplate.waba_id)
                    .where(LeadWhatsAppTemplate.status.in_(template_rules.WAITING))
                    .distinct()
                )
            ).all()
        )
    for row in rows:
        every = SYNC_WAITING if row.waba_id in waiting else SYNC_EVERY
        if last.get(row.waba_id) and now - last[row.waba_id] < every:
            continue
        try:
            async with sessions() as db, db.begin():
                fresh = await db.get(LeadWhatsAppNumber, row.id)
                if fresh is not None and fresh.status == "active":
                    await inbox.sync_templates(db, cfg, api, fresh, now=now)
                    out["synced"] += 1
        except cloud.WhatsAppError as error:
            log.warning("whatsapp templates for number %s not synced: %s", row.id, error)
    async with sessions() as db, db.begin():
        out["erased"] = await inbox.erasure_sweep(db, now)
    # Numbers whose "Connect WhatsApp" page was closed half way, and accounts Meta moved.
    out["setup"] = await setup.finish_left(sessions, cfg, api, rows, now=now)
    await setup.check_accounts(sessions, cfg, api, rows, now=now)
    return out


async def settle_pass(sessions: async_sessionmaker[AsyncSession], *, now: datetime) -> int:
    """Messages a restart cut off say so (inbox.settle_interrupted). While a pass sends in
    another process, its messages are its own: the next round looks again."""
    async with sessions() as db, db.begin():
        return await inbox.settle_interrupted(db, now) if await _locked(db) else 0


async def sla_pass(
    sessions: async_sessionmaker[AsyncSession],
    fcm: push.Fcm | None,
    client: httpx.AsyncClient,
    *,
    now: datetime,
) -> dict[str, int]:
    """Keep new breaches and alert once; record replies to earlier ones."""
    async with sessions() as db, db.begin():
        if not await _locked(db):
            return {"breached": 0, "alerted": 0, "settled": 0}
        breaches = await sla.find_breaches(db, now=now)
        settled = await sla.settle(db, now=now)
    alerted = 0
    if fcm is not None:
        for breach in breaches:
            for token in breach.tokens:
                alerted += await fcm.send(client, token, sla.alert_data(breach)) == "sent"
    return {"breached": len(breaches), "alerted": alerted, "settled": settled}


async def run(
    sessions: async_sessionmaker[AsyncSession],
    stop: asyncio.Event,
    *,
    first_delay: int = _TICK,
    store: MediaStore | None = None,
) -> None:
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=first_delay)
    fcm_cfg = push.config()
    fcm = push.Fcm(fcm_cfg) if fcm_cfg is not None else None
    settle_at = datetime.now(UTC) + inbox.IN_FLIGHT
    async with httpx.AsyncClient(timeout=15, verify=await outbound.trusted()) as client:
        while not stop.is_set():
            now = datetime.now(UTC)
            try:
                await settle_reopened(sessions, now)
            except Exception:  # noqa: BLE001 - the loop must survive a bad tick
                log.warning("reopened companies not settled", exc_info=True)
            if now >= settle_at:
                settle_at = now + SETTLE_EVERY
                try:
                    await settle_pass(sessions, now=now)
                except Exception:  # noqa: BLE001 - the loop must survive a bad tick
                    log.warning("whatsapp settle pass failed", exc_info=True)
            try:
                await sla_pass(sessions, fcm, client, now=now)
            except Exception:  # noqa: BLE001 - the loop must survive a bad tick
                log.warning("first-response tick failed", exc_info=True)
            cfg = cloud.config()
            if cfg is not None:
                try:
                    await whatsapp_pass(
                        sessions,
                        cfg,
                        cloud.Cloud(cfg, client, timeout=8),
                        now=now,
                        store=store,
                        stop=stop,
                    )
                except Exception:  # noqa: BLE001 - the loop must survive a bad tick
                    log.warning("whatsapp tick failed", exc_info=True)
            with suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=_TICK)


def attach(
    application: FastAPI,
    sessions: async_sessionmaker[AsyncSession],
    environment: str,
    *,
    storage_root: str | None = None,
) -> None:
    """Run the loop for the API's lifetime by wrapping the app's own lifespan."""
    if environment in {"local", "test"}:
        return
    inner = application.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[Any]:
        async with inner(app) as state:
            stop = asyncio.Event()
            task = asyncio.create_task(
                run(sessions, stop, store=MediaStore(storage_root)),
                name="lead-desk-whatsapp-sla",
            )
            try:
                yield state
            finally:
                stop.set()
                # The message being sent gets its answer saved before the app goes down.
                await asyncio.wait({task}, timeout=_LAST_WORDS)
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    application.router.lifespan_context = lifespan
