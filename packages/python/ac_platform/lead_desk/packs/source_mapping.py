"""Explicit source maps separate typed values from generic payload/ads data."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from uuid import UUID

from pydantic import Field
from sqlalchemy import select

from ac_platform.lead_desk.capture import ALIASES, REFERENCE_KEYS, flatten, key
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import LeadSource
from ac_platform.lead_desk.packs.service import Fields, Model, digest

KEY = "custom_field_mapping"


class MappingCommand(Model):
    tenant_id: UUID
    command_id: UUID
    expected_token: str = Field(pattern=r"^[a-f0-9]{64}$")
    mapping: dict[str, str] = Field(max_length=150)


class MappingView(Model):
    tenant_id: UUID
    source_id: UUID
    token: str
    mapping: dict[str, str]


class MappingSource(Model):
    source_id: UUID
    label: str
    kind: str
    active: bool


class MappingSources(Model):
    sources: tuple[MappingSource, ...]


async def list_sources(fields: Fields) -> MappingSources:
    """All intake sources, including connected Meta Pages; never return keys/config."""
    fields.require_admin()
    rows = (
        await fields.db.scalars(
            select(LeadSource)
            .where(LeadSource.tenant_id == fields.tenant)
            .order_by(LeadSource.created_at, LeadSource.id)
        )
    ).all()
    return MappingSources(
        sources=tuple(
            MappingSource(source_id=row.id, label=row.label, kind=row.kind, active=row.active)
            for row in rows
        )
    )


def mapped_record(
    record: Mapping[str, Any], config: Mapping[str, Any]
) -> tuple[Mapping[str, Any], dict[str, Any] | None]:
    mapping = config.get(KEY)
    if not isinstance(mapping, dict) or not mapping:
        return record, None
    flat = flatten(record, preserve_arrays=True)
    headers = set(mapping.values())
    values = {
        target: flat[header]
        for target, header in mapping.items()
        if header in flat and flat[header] not in (None, "", [])
    }

    def strip(value: Any) -> Any:
        if isinstance(value, dict):
            return {name: strip(child) for name, child in value.items() if name not in headers}
        if isinstance(value, list):
            return [
                strip(child)
                for child in value
                if not (isinstance(child, dict) and child.get("name") in headers)
            ]
        return value

    return strip(dict(record)), values or None


async def read(
    fields: Fields, source_id: UUID, *, lock: bool = False
) -> tuple[LeadSource, MappingView]:
    fields.require_admin()
    query = select(LeadSource).where(
        LeadSource.tenant_id == fields.tenant, LeadSource.id == source_id
    )
    source = await fields.db.scalar(query.with_for_update() if lock else query)
    if source is None:
        raise DeskError(404, "This source is not in your workspace.")
    mapping = (source.config or {}).get(KEY) or {}
    token = digest(
        {"source": str(source.id), "updated_at": source.updated_at.isoformat(), "mapping": mapping}
    )
    return source, MappingView(
        tenant_id=fields.tenant, source_id=source.id, token=token, mapping=mapping
    )


async def save(fields: Fields, source_id: UUID, command: MappingCommand) -> MappingView:
    fields.require_admin()
    if command.tenant_id != fields.tenant:
        raise DeskError(409, "The workspace changed. Reopen this source.")
    source, current = await read(fields, source_id, lock=True)
    # Intake already holds its source row before locking the organisation/catalog.
    # Keep the same order so editing a mapping cannot deadlock a capture.
    await fields.lock_org()
    hashed = digest(command.model_dump(mode="json"))
    last = (source.config or {}).get("custom_field_mapping_command") or {}
    if last.get("id") == str(command.command_id):
        if last.get("hash") != hashed or last.get("actor") != str(fields.desk.viewer.person_id):
            raise DeskError(409, "This request id was already used.")
        return current
    if command.expected_token != current.token:
        raise DeskError(409, "The source changed. Reload before mapping its fields.")
    catalog = await fields.catalog()
    allowed = {v.definition.key for v in catalog.fields}
    reserved = {key(v) for values in ALIASES.values() for v in values} | {
        key(v) for v in REFERENCE_KEYS
    }
    if not set(command.mapping) <= allowed:
        raise DeskError(422, "Choose current fields from this workspace.")
    if any(
        not header or len(header) > 120 or key(header) in reserved
        for header in command.mapping.values()
    ):
        raise DeskError(422, "Map a form answer; keep contact and source-id fields as they are.")
    source.config = {
        **(source.config or {}),
        KEY: command.mapping,
        "custom_field_mapping_version": catalog.workspace.choice.pack_version,
        "custom_field_mapping_command": {
            "id": str(command.command_id),
            "hash": hashed,
            "actor": str(fields.desk.viewer.person_id),
        },
    }
    source.updated_at = fields.desk.now
    await fields.audit(
        "source_fields_mapped",
        "lead_source",
        source.id,
        {"fields": sorted(command.mapping), "mapping": dict(command.mapping)},
    )
    await fields.db.flush()
    return (await read(fields, source_id))[1]
