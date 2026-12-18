"""When a lead may be marked Won (owner, 19 Dec 2026): the workspace decides whether Won
needs money that has really arrived, for apps or for everyone.

``before_won`` is asked before every move to Won: the stage sheet, the board, the after-call
answer, the API, the CLI and AI apps all come through it. Imports of old leads don't (a
person says where their past deals stood); an app's import does (lead_desk/intake.py).
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final, Literal, cast
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.contracts import DEAL_AMOUNT_MAX, PaymentsLine
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.payments.models import LeadPayment

if TYPE_CHECKING:
    from ac_platform.lead_desk.models import Lead
    from ac_platform.lead_desk.store import LeadDesk

WonNeeds = Literal["nothing", "apps", "everyone"]
WON_NEEDS: Final[tuple[WonNeeds, ...]] = ("nothing", "apps", "everyone")
CONFIG: Final = "payments"
_RUPEE: Final = 100


class PaymentMissing(DeskError):
    """Won was asked for before the money was confirmed."""

    code = "payment_missing"


@dataclass(frozen=True, slots=True)
class Rules:
    """Until an owner chooses, nothing about Won changes."""

    won_needs: WonNeeds = "nothing"
    # A confirmed payment marks its lead Won by itself.
    auto_won: bool = False
    # What counts as a sale, in whole rupees (a small token alone may not).
    min_amount: int = 1

    def asks(self, *, app: bool) -> bool:
        return self.won_needs == "everyone" or (self.won_needs == "apps" and app)


def read_rules(config: Mapping[str, Any] | None) -> Rules:
    raw = (config or {}).get(CONFIG)
    raw = raw if isinstance(raw, Mapping) else {}
    least = raw.get("min_amount")
    return Rules(
        won_needs=cast(WonNeeds, raw["won_needs"])
        if raw.get("won_needs") in WON_NEEDS
        else "nothing",
        auto_won=raw.get("auto_won") is True,
        min_amount=least if type(least) is int and 1 <= least <= DEAL_AMOUNT_MAX else 1,
    )


async def rules(desk: LeadDesk) -> Rules:
    return read_rules((await desk.settings())[1])


async def received_minor(db: AsyncSession, tenant_id: UUID, lead_id: UUID) -> int:
    """Confirmed rupees (in paise) this lead has paid, less refunds; tests never count."""
    return int(
        await db.scalar(
            select(
                func.coalesce(func.sum(LeadPayment.amount_minor - LeadPayment.refunded_minor), 0)
            ).where(
                LeadPayment.tenant_id == tenant_id,
                LeadPayment.lead_id == lead_id,
                LeadPayment.status == "confirmed",
                LeadPayment.test.is_(False),
                LeadPayment.currency == "INR",
            )
        )
        or 0
    )


def rupees(minor: int) -> str:
    """₹1,23,456.50 the Indian way; paise only when there are any."""
    whole, paise = divmod(minor, _RUPEE)
    text = str(whole)
    head, tail = text[:-3], text[-3:]
    while len(head) > 2:
        tail = f"{head[-2:]},{tail}"
        head = head[:-2]
    return f"₹{f'{head},{tail}' if head else tail}{f'.{paise:02d}' if paise else ''}"


async def before_won(desk: LeadDesk, lead: Lead, amount: int | None, *, app: bool) -> int | None:
    """What the deal was worth, once this lead may be marked Won; else the refusal.

    The confirmed money is the amount when none was given. An app under the rule can't
    claim more than what arrived."""
    chosen = await rules(desk)
    received = await received_minor(desk.db, desk.tenant_id, lead.id)
    if chosen.asks(app=app):
        if received < chosen.min_amount * _RUPEE:
            so_far = f"{rupees(received)} is confirmed so far. " if received else ""
            least = (
                f" of {rupees(chosen.min_amount * _RUPEE)} or more" if chosen.min_amount > 1 else ""
            )
            raise PaymentMissing(
                422,
                f"{so_far}Won needs a confirmed payment{least} here. Record the payment on "
                "the lead, or wait for Razorpay to confirm it.",
            )
        if app and amount is not None and amount > received // _RUPEE:
            raise PaymentMissing(
                422, f"Only {rupees(received)} is confirmed for this lead, not ₹{amount:,}."
            )
    if amount is None and received >= _RUPEE:
        return min(received // _RUPEE, DEAL_AMOUNT_MAX)
    return amount


async def locked(desk: LeadDesk, lead: Lead, *, app: bool = False) -> bool:
    """Whether Won is refused for this lead now, so a screen can say so before it's asked."""
    chosen = await rules(desk)
    return chosen.asks(app=app) and (
        await received_minor(desk.db, desk.tenant_id, lead.id) < chosen.min_amount * _RUPEE
    )


async def line(desk: LeadDesk, lead: Lead) -> PaymentsLine | None:
    """The lead page's one line of money, or None when there is nothing to say."""
    count, waiting = (
        await desk.db.execute(
            select(func.count(), func.count().filter(LeadPayment.status == "waiting")).where(
                LeadPayment.tenant_id == desk.tenant_id, LeadPayment.lead_id == lead.id
            )
        )
    ).one()
    chosen = await rules(desk)
    received = await received_minor(desk.db, desk.tenant_id, lead.id) if count else 0
    short = lead.stage != "won" and chosen.asks(app=False) and received < chosen.min_amount * _RUPEE
    if not count and not short:
        return None
    return PaymentsLine(
        received_minor=max(received, 0), count=count, waiting=waiting, won_locked=short
    )
