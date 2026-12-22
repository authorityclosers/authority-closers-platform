"""Bounded email pass in the existing API lifespan; quiet until credentials exist."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy import or_, select

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.email import automation, inbox, providers, runner
from ac_platform.lead_desk.email.models import EmailMailbox
from ac_platform.lead_desk.store import SELLER_ROLES
from ac_platform.tenancy.models import Membership

log = logging.getLogger(__name__)


def attach(app: FastAPI, ctx: RouteContext) -> None:
    if ctx.settings.environment in {"local", "test"} or ctx.settings.external_side_effects_hold:
        return
    original = app.router.lifespan_context

    async def run(stop: asyncio.Event) -> None:
        async with httpx.AsyncClient(verify=await outbound.trusted()) as client:
            while not stop.is_set():
                try:
                    await automation.enroll(ctx.sessions, now=datetime.now(UTC))
                    await runner.run_pass(
                        ctx.sessions,
                        client,
                        environment=ctx.settings.environment,
                        external_side_effects_hold=ctx.settings.external_side_effects_hold,
                        origin=str(ctx.settings.sales_xray_app_url or ""),
                    )
                    await automation.finish_bulk(ctx.sessions)
                    ready = [
                        provider
                        for provider in ("microsoft", "google")
                        if providers.app(provider) is not None
                    ]
                    async with ctx.sessions() as db:
                        ids = list(
                            await db.scalars(
                                select(EmailMailbox.id)
                                .join(
                                    Membership,
                                    (Membership.tenant_id == EmailMailbox.tenant_id)
                                    & (Membership.person_id == EmailMailbox.person_id),
                                )
                                .where(
                                    Membership.status == "active",
                                    Membership.ended_at.is_(None),
                                    Membership.role.in_(SELLER_ROLES),
                                    EmailMailbox.provider.in_(ready),
                                    EmailMailbox.status == "connected",
                                    or_(
                                        EmailMailbox.sync_at.is_(None),
                                        EmailMailbox.sync_at
                                        < datetime.now(UTC) - timedelta(minutes=1),
                                    ),
                                )
                                .order_by(EmailMailbox.updated_at, EmailMailbox.id)
                                .limit(5)
                            )
                        )
                    for mailbox_id in ids:
                        # Page bodies/credentials never enter logs, including failures.
                        with suppress(TimeoutError):
                            async with asyncio.timeout(50):
                                await inbox.sync_one(
                                    ctx.sessions,
                                    mailbox_id,
                                    client,
                                    now=datetime.now(UTC),
                                    external_side_effects_hold=ctx.settings.external_side_effects_hold,
                                )
                except Exception:  # noqa: BLE001 - bounded loop survives, attempts recover durably
                    log.warning("Lead email pass needs attention")
                with suppress(TimeoutError):
                    await asyncio.wait_for(stop.wait(), timeout=30)

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[Any]:
        async with original(application) as state:
            stop = asyncio.Event()
            task = asyncio.create_task(run(stop), name="lead-email")
            try:
                yield state
            finally:
                stop.set()
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    app.router.lifespan_context = lifespan
