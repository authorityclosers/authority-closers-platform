"""Lead Desk tables (migrations 20261016_0093 and 20261017_0095, owner order 16 Oct 2026).

A lead is a flexible record: ``payload`` keeps every field its source sent,
and the desk reads the few fields pulled out of it. ``LeadEvent`` rows are the
lead's history and are only ever added (supersede, never overwrite).
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
    Uuid,
    event,
    text,
)
from sqlalchemy.orm import Mapped, ORMExecuteState, Session, mapped_column
from sqlalchemy.sql.elements import conv

from ac_platform.db.base import Base


class LeadAvailability(Base):
    """Append-only availability decisions; the highest revision is current."""

    __tablename__ = "lead_desk_availability"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_availability_member",
        ),
        ForeignKeyConstraint(
            ["actor_person_id"],
            ["persons.id"],
            name="fk_lead_availability_actor",
        ),
        UniqueConstraint("tenant_id", "command_id", name="uq_lead_availability_command"),
        CheckConstraint("revision >= 1", name="lead_availability_revision"),
        CheckConstraint(
            "(status = 'available' AND starts_on IS NULL AND ends_on IS NULL AND reason IS NULL) "
            "OR (status = 'on_leave' AND starts_on IS NOT NULL "
            "AND (ends_on IS NULL OR ends_on >= starts_on))",
            name="lead_availability_dates",
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    person_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    status: Mapped[str] = mapped_column(String(16))
    starts_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    ends_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    actor_person_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Lead(Base):
    __tablename__ = "lead_desk_leads"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_lead_desk_lead_tenant"),
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_lead_tenant"),
        ForeignKeyConstraint(
            ["tenant_id", "owner_person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_lead_owner",
        ),
        CheckConstraint("revision >= 1", name="lead_desk_lead_revision"),
        CheckConstraint(
            "source IN ('manual', 'referral', 'csv', 'sheet', 'webhook', 'meta', 'synthetic')",
            name="lead_desk_lead_source",
        ),
        CheckConstraint(
            "stage IN ('new', 'not_connected', 'follow_up', 'interested', 'won', 'lost', 'junk')",
            name="lead_desk_lead_stage",
        ),
        # The Lost or Junk reason stays only while the lead is Lost or Junk (Lead OS).
        CheckConstraint(
            "outcome_reason IS NULL OR stage IN ('lost', 'junk')",
            name="lead_desk_lead_outcome_reason",
        ),
        CheckConstraint(
            "attempts >= 0 AND calls >= 0 AND repeats >= 0", name="lead_desk_lead_counts"
        ),
        CheckConstraint("length(trim(name)) > 0", name="lead_desk_lead_name"),
        CheckConstraint(
            "(owner_person_id IS NULL) = (assigned_at IS NULL)", name="lead_desk_lead_assignment"
        ),
        Index("ix_lead_desk_lead_owner", "tenant_id", "owner_person_id", "stage", "next_action_at"),
        Index("ix_lead_desk_lead_recent", "tenant_id", "created_at"),
        Index(
            "uq_lead_desk_lead_phone",
            "tenant_id",
            "phone",
            unique=True,
            postgresql_where=text("phone IS NOT NULL"),
        ),
        Index(
            "uq_lead_desk_lead_source_ref",
            "tenant_id",
            "source",
            "source_ref",
            unique=True,
            postgresql_where=text("source_ref IS NOT NULL"),
        ),
        # The Bin's leads, for its list and the 30-day purge (migration 0158).
        Index(
            "ix_lead_desk_lead_binned",
            "tenant_id",
            "binned_at",
            postgresql_where=text("binned_at IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    revision: Mapped[int] = mapped_column(Integer)
    source: Mapped[str] = mapped_column(String(16))
    source_ref: Mapped[str | None] = mapped_column(String(200), nullable=True)
    source_label: Mapped[str | None] = mapped_column(String(120), nullable=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)
    name: Mapped[str] = mapped_column(String(200))
    phone: Mapped[str | None] = mapped_column(String(20), nullable=True)
    email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    company: Mapped[str | None] = mapped_column(String(200), nullable=True)
    city: Mapped[str | None] = mapped_column(String(120), nullable=True)
    language: Mapped[str | None] = mapped_column(String(40), nullable=True)
    interest: Mapped[str | None] = mapped_column(String(200), nullable=True)
    stage: Mapped[str] = mapped_column(String(16))
    # The business's own stage a seller picked (0111); None: the business's
    # stage for this desk stage (lead_desk/journey/model.py).
    step: Mapped[str | None] = mapped_column(String(40), nullable=True)
    owner_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    owner_reason: Mapped[str | None] = mapped_column(String(300), nullable=True)
    assigned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    next_action_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    next_action_note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    last_result: Mapped[str | None] = mapped_column(String(24), nullable=True)
    first_contact_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_contact_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer)
    calls: Mapped[int] = mapped_column(Integer)
    repeats: Mapped[int] = mapped_column(Integer)
    last_submission_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    test_data: Mapped[bool] = mapped_column(Boolean)
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # When the person sent it (migration 0139), when that differs from when it was filed:
    # a Meta form's created_time, so an old lead brought in later counts as brought in,
    # not as new. Empty is "when it was filed" (store.ARRIVED reads both).
    received_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The phone alert already sent for this owner's assignment, and for this due
    # time (0095): each is sent once, and a new owner or a new time sends again.
    alerted_assigned_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    alerted_due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Which of the organisation's pipelines the lead is in (migration 0121): its
    # step is one of that pipeline's stages. Null (every lead from before) is "main".
    pipeline_key: Mapped[str | None] = mapped_column(String(40), nullable=True, default="main")
    # Lead OS (migration 0128): when the lead entered its current stage (its age there;
    # null for a lead not moved since), and why it is Lost or Junk (a reason key; its
    # history keeps every reason).
    stage_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    outcome_reason: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # Merged into another lead (duplicates, migration 0134): kept, shown as "Merged into …",
    # and opening it goes to that lead. Both null for a lead of its own.
    merged_into_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    merged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Live or cold (migration 0146, owner 30 Oct 2026): a bulk-uploaded list kept apart from
    # the leads worked every day. Null (every lead from before) is "live". Not pipeline_key,
    # which is the Lead OS pipeline the lead is in. No screen reads it yet.
    pipeline: Mapped[str | None] = mapped_column(String(8), nullable=True, default="live")
    # Archive and Bin (migration 0158, owner 16 Nov 2026; lead_desk/shelf.py). Archived: off
    # every work list and count, found by search and the Archived list, restorable. Binned:
    # deleted, restorable by owners and admins for 30 days, then purged. Null: on the desk.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    archived_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    binned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    binned_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)


class LeadEvent(Base):
    __tablename__ = "lead_desk_events"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_lead_desk_event_lead",
        ),
        CheckConstraint(
            "kind IN ('captured', 'repeat', 'assigned', 'reassigned', 'call', 'result', 'note',"
            " 'edited', 'message', 'scheduled', 'stage', 'meeting', 'suggestion', 'task',"
            " 'email')",
            name="lead_desk_event_kind",
        ),
        Index("ix_lead_desk_event_lead", "tenant_id", "lead_id", "created_at"),
        Index("ix_lead_desk_event_actor", "tenant_id", "actor_person_id", "created_at"),
        # A call's lead, by the call it recorded (migration 0122): the Calls list names it.
        Index(
            "ix_lead_desk_event_call_submission",
            "tenant_id",
            text("(data ->> 'submission_id')"),
            postgresql_where=text("kind = 'call'"),
        ),
        Index(
            "uq_lead_desk_event_command",
            "tenant_id",
            "command_id",
            unique=True,
            postgresql_where=text("command_id IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(24))
    actor_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    command_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadMeeting(Base):
    """A meeting or demo booked with a lead (Lead OS, migration 0128). The row is the
    meeting as it stands now; every change to it is a ``meeting`` event in the lead's
    history. A lead has one scheduled meeting at most: a postponed meeting moves, it
    is never booked twice."""

    __tablename__ = "lead_desk_meetings"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_lead_desk_meeting_lead",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "host_person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_meeting_host",
        ),
        CheckConstraint("revision >= 1", name="lead_desk_meeting_revision"),
        CheckConstraint(
            "status IN ('scheduled', 'done', 'missed', 'cancelled')",
            name="lead_desk_meeting_status",
        ),
        CheckConstraint(
            "mode IN ('zoom', 'google_meet', 'phone', 'in_person', 'other')",
            name="lead_desk_meeting_mode",
        ),
        CheckConstraint("duration_minutes BETWEEN 5 AND 480", name="lead_desk_meeting_duration"),
        CheckConstraint(
            "(status = 'scheduled') = (closed_at IS NULL)", name="lead_desk_meeting_closed"
        ),
        Index(
            "uq_lead_desk_meeting_open",
            "tenant_id",
            "lead_id",
            unique=True,
            postgresql_where=text("status = 'scheduled'"),
        ),
        Index(
            "ix_lead_desk_meeting_due",
            "tenant_id",
            "starts_at",
            postgresql_where=text("status = 'scheduled'"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    revision: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16))
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    duration_minutes: Mapped[int] = mapped_column(Integer)
    mode: Mapped[str] = mapped_column(String(16))
    link: Mapped[str | None] = mapped_column(String(500), nullable=True)
    location: Mapped[str | None] = mapped_column(String(300), nullable=True)
    agenda: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    outcome_note: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    host_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    # The start time a reminder already went for: a moved meeting reminds again.
    reminded_for: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The task this meeting belongs to (migration 0129): a meeting is a task of kind
    # "meeting", and keeps its own rules (one scheduled meeting per lead).
    task_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)


class LeadTask(Base):
    """What a seller must do for a lead, as it stands now (the work-memory engine,
    migration 0129; docs/product/lead-desk/work-memory-engine.md, 2.2). Every change to
    it is a ``task`` event in the lead's history. Its command id is unique in the
    workspace, so a retried command never makes a second task. A task of your own has no
    lead (migration 0147): it is on its owner's list, so it always has one."""

    __tablename__ = "lead_desk_tasks"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_lead_desk_task_tenant"),
        ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_lead_desk_task_lead",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "owner_person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_task_owner",
        ),
        CheckConstraint("revision >= 1", name="lead_desk_task_revision"),
        CheckConstraint(
            "kind IN ('call_back', 'whatsapp', 'email', 'send_file', 'meeting', 'other')",
            name="lead_desk_task_kind",
        ),
        CheckConstraint("status IN ('open', 'done', 'cancelled')", name="lead_desk_task_status"),
        CheckConstraint("(status = 'done') = (done_at IS NOT NULL)", name="lead_desk_task_done"),
        CheckConstraint("ends_at IS NULL OR ends_at > starts_at", name="lead_desk_task_ends"),
        CheckConstraint("snoozes >= 0 AND rollovers >= 0", name="lead_desk_task_moves"),
        CheckConstraint(
            "remind_before_minutes IS NULL OR remind_before_minutes BETWEEN 0 AND 1440",
            name="lead_desk_task_remind_before",
        ),
        CheckConstraint(
            # 'assistant': sent from ChatGPT, Claude, an API key or the CLI (0132).
            "source IN ('seller', 'after_call', 'note', 'message', 'commitment', 'report',"
            " 'meeting', 'adopted', 'rule', 'assistant')",
            name="lead_desk_task_source",
        ),
        CheckConstraint("length(trim(title)) > 0", name="lead_desk_task_title"),
        CheckConstraint(
            "lead_id IS NOT NULL OR owner_person_id IS NOT NULL",
            name="lead_desk_task_lead_or_owner",
        ),
        Index("uq_lead_desk_task_command", "tenant_id", "command_id", unique=True),
        Index(
            "ix_lead_desk_task_open",
            "tenant_id",
            "owner_person_id",
            "starts_at",
            postgresql_where=text("status = 'open'"),
        ),
        Index("ix_lead_desk_task_lead", "tenant_id", "lead_id", "status"),
        Index("ix_lead_desk_task_updated", "tenant_id", "updated_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    # Empty for a task of your own (migration 0147).
    lead_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    owner_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    revision: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(16))
    title: Mapped[str] = mapped_column(String(200))
    note: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    location: Mapped[str | None] = mapped_column(String(300), nullable=True)
    status: Mapped[str] = mapped_column(String(16))
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    done_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    original_due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    snoozes: Mapped[int] = mapped_column(Integer)
    rollovers: Mapped[int] = mapped_column(Integer)
    source: Mapped[str] = mapped_column(String(16))
    source_event_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    remind_before_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # When the change was made on the device (offline edits: the later one wins).
    client_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadTaskReminder(Base):
    """The reminder ledger (migration 0129): one row per task, kind and the due it is
    for. A sender records the row before it sends, so a reminder goes once."""

    __tablename__ = "lead_desk_task_reminders"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "task_id"],
            ["lead_desk_tasks.tenant_id", "lead_desk_tasks.id"],
            name="fk_lead_desk_task_reminder_task",
        ),
        CheckConstraint(
            "kind IN ('before', 'due', 'overdue')", name="lead_desk_task_reminder_kind"
        ),
        Index("uq_lead_desk_task_reminder", "task_id", "kind", "for_due_at", unique=True),
        Index("ix_lead_desk_task_reminder_task", "tenant_id", "task_id"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    task_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(16))
    for_due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    send_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    deferred: Mapped[bool] = mapped_column(Boolean)
    claimed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadTarget(Base):
    """A seller's daily or weekly target on one metric, from a day on (team engine,
    migration 0130; docs/product/lead-desk/team-engine.md, section 2). A new value is a new
    row that supersedes the old one from its day; a past day keeps the target it had."""

    __tablename__ = "lead_desk_targets"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_target_person",
        ),
        CheckConstraint("period IN ('day', 'week')", name="lead_desk_target_period"),
        CheckConstraint(
            "metric IN ('calls', 'connects', 'follow_ups', 'meetings')",
            name="lead_desk_target_metric",
        ),
        CheckConstraint("value BETWEEN 0 AND 10000", name="lead_desk_target_value"),
        Index("uq_lead_desk_target_command", "tenant_id", "command_id", unique=True),
        Index(
            "ix_lead_desk_target_person",
            "tenant_id",
            "person_id",
            "metric",
            "period",
            "effective_from",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    person_id: Mapped[UUID] = mapped_column(Uuid)
    period: Mapped[str] = mapped_column(String(8))
    metric: Mapped[str] = mapped_column(String(16))
    value: Mapped[int] = mapped_column(Integer)
    effective_from: Mapped[date] = mapped_column(Date)
    set_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadDealAmount(Base):
    """What a Won lead was worth (revenue targets, migration 0150): one row per move to Won,
    credited to the lead's owner, with the lead's side. A correction is a new row; the
    newest row per lead stands. A lead won before 0150 has none: its amount is not set."""

    __tablename__ = "lead_desk_deal_amounts"
    __table_args__ = (
        ForeignKeyConstraint(
            ["lead_id"], ["lead_desk_leads.id"], name="fk_lead_desk_deal_lead", ondelete="CASCADE"
        ),
        ForeignKeyConstraint(
            ["credited_person_id"], ["persons.id"], name="fk_lead_desk_deal_credited"
        ),
        ForeignKeyConstraint(["actor_person_id"], ["persons.id"], name="fk_lead_desk_deal_actor"),
        CheckConstraint("amount BETWEEN 1 AND 1000000000000", name="lead_desk_deal_amount"),
        CheckConstraint(
            "length(currency) = 3 AND currency = upper(currency)", name="lead_desk_deal_currency"
        ),
        CheckConstraint("side IN ('inbound', 'cold')", name="lead_desk_deal_side"),
        Index("ix_lead_desk_deal_won", "tenant_id", "won_at"),
        Index("ix_lead_desk_deal_lead", "tenant_id", "lead_id", "created_at"),
        Index(
            "uq_lead_desk_deal_command",
            "tenant_id",
            "command_id",
            unique=True,
            postgresql_where=text("command_id IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    event_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    amount: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(String(3))
    won_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    credited_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    side: Mapped[str] = mapped_column(String(8))
    actor_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    command_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadRevenueTarget(Base):
    """A monthly revenue target (migration 0150): the organisation's (no person) or a
    seller's. Append-only; the newest row per month and person stands, and 0 clears it."""

    __tablename__ = "lead_desk_revenue_targets"
    __table_args__ = (
        ForeignKeyConstraint(["person_id"], ["persons.id"], name="fk_lead_desk_rev_target_person"),
        ForeignKeyConstraint(
            ["set_by_person_id"], ["persons.id"], name="fk_lead_desk_rev_target_setter"
        ),
        CheckConstraint("amount BETWEEN 0 AND 1000000000000", name="lead_desk_rev_target_amount"),
        CheckConstraint(
            "length(currency) = 3 AND currency = upper(currency)",
            name="lead_desk_rev_target_currency",
        ),
        Index("ix_lead_desk_rev_target_month", "tenant_id", "month", "person_id", "created_at"),
        Index("uq_lead_desk_rev_target_command", "tenant_id", "command_id", unique=True),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    month: Mapped[date] = mapped_column(Date)
    person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    amount: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(String(3))
    set_by_person_id: Mapped[UUID] = mapped_column(Uuid)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadDigest(Base):
    """The digest and sweep ledger (demo notifications, migration 0137): one row per seller,
    kind and slot, written before the push is sent, so each goes once."""

    __tablename__ = "lead_desk_digests"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_digest_person",
        ),
        CheckConstraint("kind IN ('digest', 'sweep')", name="lead_desk_digest_kind"),
        Index("uq_lead_desk_digest_slot", "tenant_id", "person_id", "kind", "slot", unique=True),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    person_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(8))
    slot: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    counts: Mapped[dict[str, Any]] = mapped_column(JSON)
    claimed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadNudge(Base):
    """The nudge ledger (team engine, migration 0130): one row per seller and two-hour
    window of the work day, written before the push is sent, so a nudge goes once."""

    __tablename__ = "lead_desk_nudges"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_nudge_person",
        ),
        CheckConstraint("kind IN ('drift', 'idle')", name="lead_desk_nudge_kind"),
        Index("uq_lead_desk_nudge_window", "tenant_id", "person_id", "window_start", unique=True),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    person_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(8))
    window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    words: Mapped[str] = mapped_column(String(200))
    claimed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


def _pair_keys(name: str) -> tuple[ForeignKeyConstraint, ForeignKeyConstraint]:
    return (
        ForeignKeyConstraint(
            ["first_lead_id"], ["lead_desk_leads.id"], name=f"fk_{name}_first", ondelete="CASCADE"
        ),
        ForeignKeyConstraint(
            ["second_lead_id"],
            ["lead_desk_leads.id"],
            name=f"fk_{name}_second",
            ondelete="CASCADE",
        ),
    )


class LeadDuplicatePair(Base):
    """Two leads the duplicate engine says may be one person (migration 0134): derived
    data, rewritten by each scan; the first lead's id sorts before the second's."""

    __tablename__ = "lead_desk_duplicate_pairs"
    __table_args__ = (
        *_pair_keys("lead_desk_dup_pair"),
        CheckConstraint(
            "band IN ('certain', 'probable', 'possible')", name="lead_desk_dup_pair_band"
        ),
        CheckConstraint("first_lead_id < second_lead_id", name="lead_desk_dup_pair_order"),
        Index(
            "uq_lead_desk_dup_pair",
            "tenant_id",
            "first_lead_id",
            "second_lead_id",
            unique=True,
        ),
        Index("ix_lead_desk_dup_pair_band", "tenant_id", "band", "score"),
        Index("ix_lead_desk_dup_pair_second", "tenant_id", "second_lead_id"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    first_lead_id: Mapped[UUID] = mapped_column(Uuid)
    second_lead_id: Mapped[UUID] = mapped_column(Uuid)
    score: Mapped[int] = mapped_column(Integer)
    band: Mapped[str] = mapped_column(String(10))
    reasons: Mapped[list[str]] = mapped_column(JSON)
    against: Mapped[list[str]] = mapped_column(JSON)
    computed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadDuplicateDecision(Base):
    """What a person decided about a pair (migration 0134), append-only: "not the same"
    keeps the pair out of every later scan; a merge and an unmerge are recorded too."""

    __tablename__ = "lead_desk_duplicate_decisions"
    __table_args__ = (
        *_pair_keys("lead_desk_dup_decision"),
        CheckConstraint(
            "decision IN ('not_same', 'merged', 'unmerged')", name="lead_desk_dup_decision_kind"
        ),
        CheckConstraint("first_lead_id < second_lead_id", name="lead_desk_dup_decision_order"),
        Index(
            "ix_lead_desk_dup_decision_pair",
            "tenant_id",
            "first_lead_id",
            "second_lead_id",
            "decided_at",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    first_lead_id: Mapped[UUID] = mapped_column(Uuid)
    second_lead_id: Mapped[UUID] = mapped_column(Uuid)
    decision: Mapped[str] = mapped_column(String(10))
    merge_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    decided_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    decided_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    note: Mapped[str | None] = mapped_column(String(300), nullable=True)


class LeadMerge(Base):
    """One merge (migration 0134): the lead kept, the lead merged into it, who has it now
    and why, and every row moved, by kind, so an unmerge within 30 days puts them back."""

    __tablename__ = "lead_desk_merges"
    __table_args__ = (
        ForeignKeyConstraint(
            ["survivor_lead_id"],
            ["lead_desk_leads.id"],
            name="fk_lead_desk_merge_survivor",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["merged_lead_id"],
            ["lead_desk_leads.id"],
            name="fk_lead_desk_merge_merged",
            ondelete="CASCADE",
        ),
        CheckConstraint("survivor_lead_id <> merged_lead_id", name="lead_desk_merge_two"),
        Index("uq_lead_desk_merge_command", "tenant_id", "command_id", unique=True),
        Index("ix_lead_desk_merge_merged", "tenant_id", "merged_lead_id"),
        Index("ix_lead_desk_merge_survivor", "tenant_id", "survivor_lead_id"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    survivor_lead_id: Mapped[UUID] = mapped_column(Uuid)
    merged_lead_id: Mapped[UUID] = mapped_column(Uuid)
    owner_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    owner_reason: Mapped[str] = mapped_column(String(300))
    moved: Mapped[dict[str, Any]] = mapped_column(JSON)
    decided_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    undone_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    undone_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)


class LeadRep(Base):
    """A seller's allocation rules. No row means the defaults: available, no limits."""

    __tablename__ = "lead_desk_reps"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_rep_member",
        ),
        CheckConstraint("revision >= 1", name="lead_desk_rep_revision"),
        # No limit is NULL (migration 20261025_0133).
        CheckConstraint(
            "max_open IS NULL OR max_open BETWEEN 1 AND 1000", name="lead_desk_rep_cap"
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    person_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    revision: Mapped[int] = mapped_column(Integer)
    available: Mapped[bool] = mapped_column(Boolean)
    max_open: Mapped[int | None] = mapped_column(Integer, nullable=True)
    languages: Mapped[list[str]] = mapped_column(JSON)
    areas: Mapped[list[str]] = mapped_column(JSON)
    interests: Mapped[list[str]] = mapped_column(JSON)
    updated_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadSavedView(Base):
    """A saved Leads list (migration 0159, saved_views.py): one person's ("me") or the team's
    ("team"; owners, admins and managers make those). ``query`` holds GET /leads options,
    ``display`` how it shows; never a lead's data."""

    __tablename__ = "lead_desk_saved_views"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_view_tenant"),
        ForeignKeyConstraint(["owner_person_id"], ["persons.id"], name="fk_lead_desk_view_owner"),
        CheckConstraint("visibility IN ('me', 'team')", name="lead_desk_view_visibility"),
        CheckConstraint("length(trim(name)) > 0", name="lead_desk_view_name"),
        CheckConstraint("revision >= 1", name="lead_desk_view_revision"),
        Index("ix_lead_desk_view_tenant", "tenant_id", "visibility", "position"),
        Index("uq_lead_desk_view_command", "tenant_id", "command_id", unique=True),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    owner_person_id: Mapped[UUID] = mapped_column(Uuid)
    visibility: Mapped[str] = mapped_column(String(8))
    name: Mapped[str] = mapped_column(String(40))
    query: Mapped[dict[str, Any]] = mapped_column(JSON)
    display: Mapped[dict[str, Any]] = mapped_column(JSON)
    position: Mapped[int] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadImportMemory(Base):
    """What a workspace chose in an earlier import (migration 0160, intake_memory.py; lead
    import I2, 17 Nov 2026: "We'll remember this for your next import"). ``kind`` "column":
    a file header (as key()) and the field it fills, or "_keep" / "_skip"; "stage": a stage
    word and the stage key it means; "owner": a name and the teammate's person id. Words and
    choices only, never a lead's data."""

    __tablename__ = "lead_desk_import_memory"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_import_memory_tenant"),
        CheckConstraint("kind IN ('column', 'stage', 'owner')", name="lead_import_memory_kind"),
        CheckConstraint("length(word) > 0", name="lead_import_memory_word"),
        UniqueConstraint("tenant_id", "kind", "word", name="uq_lead_import_memory_word"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(8))
    word: Mapped[str] = mapped_column(String(120))
    value: Mapped[str] = mapped_column(String(80))
    updated_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadSource(Base):
    """A connected capture source. Webhook tokens are stored only as a SHA-256."""

    __tablename__ = "lead_desk_sources"
    __table_args__ = (
        UniqueConstraint("token_sha256", name="uq_lead_desk_source_token"),
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_source_tenant"),
        CheckConstraint("kind IN ('webhook', 'sheet', 'meta')", name="lead_desk_source_kind"),
        CheckConstraint("received >= 0", name="lead_desk_source_received"),
        Index("ix_lead_desk_source_tenant", "tenant_id", "kind"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(16))
    label: Mapped[str] = mapped_column(String(120))
    token_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    config: Mapped[dict[str, Any]] = mapped_column(JSON)
    active: Mapped[bool] = mapped_column(Boolean)
    received: Mapped[int] = mapped_column(Integer)
    last_received_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_by_person_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadDeskSettings(Base):
    __tablename__ = "lead_desk_settings"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_settings_tenant"),
        CheckConstraint("revision >= 1", name="lead_desk_settings_revision"),
    )

    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    revision: Mapped[int] = mapped_column(Integer)
    config: Mapped[dict[str, Any]] = mapped_column(JSON)
    updated_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


@event.listens_for(Session, "do_orm_execute")
def _locked_settings_are_current(state: ORMExecuteState) -> None:
    """A locked read of the settings row answers with the row as it is in the database.

    Every part of a company's settings is saved by writing ``config`` back whole, by many
    writers. A request that had read the row before it took the lock would otherwise get its
    own earlier copy again, and its save would undo what someone else saved in between. A
    change of the request's own that isn't saved yet is written first, so it stays.
    """
    if (
        state.is_select
        and getattr(state.statement, "_for_update_arg", None) is not None
        and state.bind_mapper is not None
        and state.bind_mapper.class_ is LeadDeskSettings
    ):
        state.update_execution_options(populate_existing=True)


class LeadMetaConversion(Base):
    """One lead stage sent back to the organisation's Meta dataset (Conversions API for
    CRM). Built once from a Lead Desk event and frozen, so a retry sends the same event.
    The payload holds Meta's lead id and hashed identifiers only; it is emptied after
    90 days. Lead Desk's own history stays the record of the lead's stage."""

    __tablename__ = "lead_desk_meta_conversions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name="fk_lead_desk_meta_conversion_tenant"
        ),
        CheckConstraint(
            "status IN ('pending', 'delivered', 'rejected', 'dead_letter', 'dropped')",
            name="status",
        ),
        CheckConstraint(
            "stage IN ('new', 'not_connected', 'follow_up', 'interested', 'won', 'lost')",
            name="stage",
        ),
        # A PostgreSQL regular expression; the SQLite registry checks skip it.
        CheckConstraint("dataset_id ~ '^[0-9]{5,20}$'", name="dataset").ddl_if(
            dialect="postgresql"
        ),
        CheckConstraint("length(trim(event_name)) > 0", name="event_name"),
        CheckConstraint("(payload IS NULL) = (erased_at IS NOT NULL)", name="erasure"),
        CheckConstraint("(status = 'delivered') = (delivered_at IS NOT NULL)", name="delivered"),
        CheckConstraint("attempts >= 0", name="attempts"),
        CheckConstraint("length(payload_sha256) = 64", name="digest"),
        CheckConstraint(
            "last_http_status IS NULL OR last_http_status BETWEEN 100 AND 599",
            name="http_status",
        ),
        Index(
            "uq_lead_desk_meta_conversion_stage",
            "tenant_id",
            "dataset_id",
            "lead_id",
            "event_name",
            unique=True,
        ),
        Index(
            "ix_lead_desk_meta_conversion_due",
            "next_attempt_at",
            postgresql_where=text("status = 'pending'"),
        ),
        Index("ix_lead_desk_meta_conversion_recent", "tenant_id", "created_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    source_event_id: Mapped[UUID] = mapped_column(Uuid)
    dataset_id: Mapped[str] = mapped_column(String(20))
    stage: Mapped[str] = mapped_column(String(16))
    event_name: Mapped[str] = mapped_column(String(50))
    event_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    payload: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    payload_sha256: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16))
    attempts: Mapped[int] = mapped_column(Integer)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_http_status: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    fbtrace_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    erased_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadMetaConversionAttempt(Base):
    """One send of a lead stage to Meta; only ever added."""

    __tablename__ = "lead_desk_meta_conversion_attempts"
    __table_args__ = (
        ForeignKeyConstraint(
            ["conversion_id"],
            ["lead_desk_meta_conversions.id"],
            name="fk_lead_desk_meta_conversion_attempt_conversion",
        ),
        CheckConstraint("attempt >= 1", name="number"),
        CheckConstraint("duration_ms >= 0 AND finished_at >= started_at", name="timing"),
        CheckConstraint(
            "http_status IS NULL OR http_status BETWEEN 100 AND 599", name="http_status"
        ),
        CheckConstraint("http_status IS NOT NULL OR error_code IS NOT NULL", name="outcome"),
    )

    conversion_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    attempt: Mapped[int] = mapped_column(Integer, primary_key=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    http_status: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    events_received: Mapped[int | None] = mapped_column(Integer, nullable=True)
    fbtrace_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    duration_ms: Mapped[int] = mapped_column(Integer)


class LeadWhatsAppNumber(Base):
    """An organisation's own WhatsApp Business number, connected with Meta's Embedded
    Signup. The token (and the two-step PIN Sales XRay set) are sealed to the number."""

    __tablename__ = "lead_desk_whatsapp_numbers"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name="fk_lead_desk_whatsapp_number_tenant"
        ),
        CheckConstraint("status IN ('active', 'disconnected')", name="status"),
        CheckConstraint(
            "(status = 'disconnected') = (disconnected_at IS NOT NULL)", name="disconnected"
        ),
        # PostgreSQL regular expressions; the SQLite registry checks skip them.
        CheckConstraint(
            "waba_id ~ '^[0-9]{5,32}$' AND phone_number_id ~ '^[0-9]{5,32}$'", name="ids"
        ).ddl_if(dialect="postgresql"),
        Index(
            "uq_lead_desk_whatsapp_number_active",
            "phone_number_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
        ),
        Index("ix_lead_desk_whatsapp_number_tenant", "tenant_id", "status"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    waba_id: Mapped[str] = mapped_column(String(32))
    phone_number_id: Mapped[str] = mapped_column(String(32))
    display_number: Mapped[str] = mapped_column(String(32))
    verified_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    quality: Mapped[str | None] = mapped_column(String(16), nullable=True)
    token: Mapped[dict[str, Any]] = mapped_column(JSON)
    pin: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    status: Mapped[str] = mapped_column(String(16))
    config: Mapped[dict[str, Any]] = mapped_column(JSON)
    connected_by_person_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    disconnected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadWhatsAppMessage(Base):
    """One WhatsApp message in a lead's conversation, in or out. The text is the
    customer's own data: it is emptied with the lead, never sent anywhere else."""

    __tablename__ = "lead_desk_whatsapp_messages"
    __table_args__ = (
        ForeignKeyConstraint(
            ["number_id"],
            ["lead_desk_whatsapp_numbers.id"],
            name="fk_lead_desk_whatsapp_message_number",
        ),
        CheckConstraint("direction IN ('in', 'out')", name="direction"),
        CheckConstraint(
            "status IN ('queued', 'sent', 'delivered', 'read', 'failed', 'received')",
            name="status",
        ),
        CheckConstraint("(direction = 'in') = (status = 'received')", name="received"),
        CheckConstraint(
            "kind IN ('text', 'template', 'image', 'audio', 'video', 'document', 'sticker',"
            " 'location', 'contacts', 'interactive', 'button', 'reaction', 'unsupported')",
            name="kind",
        ),
        CheckConstraint(
            "auto IS NULL OR auto IN ('first_reply', 'out_of_hours', 'ai_reply', 'drip',"
            " 'broadcast')",
            name="auto",
        ),
        CheckConstraint("wa_id ~ '^[0-9]{6,20}$'", name="wa_id").ddl_if(dialect="postgresql"),
        Index(
            "uq_lead_desk_whatsapp_message_wamid",
            "wamid",
            unique=True,
            postgresql_where=text("wamid IS NOT NULL"),
        ),
        Index("ix_lead_desk_whatsapp_message_lead", "tenant_id", "lead_id", "created_at"),
        Index(
            "ix_lead_desk_whatsapp_message_chat", "tenant_id", "number_id", "wa_id", "created_at"
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    number_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    wa_id: Mapped[str] = mapped_column(String(20))
    direction: Mapped[str] = mapped_column(String(3))
    wamid: Mapped[str | None] = mapped_column(String(200), nullable=True)
    kind: Mapped[str] = mapped_column(String(16))
    body: Mapped[str | None] = mapped_column(String(4096), nullable=True)
    template_name: Mapped[str | None] = mapped_column(String(512), nullable=True)
    template_language: Mapped[str | None] = mapped_column(String(16), nullable=True)
    media: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    status: Mapped[str] = mapped_column(String(16))
    error_code: Mapped[str | None] = mapped_column(String(32), nullable=True)
    error_title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    sent_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    auto: Mapped[str | None] = mapped_column(String(16), nullable=True)
    meta_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    erased_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadWhatsAppMedia(Base):
    """A workspace's file for WhatsApp (brochure, picture, short video), uploaded once. The
    bytes sit in the private Sales XRay store; ``meta_ids`` keeps Meta's upload id per
    number, with when it was made (Meta keeps an upload for 30 days)."""

    __tablename__ = "lead_desk_whatsapp_media"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name="fk_lead_desk_whatsapp_media_tenant"
        ),
        CheckConstraint("kind IN ('document', 'image', 'video')", name="kind"),
        CheckConstraint("size_bytes > 0", name="size"),
        CheckConstraint("length(trim(label)) > 0", name="label"),
        Index("ix_lead_desk_whatsapp_media_tenant", "tenant_id", "created_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    label: Mapped[str] = mapped_column(String(80))
    kind: Mapped[str] = mapped_column(String(16))
    filename: Mapped[str] = mapped_column(String(120))
    content_type: Mapped[str] = mapped_column(String(80))
    size_bytes: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    storage_key: Mapped[str] = mapped_column(String(200))
    meta_ids: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadWhatsAppCampaign(Base):
    """A broadcast (one approved template to a chosen list, at a set time and pace) or a
    sequence (steps on a timer after a lead arrives or enters a stage)."""

    __tablename__ = "lead_desk_whatsapp_campaigns"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name="fk_lead_desk_whatsapp_campaign_tenant"
        ),
        CheckConstraint("kind IN ('broadcast', 'sequence')", name="kind"),
        CheckConstraint("status IN ('live', 'paused', 'ended')", name="status"),
        CheckConstraint("(status = 'ended') = (ended_at IS NOT NULL)", name="ended"),
        CheckConstraint("per_minute BETWEEN 1 AND 600", name="pace"),
        CheckConstraint("length(trim(name)) > 0", name="name"),
        Index("ix_lead_desk_whatsapp_campaign_tenant", "tenant_id", "status", "created_at"),
        Index("uq_lead_desk_whatsapp_campaign_command", "tenant_id", "command_id", unique=True),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    number_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(16))
    name: Mapped[str] = mapped_column(String(80))
    status: Mapped[str] = mapped_column(String(16))
    steps: Mapped[list[Any]] = mapped_column(JSON)
    audience: Mapped[dict[str, Any]] = mapped_column(JSON)
    send_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    per_minute: Mapped[int] = mapped_column(Integer)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadWhatsAppCampaignLead(Base):
    """One lead in one campaign: the step they are on, when the next is due, why they
    stopped or were skipped, and the proof of their yes to WhatsApp when they were added."""

    __tablename__ = "lead_desk_whatsapp_campaign_leads"
    __table_args__ = (
        ForeignKeyConstraint(
            ["campaign_id"],
            ["lead_desk_whatsapp_campaigns.id"],
            name="fk_lead_desk_whatsapp_campaign_lead_campaign",
        ),
        CheckConstraint(
            "status IN ('waiting', 'done', 'stopped', 'skipped', 'failed')", name="status"
        ),
        CheckConstraint("(status = 'waiting') = (next_at IS NOT NULL)", name="due"),
        CheckConstraint("step >= 0", name="step"),
        Index("uq_lead_desk_whatsapp_campaign_lead", "campaign_id", "lead_id", unique=True),
        Index(
            "ix_lead_desk_whatsapp_campaign_lead_due",
            "next_at",
            postgresql_where=text("status = 'waiting'"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    campaign_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    step: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16))
    next_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    stage_at_start: Mapped[str | None] = mapped_column(String(16), nullable=True)
    reason: Mapped[str | None] = mapped_column(String(32), nullable=True)
    proof: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    last_message_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadWhatsAppCampaignMessage(Base):
    """Which campaign step sent which WhatsApp message (for the campaign's numbers)."""

    __tablename__ = "lead_desk_whatsapp_campaign_messages"
    __table_args__ = (
        ForeignKeyConstraint(
            ["campaign_id"],
            ["lead_desk_whatsapp_campaigns.id"],
            name="fk_lead_desk_whatsapp_campaign_message_campaign",
        ),
        CheckConstraint("step >= 0", name="step"),
        Index("ix_lead_desk_whatsapp_campaign_message_campaign", "campaign_id", "step"),
    )

    message_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    campaign_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    step: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadWhatsAppTemplate(Base):
    """A message template of the organisation's WhatsApp account, as Meta last told us."""

    __tablename__ = "lead_desk_whatsapp_templates"
    __table_args__ = (
        ForeignKeyConstraint(
            ["number_id"],
            ["lead_desk_whatsapp_numbers.id"],
            name="fk_lead_desk_whatsapp_template_number",
        ),
        CheckConstraint("category IN ('MARKETING', 'UTILITY', 'AUTHENTICATION')", name="category"),
        CheckConstraint("length(trim(name)) > 0 AND length(trim(language)) > 0", name="name"),
        Index(
            "uq_lead_desk_whatsapp_template",
            "tenant_id",
            "waba_id",
            "name",
            "language",
            unique=True,
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    number_id: Mapped[UUID] = mapped_column(Uuid)
    waba_id: Mapped[str] = mapped_column(String(32))
    meta_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    name: Mapped[str] = mapped_column(String(512))
    language: Mapped[str] = mapped_column(String(16))
    category: Mapped[str] = mapped_column(String(24))
    status: Mapped[str] = mapped_column(String(24))
    components: Mapped[list[Any]] = mapped_column(JSON)
    quality: Mapped[str | None] = mapped_column(String(16), nullable=True)
    rejected_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadSlaBreach(Base):
    """A lead that went past the organisation's first-response target, and who was told."""

    __tablename__ = "lead_desk_sla_breaches"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_sla_breach_tenant"),
        CheckConstraint("kind IN ('first_response')", name="kind"),
        CheckConstraint("due_at >= started_at AND breached_at >= due_at", name="timing"),
        Index(
            "uq_lead_desk_sla_breach",
            "tenant_id",
            "lead_id",
            "kind",
            "started_at",
            unique=True,
        ),
        Index("ix_lead_desk_sla_breach_recent", "tenant_id", "breached_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(24))
    owner_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    breached_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    alerted: Mapped[list[Any]] = mapped_column(JSON)
    alerted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadDevice(Base):
    """A seller's phone that gets lead alerts (0095). The token is the phone's FCM address, or
    an iPhone's own from Apple (0178, ``apns``)."""

    __tablename__ = "lead_desk_devices"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_device_member",
        ),
        UniqueConstraint("tenant_id", "token_sha256", name="uq_lead_desk_device_token"),
        CheckConstraint("platform IN ('android', 'ios')", name="lead_desk_device_platform"),
        CheckConstraint("length(token_sha256) = 64", name="lead_desk_device_digest"),
        Index("ix_lead_desk_device_person", "tenant_id", "person_id"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    person_id: Mapped[UUID] = mapped_column(Uuid)
    platform: Mapped[str] = mapped_column(String(16))
    token: Mapped[str] = mapped_column(String(4096))
    token_sha256: Mapped[str] = mapped_column(String(64))
    app_version: Mapped[str | None] = mapped_column(String(40), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadSocialAccount(Base):
    """An organisation's Facebook Page, with the Instagram professional account linked to
    it, connected to AC's Messaging app. The Page token is sealed to the Page."""

    __tablename__ = "lead_desk_social_accounts"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name="fk_lead_desk_social_account_tenant"
        ),
        CheckConstraint("status IN ('active', 'disconnected')", name="status"),
        CheckConstraint(
            "(status = 'disconnected') = (disconnected_at IS NOT NULL)", name="disconnected"
        ),
        CheckConstraint(
            "ig_username IS NULL OR ig_user_id IS NOT NULL",
            name="instagram",
        ),
        # PostgreSQL regular expressions; the SQLite registry checks skip them.
        CheckConstraint(
            "page_id ~ '^[0-9]{5,32}$' AND (ig_user_id IS NULL OR ig_user_id ~ '^[0-9]{5,32}$')",
            name="ids",
        ).ddl_if(dialect="postgresql"),
        Index(
            "uq_lead_desk_social_account_page",
            "page_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
        ),
        Index("ix_lead_desk_social_account_tenant", "tenant_id", "status"),
        Index("ix_lead_desk_social_account_instagram", "ig_user_id"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    page_id: Mapped[str] = mapped_column(String(32))
    page_name: Mapped[str] = mapped_column(String(200))
    ig_user_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    ig_username: Mapped[str | None] = mapped_column(String(100), nullable=True)
    token: Mapped[dict[str, Any]] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(16))
    config: Mapped[dict[str, Any]] = mapped_column(JSON)
    connected_by_person_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    disconnected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadSocialMessage(Base):
    """One Messenger or Instagram message in a lead's conversation, in or out, or a
    comment on the business's post. The words are the customer's own data: they are
    emptied with the lead, never sent anywhere else. A comment gets one private reply
    at most (the partial unique index on ``comment_id`` for replies)."""

    __tablename__ = "lead_desk_social_messages"
    __table_args__ = (
        ForeignKeyConstraint(
            ["account_id"],
            ["lead_desk_social_accounts.id"],
            name="fk_lead_desk_social_message_account",
        ),
        CheckConstraint("channel IN ('messenger', 'instagram')", name="channel"),
        CheckConstraint("direction IN ('in', 'out')", name="direction"),
        CheckConstraint(
            "status IN ('queued', 'sent', 'delivered', 'read', 'failed', 'received')",
            name="status",
        ),
        CheckConstraint("(direction = 'in') = (status = 'received')", name="received"),
        CheckConstraint(
            "kind IN ('text', 'image', 'audio', 'video', 'file', 'sticker', 'share',"
            " 'story_reply', 'story_mention', 'postback', 'comment', 'unsupported')",
            name="kind",
        ),
        CheckConstraint(
            "auto IS NULL OR auto IN ('first_reply', 'out_of_hours', 'comment_reply', 'ai_reply')",
            name="auto",
        ),
        CheckConstraint("tag IS NULL OR tag IN ('HUMAN_AGENT')", name="tag"),
        CheckConstraint(
            "reply_state IS NULL OR reply_state IN ('pending', 'replied', 'failed', 'skipped')",
            name="reply_state",
        ),
        CheckConstraint(
            "(kind = 'comment') = (direction = 'in' AND comment_id IS NOT NULL AND mid IS NULL)",
            name="comment",
        ),
        Index(
            "uq_lead_desk_social_message_mid",
            "mid",
            unique=True,
            postgresql_where=text("mid IS NOT NULL"),
        ),
        Index(
            "uq_lead_desk_social_comment",
            "comment_id",
            unique=True,
            postgresql_where=text("kind = 'comment'"),
        ),
        Index(
            "uq_lead_desk_social_comment_reply",
            "comment_id",
            unique=True,
            postgresql_where=text("auto = 'comment_reply'"),
        ),
        Index("ix_lead_desk_social_message_lead", "tenant_id", "lead_id", "created_at"),
        Index(
            "ix_lead_desk_social_message_chat",
            "account_id",
            "channel",
            "user_id",
            "created_at",
        ),
        Index(
            "ix_lead_desk_social_message_pending",
            "reply_state",
            "created_at",
            postgresql_where=text("reply_state = 'pending'"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    account_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    channel: Mapped[str] = mapped_column(String(16))
    user_id: Mapped[str] = mapped_column(String(40))
    user_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    direction: Mapped[str] = mapped_column(String(3))
    mid: Mapped[str | None] = mapped_column(String(200), nullable=True)
    comment_id: Mapped[str | None] = mapped_column(String(80), nullable=True)
    post_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    kind: Mapped[str] = mapped_column(String(16))
    body: Mapped[str | None] = mapped_column(String(4096), nullable=True)
    status: Mapped[str] = mapped_column(String(16))
    error_code: Mapped[str | None] = mapped_column(String(32), nullable=True)
    error_title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    sent_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    auto: Mapped[str | None] = mapped_column(String(16), nullable=True)
    tag: Mapped[str | None] = mapped_column(String(16), nullable=True)
    reply_state: Mapped[str | None] = mapped_column(String(16), nullable=True)
    rule: Mapped[int | None] = mapped_column(Integer, nullable=True)
    meta_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    erased_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadAdSpendDay(Base):
    """What one Meta campaign spent on one day, as Meta's Marketing API last said. The
    organisation's own ad data, read with its Continue with Meta connection (ads_read);
    cost per lead is worked out from it and the leads that arrived here."""

    __tablename__ = "lead_desk_ad_spend_days"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_ad_spend_tenant"),
        CheckConstraint("provider IN ('meta')", name="provider"),
        CheckConstraint(
            "spend >= 0 AND impressions >= 0 AND clicks >= 0 AND meta_leads >= 0", name="counts"
        ),
        # PostgreSQL regular expressions; the SQLite registry checks skip them.
        CheckConstraint(
            "currency ~ '^[A-Z]{3}$' AND ad_account_id ~ '^act_[0-9]{1,30}$'"
            " AND campaign_id ~ '^[0-9]{1,30}$'",
            name="ids",
        ).ddl_if(dialect="postgresql"),
        Index("ix_lead_desk_ad_spend_day", "tenant_id", "day"),
    )

    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    provider: Mapped[str] = mapped_column(String(16), primary_key=True)
    ad_account_id: Mapped[str] = mapped_column(String(40), primary_key=True)
    campaign_id: Mapped[str] = mapped_column(String(40), primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    campaign_name: Mapped[str] = mapped_column(String(400))
    currency: Mapped[str] = mapped_column(String(3))
    spend: Mapped[Decimal] = mapped_column(Numeric(16, 2))
    impressions: Mapped[int] = mapped_column(BigInteger)
    clicks: Mapped[int] = mapped_column(BigInteger)
    meta_leads: Mapped[int] = mapped_column(Integer)
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadAiReply(Base):
    """One AI reply to a lead: a draft for a seller, a reply sent by itself, or a hand-off
    to a person (and why), with the model, tokens and cost for Admin. The draft is the
    customer's conversation: it is emptied when the lead leaves Lead Desk."""

    __tablename__ = "lead_desk_ai_replies"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_ai_reply_tenant"),
        CheckConstraint("channel IN ('whatsapp', 'messenger', 'instagram')", name="channel"),
        CheckConstraint("mode IN ('suggest', 'auto', 'try')", name="mode"),
        # "Try it" drafts a reply for a sample message: no lead.
        CheckConstraint("mode = 'try' OR lead_id IS NOT NULL", name="lead"),
        CheckConstraint(
            "outcome IN ('queued', 'drafted', 'sent', 'handoff', 'opted_out', 'failed', 'paused',"
            " 'waiting')",
            name="outcome",
        ),
        CheckConstraint(
            "input_tokens IS NULL OR (input_tokens >= 0 AND output_tokens >= 0)", name="tokens"
        ),
        Index("ix_lead_desk_ai_reply_lead", "tenant_id", "lead_id", "created_at"),
        Index("ix_lead_desk_ai_reply_recent", "tenant_id", "created_at"),
        Index(
            "uq_lead_desk_ai_reply_auto",
            "channel",
            "message_id",
            unique=True,
            postgresql_where=text("mode = 'auto' AND message_id IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    channel: Mapped[str] = mapped_column(String(16))
    message_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    mode: Mapped[str] = mapped_column(String(8))
    # "Try it": the sample message the business typed (emptied after a day). A suggestion: the
    # ids of what goes along with the draft (ai_replies/offers.py), never anybody's words.
    sample: Mapped[str | None] = mapped_column(String(500), nullable=True)
    outcome: Mapped[str] = mapped_column(String(16))
    reason: Mapped[str | None] = mapped_column(String(24), nullable=True)
    draft: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    sent_message_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    provider: Mapped[str | None] = mapped_column(String(64), nullable=True)
    model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    input_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    output_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cost_inr: Mapped[Decimal | None] = mapped_column(Numeric(12, 4), nullable=True)
    usage_ref: Mapped[str | None] = mapped_column(String(64), nullable=True)
    requested_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # When the API finished acting on the row: the reply sent, or the seller alerted.
    settled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    erased_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadAiSettings(Base):
    """One saved revision of AI replies' Admin settings for this environment (newest
    wins): the switch, the provider and model, and the cap with its period."""

    __tablename__ = "lead_desk_ai_settings"
    __table_args__ = (
        UniqueConstraint("revision", name="uq_lead_desk_ai_settings_revision"),
        CheckConstraint("revision >= 1", name="revision"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    revision: Mapped[int] = mapped_column(Integer)
    config: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadJourneyVersion(Base):
    """One saved list of a business's own lead stages (migration 0111). Never changed
    after it is written; the newest version is the list in use."""

    __tablename__ = "lead_desk_journey_versions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name="fk_lead_desk_journey_version_tenant"
        ),
        CheckConstraint("version >= 1", name="lead_desk_journey_version_number"),
    )

    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    industry: Mapped[str | None] = mapped_column(String(40), nullable=True)
    stages: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    note: Mapped[str] = mapped_column(String(200))
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # The pipeline this list belongs to (migration 0121); null (every list from
    # before) is "main". Version numbers stay unique per organisation across its
    # pipelines; each pipeline's newest is its list.
    pipeline_key: Mapped[str | None] = mapped_column(String(40), nullable=True, default="main")


class LeadPipeline(Base):
    """One of an organisation's pipelines (migration 0121, owner 22 Oct 2026: partner
    outreach and enquiries side by side). Each has its own lead stages and takes the new
    leads from the sources picked for it. An organisation without rows has one pipeline,
    "main", which takes every lead no other pipeline takes."""

    __tablename__ = "lead_desk_pipelines"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_pipeline_tenant"),
        CheckConstraint("length(trim(name)) > 0", name="lead_desk_pipeline_name"),
        CheckConstraint("position >= 0", name="lead_desk_pipeline_position"),
    )

    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(60))
    position: Mapped[int] = mapped_column(Integer)
    # The lead source kinds whose new leads come here (lead_desk/journey/pipelines.py).
    sources: Mapped[list[str]] = mapped_column(JSON)
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadConversion(Base):
    """One lead stage told to one ad platform (migration 0111). Built once from Lead
    Desk's history and frozen, so a retry sends the same event. The payload holds only
    what the platform matches on (its own lead or click id, hashed contact details); it
    is emptied after 90 days. Lead Desk's history stays the record of the stage."""

    __tablename__ = "lead_desk_conversions"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_conversion_tenant"),
        CheckConstraint(
            "status IN ('pending', 'delivered', 'rejected', 'dead_letter', 'dropped')",
            name="lead_desk_conversion_status",
        ),
        CheckConstraint(
            "provider IN ('meta', 'google_ads', 'linkedin', 'tiktok', 'microsoft_ads')",
            name="lead_desk_conversion_provider",
        ),
        CheckConstraint("length(trim(destination)) > 0", name="lead_desk_conversion_destination"),
        CheckConstraint("length(trim(event_name)) > 0", name="lead_desk_conversion_event_name"),
        CheckConstraint(
            "(payload IS NULL) = (erased_at IS NOT NULL)", name="lead_desk_conversion_erasure"
        ),
        CheckConstraint(
            "(status = 'delivered') = (delivered_at IS NOT NULL)",
            name="lead_desk_conversion_delivered",
        ),
        CheckConstraint("attempts >= 0", name="lead_desk_conversion_attempts"),
        CheckConstraint("length(payload_sha256) = 64", name="lead_desk_conversion_digest"),
        CheckConstraint(
            "last_http_status IS NULL OR last_http_status BETWEEN 100 AND 599",
            name="lead_desk_conversion_http_status",
        ),
        Index(
            "uq_lead_desk_conversion_event",
            "tenant_id",
            "provider",
            "destination",
            "lead_id",
            "event_name",
            unique=True,
        ),
        Index(
            "ix_lead_desk_conversion_due",
            "next_attempt_at",
            postgresql_where=text("status = 'pending'"),
        ),
        Index("ix_lead_desk_conversion_recent", "tenant_id", "created_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    source_event_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    provider: Mapped[str] = mapped_column(String(24))
    destination: Mapped[str] = mapped_column(String(64))
    stage_key: Mapped[str] = mapped_column(String(40))
    event_name: Mapped[str] = mapped_column(String(100))
    event_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # None is SQL NULL (an emptied body), never JSON null: the erasure check reads it.
    payload: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    payload_sha256: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16))
    attempts: Mapped[int] = mapped_column(Integer)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_http_status: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    trace_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    test: Mapped[bool] = mapped_column(Boolean)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    erased_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadConversionAttempt(Base):
    """One send of one lead stage to an ad platform (append-only delivery log). Its
    checks' names were too long for PostgreSQL and were shortened when 0111 made
    them; they are named here as the database has them."""

    __tablename__ = "lead_desk_conversion_attempts"
    __table_args__ = (
        ForeignKeyConstraint(
            ["conversion_id"],
            ["lead_desk_conversions.id"],
            name="fk_lead_desk_conversion_attempt_conversion",
        ),
        CheckConstraint(
            "attempt >= 1",
            name=conv("ck_lead_desk_conversion_attempts_lead_desk_conversion_a_e7b7"),
        ),
        CheckConstraint(
            "duration_ms >= 0 AND finished_at >= started_at",
            name=conv("ck_lead_desk_conversion_attempts_lead_desk_conversion_a_96be"),
        ),
        CheckConstraint(
            "http_status IS NULL OR http_status BETWEEN 100 AND 599",
            name=conv("ck_lead_desk_conversion_attempts_lead_desk_conversion_a_0612"),
        ),
        CheckConstraint(
            "http_status IS NOT NULL OR error_code IS NOT NULL",
            name=conv("ck_lead_desk_conversion_attempts_lead_desk_conversion_a_84b4"),
        ),
    )

    conversion_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    attempt: Mapped[int] = mapped_column(Integer, primary_key=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    http_status: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    trace_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    duration_ms: Mapped[int] = mapped_column(Integer)


class GoogleConnection(Base):
    """An organisation's Google sign-in for Sheets and Drive (migration 20261027_0141).

    ``drive.file`` only: Sales XRay sees the files a person picks and the ones it makes,
    never the rest of their Drive. The refresh token is sealed (``google_files.seal``).
    ``config`` keeps what it made: the "Sales XRay" folder and the copy Sheet.
    At most one live connection per organisation; a disconnected one keeps ``revoked_at``.
    """

    __tablename__ = "lead_desk_google_connections"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name="fk_lead_desk_google_connection_tenant"
        ),
        ForeignKeyConstraint(
            ["connected_by_person_id"],
            ["persons.id"],
            name="fk_lead_desk_google_connection_person",
        ),
        Index(
            "uq_lead_desk_google_connection_live",
            "tenant_id",
            unique=True,
            postgresql_where=text("revoked_at IS NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    connected_by_person_id: Mapped[UUID] = mapped_column(Uuid)
    google_email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    scopes: Mapped[list[str]] = mapped_column(JSON)
    token: Mapped[dict[str, Any]] = mapped_column(JSON)
    config: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class SheetRow(Base):
    """A lead the copy Sheet has been sent: each lead goes to a Sheet once."""

    __tablename__ = "lead_desk_sheet_rows"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_sheet_row_tenant"),
        UniqueConstraint(
            "tenant_id", "spreadsheet_id", "lead_id", name="uq_lead_desk_sheet_row_lead"
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    spreadsheet_id: Mapped[str] = mapped_column(String(128))
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadSite(Base):
    """A website or landing page the organisation's one line of script is on (migration
    0145, lead_desk/websites.py). Added by a person, or by the site's first hello. A
    removed site keeps its row (status ``removed``), so it can't add itself back."""

    __tablename__ = "lead_desk_sites"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_site_tenant"),
        UniqueConstraint("tenant_id", "host", name="uq_lead_desk_site_host"),
        CheckConstraint("status IN ('active', 'paused', 'removed')", name="lead_desk_site_status"),
        CheckConstraint("added IN ('person', 'seen')", name="lead_desk_site_added"),
        CheckConstraint("leads >= 0", name="lead_desk_site_leads"),
        CheckConstraint("length(trim(host)) > 0", name="lead_desk_site_host"),
        Index("ix_lead_desk_site_tenant", "tenant_id", "status"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    host: Mapped[str] = mapped_column(String(253))
    label: Mapped[str] = mapped_column(String(120))
    status: Mapped[str] = mapped_column(String(16))
    platform: Mapped[str | None] = mapped_column(String(24), nullable=True)
    added: Mapped[str] = mapped_column(String(8))
    first_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_page: Mapped[str | None] = mapped_column(String(500), nullable=True)
    leads: Mapped[int] = mapped_column(Integer)
    last_lead_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadSitePage(Base):
    """One page's counters for one day (UTC): views, the most lead forms seen on it, form
    fills, new leads and bot fills turned away. Counts only: no visitor, no address."""

    __tablename__ = "lead_desk_site_pages"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_site_page_tenant"),
        ForeignKeyConstraint(
            ["site_id"], ["lead_desk_sites.id"], name="fk_lead_desk_site_page_site"
        ),
        CheckConstraint(
            "views >= 0 AND forms >= 0 AND fills >= 0 AND leads >= 0 AND blocked >= 0",
            name="lead_desk_site_page_counts",
        ),
        Index("ix_lead_desk_site_page_tenant", "tenant_id", "day"),
    )

    site_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    path: Mapped[str] = mapped_column(String(300), primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    views: Mapped[int] = mapped_column(Integer)
    forms: Mapped[int] = mapped_column(Integer)
    fills: Mapped[int] = mapped_column(Integer)
    leads: Mapped[int] = mapped_column(Integer)
    blocked: Mapped[int] = mapped_column(Integer)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadTag(Base):
    """A workspace's own tag (migration 0165, tags.py): a short name and one of the app's
    colours, in the workspace's order."""

    __tablename__ = "lead_desk_tags"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_lead_desk_tag_tenant"),
        ForeignKeyConstraint(["tenant_id"], ["tenants.id"], name="fk_lead_desk_tag_tenant"),
        ForeignKeyConstraint(
            ["created_by_person_id"], ["persons.id"], name="fk_lead_desk_tag_creator"
        ),
        CheckConstraint("length(trim(name)) > 0", name="lead_desk_tag_name"),
        CheckConstraint("revision >= 1", name="lead_desk_tag_revision"),
        CheckConstraint(
            "colour IN ('mint', 'sky', 'amber', 'rose', 'violet', 'slate', 'lime', 'orange')",
            name="lead_desk_tag_colour",
        ),
        Index("ix_lead_desk_tag_tenant", "tenant_id", "position"),
        # One name per workspace, case aside (tags.py turns a clash into that tag or a 409).
        Index("uq_lead_desk_tag_name", "tenant_id", text("lower(name)"), unique=True),
        Index("uq_lead_desk_tag_command", "tenant_id", "command_id", unique=True),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(32))
    colour: Mapped[str] = mapped_column(String(12))
    position: Mapped[int] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadTagLink(Base):
    """A lead carries a tag (migration 0165): current state; the lead's history keeps each
    change."""

    __tablename__ = "lead_desk_lead_tags"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_lead_desk_lead_tag_lead",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "tag_id"],
            ["lead_desk_tags.tenant_id", "lead_desk_tags.id"],
            name="fk_lead_desk_lead_tag_tag",
        ),
        ForeignKeyConstraint(
            ["added_by_person_id"], ["persons.id"], name="fk_lead_desk_lead_tag_person"
        ),
        Index("ix_lead_desk_lead_tag_tag", "tenant_id", "tag_id"),
    )

    lead_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tag_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    added_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


# ----- the outreach log (migration 0166, v1.95; lead_desk/outreach.py) ----------------------

_TOUCH_CHANNELS = (
    "channel IN ('whatsapp', 'sms', 'email', 'call', 'messenger', 'instagram', 'in_person',"
    " 'other')"
)
_PROVIDERS = (
    "provider IS NULL OR provider IN ('meta_cloud', 'wa_linked', 'gmail', 'smtp', 'pulse',"
    " 'phone', 'other')"
)


class LeadOutreachSender(Base):
    """A tool or automation outside Sales XRay that logs its sends here (sx-engage, the tester
    auto-replies, the owner's own WhatsApp on the Mac), bound to one organisation API key and,
    for a person's own tool, to the person it speaks for (migration 0166)."""

    __tablename__ = "lead_desk_outreach_senders"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_lead_desk_outreach_sender_tenant"),
        ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name="fk_lead_desk_outreach_sender_tenant"
        ),
        ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_outreach_sender_person",
        ),
        ForeignKeyConstraint(
            ["api_key_id"], ["integration_api_keys.id"], name="fk_lead_desk_outreach_sender_key"
        ),
        ForeignKeyConstraint(
            ["created_by_person_id"], ["persons.id"], name="fk_lead_desk_outreach_sender_creator"
        ),
        CheckConstraint("key ~ '^[a-z0-9][a-z0-9-]{1,39}$'", name="key").ddl_if(
            dialect="postgresql"
        ),
        CheckConstraint("length(trim(label)) > 0", name="label"),
        CheckConstraint("kind IN ('automation', 'person_tool')", name="kind"),
        CheckConstraint(
            "(kind = 'person_tool') = (person_id IS NOT NULL)",
            name="person",
        ),
        CheckConstraint("guard_mode IN ('report', 'hold')", name="guard_mode"),
        CheckConstraint("status IN ('active', 'paused')", name="status"),
        CheckConstraint("revision >= 1", name="revision"),
        Index("uq_lead_desk_outreach_sender_key", "tenant_id", "key", unique=True),
        Index("ix_lead_desk_outreach_sender_api_key", "tenant_id", "api_key_id"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    key: Mapped[str] = mapped_column(String(40))
    label: Mapped[str] = mapped_column(String(80))
    kind: Mapped[str] = mapped_column(String(16))
    person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    api_key_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    channels: Mapped[list[str]] = mapped_column(JSON)
    lead_defaults: Mapped[dict[str, Any]] = mapped_column(JSON)
    guard_mode: Mapped[str] = mapped_column(String(8))
    status: Mapped[str] = mapped_column(String(12))
    revision: Mapped[int] = mapped_column(Integer)
    created_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadTouchOverride(Base):
    """A manager's one-time "send anyway" for one lead and one channel, with the reason: the
    next touch there uses it, within 30 minutes (migration 0166). Never past a STOP."""

    __tablename__ = "lead_desk_touch_overrides"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_lead_desk_touch_override_tenant"),
        ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_lead_desk_touch_override_lead",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "granted_by_person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_touch_override_granted_by",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "asked_by_person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_touch_override_asked_by",
        ),
        CheckConstraint(_TOUCH_CHANNELS, name="channel"),
        CheckConstraint(
            "reason_key IN ('lead_asked', 'time_sensitive', 'wrong_count', 'other')",
            name="reason",
        ),
        CheckConstraint(
            "reason_key <> 'other' OR length(trim(coalesce(reason_text, ''))) > 0",
            name="other_words",
        ),
        CheckConstraint(
            "(used_at IS NULL) = (used_by_touch_id IS NULL)",
            name="used",
        ),
        CheckConstraint("expires_at > created_at", name="expiry"),
        Index("uq_lead_desk_touch_override_command", "tenant_id", "command_id", unique=True),
        Index(
            "ix_lead_desk_touch_override_open",
            "tenant_id",
            "lead_id",
            "channel",
            "expires_at",
            postgresql_where=text("used_at IS NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    channel: Mapped[str] = mapped_column(String(12))
    granted_by_person_id: Mapped[UUID] = mapped_column(Uuid)
    asked_by_person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    reason_key: Mapped[str] = mapped_column(String(16))
    reason_text: Mapped[str | None] = mapped_column(String(200), nullable=True)
    verdict: Mapped[dict[str, Any]] = mapped_column(JSON)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_by_touch_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LeadTouch(Base):
    """One outbound touch to a lead, from Sales XRay or an outside sender (migration 0166).
    The timeline line stays in ``lead_desk_events`` (``event_id``); this row holds who sent
    it, our own short summary (never the lead's words), the provider and its delivery state,
    the reply that answered it, whether it counted toward the outreach limits and the guard's
    verdict when it went."""

    __tablename__ = "lead_desk_touches"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_lead_desk_touch_tenant"),
        ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_lead_desk_touch_lead",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "person_id"],
            ["memberships.tenant_id", "memberships.person_id"],
            name="fk_lead_desk_touch_person",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "sender_id"],
            ["lead_desk_outreach_senders.tenant_id", "lead_desk_outreach_senders.id"],
            name="fk_lead_desk_touch_sender",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "override_id"],
            ["lead_desk_touch_overrides.tenant_id", "lead_desk_touch_overrides.id"],
            name="fk_lead_desk_touch_override",
        ),
        CheckConstraint(_TOUCH_CHANNELS, name="channel"),
        CheckConstraint(
            "content_kind IN ('text', 'template', 'file', 'quote', 'link', 'call', 'voice')",
            name="content_kind",
        ),
        CheckConstraint("initiated IN ('outreach', 'reply')", name="initiated"),
        CheckConstraint("sender_type IN ('person', 'automation')", name="sender_type"),
        CheckConstraint("(sender_type = 'person') = (person_id IS NOT NULL)", name="person"),
        CheckConstraint(
            "via IN ('app_link', 'cloud', 'api', 'phone', 'manual', 'pulse')",
            name="via",
        ),
        CheckConstraint(_PROVIDERS, name="provider"),
        CheckConstraint(
            "status IN ('queued', 'opened', 'sent', 'delivered', 'read', 'failed', 'expired')",
            name="status",
        ),
        CheckConstraint("(status = 'queued') = (expires_at IS NOT NULL)", name="reservation"),
        Index("ix_lead_desk_touch_lead", "tenant_id", "lead_id", "sent_at"),
        Index(
            "ix_lead_desk_touch_person",
            "tenant_id",
            "person_id",
            "sent_at",
            postgresql_where=text("person_id IS NOT NULL"),
        ),
        Index(
            "ix_lead_desk_touch_sender",
            "tenant_id",
            "sender_id",
            "sent_at",
            postgresql_where=text("sender_id IS NOT NULL"),
        ),
        Index("ix_lead_desk_touch_recent", "tenant_id", "sent_at"),
        Index(
            "ix_lead_desk_touch_open",
            "tenant_id",
            "lead_id",
            "channel",
            "sent_at",
            postgresql_where=text("replied_at IS NULL AND status <> 'failed'"),
        ),
        Index(
            "ix_lead_desk_touch_reserved",
            "expires_at",
            postgresql_where=text("status = 'queued'"),
        ),
        Index(
            "uq_lead_desk_touch_provider",
            "tenant_id",
            "provider",
            text("coalesce(provider_chat_id, '')"),
            "provider_message_id",
            unique=True,
            postgresql_where=text("provider_message_id IS NOT NULL"),
        ),
        Index(
            "uq_lead_desk_touch_client_ref",
            "tenant_id",
            "sender_id",
            "client_ref",
            unique=True,
            postgresql_where=text("client_ref IS NOT NULL"),
        ),
        Index(
            "uq_lead_desk_touch_command",
            "tenant_id",
            "command_id",
            unique=True,
            postgresql_where=text("command_id IS NOT NULL"),
        ),
        Index(
            "uq_lead_desk_touch_event",
            "event_id",
            unique=True,
            postgresql_where=text("event_id IS NOT NULL"),
        ),
        Index(
            "uq_lead_desk_touch_wa",
            "whatsapp_message_id",
            unique=True,
            postgresql_where=text("whatsapp_message_id IS NOT NULL"),
        ),
        Index(
            "uq_lead_desk_touch_social",
            "social_message_id",
            unique=True,
            postgresql_where=text("social_message_id IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    channel: Mapped[str] = mapped_column(String(12))
    content_kind: Mapped[str] = mapped_column(String(12))
    initiated: Mapped[str] = mapped_column(String(8))
    sender_type: Mapped[str] = mapped_column(String(12))
    person_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    sender_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    automation: Mapped[str | None] = mapped_column(String(40), nullable=True)
    campaign_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    via: Mapped[str] = mapped_column(String(12))
    provider: Mapped[str | None] = mapped_column(String(16), nullable=True)
    provider_message_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    provider_chat_id: Mapped[str | None] = mapped_column(String(80), nullable=True)
    client_ref: Mapped[str | None] = mapped_column(String(120), nullable=True)
    summary: Mapped[str | None] = mapped_column(String(280), nullable=True)
    template_name: Mapped[str | None] = mapped_column(String(512), nullable=True)
    attachment: Mapped[dict[str, Any] | None] = mapped_column(
        JSON(none_as_null=True), nullable=True
    )
    quote_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    status: Mapped[str] = mapped_column(String(12))
    status_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(32), nullable=True)
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    counted: Mapped[bool] = mapped_column(Boolean)
    guard: Mapped[dict[str, Any]] = mapped_column(JSON)
    override_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    event_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    whatsapp_message_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    social_message_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    replied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reply_ref: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    request_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    command_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    erased_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeadTouchReply(Base):
    """A reply (or a first message) an outside sender reports (migration 0166). The lead's own
    words (``excerpt``) are kept only when the workspace turns "Keep reply words" on."""

    __tablename__ = "lead_desk_touch_replies"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_lead_desk_touch_reply_lead",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "touch_id"],
            ["lead_desk_touches.tenant_id", "lead_desk_touches.id"],
            name="fk_lead_desk_touch_reply_touch",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "sender_id"],
            ["lead_desk_outreach_senders.tenant_id", "lead_desk_outreach_senders.id"],
            name="fk_lead_desk_touch_reply_sender",
        ),
        CheckConstraint(_TOUCH_CHANNELS, name="channel"),
        CheckConstraint(_PROVIDERS, name="provider"),
        CheckConstraint(
            "kind IN ('text', 'image', 'video', 'audio', 'document', 'sticker', 'reaction',"
            " 'other')",
            name="kind",
        ),
        Index("ix_lead_desk_touch_reply_lead", "tenant_id", "lead_id", "received_at"),
        Index(
            "uq_lead_desk_touch_reply_provider",
            "tenant_id",
            "provider",
            text("coalesce(provider_chat_id, '')"),
            "provider_message_id",
            unique=True,
            postgresql_where=text("provider_message_id IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    lead_id: Mapped[UUID] = mapped_column(Uuid)
    touch_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    sender_id: Mapped[UUID] = mapped_column(Uuid)
    channel: Mapped[str] = mapped_column(String(12))
    provider: Mapped[str | None] = mapped_column(String(16), nullable=True)
    provider_message_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    provider_chat_id: Mapped[str | None] = mapped_column(String(80), nullable=True)
    kind: Mapped[str] = mapped_column(String(12))
    excerpt: Mapped[str | None] = mapped_column(String(280), nullable=True)
    opt_out: Mapped[bool] = mapped_column(Boolean)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    erased_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
