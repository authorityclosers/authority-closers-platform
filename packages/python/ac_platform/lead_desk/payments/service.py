"""Payments as the Lead Desk keeps them: Razorpay's own word through its signed webhook, a
person's after they saw the money, and an app's only as a claim that waits for one.

A payment finds its lead by what it names (a lead id, or the lead's own ``external_id``, in
its notes, the link's reference or the order's receipt), else by the payer's phone, else by
an email only one lead has. One that finds none waits in "No lead yet" for a manager. A
confirmed payment marks its lead Won by itself when the workspace wants that (rule.py).
"""

from __future__ import annotations

import secrets
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID, uuid4

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.audit.service import append_audit_event
from ac_platform.lead_desk.contracts import DEAL_AMOUNT_MAX
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import transitions
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.payments import razorpay, rule
from ac_platform.lead_desk.payments.contracts import (
    AccountView,
    Connected,
    DecidePayment,
    LeadPayments,
    PaymentSettings,
    PaymentsPage,
    PaymentView,
    RecordPayment,
    SaveRules,
    View,
)
from ac_platform.lead_desk.payments.models import LeadPayment, LeadPaymentAccount

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

PAGE: Final = 50
# Payments one app or key may tell us about in a day.
REPORTS_A_DAY: Final = 200
DELETED: Final = "deleted"
# The boxes to tick on Razorpay's Webhooks page.
EVENTS: Final = ("payment.captured", "payment_link.paid", "order.paid", "refund.processed")
PATH: Final = "/v1/lead-desk/payments/razorpay/"
METHOD_WORDS: Final = {
    "upi": "UPI",
    "bank": "bank transfer",
    "cash": "cash",
    "cheque": "cheque",
    "card": "card",
    "netbanking": "net banking",
    "wallet": "wallet",
    "emi": "EMI",
    "paylater": "pay later",
}


class NoAccount(LookupError):
    """No such connected account here."""


# ----- the webhook's secret ------------------------------------------------------------------


def _seal(key: bytes, account_id: UUID, tenant_id: UUID, secret: str) -> dict[str, str]:
    from ac_platform.lead_desk.connectors import meta

    return meta.seal(key, secret, page_id=f"payments:{tenant_id}:{account_id}")


def _unseal(key: bytes, row: LeadPaymentAccount) -> str:
    from ac_platform.lead_desk.connectors import meta

    return meta.unseal(key, row.secret, page_id=f"payments:{row.tenant_id}:{row.id}")


# ----- Razorpay's word -----------------------------------------------------------------------


async def receive(
    sessions: async_sessionmaker[AsyncSession],
    account_id: UUID,
    raw: bytes,
    signature: str | None,
    *,
    key: bytes | None,
    now: datetime,
) -> str:
    """One webhook: kept once, whatever Razorpay sends again. What happened, in a word."""
    from ac_platform.lead_desk.store import LeadDesk, Viewer

    async with sessions() as db, db.begin():
        account = await db.scalar(
            select(LeadPaymentAccount).where(
                LeadPaymentAccount.id == account_id, LeadPaymentAccount.revoked_at.is_(None)
            )
        )
        if account is None or key is None:
            raise NoAccount
        if not razorpay.signed(_unseal(key, account), raw, signature):
            raise razorpay.BadSignature
        # One at a time from here: the same payment comes as several events at once.
        await db.refresh(account, with_for_update=True)
        if account.revoked_at is not None:
            raise NoAccount
        account.last_event_at = now
        paid = razorpay.read(raw)
        if paid is None:
            return "ignored"
        account.provider_account = paid.account or account.provider_account
        desk = LeadDesk(db, Viewer(UUID(int=0), account.tenant_id, "", "Razorpay"), now=now)
        row = await _kept(desk, account, paid)
        refunded_before = row.refunded_minor
        row.refunded_minor = max(row.refunded_minor, paid.refunded_minor)
        row.updated_at = now
        new_lead: Lead | None = None
        if row.lead_id is None and row.matched_by is None:
            new_lead, how = await _find_lead(desk, paid)
            if new_lead is not None:
                row.lead_id, row.matched_by = new_lead.id, how
        await db.flush()
        if new_lead is not None:
            await _arrived(desk, row, actor=None)
        if row.refunded_minor > refunded_before and row.lead_id is not None:
            lead = await db.get(Lead, row.lead_id, with_for_update=True)
            if lead is not None:
                _note(desk, lead, _refund_words(row), actor=None)
        return "matched" if row.lead_id is not None else "no_lead"


async def _kept(desk: LeadDesk, account: LeadPaymentAccount, paid: razorpay.Paid) -> LeadPayment:
    """This payment's row: the one kept before, the claim it proves, or a new one."""
    row: LeadPayment | None = await desk.db.scalar(
        select(LeadPayment)
        .where(
            LeadPayment.tenant_id == desk.tenant_id,
            LeadPayment.provider_payment_id == paid.payment_id,
        )
        .with_for_update()
    )
    if row is not None:
        return row
    test = account.mode == "test"
    reference = None if test else paid.reference
    # Whoever told us first may have given the bank's reference or Razorpay's own id.
    told = [] if test else [name for name in (reference, paid.payment_id.upper()) if name]
    if told:
        claims = (
            await desk.db.scalars(
                select(LeadPayment)
                .where(
                    LeadPayment.tenant_id == desk.tenant_id,
                    LeadPayment.reference.in_(told),
                    LeadPayment.status != "rejected",
                )
                .order_by(LeadPayment.created_at)
                .with_for_update()
            )
        ).all()
        claim = next((item for item in claims if item.reference != reference), None) or next(
            iter(claims), None
        )
        if (
            claim is not None
            and claim.provider == "person"
            and claim.amount_minor == paid.amount_minor
            and claim.currency == paid.currency
        ):
            # Someone told us first, with the bank's reference: Razorpay now proves it.
            was = claim.status
            claim.provider, claim.provider_payment_id = "razorpay", paid.payment_id
            claim.account_id, claim.status = account.id, "confirmed"
            claim.method, claim.paid_at = paid.method, paid.paid_at
            if not any(item.reference == reference for item in claims):
                claim.reference = reference
            await desk.db.flush()
            if was == "waiting" and claim.lead_id is not None:
                await _arrived(desk, claim, actor=None)
            return claim
        if any(item.reference == reference for item in claims):
            reference = None  # The same reference on another payment: kept without it.
    row = LeadPayment(
        id=uuid4(),
        tenant_id=desk.tenant_id,
        lead_id=None,
        account_id=account.id,
        provider="razorpay",
        test=test,
        status="confirmed",
        provider_payment_id=paid.payment_id,
        reference=reference,
        method=paid.method,
        currency=paid.currency,
        amount_minor=paid.amount_minor,
        refunded_minor=0,
        paid_at=paid.paid_at,
        payer_phone=paid.phone,
        payer_email=paid.email,
        created_at=desk.now,
        updated_at=desk.now,
    )
    desk.db.add(row)
    return row


async def _find_lead(desk: LeadDesk, paid: razorpay.Paid) -> tuple[Lead | None, str | None]:
    for name in paid.names:
        try:
            where: Any = Lead.id == UUID(name)
        except ValueError:
            # The id the lead was added with: one at a time, or in an import.
            where = Lead.source_ref.in_((f"api:{name}", f"ref:{name}"))
        lead = await _one(desk, where)
        if lead is not None:
            return lead, "link"
    if paid.phone is not None:
        lead = await _one(desk, Lead.phone == paid.phone)
        if lead is not None:
            return lead, "phone"
    if paid.email is not None:
        lead = await _one(desk, func.lower(Lead.email) == paid.email)
        if lead is not None:
            return lead, "email"
    return None, None


async def _one(desk: LeadDesk, where: Any) -> Lead | None:
    """The one lead this says, followed to the lead it was merged into; none when several."""
    rows = (
        await desk.db.scalars(select(Lead).where(Lead.tenant_id == desk.tenant_id, where).limit(5))
    ).all()
    found = {lead.id: lead for lead in [await desk._live(row) for row in rows]}
    return next(iter(found.values())) if len(found) == 1 else None


# ----- what a confirmed payment does ----------------------------------------------------------


def _words(row: LeadPayment) -> str:
    how = METHOD_WORDS.get(row.method)
    ref = row.provider_payment_id or row.reference
    amount = money(row.amount_minor, row.currency)
    via = "Razorpay" if row.provider == "razorpay" else "checked by a person"
    test = "Test payment, not real money: " if row.test else "Payment confirmed: "
    return f"{test}{amount}" + "".join(f" · {part}" for part in (via, how, ref) if part)


def _refund_words(row: LeadPayment) -> str:
    return (
        f"Refunded: {money(row.refunded_minor, row.currency)} of "
        f"{money(row.amount_minor, row.currency)} · Razorpay · {row.provider_payment_id}"
    )


def money(minor: int, currency: str) -> str:
    if currency == "INR":
        return rule.rupees(minor)
    return f"{currency} {Decimal(minor) / 100:,.2f}"


def _note(desk: LeadDesk, lead: Lead, words: str, *, actor: UUID | None) -> None:
    lead.updated_at = desk.now
    desk._event(lead, "note", {"note": words, "payment": True}, actor=actor)


async def _arrived(desk: LeadDesk, row: LeadPayment, *, actor: UUID | None) -> None:
    """A confirmed payment reached its lead: the history says so, and the lead is Won when
    the workspace wants that and the money is enough."""
    lead = await desk.db.scalar(
        select(Lead)
        .where(Lead.tenant_id == desk.tenant_id, Lead.id == row.lead_id)
        .with_for_update()
    )
    if lead is None:
        return
    words = _words(row)
    chosen = await rule.rules(desk)
    received = await rule.received_minor(desk.db, desk.tenant_id, lead.id)
    if (
        row.test
        or not chosen.auto_won
        or lead.stage == "won"
        or lead.binned_at is not None
        or received < chosen.min_amount * 100
        or received < 100
    ):
        _note(desk, lead, words, actor=actor)
        return
    journey = await desk._labels(journeys.pipeline_of(lead))
    target = next((stage for stage in journey.live if stage.kind == "won"), None)
    if target is None:
        _note(desk, lead, words, actor=actor)
        return
    desk._move(
        lead,
        journey,
        transitions.forced(journey, journey.resolve(lead.stage, lead.step), target),
        source="payment",
        via="payment",
        note=words,
        amount=min(received // 100, DEAL_AMOUNT_MAX),
        actor=actor,
    )


# ----- people and apps ------------------------------------------------------------------------


def _manager(desk: LeadDesk) -> None:
    if not desk.viewer.can_manage:
        raise DeskError(403, "Owners, admins and managers check payments.")


def minor(amount: str) -> int:
    value = int(Decimal(amount) * 100)
    if not 1 <= value <= DEAL_AMOUNT_MAX * 100:
        raise DeskError(422, "Give the amount in rupees, more than 0.")
    return value


async def by_command(desk: LeadDesk, command_id: UUID) -> LeadPayment | None:
    """The payment this request already recorded, if it came before."""
    row: LeadPayment | None = await desk.db.scalar(
        select(LeadPayment).where(
            LeadPayment.tenant_id == desk.tenant_id, LeadPayment.command_id == command_id
        )
    )
    return row


async def record(
    desk: LeadDesk,
    lead_id: UUID,
    command: RecordPayment,
    *,
    app: str | None = None,
    door: UUID | None = None,
) -> LeadPayment:
    """Money someone says a lead paid. A manager's own is confirmed; an app's never is."""
    seen = await by_command(desk, command.command_id)
    if seen is not None:
        if seen.lead_id != lead_id:
            raise DeskError(409, "That request was already used for another payment.")
        return seen
    lead = await desk._lead(lead_id, lock=True)
    if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
        raise DeskError(403, "Only the lead's owner or a manager can record a payment.")
    if door is not None:
        sent = await desk.db.scalar(
            select(func.count())
            .select_from(LeadPayment)
            .where(
                LeadPayment.tenant_id == desk.tenant_id,
                LeadPayment.reported_by_door == door,
                LeadPayment.created_at > desk.now - timedelta(days=1),
            )
        )
        if (sent or 0) >= REPORTS_A_DAY:
            raise DeskError(429, f"This app sent {REPORTS_A_DAY} payments in the last 24 hours.")
    at = command.paid_at or desk.now
    if at > desk.now + timedelta(minutes=5):
        raise DeskError(422, "Give the day it was paid, not a later one.")
    reference = None
    if command.reference:
        reference = razorpay.clean_reference(command.reference)
        if reference is None:
            raise DeskError(422, "That isn't a bank reference (UTR). Check it and try again.")
        proved = await _razorpay_row(desk, reference, minor(command.amount))
        if proved is not None:
            # Razorpay already told us about this very payment; now we know whose it is.
            proved.lead_id, proved.matched_by = lead.id, "person"
            proved.command_id, proved.updated_at = command.command_id, desk.now
            await desk.db.flush()
            await _arrived(desk, proved, actor=desk.viewer.person_id)
            await desk.db.flush()
            return proved
        await _unused(desk, reference)
    confirmed = app is None and desk.viewer.can_manage
    row = LeadPayment(
        id=uuid4(),
        tenant_id=desk.tenant_id,
        lead_id=lead.id,
        provider="person",
        test=False,
        status="confirmed" if confirmed else "waiting",
        reference=reference,
        method=command.method,
        currency="INR",
        amount_minor=minor(command.amount),
        refunded_minor=0,
        paid_at=at,
        matched_by="person",
        note=command.note or None,
        reported_by_person_id=desk.viewer.person_id,
        reported_by_app=app[:80] if app else None,
        reported_by_door=door,
        decided_by_person_id=desk.viewer.person_id if confirmed else None,
        decided_at=desk.now if confirmed else None,
        command_id=command.command_id,
        created_at=desk.now,
        updated_at=desk.now,
    )
    desk.db.add(row)
    await desk.db.flush()
    if confirmed:
        await _arrived(desk, row, actor=desk.viewer.person_id)
    else:
        who = app or desk.viewer.name
        _note(
            desk,
            lead,
            f"{who} says {money(row.amount_minor, 'INR')} was paid. Waiting for a check.",
            actor=desk.viewer.person_id,
        )
    await desk.db.flush()
    return row


async def _razorpay_row(desk: LeadDesk, reference: str, amount: int) -> LeadPayment | None:
    """Razorpay's payment with this bank reference or id and amount that has no lead yet."""
    row: LeadPayment | None = await desk.db.scalar(
        select(LeadPayment)
        .where(
            LeadPayment.tenant_id == desk.tenant_id,
            LeadPayment.provider == "razorpay",
            LeadPayment.test.is_(False),
            LeadPayment.lead_id.is_(None),
            LeadPayment.matched_by.is_(None),
            LeadPayment.amount_minor == amount,
            LeadPayment.currency == "INR",
            or_(
                LeadPayment.reference == reference,
                func.upper(LeadPayment.provider_payment_id) == reference,
            ),
        )
        .with_for_update()
    )
    return row


async def _unused(desk: LeadDesk, reference: str) -> None:
    """A bank reference, or a Razorpay payment id, is one payment: never a second sale."""
    used = await desk.db.scalar(
        select(LeadPayment.id).where(
            LeadPayment.tenant_id == desk.tenant_id,
            LeadPayment.status != "rejected",
            or_(
                LeadPayment.reference == reference,
                func.upper(LeadPayment.provider_payment_id) == reference,
            ),
        )
    )
    if used is not None:
        raise DeskError(409, "This payment is recorded already.")


async def _payment(desk: LeadDesk, payment_id: UUID) -> LeadPayment:
    row: LeadPayment | None = await desk.db.scalar(
        select(LeadPayment)
        .where(LeadPayment.tenant_id == desk.tenant_id, LeadPayment.id == payment_id)
        .with_for_update()
    )
    if row is None:
        raise DeskError(404, "This payment isn't here.")
    return row


async def decide(desk: LeadDesk, payment_id: UUID, command: DecidePayment) -> LeadPayment:
    """A manager saw the money, or it never came. Razorpay's own word isn't changed here."""
    _manager(desk)
    row = await _payment(desk, payment_id)
    if row.provider == "razorpay":
        raise DeskError(409, "Razorpay confirmed this one. Refund it in Razorpay instead.")
    wanted = "confirmed" if command.decision == "confirm" else "rejected"
    if row.status == wanted:
        return row
    if row.status == "rejected" and row.reference is not None:
        await _unused(desk, row.reference)
    row.status = wanted
    row.decided_by_person_id, row.decided_at = desk.viewer.person_id, desk.now
    row.updated_at = desk.now
    row.note = command.note or row.note
    await desk.db.flush()
    if row.lead_id is not None:
        if wanted == "confirmed":
            await _arrived(desk, row, actor=desk.viewer.person_id)
        else:
            lead = await desk.db.get(Lead, row.lead_id, with_for_update=True)
            if lead is not None:
                said = f": {command.note}" if command.note else ""
                _note(
                    desk,
                    lead,
                    f"Payment of {money(row.amount_minor, row.currency)} not found{said}",
                    actor=desk.viewer.person_id,
                )
    await _audit(desk, f"lead_payment.{wanted}", row.id, {"lead_id": str(row.lead_id)})
    await desk.db.flush()
    return row


async def link(desk: LeadDesk, payment_id: UUID, lead_id: UUID) -> LeadPayment:
    """A manager says whose payment this is."""
    _manager(desk)
    row = await _payment(desk, payment_id)
    if row.matched_by == DELETED:
        raise DeskError(409, "This payment's lead was deleted.")
    if row.lead_id == lead_id:
        return row
    lead = await desk._lead(lead_id)
    before = row.lead_id
    if before is not None:
        old = await desk.db.get(Lead, before, with_for_update=True)
        if old is not None:
            _note(
                desk,
                old,
                f"Payment of {money(row.amount_minor, row.currency)} moved to another lead",
                actor=desk.viewer.person_id,
            )
    row.lead_id, row.matched_by, row.updated_at = lead.id, "person", desk.now
    await desk.db.flush()
    if row.status == "confirmed":
        await _arrived(desk, row, actor=desk.viewer.person_id)
    await _audit(
        desk,
        "lead_payment.linked",
        row.id,
        {"lead_id": str(lead.id), "from": str(before) if before else None},
    )
    await desk.db.flush()
    return row


def _masked(row: LeadPayment) -> str | None:
    if row.payer_phone:
        return f"•••• {row.payer_phone[-4:]}"
    if row.payer_email:
        name, _, host = row.payer_email.partition("@")
        return f"{name[:2]}•••@{host}"
    return None


async def views(desk: LeadDesk, rows: Sequence[LeadPayment]) -> tuple[PaymentView, ...]:
    people = {row.reported_by_person_id for row in rows} | {
        row.decided_by_person_id for row in rows
    }
    names = await desk._names([person for person in people if person is not None])
    ids = {row.lead_id for row in rows if row.lead_id is not None}
    leads: dict[UUID, str] = {}
    if ids:
        found = await desk.db.execute(
            select(Lead.id, Lead.name).where(Lead.tenant_id == desk.tenant_id, Lead.id.in_(ids))
        )
        leads = {lead_id: name for lead_id, name in found.all()}

    def who(person: UUID | None) -> str | None:
        return names.get(person) if person is not None else None

    return tuple(
        PaymentView(
            payment_id=row.id,
            lead_id=row.lead_id,
            lead_name=leads.get(row.lead_id) if row.lead_id else None,
            status=row.status,
            confirmed_by=None
            if row.status != "confirmed"
            else "razorpay"
            if row.provider == "razorpay"
            else "person",
            amount=f"{Decimal(row.amount_minor) / 100:.2f}",
            amount_minor=row.amount_minor,
            refunded_minor=row.refunded_minor,
            currency=row.currency,
            method=row.method,
            reference=row.reference,
            razorpay_payment_id=row.provider_payment_id,
            paid_at=row.paid_at,
            test=row.test,
            matched_by=row.matched_by,
            payer=_masked(row) if row.lead_id is None and desk.viewer.can_manage else None,
            note=row.note,
            reported_by=row.reported_by_app or who(row.reported_by_person_id),
            decided_by=who(row.decided_by_person_id),
            can_decide=desk.viewer.can_manage and row.provider == "person",
        )
        for row in rows
    )


async def for_lead(desk: LeadDesk, lead: Lead, *, app: bool = False) -> LeadPayments:
    rows = (
        await desk.db.scalars(
            select(LeadPayment)
            .where(LeadPayment.tenant_id == desk.tenant_id, LeadPayment.lead_id == lead.id)
            .order_by(LeadPayment.paid_at.desc(), LeadPayment.id)
            .limit(PAGE)
        )
    ).all()
    chosen = await rule.rules(desk)
    received = await rule.received_minor(desk.db, desk.tenant_id, lead.id) if rows else 0
    enough = received >= chosen.min_amount * 100
    return LeadPayments(
        paid=enough,
        received_minor=received,
        received=f"{Decimal(received) / 100:.2f}",
        waiting=sum(row.status == "waiting" for row in rows),
        rows=await views(desk, rows),
        won_locked=chosen.asks(app=app) and not enough,
    )


async def page(desk: LeadDesk, view: View = "all", offset: int = 0) -> PaymentsPage:
    _manager(desk)
    mine = LeadPayment.tenant_id == desk.tenant_id
    waiting = (mine, LeadPayment.status == "waiting")
    no_lead = (
        mine,
        LeadPayment.lead_id.is_(None),
        LeadPayment.matched_by.is_(None),
        LeadPayment.status == "confirmed",
    )
    where = {"all": (mine,), "waiting": waiting, "no_lead": no_lead}[view]
    rows = (
        await desk.db.scalars(
            select(LeadPayment)
            .where(*where)
            .order_by(LeadPayment.paid_at.desc(), LeadPayment.id)
            .offset(offset)
            .limit(PAGE + 1)
        )
    ).all()

    async def count(*these: Any) -> int:
        return int(
            await desk.db.scalar(select(func.count()).select_from(LeadPayment).where(*these)) or 0
        )

    return PaymentsPage(
        schema="lead-desk/1",
        payments=await views(desk, rows[:PAGE]),
        next_offset=offset + PAGE if len(rows) > PAGE else None,
        waiting=await count(*waiting),
        no_lead=await count(*no_lead),
    )


# ----- settings and the account -----------------------------------------------------------------


def _account(row: LeadPaymentAccount, app_url: str) -> AccountView:
    return AccountView(
        account_id=row.id,
        mode=row.mode,
        url=f"{app_url.rstrip('/')}{PATH}{row.id}",
        razorpay_account=row.provider_account,
        connected_at=row.created_at,
        last_event_at=row.last_event_at,
    )


async def _accounts(desk: LeadDesk) -> Sequence[LeadPaymentAccount]:
    return (
        await desk.db.scalars(
            select(LeadPaymentAccount)
            .where(
                LeadPaymentAccount.tenant_id == desk.tenant_id,
                LeadPaymentAccount.revoked_at.is_(None),
            )
            .order_by(LeadPaymentAccount.mode)
        )
    ).all()


async def settings(desk: LeadDesk, *, app_url: str, can_connect: bool) -> PaymentSettings:
    _manager(desk)
    revision, config = await desk.settings()
    chosen = rule.read_rules(config)
    return PaymentSettings(
        schema="lead-desk/1",
        revision=revision,
        won_needs=chosen.won_needs,
        auto_won=chosen.auto_won,
        min_amount=chosen.min_amount,
        accounts=tuple(_account(row, app_url) for row in await _accounts(desk)),
        can_change=desk.viewer.can_delete,
        can_connect=can_connect,
    )


def _owner(desk: LeadDesk) -> None:
    if not desk.viewer.can_delete:
        raise DeskError(403, "Only owners and admins change payment settings.")


async def save_rules(desk: LeadDesk, command: SaveRules) -> None:
    _owner(desk)
    row = await desk.settings_for_edit()
    if row.revision != command.expected_revision and not (
        command.expected_revision == 0 and row.revision == 1 and not row.config
    ):
        raise DeskError(409, "Someone changed these settings. Reload and try again.")
    chosen = {
        "won_needs": command.won_needs,
        "auto_won": command.auto_won,
        "min_amount": command.min_amount,
    }
    before = (row.config or {}).get(rule.CONFIG)
    row.config = {**(row.config or {}), rule.CONFIG: chosen}
    row.revision += 1
    row.updated_by_person_id, row.updated_at = desk.viewer.person_id, desk.now
    await _audit(desk, "lead_payment.rules", desk.tenant_id, {"before": before, "after": chosen})
    await desk.db.flush()


async def connect(desk: LeadDesk, mode: str, *, key: bytes, app_url: str) -> Connected:
    """A new address and secret for Razorpay's Webhooks page. One per mode: connecting
    again replaces the earlier one, which stops working at once."""
    _owner(desk)
    await desk.settings_for_edit()  # one change at a time
    for old in await _accounts(desk):
        if old.mode == mode:
            old.revoked_at = desk.now
    await desk.db.flush()
    secret = f"sxpay_{secrets.token_urlsafe(32)}"
    account_id = uuid4()
    row = LeadPaymentAccount(
        id=account_id,
        tenant_id=desk.tenant_id,
        provider="razorpay",
        mode=mode,
        secret=_seal(key, account_id, desk.tenant_id, secret),
        created_by_person_id=desk.viewer.person_id,
        created_at=desk.now,
    )
    desk.db.add(row)
    await _audit(desk, "lead_payment.connected", account_id, {"mode": mode})
    await desk.db.flush()
    return Connected(account=_account(row, app_url), secret=secret, events=EVENTS)


async def disconnect(desk: LeadDesk, account_id: UUID) -> None:
    _owner(desk)
    row = next((item for item in await _accounts(desk) if item.id == account_id), None)
    if row is None:
        raise DeskError(404, "This account isn't connected.")
    row.revoked_at = desk.now
    await _audit(desk, "lead_payment.disconnected", account_id, {"mode": row.mode})
    await desk.db.flush()


async def _audit(
    desk: LeadDesk, action: str, resource_id: UUID, payload: Mapping[str, Any]
) -> None:
    await append_audit_event(
        desk.db,
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        action=action,
        resource_type="lead_payment",
        resource_id=resource_id,
        payload=dict(payload),
        session_id=desk.viewer.session_id,
        now=desk.now,
    )
