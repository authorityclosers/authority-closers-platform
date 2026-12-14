"""Shared scheduling state for the conversation provider queue."""

from sqlalchemy import JSON, CheckConstraint, Index, Integer, text
from sqlalchemy.orm import Mapped, mapped_column

from ac_platform.db.base import Base
from ac_platform.outbox.models import Job


class ProviderLaneState(Base):
    """One row per queue, shared by claimers and read by submission polls."""

    __tablename__ = "conversation_provider_lane_state"
    __table_args__ = (
        CheckConstraint("id = 1", name="singleton"),
        CheckConstraint("provider_consumers BETWEEN 1 AND 8", name="consumer_bounds"),
        CheckConstraint("max_lanes_per_org BETWEEN 1 AND 8", name="org_cap_bounds"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    provider_consumers: Mapped[int] = mapped_column(Integer, server_default="1")
    max_lanes_per_org: Mapped[int] = mapped_column(Integer, server_default="1")
    recent_tenants: Mapped[list[str]] = mapped_column(JSON, server_default="[]")


Index(
    "ix_jobs_conversation_provider_queue",
    Job.status,
    Job.available_at,
    Job.created_at,
    Job.id,
    postgresql_where=text(
        "kind = 'conversation.infer_provider.v1' AND status IN ('queued','retry_wait','leased')"
    ),
).ddl_if(dialect="postgresql")

Index(
    "ix_jobs_conversation_provider_durations",
    Job.receipt_recorded_at.desc(),
    Job.id.desc(),
    postgresql_where=text(
        "kind = 'conversation.infer_provider.v1' AND status = 'succeeded' "
        "AND dispatch_started_at IS NOT NULL AND receipt_recorded_at >= dispatch_started_at"
    ),
).ddl_if(dialect="postgresql")
