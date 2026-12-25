"""A hard monthly limit, in rupees, on what one WhatsApp number's messages cost.

A manager sets it (``change``); without one nothing here holds a message back. With one,
``place`` stands before every message: under a lock for this number it counts what the month's
messages cost so far, and only when this one still fits is it stored, before Meta is asked. The
next sender counts it, so two at the same moment never share the last place. The lock covers
the count and the stored row, never the call to Meta.

The figures are our estimate, made to be at or above Meta's bill:

- every message counts from the moment it is on its way, also a reply Meta may give for free;
- what failed or was refused gives its money back, but a message nobody knows the end of (a
  restart cut it off, Meta didn't answer) stays counted;
- a template we no longer know counts as an offer, the dearest kind, and what went out while
  Meta called it an offer stays one; a number outside India counts at one price above any
  country's;
- 18% GST is in.

Messages typed in the WhatsApp Business app on the phone cost nothing and are not counted.
Money is kept in millionths of a rupee, so nothing is lost in rounding.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.models import (
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.store import DeskError, LeadDesk
from ac_platform.lead_desk.whatsapp import cloud, dispatch

KEY: Final = "monthly_limit"
WAS_OFFER: Final = "was_offer"  # templates Meta calls something cheaper since: until when
RUPEE: Final = 1_000_000  # the unit here: a millionth of a rupee
MOST: Final = 1_000_000  # rupees a month; more is a slip of the finger
NEAR: Final = 80  # per cent used: the settings say so

# An ESTIMATE, not Meta's bill. Meta's INR prices for a message to India, without tax, as public
# pages report its card from October 2026 (looked up 24 Dec 2026). Check them when Meta changes
# its card, and keep them at or above it.
PRICES_FROM: Final = "2026-10-01"
PRICES: Final[dict[str, int]] = {
    "marketing": 863_100,
    "utility": 115_000,
    "authentication": 115_000,
    "service": 115_000,  # the first 1,000 a month are free at Meta; counted all the same
}
# Any other country: about twice the dearest price found for one (under 14 rupees).
ABROAD: Final = 25 * RUPEE
GST_PERCENT: Final = 18

REACHED: Final = "This month's WhatsApp limit is reached."
CHANGED: Final = "The monthly limit was changed just now. Send it again."

_HELD: Final = "whatsapp_budget_held"


class LimitReached(cloud.WhatsAppError):
    """The month's limit has no room for this message."""

    def __init__(self) -> None:
        super().__init__(REACHED)


# ----- prices and the month -------------------------------------------------------------------


def price(category: str | None, wa_id: str) -> int:
    """What one message counts for, GST included."""
    if wa_id.startswith("91"):
        net = PRICES.get((category or "").lower(), max(PRICES.values()))
    else:
        net = ABROAD
    return -(-net * (100 + GST_PERCENT) // 100)


def fits(used: int, cost: int, limit: int | None) -> bool:
    """``limit`` in rupees: exactly at it still fits."""
    return limit is None or used + cost <= limit * RUPEE


def rupees(amount: int) -> float:
    """For a screen: rounded up to a paisa, so never less than what is counted."""
    return -(-amount // 10_000) / 100


def month_start(at: datetime) -> datetime:
    """When this calendar month began where the company works (as its work hours)."""
    local = at.astimezone(work_hours.IST)
    return local.replace(day=1, hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)


def setting(config: object) -> dict[str, Any]:
    raw = config.get(KEY) if isinstance(config, Mapping) else None
    raw = raw if isinstance(raw, Mapping) else {}
    amount, revision = raw.get("rupees"), raw.get("revision")
    return {
        "limit": amount if type(amount) is int and amount > 0 else None,
        "revision": revision if type(revision) is int and revision >= 0 else 0,
    }


def _was_offer(config: object) -> list[tuple[str, str, datetime]]:
    raw = config.get(WAS_OFFER) if isinstance(config, Mapping) else None
    return [
        (str(name), str(language), datetime.fromisoformat(until))
        for name, language, until in (raw if isinstance(raw, list) else [])
    ]


async def keep_price(
    db: AsyncSession,
    row: LeadWhatsAppNumber | LeadWhatsAppTemplate,
    templates: Iterable[tuple[str, str]],
    *,
    now: datetime,
) -> None:
    """Meta calls these templates something cheaper than an offer now: what went out before
    keeps its price, on every number of the account."""
    for number in (
        await db.scalars(
            select(LeadWhatsAppNumber)
            .where(
                LeadWhatsAppNumber.tenant_id == row.tenant_id,
                LeadWhatsAppNumber.waba_id == row.waba_id,
                LeadWhatsAppNumber.status == "active",
            )
            .order_by(LeadWhatsAppNumber.id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
    ).all():
        kept = {(name, language): until for name, language, until in _was_offer(number.config)}
        kept |= dict.fromkeys(templates, now)
        number.config = {
            **(number.config or {}),
            WAS_OFFER: [
                [name, language, until.isoformat()]
                for (name, language), until in sorted(kept.items())
                if until > now - timedelta(days=62)
            ],
        }
    await db.flush()


# ----- what the month cost so far -------------------------------------------------------------


async def used(db: AsyncSession, row: LeadWhatsAppNumber, at: datetime) -> int:
    """What this number's messages of the month count for. The number is Meta's: taken off
    and connected again in between, it is still the same one."""
    from ac_platform.lead_desk.whatsapp import inbox

    message = LeadWhatsAppMessage
    offers = [
        and_(
            message.template_name == name,
            message.template_language == language,
            message.created_at < until,
        )
        for name, language, until in _was_offer(await _config(db, row))
        if until > month_start(at)
    ]
    category = LeadWhatsAppTemplate.category
    unclear = or_(
        message.error_code == inbox.INTERRUPTED,
        message.error_title.in_((cloud.NO_ANSWER, cloud.NOT_TAKEN)),
    )
    from_the_phone = and_(
        message.sent_by_person_id.is_(None), message.auto.is_(None), message.meta_time.is_not(None)
    )
    counted = (
        select(
            message.kind.label("kind"),
            (case((or_(*offers), "MARKETING"), else_=category) if offers else category).label(
                "category"
            ),
            message.wa_id.startswith("91").label("india"),
        )
        .select_from(message)
        .join(LeadWhatsAppNumber, LeadWhatsAppNumber.id == message.number_id)
        .outerjoin(
            LeadWhatsAppTemplate,
            and_(
                LeadWhatsAppTemplate.tenant_id == message.tenant_id,
                LeadWhatsAppTemplate.waba_id == LeadWhatsAppNumber.waba_id,
                LeadWhatsAppTemplate.name == message.template_name,
                LeadWhatsAppTemplate.language == message.template_language,
            ),
        )
        .where(
            message.tenant_id == row.tenant_id,
            LeadWhatsAppNumber.phone_number_id == row.phone_number_id,
            message.direction == "out",
            message.created_at >= month_start(at),
            or_(message.status != "failed", unclear),
            ~from_the_phone,
        )
        .subquery()
    ).c
    rows = await db.execute(
        select(counted.kind, counted.category, counted.india, func.count()).group_by(
            counted.kind, counted.category, counted.india
        )
    )
    return sum(
        count * price(category if kind == "template" else "service", "91" if india else "")
        for kind, category, india, count in rows.tuples()
    )


async def _category(db: AsyncSession, row: LeadWhatsAppNumber, name: str, language: str) -> Any:
    return await db.scalar(
        select(LeadWhatsAppTemplate.category).where(
            LeadWhatsAppTemplate.tenant_id == row.tenant_id,
            LeadWhatsAppTemplate.waba_id == row.waba_id,
            LeadWhatsAppTemplate.name == name,
            LeadWhatsAppTemplate.language == language,
        )
    )


async def template_cost(
    db: AsyncSession, row: LeadWhatsAppNumber, name: str, language: str, people: Iterable[str]
) -> int:
    """One template to these WhatsApp ids."""
    category = await _category(db, row, name, language)
    return sum(price(category, wa_id) for wa_id in people)


@dataclass(frozen=True, slots=True)
class Month:
    limit: int | None
    used: int
    revision: int

    def takes(self, cost: int) -> bool:
        return fits(self.used, cost, self.limit)

    @property
    def left(self) -> int | None:
        return None if self.limit is None else max(0, self.limit * RUPEE - self.used)

    @property
    def near(self) -> bool:
        return self.limit is not None and self.used * 100 >= self.limit * RUPEE * NEAR

    @property
    def full(self) -> bool:
        """Not even the cheapest message fits."""
        return not self.takes(min(price(kind, "91") for kind in PRICES))


async def month(db: AsyncSession, row: LeadWhatsAppNumber, at: datetime) -> Month:
    now = setting(row.config)
    return Month(now["limit"], await used(db, row, at), now["revision"])


# ----- before a message leaves ----------------------------------------------------------------


async def _config(db: AsyncSession, row: LeadWhatsAppNumber) -> Any:
    # Past the identity map, as dispatch.guard: a manager may have saved since.
    return await db.scalar(select(LeadWhatsAppNumber.config).where(LeadWhatsAppNumber.id == row.id))


async def _count_and_store(
    db: AsyncSession,
    row: LeadWhatsAppNumber,
    message: LeadWhatsAppMessage,
    *,
    sender: AsyncSession,
) -> bool:
    """In ``db``'s transaction, to be committed before Meta is asked. False: this message is
    on record already. ``sender``'s eyes do the counting: they also see what the sender itself
    sent before a limit was set and hasn't committed yet."""
    await db.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(f"whatsapp-limit:{row.tenant_id}:{row.phone_number_id}", 0)
            )
        )
    )
    if await db.scalar(select(LeadWhatsAppMessage.id).where(LeadWhatsAppMessage.id == message.id)):
        return False
    # A long send keeps the time it began at; the month it counts in is the one it leaves in.
    message.created_at = max(message.created_at, datetime.now(UTC))
    limit = setting(await _config(db, row))["limit"]
    category = (
        await _category(db, row, message.template_name or "", message.template_language or "")
        if message.kind == "template"
        else "service"
    )
    so_far = await used(sender, row, message.created_at)
    if not fits(so_far, price(category, message.wa_id), limit):
        raise LimitReached
    db.add(message)
    await db.flush()
    return True


async def place(
    db: AsyncSession,
    row: LeadWhatsAppNumber,
    message: LeadWhatsAppMessage,
    *,
    automatic: bool,
    commits: bool = False,
) -> Literal["held", "seen"] | None:
    """Give this message its place in the month, stored as "queued", or raise LimitReached.

    None: no limit is set (or the send controls refuse it anyway): the caller stores it as
    always. "seen": it is on record already. ``commits``: the caller commits ``db`` before Meta
    is asked (a sender working through a list); otherwise the row goes in by a transaction of
    its own, for the others to count while this one is still open."""
    config = await _config(db, row)
    if setting(config)["limit"] is None:
        return None
    try:
        dispatch.check(config, to=message.wa_id, automatic=automatic)
    except cloud.WhatsAppError:
        return None  # dispatch.guard says why
    bind = getattr(db, "bind", None)
    if commits or not isinstance(bind, AsyncEngine):
        stored = await _count_and_store(db, row, message, sender=db)
    else:
        async with AsyncSession(bind, expire_on_commit=False) as own, own.begin():
            stored = await _count_and_store(own, row, message, sender=db)
        if stored:
            db.add(message)  # the stored row, from here on this transaction's
    if not stored:
        return "seen"
    db.info.setdefault(_HELD, set()).add(message.id)
    return "held"


async def store(
    db: AsyncSession,
    row: LeadWhatsAppNumber,
    message: LeadWhatsAppMessage,
    *,
    automatic: bool,
    commits: bool = False,
) -> LimitReached | None:
    """Put a new message on record, in its place when there is a limit. The answer is why it
    may not leave: the caller keeps it as failed, with that reason."""
    try:
        if await place(db, row, message, automatic=automatic, commits=commits) is None:
            db.add(message)
    except LimitReached as error:
        db.add(message)
        return error
    return None


def check(db: AsyncSession, config: object, message_id: UUID | None) -> None:
    """The last look (dispatch.guard): under a limit only a message with a place leaves."""
    if setting(config)["limit"] is not None and message_id not in db.info.get(_HELD, ()):
        raise cloud.WhatsAppError(CHANGED)


async def release(db: AsyncSession, message: LeadWhatsAppMessage, why: str) -> None:
    """A held message that never left, while ``db`` is about to be rolled back: it keeps the
    reason and gives its money back."""
    if message.id not in db.info.get(_HELD, ()) or not isinstance(db.bind, AsyncEngine):
        return
    async with AsyncSession(db.bind) as own, own.begin():
        kept = await own.get(LeadWhatsAppMessage, message.id)
        if kept is not None and kept.status == "queued":
            kept.status, kept.status_at = "failed", datetime.now(UTC)
            kept.error_code, kept.error_title = "refused", why[:200]


# ----- setting it -----------------------------------------------------------------------------


async def change(
    desk: LeadDesk, number_id: UUID, *, limit: int | None, revision: int, command_id: UUID
) -> LeadWhatsAppNumber:
    """A manager sets the month's limit in whole rupees, or takes it off (None)."""
    desk._require_manager()
    if limit is not None and (type(limit) is not int or not 1 <= limit <= MOST):
        raise DeskError(422, f"Choose a limit from ₹1 to ₹{MOST:,}, or no limit.")
    row = await desk.db.scalar(
        select(LeadWhatsAppNumber)
        .where(
            LeadWhatsAppNumber.id == number_id,
            LeadWhatsAppNumber.tenant_id == desk.tenant_id,
            LeadWhatsAppNumber.status == "active",
        )
        # As dispatch.change: writers wait for each other, not for a message's number FK.
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise DeskError(404, "That WhatsApp number isn't connected here.")
    raw = dict(row.config or {})
    before = setting(raw)
    stored = raw.get(KEY)
    stored = stored if isinstance(stored, dict) else {}
    if stored.get("command_id") == str(command_id):
        if stored.get("rupees") != limit:
            raise DeskError(409, "That save request was already used. Refresh and try again.")
        return row
    if before["revision"] != revision:
        raise DeskError(409, "The limit changed. Refresh before saving.")
    raw[KEY] = {
        "rupees": limit,
        "revision": revision + 1,
        "command_id": str(command_id),
        "changed_by": str(desk.viewer.person_id),
        "changed_at": desk.now.isoformat(),
    }
    row.config = raw
    row.updated_at = desk.now
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        session_id=desk.viewer.session_id,
        action="whatsapp.monthly_limit.changed",
        resource_type="whatsapp_number",
        resource_id=row.id,
        payload={
            "before_rupees": before["limit"],
            "rupees": limit,
            "revision": revision + 1,
            "command_id": str(command_id),
        },
        reason="budget",
        now=desk.now,
    )
    await desk.db.flush()
    return row


async def carried(db: AsyncSession, tenant_id: UUID, phone_number_id: str) -> dict[str, Any]:
    """What a number had before it was taken off here: connecting it again keeps its limit and
    what its month cost."""
    config = await db.scalar(
        select(LeadWhatsAppNumber.config)
        .where(
            LeadWhatsAppNumber.tenant_id == tenant_id,
            LeadWhatsAppNumber.phone_number_id == phone_number_id,
        )
        .order_by(LeadWhatsAppNumber.created_at.desc())
        .limit(1)
    )
    config = config if isinstance(config, Mapping) else {}
    return {key: config[key] for key in (KEY, WAS_OFFER) if config.get(key)}
