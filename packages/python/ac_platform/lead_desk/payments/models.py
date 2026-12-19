"""Where a lead's money is kept (migration 0177)."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Index,
    String,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from ac_platform.db.base import Base


class LeadPaymentAccount(Base):
    """A workspace's Razorpay account, heard through its signed webhook only. No Razorpay
    key is ever kept here, so Sales XRay can't move, take or return money. ``secret`` is the
    webhook's signing secret, sealed (AES-GCM, bound to this row and organisation)."""

    __tablename__ = "lead_desk_payment_accounts"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name="fk_lead_desk_payment_account_tenant"
        ),
        ForeignKeyConstraint(
            ["created_by_person_id"], ["persons.id"], name="fk_lead_desk_payment_account_person"
        ),
        CheckConstraint("provider IN ('razorpay')", name="provider"),
        CheckConstraint("mode IN ('live', 'test')", name="mode"),
        Index(
            "uq_lead_desk_payment_account_on",
            "tenant_id",
            "provider",
            "mode",
            unique=True,
            postgresql_where=text("revoked_at IS NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    provider: Mapped[str] = mapped_column(String(16))
    # "test" is Razorpay's Test mode: its payments show as tests and never count.
    mode: Mapped[str] = mapped_column(String(8))
    secret: Mapped[dict[str, Any]] = mapped_column(JSON)
    # Razorpay's own name for the account ("acc_..."), from its first message.
    provider_account: Mapped[str | None] = mapped_column(String(40), nullable=True)
    created_by_person_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_event_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadPayment(Base):
    """One payment. Razorpay's are confirmed by Razorpay's signature. One a person or an app
    tells us about waits until an owner, admin or manager has seen the money."""

    __tablename__ = "lead_desk_payments"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_payment_tenant"),
        ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_lead_desk_payment_lead",
        ),
        ForeignKeyConstraint(
            ["account_id"], ["lead_desk_payment_accounts.id"], name="fk_lead_desk_payment_account"
        ),
        ForeignKeyConstraint(
            ["reported_by_person_id"], ["persons.id"], name="fk_lead_desk_payment_reporter"
        ),
        ForeignKeyConstraint(
            ["decided_by_person_id"], ["persons.id"], name="fk_lead_desk_payment_decider"
        ),
        CheckConstraint("provider IN ('razorpay', 'person')", name="provider"),
        CheckConstraint("status IN ('waiting', 'confirmed', 'rejected')", name="status"),
        CheckConstraint("amount_minor BETWEEN 1 AND 100000000000000", name="amount"),
        CheckConstraint("refunded_minor BETWEEN 0 AND amount_minor", name="refunded"),
        CheckConstraint("length(currency) = 3 AND currency = upper(currency)", name="currency"),
        CheckConstraint(
            "(provider = 'razorpay') = (provider_payment_id IS NOT NULL)", name="provider_id"
        ),
        Index(
            "uq_lead_desk_payment_provider",
            "tenant_id",
            "provider_payment_id",
            unique=True,
            postgresql_where=text("provider_payment_id IS NOT NULL"),
        ),
        # A bank reference (UTR) pays once, unless the earlier claim was turned down.
        Index(
            "uq_lead_desk_payment_reference",
            "tenant_id",
            "reference",
            unique=True,
            postgresql_where=text("reference IS NOT NULL AND status <> 'rejected'"),
        ),
        Index(
            "uq_lead_desk_payment_command",
            "tenant_id",
            "command_id",
            unique=True,
            postgresql_where=text("command_id IS NOT NULL"),
        ),
        Index("ix_lead_desk_payment_lead", "tenant_id", "lead_id"),
        Index("ix_lead_desk_payment_recent", "tenant_id", "paid_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    account_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    provider: Mapped[str] = mapped_column(String(16))
    test: Mapped[bool] = mapped_column(Boolean)
    status: Mapped[str] = mapped_column(String(12))
    provider_payment_id: Mapped[str | None] = mapped_column(String(60), nullable=True)
    # The bank's own reference (UTR or RRN), upper case.
    reference: Mapped[str | None] = mapped_column(String(60), nullable=True)
    method: Mapped[str] = mapped_column(String(16))
    currency: Mapped[str] = mapped_column(String(3))
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    refunded_minor: Mapped[int] = mapped_column(BigInteger)
    paid_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Who paid, as Razorpay says it: how a payment with no lead finds one.
    payer_phone: Mapped[str | None] = mapped_column(String(20), nullable=True)
    payer_email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    # How it found its lead: link (the payment named it), phone, email, person, or
    # "deleted": its lead was deleted for good, and the money record stays without it.
    matched_by: Mapped[str | None] = mapped_column(String(12), nullable=True)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    reported_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    # The app or API key that reported it, as the person sees it; and its own id.
    reported_by_app: Mapped[str | None] = mapped_column(String(80), nullable=True)
    reported_by_door: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    decided_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    command_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
