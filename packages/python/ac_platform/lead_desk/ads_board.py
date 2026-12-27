"""Campaigns: Meta and Google side by side (owner, 26 Dec 2026: "Marketing campaigns").

For the last 7 or 30 days: what each platform and each of its campaigns cost, the leads
that came from it, the good ones and the sales, and what each of those cost. Only for
those who manage leads: owner, admins, sales managers.

- **Spend** is each platform's own number (``connectors/meta_spend``, ``google_spend``).
- **A lead belongs to a campaign** by the platform's own campaign id (lead forms), or by
  its website visit: the campaign's number Google puts on every ad link
  (``gad_campaignid``), a Google click id, or a tag (``utm_id``, ``utm_campaign``) that is a
  known campaign's id or name. A visit from Facebook without such a tag is not called an
  ad: Facebook adds its id to every link, paid or not.
- **A good lead** reached "interested" or further, once, and is not junk: the same rule as
  the reports. **A sale** is a lead now marked won.
- **A lead in the Bin or merged into another still counts**, as in the reports: the ad was
  paid for it.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any, Final, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from sqlalchemy import or_, select

from ac_platform.lead_desk import ad_advice, reports
from ac_platform.lead_desk.connectors import google_ads_api, google_spend, meta, meta_spend
from ac_platform.lead_desk.history import HISTORY
from ac_platform.lead_desk.journey import mapping
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey.engine import not_undone
from ac_platform.lead_desk.journey.model import Journey
from ac_platform.lead_desk.journey.templates import FUNNEL_ORDER
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent, LeadSource
from ac_platform.lead_desk.months import ARRIVED
from ac_platform.lead_desk.store import DeskError, LeadDesk

Platform = Literal["meta", "google"]
PERIODS: Final[tuple[int, ...]] = (7, 30)
MAX_LEADS: Final[int] = 50_000
# A day is an Indian day, as in the ad accounts and everywhere else in the app.
IST: Final = ZoneInfo("Asia/Kolkata")
PAID: Final[frozenset[str]] = frozenset(
    {"cpc", "ppc", "paid", "paid_social", "paidsocial", "paid-social", "ad", "ads", "cpm"}
)
META_SOURCES: Final[frozenset[str]] = frozenset(
    {"facebook", "fb", "instagram", "ig", "meta", "facebook_ads", "meta_ads"}
)


class _View(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class Money(_View):
    currency: str
    amount: float


class Numbers(_View):
    leads: int = 0
    good: int = 0
    sales: int = 0
    untouched: int = 0
    # None: there was none to divide by, or the money is in two currencies.
    per_lead: float | None = None
    per_good: float | None = None
    per_sale: float | None = None


class CampaignView(Numbers):
    key: str
    platform: Platform
    name: str
    spend: Money


class PlatformView(Numbers):
    platform: Platform
    # off: not set up in this environment; connect: nobody signed in; choose: signed in, no
    # account picked; on: numbers are read (``read_at`` None until the first time).
    state: Literal["off", "connect", "choose", "on"]
    account: str | None = None
    spend: list[Money] = Field(default_factory=list)
    read_at: datetime | None = None
    problem: str | None = None
    # Leads from this platform that no campaign could be named for.
    unnamed: int = 0
    # Whether its ads hear which leads became customers.
    teaches: bool = False


class AdviceView(_View):
    kind: ad_advice.Kind
    stop: str | None
    feed: str | None
    leads: int
    good: int
    untouched: int
    needed: int


class Board(_View):
    days: int
    start: date
    end: date
    advice: AdviceView
    currency: str | None
    platforms: list[PlatformView]
    campaigns: list[CampaignView]


@dataclass(slots=True)
class Tally:
    leads: int = 0
    good: int = 0
    sales: int = 0
    worked: int = 0

    def add(self, *, good: bool, sale: bool, worked: bool) -> None:
        self.leads += 1
        self.good += good
        self.sales += sale
        self.worked += worked


@dataclass(slots=True)
class Spent:
    platform: Platform
    campaign_id: str
    name: str
    currency: str
    amount: float
    tally: Tally = field(default_factory=Tally)

    @property
    def key(self) -> str:
        return f"{self.platform}:{self.campaign_id}"


def _same(text: object) -> str:
    return " ".join(str(text or "").split()).casefold()


@dataclass(frozen=True, slots=True)
class Names:
    """The campaigns that spent, found by id or by name."""

    ids: Mapping[Platform, frozenset[str]]
    named: Mapping[Platform, Mapping[str, str]]

    @classmethod
    def of(cls, spent: Iterable[Spent]) -> Names:
        ids: dict[Platform, set[str]] = {"meta": set(), "google": set()}
        named: dict[Platform, dict[str, str]] = {"meta": {}, "google": {}}
        for item in spent:
            ids[item.platform].add(item.campaign_id)
            named[item.platform].setdefault(_same(item.name), item.campaign_id)
        return cls({key: frozenset(value) for key, value in ids.items()}, named)

    def find(self, platform: Platform, *said: object) -> str | None:
        for value in said:
            text = str(value or "").strip()
            if text in self.ids[platform]:
                return text
            if _same(text) in self.named[platform]:
                return self.named[platform][_same(text)]
        return None


def place(
    source: str,
    *,
    meta_part: object,
    google_part: object,
    attribution: object,
    names: Names,
) -> tuple[Platform, str | None] | None:
    """The platform whose ad brought this lead and, when known, the campaign's id."""
    if source == "meta":
        said = meta_part if isinstance(meta_part, Mapping) else {}
        return "meta", names.find("meta", said.get("campaign_id"), said.get("campaign_name"))
    if isinstance(google_part, Mapping) and google_part:
        return "google", names.find("google", google_part.get("campaign_id"))
    if not isinstance(attribution, Mapping):
        return None
    tags = (attribution.get("utm_id"), attribution.get("utm_campaign"))
    number = attribution.get("gad_campaignid")
    if number or any(attribution.get(name) for name in ("gclid", "gbraid", "wbraid")):
        return "google", names.find("google", number, *tags)
    origin = _same(attribution.get("utm_source"))
    paid = _same(attribution.get("utm_medium")) in PAID
    if attribution.get("fbclid") or origin in META_SOURCES:
        found = names.find("meta", *tags)
        return ("meta", found) if found or paid else None
    if origin in ("google", "adwords", "google_ads") and paid:
        return "google", names.find("google", *tags)
    return None


def _numbers(tally: Tally, money: float | None) -> dict[str, Any]:
    def each(count: int) -> float | None:
        return round(money / count, 2) if money and count else None

    return {
        "leads": tally.leads,
        "good": tally.good,
        "sales": tally.sales,
        "untouched": tally.leads - tally.worked,
        "per_lead": each(tally.leads),
        "per_good": each(tally.good),
        "per_sale": each(tally.sales),
    }


async def _good_leads(desk: LeadDesk, journey: Journey, ids: list[UUID]) -> set[UUID]:
    """The leads that ever reached "interested" or further (an answer taken back aside)."""
    reached: set[UUID] = set()
    mark = FUNNEL_ORDER["qualified"]
    for index in range(0, len(ids), 1000):
        rows = (
            await desk.db.execute(
                select(
                    LeadEvent.lead_id, LeadEvent.kind, LeadEvent.data, LeadEvent.created_at
                ).where(
                    LeadEvent.tenant_id == desk.tenant_id,
                    LeadEvent.lead_id.in_(ids[index : index + 1000]),
                    LeadEvent.kind.in_(("stage", "result", "repeat")),
                    not_undone(),
                )
            )
        ).tuples()
        for moved in reports.history(journey, rows):
            if FUNNEL_ORDER.get(moved.milestone or "", -1) >= mark:
                reached.add(moved.lead_id)
    return reached


async def google_sources(desk: LeadDesk) -> list[LeadSource]:
    rows = (
        await desk.db.scalars(
            select(LeadSource)
            .where(LeadSource.tenant_id == desk.tenant_id, LeadSource.kind == "webhook")
            .order_by(LeadSource.created_at)
        )
    ).all()
    return [row for row in rows if google_ads_api.is_connector(row)]


async def board(desk: LeadDesk, days: int) -> Board:
    desk._require_manager()
    if days not in PERIODS:
        raise DeskError(422, "Pick 7 or 30 days.")
    end = desk.now.astimezone(IST).date()
    start = end - timedelta(days=days - 1)
    settings = await desk.db.get(LeadDeskSettings, desk.tenant_id)
    config: dict[str, Any] = dict((settings.config if settings else None) or {})
    accounts = await google_sources(desk)
    live = [source for source in accounts if source.active]

    spent: list[Spent] = [
        Spent("meta", item.campaign_id, item.campaign_name, item.currency, float(item.spend))
        for item in await meta_spend.report(desk.db, desk.tenant_id, start=start, end=end)
        if item.spend > 0
    ]
    reads: list[google_spend.Kept] = []
    for source in live:
        kept = google_spend.read(source.config or {}, start=start, end=end)
        reads.append(kept)
        spent += [
            Spent("google", item.campaign_id, item.name, item.currency, item.cost)
            for item in kept.campaigns
        ]

    # ----- the leads of these days, each to its platform and campaign
    journey = await journeys.read(desk.db, desk.tenant_id)
    names = Names.of(spent)
    leads = (
        await desk.db.execute(
            select(
                Lead.id,
                Lead.source,
                Lead.stage,
                Lead.outcome_reason,
                Lead.payload["meta"].label("meta"),
                Lead.payload["google_ads"].label("google"),
                Lead.payload["attribution"].label("attribution"),
            )
            .where(
                Lead.tenant_id == desk.tenant_id,
                datetime.combine(start, time.min, tzinfo=IST) <= ARRIVED,
                datetime.combine(end + timedelta(days=1), time.min, tzinfo=IST) > ARRIVED,
                Lead.pipeline.is_distinct_from(HISTORY),
                or_(
                    Lead.source == "meta",
                    Lead.payload["google_ads"].as_string().is_not(None),
                    Lead.payload["attribution"].as_string().is_not(None),
                ),
                *await desk.real_leads(),
            )
            .order_by(ARRIVED.desc())
            .limit(MAX_LEADS)
        )
    ).all()
    placed = {
        row.id: found
        for row in leads
        if (
            found := place(
                row.source,
                meta_part=row.meta,
                google_part=row.google,
                attribution=row.attribution,
                names=names,
            )
        )
        is not None
    }
    good = await _good_leads(desk, journey, list(placed))
    whole: dict[Platform, Tally] = {"meta": Tally(), "google": Tally()}
    unnamed: dict[Platform, Tally] = {"meta": Tally(), "google": Tally()}
    by_key = {item.key: item for item in spent}
    for row in leads:
        found = placed.get(row.id)
        if found is None:
            continue
        platform, campaign_id = found
        junk = row.stage == "junk" or (
            row.stage == "lost" and row.outcome_reason in reports.NOT_A_DEAL
        )
        facts = {
            "good": not junk and (row.id in good or row.stage == "won"),
            "sale": row.stage == "won",
            "worked": row.stage != "new",
        }
        whole[platform].add(**facts)
        item = by_key.get(f"{platform}:{campaign_id}")
        if item is None:
            unnamed[platform].add(**facts)
        else:
            item.tally.add(**facts)

    # ----- the platforms
    state = meta_spend.sync_state(config)
    meta_problem = state["error"] or (
        "Continue with Meta again and allow your ads: Sales XRay can't see what they cost."
        if state["needs_ads_read"]
        else None
    )
    google_problem = next((item.error for item in reads if item.error), None)
    google_reads = [item.at for item in reads if item.at is not None]
    told: dict[Platform, dict[str, Any]] = {
        "meta": {
            "state": "off" if meta.config() is None else "on" if state["connected"] else "connect",
            "read_at": state["synced_at"],
            "problem": meta_problem if state["connected"] else None,
            "teaches": mapping.read(config, "meta").ready,
        },
        "google": {
            "state": "off"
            if google_ads_api.config() is None
            else "on"
            if live
            else "choose"
            if accounts
            else "connect",
            "account": google_ads_api.account_of(live[0].config or {}).name
            if len(live) == 1
            else None,
            "read_at": min(google_reads, default=None),
            "problem": google_problem,
            "teaches": mapping.read(config, "google_ads").ready,
        },
    }
    platforms: list[PlatformView] = []
    both: tuple[Platform, Platform] = ("meta", "google")
    for platform in both:
        sums: dict[str, float] = {}
        for item in spent:
            if item.platform == platform:
                sums[item.currency] = round(sums.get(item.currency, 0) + item.amount, 2)
        platforms.append(
            PlatformView(
                platform=platform,
                spend=[Money(currency=key, amount=value) for key, value in sorted(sums.items())],
                unnamed=unnamed[platform].leads,
                **told[platform],
                **_numbers(whole[platform], next(iter(sums.values())) if len(sums) == 1 else None),
            )
        )

    # ----- the sentence: campaigns paid in the currency most money went in
    money: dict[str, float] = {}
    for item in spent:
        money[item.currency] = money.get(item.currency, 0) + item.amount
    currency = max(money, key=lambda key: money[key], default=None)
    advice = ad_advice.advise(
        [
            ad_advice.Row(
                item.key,
                item.amount,
                item.tally.leads,
                item.tally.good,
                item.tally.sales,
                item.tally.worked,
                item.platform,
            )
            for item in spent
            if item.currency == currency and item.campaign_id != google_spend.REST
        ],
        [
            ad_advice.Row(key, 0, tally.leads, tally.good, tally.sales, tally.worked, key)
            for key, tally in unnamed.items()
        ],
    )
    return Board(
        days=days,
        start=start,
        end=end,
        advice=AdviceView(
            kind=advice.kind,
            stop=advice.stop,
            feed=advice.feed,
            leads=advice.leads,
            good=advice.good,
            untouched=advice.untouched,
            needed=advice.needed,
        ),
        currency=currency,
        platforms=platforms,
        campaigns=[
            CampaignView(
                key=item.key,
                platform=item.platform,
                name=item.name,
                spend=Money(currency=item.currency, amount=round(item.amount, 2)),
                **_numbers(item.tally, item.amount),
            )
            for item in sorted(spent, key=lambda item: (-item.amount, item.name))
        ],
    )
