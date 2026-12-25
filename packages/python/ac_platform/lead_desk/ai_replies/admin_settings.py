"""AI replies' Admin settings for one environment: the switch, the model and the cap.

Owner rules (19 Oct 2026, through the orchestrator):

- Every AI provider and its key is chosen in Admin; the key itself stays in Infisical
  and only the AI replies runner (inside ``infisical run``, like the call data engine)
  ever sees it. The API never holds a model key.
- With a Claude key (``claude_key``) Claude writes the replies and Google stands in; without
  one Google answers alone (25 Dec 2026).
- Lead messages go to the provider only while this environment's switch is on (Admin,
  audited, with the provider and model shown).
- Beside that cap for everybody together, one company never uses more than its own
  (``company_cap``), and one chat gets at most ``CHAT_DAY`` automatic messages a day.
- Days and months are India's.
- The cap is a one-click dial: presets (₹100, ₹300, ₹400) or a custom amount, per day,
  per month, or for good. At the cap automatic replies wait ("waiting for budget"),
  suggestions stop, the owner gets one alert, and "Raise and resume" in Admin restarts
  them.

Settings are saved as revisions (``lead_desk_ai_settings``, newest wins), like
``call_data_settings``. Spend is the list-price estimate of each reply
(``lead_desk_ai_replies.cost_inr``), never a charge.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, time
from decimal import Decimal
from typing import Any, Final
from uuid import UUID, uuid4

from sqlalchemy import Numeric, String, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.models import AuditEvent
from ac_platform.call_data import settings as model_menu
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import LeadAiReply, LeadAiSettings

PROVIDERS: Final[tuple[str, ...]] = ("gemini",)  # who answers without a Claude key
# Claude's models, for chats only: the calls' menu (``call_data.settings``) doesn't have them.
CLAUDE: Final[dict[str, str]] = {
    "claude-haiku-5-5": "Claude Haiku 5.5",
    "claude-sonnet-5-6": "Claude Sonnet 5.6",
}
THINKING: Final[tuple[str, ...]] = ("low", "medium", "high")
# How a reply's ``usage_ref`` says which levels were asked: "asked:everyday=...;hard=...".
ASKED: Final[str] = "asked:"
HARD: Final[str] = "hard="
PRESETS: Final[tuple[int, ...]] = (100, 300, 400)
PERIODS: Final[tuple[str, ...]] = ("daily", "monthly", "lifetime")
MAX_CAP: Final[int] = 50_000
CHAT_DAY: Final[int] = 12  # automatic messages in one chat a day, whatever sent them


class SettingsError(ValueError):
    """Settings that can't be saved; ``code`` says which part."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _models(provider: str) -> list[str]:
    return [name for name, item in model_menu.MODELS.items() if item.provider == provider]


def company_of(model: str) -> str | None:
    """Whose model it is: Anthropic's, one of the calls' menu, or nobody's we know."""
    if model in CLAUDE:
        return "anthropic"
    item = model_menu.MODELS.get(model)
    return item.provider if item is not None and item.provider in PROVIDERS else None


def reply_models() -> list[dict[str, str]]:
    """Every model that may write a reply, for Admin's two levels."""
    google = [item for item in model_menu.MODELS.values() if item.provider in PROVIDERS]
    return [
        *({"provider": "anthropic", "model": m, "label": label} for m, label in CLAUDE.items()),
        *({"provider": i.provider, "model": i.model, "label": i.label} for i in google),
    ]


DEFAULTS: Final[dict[str, Any]] = {
    "enabled": False,
    # Google's model: it answers alone while there is no Claude key, and stands in when
    # Claude doesn't answer.
    "provider": "gemini",
    "model": _models("gemini")[0],
    "cap_inr": 100,
    "period": "daily",
    # One company's part of the cap, in rupees; None: half of it (``company_cap``).
    "company_cap_inr": None,
    # With a Claude key: the everyday model, and the stronger one for hard chats
    # (``levels``), each with how much it thinks first; at most ``hard_share`` of the last
    # hundred answers are the stronger one's.
    "everyday_model": "claude-haiku-5-5",
    "everyday_thinking": "low",
    "hard_model": "claude-sonnet-5-6",
    "hard_thinking": "medium",
    "hard_share": 5,
}
# What an older Admin page doesn't send is kept as saved, never reset.
KEPT: Final[tuple[str, ...]] = (
    "company_cap_inr",
    "everyday_model",
    "everyday_thinking",
    "hard_model",
    "hard_thinking",
    "hard_share",
)


def validate(raw: Mapping[str, Any]) -> dict[str, Any]:
    """The settings to save, complete and checked."""
    merged = {**DEFAULTS, **{key: raw[key] for key in DEFAULTS if key in raw}}
    if not isinstance(merged["enabled"], bool):
        raise SettingsError("enabled")
    if merged["provider"] not in PROVIDERS:
        raise SettingsError("provider")
    if merged["model"] not in _models(merged["provider"]):
        raise SettingsError("model")
    cap = merged["cap_inr"]
    if not isinstance(cap, int) or isinstance(cap, bool) or not 0 <= cap <= MAX_CAP:
        raise SettingsError("cap_inr")
    own = merged["company_cap_inr"]
    if own is not None and (
        not isinstance(own, int) or isinstance(own, bool) or not 0 <= own <= MAX_CAP
    ):
        raise SettingsError("company_cap_inr")
    if merged["period"] not in PERIODS:
        raise SettingsError("period")
    for level in ("everyday", "hard"):
        if company_of(str(merged[f"{level}_model"])) is None:
            raise SettingsError(f"{level}_model")
        if merged[f"{level}_thinking"] not in THINKING:
            raise SettingsError(f"{level}_thinking")
    share = merged["hard_share"]
    if not isinstance(share, int) or isinstance(share, bool) or not 0 <= share <= 100:
        raise SettingsError("hard_share")
    return merged


def raise_to(cap: int) -> int:
    """The next one-click cap above ``cap``: the next preset, else ₹100 more."""
    for preset in PRESETS:
        if preset > cap:
            return preset
    return min(MAX_CAP, cap + 100)


def company_cap(config: Mapping[str, Any]) -> int:
    """What one company may use of the cap: its own figure, or half of it, never more."""
    whole = int(config.get("cap_inr") or 0)
    own = config.get("company_cap_inr")
    return min(whole, (whole + 1) // 2 if own is None else int(own))


def period_start(period: str, now: datetime) -> datetime | None:
    """Where this period's spend is counted from, in India's time (None: for good)."""
    day = now.astimezone(IST).date()
    if period == "daily":
        return datetime.combine(day, time.min, tzinfo=IST)
    if period == "monthly":
        return datetime.combine(day.replace(day=1), time.min, tzinfo=IST)
    return None


def period_key(period: str, now: datetime) -> str:
    """One owner alert per period: the day, the month, or once."""
    day = now.astimezone(IST).date()
    return (
        day.isoformat()
        if period == "daily"
        else day.isoformat()[:7]
        if period == "monthly"
        else "lifetime"
    )


async def read(db: AsyncSession) -> tuple[dict[str, Any], int | None]:
    """This environment's settings and their revision (None: never saved, defaults)."""
    row = await db.scalar(select(LeadAiSettings).order_by(LeadAiSettings.revision.desc()).limit(1))
    if row is None:
        return dict(DEFAULTS), None
    try:
        return validate(row.config or {}), row.revision
    except SettingsError:
        return dict(DEFAULTS), row.revision


async def save(
    db: AsyncSession, config: Mapping[str, Any], *, person_id: UUID | None, now: datetime
) -> int:
    current = await db.scalar(select(func.max(LeadAiSettings.revision)))
    revision = int(current or 0) + 1
    db.add(
        LeadAiSettings(
            id=uuid4(),
            revision=revision,
            config=validate(config),
            created_by_person_id=person_id,
            created_at=now,
        )
    )
    await db.flush()
    return revision


async def spent(
    db: AsyncSession, config: Mapping[str, Any], now: datetime, *, tenant_id: UUID | None = None
) -> Decimal:
    """This period's AI reply spend across organisations, or one's (list-price estimates)."""
    start = period_start(str(config.get("period") or "daily"), now)
    settled_cost = (
        select(cast(AuditEvent.payload["cost_inr"].as_string(), Numeric(30, 10)))
        .where(
            AuditEvent.tenant_id == LeadAiReply.tenant_id,
            AuditEvent.resource_type == "lead_ai_reply",
            AuditEvent.resource_id == cast(LeadAiReply.id, String),
            AuditEvent.action == "lead.ai_route_settled",
            AuditEvent.payload["usage_ref"].as_string() == LeadAiReply.usage_ref,
        )
        .order_by(AuditEvent.sequence_no)
        .limit(1)
        .scalar_subquery()
    )
    query = select(func.coalesce(func.sum(func.coalesce(settled_cost, LeadAiReply.cost_inr)), 0))
    if tenant_id is not None:
        query = query.where(LeadAiReply.tenant_id == tenant_id)
    if start is not None:
        reserved_at = (
            select(AuditEvent.occurred_at)
            .where(
                AuditEvent.tenant_id == LeadAiReply.tenant_id,
                AuditEvent.resource_type == "lead_ai_reply",
                AuditEvent.resource_id == cast(LeadAiReply.id, String),
                AuditEvent.action == "lead.ai_route_reserved",
                AuditEvent.payload["usage_ref"].as_string() == LeadAiReply.usage_ref,
            )
            .order_by(AuditEvent.sequence_no)
            .limit(1)
            .scalar_subquery()
        )
        query = query.where(func.coalesce(reserved_at, LeadAiReply.created_at) >= start)
    return Decimal(await db.scalar(query) or 0)


async def capped(db: AsyncSession, config: Mapping[str, Any], now: datetime) -> bool:
    return await spent(db, config, now) >= Decimal(int(config.get("cap_inr") or 0))


async def company_capped(
    db: AsyncSession, config: Mapping[str, Any], now: datetime, tenant_id: UUID
) -> bool:
    """This company used its part, whatever the others have left."""
    used = await spent(db, config, now, tenant_id=tenant_id)
    return used >= Decimal(company_cap(config))


async def room(
    db: AsyncSession, config: Mapping[str, Any], now: datetime, tenant_id: UUID
) -> Decimal:
    """The rupees left for this company now: of its own part, and of everybody's cap."""
    whole = Decimal(int(config.get("cap_inr") or 0)) - await spent(db, config, now)
    own = Decimal(company_cap(config)) - await spent(db, config, now, tenant_id=tenant_id)
    return max(Decimal(0), min(whole, own))


async def share_left(db: AsyncSession, config: Mapping[str, Any]) -> bool:
    """Whether one more answer of the stronger model keeps it within its share of a hundred."""
    share = int(config.get("hard_share") or 0)
    if share <= 0:
        return False
    last = (
        select(LeadAiReply.usage_ref)
        .where(LeadAiReply.usage_ref.startswith(ASKED))
        .order_by(LeadAiReply.created_at.desc())
        .limit(99)
        .subquery()
    )
    used = await db.scalar(
        select(func.count()).select_from(last).where(last.c.usage_ref.contains(HARD))
    )
    return int(used or 0) < share


async def queue(db: AsyncSession) -> dict[str, int]:
    """Replies still to answer: queued for the runner, or waiting for budget."""
    counts = {"queued": 0, "waiting": 0}
    rows = await db.execute(
        select(LeadAiReply.outcome, func.count())
        .where(LeadAiReply.outcome.in_(tuple(counts)))
        .group_by(LeadAiReply.outcome)
    )
    for outcome, count in rows.all():
        counts[str(outcome)] = int(count)
    return counts
