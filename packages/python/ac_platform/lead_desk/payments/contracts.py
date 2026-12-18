"""What the payment screens, the API, the CLI and AI apps send and get."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, Field

from ac_platform.lead_desk.contracts import DEAL_AMOUNT_MAX, SCHEMA, Command, Model
from ac_platform.lead_desk.payments.rule import WonNeeds

Method = Literal["upi", "bank", "cash", "cheque", "card", "other"]
View = Literal["all", "waiting", "no_lead"]


class PaymentView(Model):
    payment_id: UUID
    lead_id: UUID | None
    lead_name: str | None
    # confirmed: Razorpay said so, or an owner, admin or manager saw the money.
    # waiting: someone says it was paid; nobody has checked. rejected: it wasn't.
    status: Literal["waiting", "confirmed", "rejected"]
    confirmed_by: Literal["razorpay", "person"] | None
    amount: str
    amount_minor: int
    refunded_minor: int
    currency: str
    method: str
    reference: str | None
    razorpay_payment_id: str | None
    paid_at: AwareDatetime
    test: bool
    matched_by: str | None
    # Who paid, masked; only on a payment that has no lead yet.
    payer: str | None
    note: str | None
    reported_by: str | None
    decided_by: str | None
    can_decide: bool


class LeadPayments(Model):
    """A lead's money: what is confirmed (less refunds), and each payment, newest first."""

    paid: bool
    received_minor: int
    received: str
    waiting: int
    rows: tuple[PaymentView, ...]
    # Won is refused for this person until a payment is confirmed.
    won_locked: bool


class PaymentsPage(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    payments: tuple[PaymentView, ...]
    next_offset: int | None
    waiting: int
    no_lead: int


class AccountView(Model):
    account_id: UUID
    mode: Literal["live", "test"]
    url: str
    razorpay_account: str | None
    connected_at: AwareDatetime
    # None until Razorpay has sent something signed with the right secret.
    last_event_at: AwareDatetime | None


class PaymentSettings(Model):
    schema_: Literal["lead-desk/1"] = Field(SCHEMA, alias="schema")
    revision: int
    won_needs: WonNeeds
    auto_won: bool
    min_amount: int
    accounts: tuple[AccountView, ...]
    can_change: bool
    # Whether this server can keep the webhook's secret.
    can_connect: bool


class Connected(Model):
    """The one answer that shows the secret."""

    account: AccountView
    secret: str
    events: tuple[str, ...]


class SaveRules(Command):
    expected_revision: int = Field(ge=0)
    won_needs: WonNeeds
    auto_won: bool
    min_amount: int = Field(ge=1, le=DEAL_AMOUNT_MAX)


class Connect(Command):
    mode: Literal["live", "test"] = "live"


class RecordPayment(Command):
    """Money someone says a lead paid. An owner, admin or manager recording it has seen it;
    anyone else's waits for one of them."""

    command_id: UUID
    # Rupees, with paise if any: "199" or "199.50".
    amount: str = Field(pattern=r"^[0-9]{1,12}(\.[0-9]{1,2})?$")
    method: Method = "upi"
    reference: str | None = Field(default=None, max_length=60)
    paid_at: AwareDatetime | None = None
    note: str | None = Field(default=None, max_length=500)


class DecidePayment(Command):
    decision: Literal["confirm", "reject"]
    note: str | None = Field(default=None, max_length=500)


class LinkPayment(Command):
    lead_id: UUID
