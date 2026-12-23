"""Meta Lead Ads pull: read each connected Page's new leads on a schedule.

Meta holds real-time lead webhooks while an app is in development mode, and a test
app (dev, staging) never leaves it, so without a pull their leads would arrive only
when a Page is connected. Every few minutes the pull reads each active Page's recent
leads with its sealed token and files them through the same ``LeadDesk.ingest`` path
as the webhook, only those sent since the Page was switched on. The Meta lead id is the
source reference, so a lead that arrives by
webhook and by pull is filed once. On production the pull is the safety net for a
webhook Meta drops.

About every six hours the pull also asks Meta whether the Page still sends its leads to
Sales XRay, and subscribes it again when not: a lost webhook (another workspace that
switched off its copy of the Page, before 18 Nov 2026; a Page admin who removed the app)
then costs one late lead, not a ten-minute wait on every lead.

The same tick moves each Page's "Bring in older leads" along (``meta_backfill``), and
keeps the Page's list of forms fresh, so the page can say which forms are covered. A
pull that Meta refuses leaves its reason on the Page (``last_error``) for the manager,
and the time it was tried (``tried_at``), never as a pull: once Meta answers again, the
leads of the time in between are read too, however long it was (at most a week), and
filed in parts, so no Page stays locked while hundreds come in.

No database lock is held while Meta answers: each Page is read from Meta first, then
locked only while its leads are filed (``SKIP LOCKED``, so a Page a manager is working
on waits for the next tick instead of making the manager wait). On 19 Oct 2026 a pull
holding every Page's lock through Meta's calls made a manager's Switch off wait.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from typing import Any, Protocol
from uuid import UUID

from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import duplicate_intake
from ac_platform.lead_desk.connectors import meta, meta_backfill, meta_capi
from ac_platform.lead_desk.models import LeadSource
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer

log = logging.getLogger(__name__)

PULL_EVERY = 600  # seconds between pulls of one Page
CHECK_EVERY = 6 * 3600  # seconds between asking Meta whether the Page still sends its leads
CHECKED = "subscription_checked_at"
TRIED = "tried_at"  # the last pull that Meta refused
PART = 200  # leads filed under one lock; after a long refusal there may be thousands
OVERLAP = 3600  # re-read the last hour, so a lead Meta stamps late is not missed
_TICK = 60
_OUTCOMES = ("created", "repeat", "linked", "known", "skipped")


class _Graph(Protocol):
    async def forms(self, page_id: str, page_token: str) -> list[dict[str, str]]: ...

    async def recent_leads(
        self, form_ids: list[str], page_token: str, *, since: int
    ) -> list[dict[str, Any]]: ...

    async def leads_page(
        self, form_id: str, page_token: str, *, since: int, after: str | None = None
    ) -> tuple[list[dict[str, Any]], str | None]: ...

    async def lead_subscribed(self, page_id: str, page_token: str) -> bool: ...

    async def subscribe(self, page_id: str, page_token: str) -> None: ...


@dataclass(slots=True)
class Pulled:
    fetched: int = 0
    created: int = 0
    repeat: int = 0
    linked: int = 0
    known: int = 0
    skipped: int = 0
    parked: int = 0  # new leads kept from forms the Page was not set to take


def _time(config: Mapping[str, Any], key: str) -> int | None:
    value = config.get(key)
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _last(config: Mapping[str, Any]) -> int | None:
    """The last pull that read the Page's leads. Before 23 Dec 2026 a refused pull was kept
    as one: a Page that Meta refuses since then has no pull anyone can go by."""
    if config.get("last_error") and TRIED not in config:
        return None
    return _time(config, "last_pulled_at")


def asked_at(config: Mapping[str, Any]) -> int | None:
    """When Meta was last asked for the Page's leads, whether it answered or refused."""
    return max(
        (at for at in (_time(config, "last_pulled_at"), _time(config, TRIED)) if at), default=None
    )


def since(config: Mapping[str, Any], now: int) -> int:
    """From the last pull minus an hour, never further back than a week, nor than when the
    Page was switched on (older leads come in only through the backfill)."""
    floor = now - meta.PULL_DAYS * 86400
    connected = meta_backfill.connected_at(config)
    if connected is not None:
        floor = max(floor, connected - 1)
    last = _last(config)
    return floor if last is None else max(floor, last - OVERLAP)


def _pulled(config: Mapping[str, Any], at: int | None) -> dict[str, Any]:
    """The source config with this as its last good pull, and no word of a refusal."""
    gone = {"last_pulled_at", "last_error", TRIED}
    kept = {key: value for key, value in config.items() if key not in gone}
    return kept if at is None else {**kept, "last_pulled_at": at}


def failed(config: Mapping[str, Any], error: meta.MetaError, now: int) -> dict[str, Any]:
    """The source config with Meta's refusal kept for the manager to see: when Meta was asked
    (``at``), and since when it has refused (``since``). The last good pull stays what it was,
    so nothing sent since then is skipped."""
    before = config.get("last_error")
    known: Mapping[str, Any] = before if isinstance(before, Mapping) else {}
    first = _time(known, "since") or _time(known, "at") or now
    refusal = {"at": now, "since": first, "kind": error.kind, "text": str(error)[:300]}
    return {**_pulled(config, _last(config)), TRIED: now, "last_error": refusal}


def due(config: Mapping[str, Any], now: int, every: int = PULL_EVERY) -> bool:
    asked = asked_at(config)
    return asked is None or now - asked >= every - _TICK // 2


def check_due(config: Mapping[str, Any], now: int) -> bool:
    """Six hours since Meta was last asked whether the Page still sends its leads."""
    value = config.get(CHECKED)
    last = value if isinstance(value, int) and not isinstance(value, bool) else None
    return last is None or now - last >= CHECK_EVERY


async def keep_subscribed(config: Mapping[str, Any], graph: _Graph, cfg: meta.MetaConfig) -> bool:
    """Subscribes the Page again when Meta no longer sends its leads to Sales XRay.

    Returns whether it had to. Touches no database."""
    page_id = str(config.get("page_id") or "")
    token = meta.unseal(cfg.token_key, config["token"], page_id=page_id)
    if await graph.lead_subscribed(page_id, token):
        return False
    await graph.subscribe(page_id, token)
    return True


@dataclass(frozen=True, slots=True)
class Fetched:
    """What Meta returned for one Page, read before any database lock is taken."""

    listed: list[dict[str, str]] | None  # the Page's forms (None when not listed)
    leads: list[dict[str, Any]]
    # Leads from forms a "picked forms" Page was not set to take: kept, parked, never
    # dropped (9 Dec 2026: such leads were silently lost).
    parked: list[dict[str, Any]] = field(default_factory=list)

    def parts(self) -> list[Fetched]:
        """The same leads, at most ``PART`` at a time; the Page's forms come with the first."""
        rows = [(lead, False) for lead in self.leads] + [(lead, True) for lead in self.parked]
        cut = [rows[at : at + PART] for at in range(0, len(rows), PART)] or [[]]
        return [
            Fetched(
                self.listed if number == 0 else None,
                [lead for lead, parked in part if not parked],
                [lead for lead, parked in part if parked],
            )
            for number, part in enumerate(cut)
        ]


async def fetch(
    config: Mapping[str, Any],
    graph: _Graph,
    cfg: meta.MetaConfig,
    *,
    now: int,
    ads_token: str | None = None,
) -> Fetched:
    """Read one Page's leads since its last pull from Meta; touches no database."""
    page_id = str(config.get("page_id") or "")
    token = meta.unseal(cfg.token_key, config["token"], page_id=page_id)
    forms = config.get("forms", "all")
    listed: list[dict[str, str]] | None = None
    others: list[str] = []
    if forms == "all":
        # Every form on the Page, read afresh each time, so a new form comes in by itself.
        listed = await graph.forms(page_id, token)
        form_ids = [str(form["id"]) for form in listed]
    else:
        form_ids = [str(form) for form in forms or []]
        # The Page's other forms too: their leads are kept (parked) and a new form is
        # noticed. A Page Meta will not list keeps its picked forms working as before.
        try:
            listed = await graph.forms(page_id, token)
        except meta.MetaError as error:
            log.warning("meta forms of page %s not listed: %s", page_id, error)
        else:
            picked = set(form_ids)
            others = [str(form["id"]) for form in listed if str(form["id"]) not in picked]
    start = since(config, now)
    leads = await graph.recent_leads(form_ids, token, since=start)
    parked: list[dict[str, Any]] = []
    if others:
        parked = await graph.recent_leads(others, token, since=start)
    await meta.enrich_leads(graph, leads + parked, ads_token)
    return Fetched(listed, leads, parked)


async def file(
    desk: LeadDesk, source: LeadSource, fetched: Fetched, *, now: int, whole: bool = True
) -> Pulled:
    """File what Meta returned, in the caller's transaction. The pull time is recorded once
    everything Meta returned is filed (``whole``); until then the next pull reads it again,
    and a lead already here changes nothing."""
    config = dict(source.config or {})
    if fetched.listed is not None:
        config = meta_backfill.remember_forms(config, fetched.listed, now=now)
    result = Pulled()
    page_name = str(config.get("page_name") or "")
    made: list[UUID] = []
    for lead in fetched.leads:
        result.fetched += 1
        outcome = await meta_backfill.file_lead(desk, source, lead, page_name=page_name, made=made)
        key = outcome if outcome in _OUTCOMES else "skipped"
        setattr(result, key, getattr(result, key) + 1)
    for lead in fetched.parked:
        result.fetched += 1
        outcome = await meta_backfill.file_lead(
            desk, source, lead, page_name=page_name, made=made, parked=True
        )
        key = outcome if outcome in _OUTCOMES else "skipped"
        setattr(result, key, getattr(result, key) + 1)
        result.parked += outcome == "created"
        config = meta_backfill.note_parked(config, lead, outcome, now=now)
    await duplicate_intake.after_intake(desk, made)
    source.config = _pulled(config, now if whole else _last(config))
    return result


async def pull_source(
    desk: LeadDesk,
    source: LeadSource,
    graph: _Graph,
    cfg: meta.MetaConfig,
    *,
    now: int,
    ads_token: str | None = None,
) -> Pulled:
    """Read one Page's leads since its last pull and file them; records the pull time. Of a
    great many (a Page Meta refused for days) the first part is filed at once, and the
    scheduled pull brings the rest within ten minutes."""
    fetched = await fetch(source.config or {}, graph, cfg, now=now, ads_token=ads_token)
    first, *rest = fetched.parts()
    return await file(desk, source, first, now=now, whole=not rest)


def _desk(database: AsyncSession, source: LeadSource) -> LeadDesk:
    return LeadDesk(
        database,
        Viewer(
            person_id=source.created_by_person_id,
            tenant_id=source.tenant_id,
            role="system",
            name=source.label,
        ),
    )


async def _locked(database: AsyncSession, source_id: UUID) -> LeadSource | None:
    """The Page's source, locked; None when it was switched off or someone holds it."""
    source: LeadSource | None = await database.scalar(
        select(LeadSource)
        .where(
            LeadSource.id == source_id,
            LeadSource.kind == "meta",
            LeadSource.active.is_(True),
        )
        .with_for_update(skip_locked=True)
    )
    return source


async def pull_due(
    sessions: async_sessionmaker[AsyncSession], cfg: meta.MetaConfig, graph: _Graph, *, now: int
) -> int:
    """Pull every active Meta Page that is due, and move each Page's backfill on.

    Pages are read without a lock; Meta is asked with no transaction open; each Page is
    then locked for a moment to file its leads. Another process, or a manager working
    on that Page, holds the lock: the Page waits for the next tick. Returns how many
    Pages were pulled."""
    async with sessions() as database:
        snapshot = [
            (row.id, dict(row.config or {}), row.tenant_id)
            for row in (
                await database.scalars(
                    select(LeadSource)
                    .where(LeadSource.kind == "meta", LeadSource.active.is_(True))
                    .order_by(LeadSource.created_at)
                )
            ).all()
        ]
    pulled = 0
    for source_id, config, tenant_id in snapshot:
        # One Page's failure must not stop the others; it is tried again next tick.
        wants = meta_backfill.running(config) or due(config, now)
        ads: str | None = None
        if wants:
            async with sessions() as database:
                ads = await meta_capi.ads_token(database, cfg, tenant_id)
        if meta_backfill.running(config):
            await _backfill(sessions, source_id, config, graph, cfg, now=now, ads_token=ads)
        if due(config, now):
            pulled += await _pull(sessions, source_id, config, graph, cfg, now=now, ads_token=ads)
    return pulled


async def _backfill(
    sessions: async_sessionmaker[AsyncSession],
    source_id: UUID,
    config: Mapping[str, Any],
    graph: _Graph,
    cfg: meta.MetaConfig,
    *,
    now: int,
    ads_token: str | None = None,
) -> None:
    try:
        piece = await meta_backfill.read(config, graph, cfg, now=now, ads_token=ads_token)
        if piece is None:
            return
        async with sessions() as database, database.begin():
            source = await _locked(database, source_id)
            if source is not None:
                await meta_backfill.apply(_desk(database, source), source, piece, now=now)
    except (DeskError, KeyError, ValueError) as error:
        log.warning("meta backfill for lead source %s failed: %s", source_id, error)


async def _pull(
    sessions: async_sessionmaker[AsyncSession],
    source_id: UUID,
    config: Mapping[str, Any],
    graph: _Graph,
    cfg: meta.MetaConfig,
    *,
    now: int,
    ads_token: str | None = None,
) -> int:
    try:
        fetched = await fetch(config, graph, cfg, now=now, ads_token=ads_token)
    except (meta.MetaError, KeyError, ValueError) as error:
        log.warning("meta pull for lead source %s failed: %s", source_id, error)
        if isinstance(error, meta.MetaError):
            async with sessions() as database, database.begin():
                source = await _locked(database, source_id)
                if source is not None:
                    source.config = failed(source.config or {}, error, now)
        return 0
    checked = check_due(config, now)
    if checked:
        # Asked once per check; a refusal is asked again at the next one.
        try:
            if await keep_subscribed(config, graph, cfg):
                log.warning("meta lead source %s had lost its webhook: subscribed again", source_id)
        except meta.MetaError as error:
            log.warning("meta webhook check for lead source %s failed: %s", source_id, error)
    parts = fetched.parts()
    created = repeat = 0
    try:
        for left, part in zip(range(len(parts) - 1, -1, -1), parts, strict=True):
            async with sessions() as database, database.begin():
                source = await _locked(database, source_id)
                if source is None or not due(source.config or {}, now):
                    return 0  # a manager is on it, or another process pulled it just now
                desk = _desk(database, source)
                counts = await file(desk, source, part, now=now, whole=left == 0)
                if checked:
                    source.config = {**(source.config or {}), CHECKED: now}
            created += counts.created
            repeat += counts.repeat
    except (DeskError, KeyError, ValueError) as error:
        log.warning("meta pull for lead source %s failed: %s", source_id, error)
        return 0
    if created or repeat:
        log.info(
            "meta pull filed %d new and %d repeat leads for lead source %s",
            created,
            repeat,
            source_id,
        )
    return 1


async def run_meta_puller(
    sessions: async_sessionmaker[AsyncSession], stop: asyncio.Event, *, first_delay: int = _TICK
) -> None:
    """Every minute, pull the Pages that are due. Does nothing until Meta is set up."""
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=first_delay)
    while not stop.is_set():
        cfg = meta.config()
        if cfg is not None:
            try:
                await pull_due(sessions, cfg, meta.Graph(cfg), now=int(time.time()))
            except Exception:  # noqa: BLE001 - the loop must survive a bad tick
                log.warning("meta pull tick failed")
        with suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=_TICK)


def attach(
    application: FastAPI, sessions: async_sessionmaker[AsyncSession], environment: str
) -> None:
    """Run the puller for the API's lifetime by wrapping the app's own lifespan."""
    if environment in {"local", "test"}:
        return
    inner = application.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[Any]:
        async with inner(app) as state:
            stop = asyncio.Event()
            task = asyncio.create_task(run_meta_puller(sessions, stop), name="meta-lead-puller")
            try:
                yield state
            finally:
                stop.set()
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    application.router.lifespan_context = lifespan
