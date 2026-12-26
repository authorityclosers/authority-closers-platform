"""What each Google Ads campaign spent, for the Campaigns page.

For every Google Ads account that is on, Sales XRay reads once an hour what each campaign
cost per day over the last 35 days (Google Ads API, one search per account). The numbers
are the organisation's own ad data, shown only to those who manage its leads.

They are kept with the account itself, in its lead source's config under ``spend``::

    {"at": iso, "currency": "INR", "error": null,
     "campaigns": {"<id>": {"n": "<name>", "d": {"2026-12-01": [cost, clicks]}}}}

At most ``MAX_CAMPAIGNS`` campaigns, the biggest first; the rest are added together under
``REST`` so an account's total stays right. No source is locked while Google answers.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final, Protocol
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.connectors import google_ads_api as api
from ac_platform.lead_desk.models import LeadSource

log = logging.getLogger(__name__)

KEY: Final[str] = "spend"
DAYS: Final[int] = 35
EVERY: Final[timedelta] = timedelta(hours=1)
MAX_CAMPAIGNS: Final[int] = 60
REST: Final[str] = "0"
REST_NAME: Final[str] = "All other campaigns"
IST: Final = ZoneInfo("Asia/Kolkata")
_TICK = 300
_LOCK = (1802, 1302)  # one reader across API processes and slots


class _Ads(Protocol):
    async def access_token(self, refresh_token: str) -> str: ...

    async def search(
        self, customer_id: str, query: str, access: str, *, login: str | None
    ) -> list[dict[str, Any]]: ...


@dataclass(slots=True)
class Campaign:
    campaign_id: str
    name: str
    days: dict[str, list[float]] = field(default_factory=dict)  # day -> [cost, clicks]

    @property
    def cost(self) -> float:
        return sum(day[0] for day in self.days.values())


def query(since: date, until: date) -> str:
    return (
        "SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros, "  # noqa: S608
        "metrics.clicks, customer.currency_code FROM campaign "
        # Google's own query language, with nothing in it but two dates made here.
        f"WHERE segments.date BETWEEN '{since.isoformat()}' AND '{until.isoformat()}' "
        "AND metrics.cost_micros > 0"
    )


def _add(campaign: Campaign, day: str, cost: float, clicks: int) -> None:
    kept = campaign.days.setdefault(day, [0.0, 0])
    kept[0] = round(kept[0] + cost, 2)
    kept[1] = int(kept[1]) + clicks


def packed(rows: list[dict[str, Any]], *, now: datetime) -> dict[str, Any]:
    """Google's rows as they are kept."""
    found: dict[str, Campaign] = {}
    currency = ""
    for row in rows:
        campaign, metrics = row.get("campaign") or {}, row.get("metrics") or {}
        campaign_id = str(campaign.get("id") or "")
        try:
            day = date.fromisoformat(str((row.get("segments") or {}).get("date"))).isoformat()
            cost = int(metrics.get("costMicros") or 0) / 1_000_000
            clicks = int(metrics.get("clicks") or 0)
        except (TypeError, ValueError):
            continue
        if not campaign_id.isdigit() or len(campaign_id) > 20 or cost < 0 or clicks < 0:
            continue
        currency = currency or str((row.get("customer") or {}).get("currencyCode") or "")[:3]
        mine = found.setdefault(
            campaign_id, Campaign(campaign_id, str(campaign.get("name") or campaign_id)[:200])
        )
        _add(mine, day, cost, clicks)
    ranked = sorted(found.values(), key=lambda item: -item.cost)
    shown = ranked[:MAX_CAMPAIGNS]
    if len(ranked) > MAX_CAMPAIGNS:
        rest = Campaign(REST, REST_NAME)
        for item in ranked[MAX_CAMPAIGNS:]:
            for day, numbers in item.days.items():
                _add(rest, day, numbers[0], int(numbers[1]))
        shown.append(rest)
    return {
        "at": now.isoformat(),
        "currency": currency.upper() or None,
        "error": None,
        "campaigns": {item.campaign_id: {"n": item.name, "d": item.days} for item in shown},
    }


@dataclass(frozen=True, slots=True)
class Spent:
    campaign_id: str
    name: str
    currency: str
    cost: float
    clicks: int


@dataclass(frozen=True, slots=True)
class Kept:
    """One account's kept numbers, between two days."""

    at: datetime | None
    error: str | None
    campaigns: tuple[Spent, ...]


def read(config: Mapping[str, Any], *, start: date, end: date) -> Kept:
    value = config.get(KEY)
    if not isinstance(value, Mapping):
        return Kept(None, None, ())
    try:
        at = datetime.fromisoformat(str(value["at"])) if value.get("at") else None
    except ValueError:
        at = None
    currency = str(value.get("currency") or "")
    first, last = start.isoformat(), end.isoformat()
    out: list[Spent] = []
    for campaign_id, item in dict(value.get("campaigns") or {}).items():
        days = [
            numbers
            for day, numbers in dict((item or {}).get("d") or {}).items()
            if first <= day <= last
        ]
        cost = round(sum(float(numbers[0]) for numbers in days), 2)
        if cost > 0:
            clicks = sum(int(numbers[1]) for numbers in days)
            out.append(Spent(campaign_id, str(item.get("n")), currency, cost, clicks))
    error = value.get("error")
    return Kept(at, error if isinstance(error, str) else None, tuple(out))


def tried_at(config: Mapping[str, Any]) -> datetime | None:
    value = config.get(KEY)
    tried = value.get("tried") if isinstance(value, Mapping) else None
    try:
        return datetime.fromisoformat(str(tried)) if tried else None
    except ValueError:
        return None


async def refresh_source(
    sessions: async_sessionmaker[AsyncSession],
    listed: LeadSource,
    ads: _Ads,
    cfg: api.GoogleAdsConfig,
    *,
    now: datetime,
) -> bool:
    """One account: Google first, then its numbers under its own lock. A failure keeps the
    numbers read before and says why."""
    config = listed.config or {}
    account = api.account_of(config)
    today = now.astimezone(IST).date()
    since = today - timedelta(days=DAYS - 1)
    numbers: dict[str, Any] | None = None
    error: str | None = None
    try:
        token = api.unseal(
            cfg.token_key, config.get("token"), customer_id=account.customer_id, what="token"
        )
        access = await ads.access_token(token)
        rows = await ads.search(
            account.customer_id, query(since, today), access, login=account.login_customer_id
        )
        numbers = packed(rows, now=now)
    except api.GoogleAdsApiError as found:
        error = str(found)[:300]
    async with sessions() as db, db.begin():
        source = await db.scalar(
            select(LeadSource)
            .where(LeadSource.id == listed.id, LeadSource.active.is_(True))
            .with_for_update()
        )
        if source is None:
            return False
        before = (source.config or {}).get(KEY)
        kept = numbers or {**(dict(before) if isinstance(before, Mapping) else {}), "error": error}
        source.config = {**(source.config or {}), KEY: {**kept, "tried": now.isoformat()}}
    return error is None


async def tick(
    sessions: async_sessionmaker[AsyncSession],
    cfg: api.GoogleAdsConfig,
    ads: _Ads,
    *,
    now: datetime,
    only: UUID | None = None,
) -> int:
    """Read every account that is due; ``only`` reads one organisation's now. Returns how
    many were read. One reader at a time: a second one leaves at once."""
    done = 0
    async with sessions() as holder:
        pair = _LOCK if only is None else (_LOCK[0], int(only) % 2_000_000_000 + 100_000)
        if not await holder.scalar(select(func.pg_try_advisory_lock(*pair))):
            return 0
        try:
            async with sessions() as db:
                asked = select(LeadSource).where(
                    LeadSource.kind == "webhook", LeadSource.active.is_(True)
                )
                if only is not None:
                    asked = asked.where(LeadSource.tenant_id == only)
                sources = (await db.scalars(asked.order_by(LeadSource.created_at))).all()
            for source in sources:
                if not api.is_connector(source):
                    continue
                tried = tried_at(source.config or {})
                if only is None and tried is not None and now - tried < EVERY:
                    continue
                try:
                    done += await refresh_source(sessions, source, ads, cfg, now=now)
                except Exception as error:  # noqa: BLE001 - one account must not stop the others
                    log.warning("google spend for %s: %s", source.id, type(error).__name__)
        finally:
            await holder.scalar(select(func.pg_advisory_unlock(*pair)))
    return done


async def run(
    sessions: async_sessionmaker[AsyncSession], stop: asyncio.Event, *, first_delay: int = 120
) -> None:
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=first_delay)
    async with httpx.AsyncClient(timeout=30, verify=await outbound.trusted()) as client:
        while not stop.is_set():
            cfg = api.config()
            if cfg is not None:
                try:
                    await tick(sessions, cfg, api.Ads(cfg, client), now=datetime.now(UTC))
                except Exception:  # noqa: BLE001 - the loop must survive a bad tick
                    log.warning("google spend tick failed", exc_info=True)
            with suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=_TICK)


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
            task = asyncio.create_task(run(sessions, stop), name="google-spend")
            try:
                yield state
            finally:
                stop.set()
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    application.router.lifespan_context = lifespan
