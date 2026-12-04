"""Append-only organisation settings, field definitions and lead field snapshots."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from ac_platform.db.base import Base


class PackSetting(Base):
    __tablename__ = "lead_desk_pack_settings"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id"], ["organisations.tenant_id"], name="fk_pack_settings_org"
        ),
        ForeignKeyConstraint(["actor_person_id"], ["persons.id"], name="fk_pack_settings_actor"),
        UniqueConstraint("tenant_id", "command_id", name="uq_pack_settings_command"),
        CheckConstraint("revision >= 1", name="pack_settings_revision"),
    )
    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    request_sha256: Mapped[str] = mapped_column(String(64))
    config: Mapped[dict[str, Any]] = mapped_column(JSON)
    actor_person_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class FieldDefinitionVersion(Base):
    __tablename__ = "lead_desk_field_definitions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id"], ["organisations.tenant_id"], name="fk_field_definitions_org"
        ),
        ForeignKeyConstraint(
            ["actor_person_id"], ["persons.id"], name="fk_field_definitions_actor"
        ),
        UniqueConstraint("tenant_id", "command_id", name="uq_field_definitions_command"),
        CheckConstraint("revision >= 1", name="field_definitions_revision"),
    )
    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    request_sha256: Mapped[str] = mapped_column(String(64))
    definition: Mapped[dict[str, Any]] = mapped_column(JSON)
    actor_person_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class FieldValueVersion(Base):
    __tablename__ = "lead_desk_field_values"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "lead_id"],
            ["lead_desk_leads.tenant_id", "lead_desk_leads.id"],
            name="fk_field_values_lead",
        ),
        ForeignKeyConstraint(["actor_person_id"], ["persons.id"], name="fk_field_values_actor"),
        UniqueConstraint("tenant_id", "command_id", name="uq_field_values_command"),
        CheckConstraint("revision >= 1", name="field_values_revision"),
    )
    tenant_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    lead_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    command_id: Mapped[UUID] = mapped_column(Uuid)
    request_sha256: Mapped[str] = mapped_column(String(64))
    values: Mapped[dict[str, Any]] = mapped_column(JSON)
    # Field definition revisions used for this write; pack version remains readable.
    definitions: Mapped[dict[str, Any]] = mapped_column(JSON)
    actor_person_id: Mapped[UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
