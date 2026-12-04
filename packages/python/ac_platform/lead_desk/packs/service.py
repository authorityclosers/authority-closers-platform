"""Organisation-scoped choices and typed lead fields, with append-only history.

A setting never changes a journey or report implicitly. Existing workspaces read
an empty selection. The first dismiss/selection is an explicit admin command.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator
from sqlalchemy import Numeric, cast, exists, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.packs.models import (
    FieldDefinitionVersion,
    FieldValueVersion,
    PackSetting,
)
from ac_platform.lead_desk.packs.registry import (
    FEATURES,
    VERSION,
    Feature,
    FieldDefinition,
    feature_enabled,
    pack,
    registry,
)
from ac_platform.lead_desk.packs.values import (
    InvalidField,
    Value,
    export_value,
    from_cell,
    normalise,
)
from ac_platform.tenancy.models import Organisation
from ac_platform.tenancy.roles import can

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Choice(Model):
    pack_id: str | None = Field(default=None, max_length=40)
    subtype: str | None = Field(default=None, max_length=40)
    pack_version: int = Field(default=VERSION, ge=1)
    features: dict[Feature, StrictBool] = Field(default_factory=dict)
    prompt_dismissed: bool = False

    @model_validator(mode="after")
    def complete(self) -> Self:
        if self.pack_id is None:
            if self.subtype is not None or self.features:
                raise ValueError("Choose a business before changing its features.")
        else:
            pack(self.pack_id, self.pack_version).require_subtype(self.subtype)
        return self


class ChoiceCommand(Choice):
    tenant_id: UUID
    command_id: UUID
    expected_revision: int = Field(ge=0)


class DefinitionCommand(Model):
    tenant_id: UUID
    command_id: UUID
    expected_revision: int = Field(ge=0)
    definition: FieldDefinition


class ValuesCommand(Model):
    command_id: UUID
    expected_revision: int = Field(ge=0)
    expected_lead_revision: int = Field(ge=1)
    catalog_token: str = Field(pattern=r"^[a-f0-9]{64}$")
    values: dict[str, Any] = Field(max_length=150)


class DefinitionView(Model):
    definition: FieldDefinition
    revision: int


class WorkspaceView(Model):
    tenant_id: UUID
    revision: int
    choice: Choice
    can_manage: bool
    offer_choice: bool
    suggestion: str | None
    features: dict[str, bool] | None
    words: dict[str, str] | None


class Catalog(Model):
    workspace: WorkspaceView
    fields: tuple[DefinitionView, ...]
    token: str


class FieldRows(Model):
    fields: tuple[DefinitionView, ...]
    token: str
    values: dict[str, dict[str, Any]]
    names: dict[str, str]


class ExportFields(Model):
    lead_ids: tuple[UUID, ...] = Field(min_length=1, max_length=200)
    fields: tuple[str, ...] = Field(default=(), max_length=150)


class LeadFields(Model):
    revision: int
    lead_revision: int
    catalog_token: str
    fields: tuple[DefinitionView, ...]
    values: dict[str, Any]
    can_edit: bool


def digest(value: object) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


class Fields:
    def __init__(self, desk: LeadDesk):
        self.desk = desk
        self.db: AsyncSession = desk.db
        self.tenant = desk.tenant_id

    def require_admin(self) -> None:
        if not can(self.desk.viewer.role, "members.manage"):
            raise DeskError(
                403, "Only an owner or admin can change the workspace's business or fields."
            )

    async def lock_org(self) -> None:
        org = await self.db.scalar(
            select(Organisation).where(Organisation.tenant_id == self.tenant).with_for_update()
        )
        if org is None:
            raise DeskError(404, "This organisation is unavailable.")

    async def setting(self) -> PackSetting | None:
        row: PackSetting | None = await self.db.scalar(
            select(PackSetting)
            .where(PackSetting.tenant_id == self.tenant)
            .order_by(PackSetting.revision.desc())
            .limit(1)
        )
        return row

    async def workspace(self) -> WorkspaceView:
        row = await self.setting()
        choice = Choice.model_validate(row.config if row else {})
        admin = can(self.desk.viewer.role, "members.manage")
        suggestion = None
        if admin and choice.pack_id is None and not choice.prompt_dismissed:
            journey = await self.desk._labels("main")
            suggestion = next(
                (
                    p.id
                    for p in registry().values()
                    if journey.industry in p.stage_profiles.values()
                ),
                None,
            )
        selected = pack(choice.pack_id, choice.pack_version) if choice.pack_id else None
        return WorkspaceView(
            tenant_id=self.tenant,
            revision=row.revision if row else 0,
            choice=choice,
            can_manage=admin,
            offer_choice=admin and not choice.prompt_dismissed and choice.pack_id is None,
            suggestion=suggestion,
            features={
                f: feature_enabled(
                    choice.pack_id, choice.pack_version, f, choice.features, legacy=False
                )
                for f in FEATURES
            }
            if selected
            else None,
            words=selected.words.model_dump() if selected else None,
        )

    async def choose(self, command: ChoiceCommand) -> WorkspaceView:
        self.require_admin()
        if command.tenant_id != self.tenant:
            raise DeskError(409, "The workspace changed. Reopen its business settings.")
        await self.lock_org()
        hashed = digest(command.model_dump(mode="json"))
        seen = await self.db.scalar(
            select(PackSetting).where(
                PackSetting.tenant_id == self.tenant, PackSetting.command_id == command.command_id
            )
        )
        if seen:
            self.require_retry(seen, hashed)
            return await self.workspace()
        row = await self.setting()
        revision = row.revision if row else 0
        if revision != command.expected_revision:
            raise DeskError(409, "The business settings changed. Reload before saving.")
        config = Choice.model_validate(
            command.model_dump(exclude={"command_id", "expected_revision", "tenant_id"})
        ).model_dump(mode="json")
        self.db.add(
            PackSetting(
                tenant_id=self.tenant,
                revision=revision + 1,
                command_id=command.command_id,
                request_sha256=hashed,
                config=config,
                actor_person_id=self.desk.viewer.person_id,
                created_at=self.desk.now,
            )
        )
        await self.audit(
            "industry_chosen",
            "organisation",
            self.tenant,
            {"pack_id": config["pack_id"], "subtype": config["subtype"], "revision": revision + 1},
        )
        await self.db.flush()
        return await self.workspace()

    def require_retry(
        self, row: PackSetting | FieldDefinitionVersion | FieldValueVersion, hashed: str
    ) -> None:
        if row.actor_person_id != self.desk.viewer.person_id or row.request_sha256 != hashed:
            raise DeskError(
                409, "This request id has already been used. Reload before trying again."
            )

    async def latest_definitions(self) -> dict[str, FieldDefinitionVersion]:
        latest = (
            select(
                FieldDefinitionVersion.key,
                func.max(FieldDefinitionVersion.revision).label("revision"),
            )
            .where(FieldDefinitionVersion.tenant_id == self.tenant)
            .group_by(FieldDefinitionVersion.key)
            .subquery()
        )
        rows = await self.db.scalars(
            select(FieldDefinitionVersion)
            .join(
                latest,
                (FieldDefinitionVersion.key == latest.c.key)
                & (FieldDefinitionVersion.revision == latest.c.revision),
            )
            .where(FieldDefinitionVersion.tenant_id == self.tenant)
            .order_by(FieldDefinitionVersion.key)
        )
        return {r.key: r for r in rows}

    async def catalog(self, *, include_archived: bool = False, role: str | None = None) -> Catalog:
        workspace = await self.workspace()
        chosen = workspace.choice
        seeded = (
            pack(chosen.pack_id, chosen.pack_version).fields_for(chosen.subtype)
            if chosen.pack_id
            else ()
        )
        if chosen.pack_id == "real_estate" and not feature_enabled(
            chosen.pack_id, chosen.pack_version, "buyer_profile", chosen.features, legacy=True
        ):
            seeded = tuple(f for f in seeded if f.group != "Buyer profile")
        overrides = await self.latest_definitions()
        definitions = {f.key: DefinitionView(definition=f, revision=0) for f in seeded}
        for key, row in overrides.items():
            if key.startswith("custom.") or key in definitions:
                definitions[key] = DefinitionView(
                    definition=FieldDefinition.model_validate(row.definition), revision=row.revision
                )
        # Build concurrency token before projecting roles: it fences hidden updates as
        # well, but exposes only a hash, never hidden labels, keys or values.
        viewer_role = role or self.desk.viewer.role
        token = digest(
            {
                "tenant_id": str(self.tenant),
                "viewer_role": viewer_role,
                "setting_revision": workspace.revision,
                "definitions": [
                    definitions[key].model_dump(mode="json") for key in sorted(definitions)
                ],
            }
        )
        visible = tuple(
            d
            for d in definitions.values()
            if d.definition.visible(viewer_role)
            or (include_archived and viewer_role in {"owner", "admin"})
        )
        return Catalog(workspace=workspace, fields=visible, token=token)

    async def define(self, command: DefinitionCommand) -> Catalog:
        self.require_admin()
        if command.tenant_id != self.tenant:
            raise DeskError(409, "The workspace changed. Reopen its fields.")
        await self.lock_org()
        definition = command.definition
        hashed = digest(command.model_dump(mode="json"))
        seen = await self.db.scalar(
            select(FieldDefinitionVersion).where(
                FieldDefinitionVersion.tenant_id == self.tenant,
                FieldDefinitionVersion.command_id == command.command_id,
            )
        )
        if seen:
            self.require_retry(seen, hashed)
            return await self.catalog()
        rows = await self.latest_definitions()
        row = rows.get(definition.key)
        revision = row.revision if row else 0
        if revision != command.expected_revision:
            raise DeskError(409, "This field changed. Reload before saving.")
        seed = next(
            (f for p in registry().values() for f in p.fields if f.key == definition.key), None
        )
        if seed is None and not definition.key.startswith("custom."):
            raise DeskError(422, "Workspace field keys start with custom.")
        before = FieldDefinition.model_validate(row.definition) if row else seed
        if before and (before.type != definition.type or before.subtypes != definition.subtypes):
            raise DeskError(
                422, "A field's type and sub-types cannot change. Archive it and add another field."
            )
        if before and before.sensitive and not definition.sensitive:
            raise DeskError(422, "Keep this field sensitive to protect existing values.")
        if row is None and len(rows) >= 150:
            raise DeskError(422, "A workspace can configure at most 150 fields.")
        self.db.add(
            FieldDefinitionVersion(
                tenant_id=self.tenant,
                key=definition.key,
                revision=revision + 1,
                command_id=command.command_id,
                request_sha256=hashed,
                definition=definition.model_dump(mode="json"),
                actor_person_id=self.desk.viewer.person_id,
                created_at=self.desk.now,
            )
        )
        await self.audit(
            "field_defined",
            "organisation",
            self.tenant,
            {"key": definition.key, "revision": revision + 1},
        )
        await self.db.flush()
        return await self.catalog()

    async def current_values(self, lead_id: UUID) -> FieldValueVersion | None:
        row: FieldValueVersion | None = await self.db.scalar(
            select(FieldValueVersion)
            .where(FieldValueVersion.tenant_id == self.tenant, FieldValueVersion.lead_id == lead_id)
            .order_by(FieldValueVersion.revision.desc())
            .limit(1)
        )
        return row

    async def read(self, lead_id: UUID) -> LeadFields:
        lead = await self.desk._lead(lead_id)
        row = await self.current_values(lead_id)
        catalog = await self.catalog()
        allowed = {f.definition.key for f in catalog.fields}
        return LeadFields(
            revision=row.revision if row else 0,
            lead_revision=lead.revision,
            catalog_token=catalog.token,
            fields=catalog.fields,
            values={k: v for k, v in (row.values if row else {}).items() if k in allowed},
            can_edit=can(self.desk.viewer.role, "leads.work")
            and (self.desk.viewer.can_manage or lead.owner_person_id == self.desk.viewer.person_id),
        )

    async def save(
        self, lead_id: UUID, command: ValuesCommand, *, creating: str | None = None
    ) -> LeadFields:
        # Lock in the same order for every writer. A concurrent type/visibility change
        # must not race a write admitted under the previous field catalog.
        await self.lock_org()
        lead = await self.desk._lead(lead_id, lock=True)
        allowed = self.desk.viewer.can_manage or lead.owner_person_id == self.desk.viewer.person_id
        if creating is not None:
            allowed = allowed or (
                lead.created_by_person_id == self.desk.viewer.person_id
                and lead.created_at == self.desk.now
            )
        if not can(self.desk.viewer.role, "leads.work") or not allowed:
            raise DeskError(403, "Only the lead's owner or a manager can change these fields.")
        hashed = digest({"lead_id": str(lead_id), **command.model_dump(mode="json")})
        seen = await self.db.scalar(
            select(FieldValueVersion).where(
                FieldValueVersion.tenant_id == self.tenant,
                FieldValueVersion.command_id == command.command_id,
            )
        )
        if seen:
            self.require_retry(seen, hashed)
            return await self.read(lead_id)
        if await self.desk._command_seen(command.command_id) is not None:
            raise DeskError(409, "This request id was already used for another lead action.")
        current = await self.current_values(lead_id)
        catalog = await self.catalog()
        if (
            command.expected_revision != (current.revision if current else 0)
            or command.expected_lead_revision != lead.revision
            or command.catalog_token != catalog.token
        ):
            raise DeskError(409, "The lead or its fields changed. Reload before saving.")
        by_key = {f.definition.key: f for f in catalog.fields}
        if any(key not in by_key for key in command.values):
            raise DeskError(403, "A field is hidden, archived or unavailable in this workspace.")
        values = dict(current.values if current else {})
        versions = dict(current.definitions if current else {})
        changed: list[str] = []
        for key, raw in command.values.items():
            definition = by_key[key].definition
            if definition.type == "link_project" and raw is not None:
                # Projects arrive with P1-2. Accepting an arbitrary UUID here would
                # create cross-workspace references before their authority exists.
                raise DeskError(422, "Add projects to this workspace before linking one.")
            try:
                value = normalise(definition, raw)
            except InvalidField as error:
                raise DeskError(422, f"{definition.label}: {error}") from None
            encoded = list(value) if isinstance(value, tuple) else value
            if key in values and values[key] == encoded:
                continue
            changed.append(key)
            values[key] = encoded
            versions[key] = {
                "revision": by_key[key].revision,
                "pack_version": catalog.workspace.choice.pack_version,
                "source": "manual",
            }
        if creating is not None:
            versions["__creation_request"] = creating
        self.db.add(
            FieldValueVersion(
                tenant_id=self.tenant,
                lead_id=lead_id,
                revision=(current.revision if current else 0) + 1,
                command_id=command.command_id,
                request_sha256=hashed,
                values=values,
                definitions=versions,
                actor_person_id=self.desk.viewer.person_id,
                created_at=self.desk.now,
            )
        )
        if changed:
            lead.revision += 1
            lead.updated_at = self.desk.now
            # Private contents never enter the generic timeline or ad payload.
            self.desk._event(
                lead,
                "edited",
                {"changed": ["custom_fields"]},
                actor=self.desk.viewer.person_id,
                command_id=command.command_id,
            )
        await self.audit(
            "fields_changed", "lead", lead_id, {"fields": sorted(changed), "unchanged": not changed}
        )
        await self.db.flush()
        return await self.read(lead_id)

    async def capture_values(
        self,
        lead: Any,
        raw: dict[str, Any],
        command_id: UUID,
        *,
        replace: bool = False,
        allow_inactive: bool = False,
    ) -> None:
        """Only the authenticated intake/CSV engine calls this, under its org lock.

        Source-key authority admits creation and declared mapped fields, without
        impersonating a session role. Unknown/archived fields fail before persistence.
        Existing human-entered values are kept unless an admin chose import Replace.
        """
        if len(raw) > 150:
            raise DeskError(422, "Send at most 150 custom field values.")
        catalog = await self.catalog(role="admin" if self.desk.viewer.role == "system" else None)
        definitions = {item.definition.key: item for item in catalog.fields}
        if allow_inactive:
            # A configured source keeps its original typed targets after a pack
            # switch. Values remain stored and hidden under the old pack namespace.
            definitions = {
                f.key: DefinitionView(definition=f, revision=0)
                for p in registry().values()
                for f in p.fields
            }
            for key, row in (await self.latest_definitions()).items():
                definitions[key] = DefinitionView(
                    definition=FieldDefinition.model_validate(row.definition), revision=row.revision
                )
        if any(key not in definitions or definitions[key].definition.archived for key in raw):
            raise DeskError(422, "Map only known fields from this workspace.")
        hashed = digest({"lead": str(lead.id), "values": raw, "replace": replace})
        seen = await self.db.scalar(
            select(FieldValueVersion).where(
                FieldValueVersion.tenant_id == self.tenant,
                FieldValueVersion.command_id == command_id,
            )
        )
        if seen:
            if seen.request_sha256 != hashed:
                raise DeskError(409, "This intake field request was already used.")
            return
        if await self.desk._command_seen(command_id) is not None:
            raise DeskError(409, "This intake request id was already used for another lead action.")
        current = await self.current_values(lead.id)
        values = dict(current.values if current else {})
        versions = dict(current.definitions if current else {})
        changed = []
        for key, cell in raw.items():
            item = definitions[key]
            if item.definition.type == "link_project" and cell not in (None, ""):
                raise DeskError(422, "Add projects before mapping a project field.")
            try:
                value = normalise(item.definition, from_cell(item.definition, cell))
            except InvalidField as error:
                raise DeskError(422, f"{item.definition.label}: {error}") from None
            if not replace and values.get(key) is not None:
                continue
            encoded = list(value) if isinstance(value, tuple) else value
            if values.get(key) == encoded and key in values:
                continue
            values[key] = encoded
            versions[key] = {
                "revision": item.revision,
                "pack_version": catalog.workspace.choice.pack_version,
                "source": "intake",
            }
            changed.append(key)
        if not changed:
            return
        self.db.add(
            FieldValueVersion(
                tenant_id=self.tenant,
                lead_id=lead.id,
                revision=(current.revision if current else 0) + 1,
                command_id=command_id,
                request_sha256=hashed,
                values=values,
                definitions=versions,
                actor_person_id=self.desk.viewer.person_id,
                created_at=self.desk.now,
            )
        )
        lead.revision += 1
        lead.updated_at = self.desk.now
        self.desk._event(
            lead, "edited", {"changed": ["custom_fields"]}, actor=None, command_id=command_id
        )
        await AuditRepository(self.db).append(
            tenant_id=self.tenant,
            actor_person_id=self.desk.viewer.person_id,
            actor_type="system",
            action="lead_desk.packs.fields_captured",
            resource_type="lead",
            resource_id=lead.id,
            payload={"fields": sorted(changed)},
            now=self.desk.now,
        )
        await self.db.flush()

    async def filter_clause(self, key: str, operation: str, raw: object) -> Any:
        from ac_platform.lead_desk.models import Lead

        catalog = await self.catalog()
        definition = next((v.definition for v in catalog.fields if v.definition.key == key), None)
        if definition is None:
            raise DeskError(403, "Choose a visible field in this workspace.")
        if operation not in {"eq", "gte", "lte", "contains", "is_set", "is_empty"}:
            raise DeskError(422, "Choose a field filter operation.")
        latest = (
            select(
                FieldValueVersion.lead_id, func.max(FieldValueVersion.revision).label("revision")
            )
            .where(FieldValueVersion.tenant_id == self.tenant)
            .group_by(FieldValueVersion.lead_id)
            .subquery()
        )
        query = (
            select(FieldValueVersion.lead_id)
            .join(
                latest,
                (FieldValueVersion.lead_id == latest.c.lead_id)
                & (FieldValueVersion.revision == latest.c.revision),
            )
            .where(FieldValueVersion.tenant_id == self.tenant, FieldValueVersion.lead_id == Lead.id)
        )
        cell = FieldValueVersion.values[key]
        text = cell.as_string()
        if definition.sensitive and operation not in {"is_set", "is_empty"}:
            raise DeskError(422, "Use a presence filter for this sensitive field.")
        if operation in {"is_set", "is_empty"}:
            found = exists(query.where(text.is_not(None)))
            return ~found if operation == "is_empty" else found
        try:
            if definition.type == "yes_no" and raw in {"true", "false"}:
                raw = raw == "true"
            value = normalise(
                definition, [raw] if definition.type in {"multi_select", "tags"} else raw
            )
        except InvalidField as error:
            raise DeskError(422, str(error)) from None
        if value is None:
            raise DeskError(422, "Enter a value or use the empty filter.")
        if definition.type in {"multi_select", "tags"}:
            if operation not in {"contains", "eq"}:
                raise DeskError(422, "Choose contains for a list field.")
            if not isinstance(value, tuple):
                raise DeskError(422, "Choose a list value.")
            condition = cast(cell, JSONB).contains(list(value))
        elif operation == "contains":
            if definition.type != "text" or not isinstance(value, str):
                raise DeskError(422, "Contains applies to text or list fields.")
            condition = text.contains(value, autoescape=True)
        elif definition.type in {"number", "money_inr", "percent"}:
            number = cast(text, Numeric)
            if not isinstance(value, str):
                raise DeskError(422, "Enter a number for this field.")
            numeric_value = Decimal(value)
            condition = (
                number >= numeric_value
                if operation == "gte"
                else number <= numeric_value
                if operation == "lte"
                else number == numeric_value
            )
        elif operation != "eq" and definition.type not in {"date", "datetime"}:
            raise DeskError(422, "Use equals for this field.")
        elif definition.type == "yes_no":
            condition = cell.as_boolean() == value
        else:
            condition = (
                text >= value
                if operation == "gte"
                else text <= value
                if operation == "lte"
                else text == value
            )
        return exists(query.where(condition))

    async def rows(self, lead_ids: tuple[UUID, ...]) -> FieldRows:
        from ac_platform.lead_desk.models import Lead

        if len(lead_ids) > 200 or len(set(lead_ids)) != len(lead_ids):
            raise DeskError(422, "Choose at most 200 distinct leads.")
        leads = (
            (
                await self.db.scalars(
                    select(Lead).where(
                        Lead.id.in_(lead_ids), self.desk._visible(), Lead.binned_at.is_(None)
                    )
                )
            ).all()
            if lead_ids
            else []
        )
        if len(leads) != len(lead_ids):
            raise DeskError(404, "One of these leads is not on your desk.")
        catalog = await self.catalog()
        allowed = {item.definition.key for item in catalog.fields}
        latest = (
            select(
                FieldValueVersion.lead_id, func.max(FieldValueVersion.revision).label("revision")
            )
            .where(
                FieldValueVersion.tenant_id == self.tenant, FieldValueVersion.lead_id.in_(lead_ids)
            )
            .group_by(FieldValueVersion.lead_id)
            .subquery()
        )
        rows = (
            (
                await self.db.scalars(
                    select(FieldValueVersion)
                    .join(
                        latest,
                        (FieldValueVersion.lead_id == latest.c.lead_id)
                        & (FieldValueVersion.revision == latest.c.revision),
                    )
                    .where(FieldValueVersion.tenant_id == self.tenant)
                )
            ).all()
            if lead_ids
            else []
        )
        values: dict[str, dict[str, Any]] = {str(lead.id): {} for lead in leads}
        for row in rows:
            values[str(row.lead_id)] = {
                key: value for key, value in row.values.items() if key in allowed
            }
        return FieldRows(
            fields=catalog.fields,
            token=catalog.token,
            values=values,
            names={str(lead.id): lead.name for lead in leads},
        )

    async def export_rows(self, command: ExportFields) -> str:
        rows = await self.rows(command.lead_ids)
        visible = {item.definition.key: item.definition for item in rows.fields}
        if any(key not in visible for key in command.fields):
            raise DeskError(403, "Choose visible fields in this workspace.")
        definitions = [
            definition
            for key, definition in visible.items()
            if (not command.fields or key in command.fields)
            and definition.can_export(self.desk.viewer.role)
        ]
        stream = io.StringIO(newline="")
        writer = csv.writer(stream)
        writer.writerow(["lead_id", "name", *(d.key for d in definitions)])
        name_field = FieldDefinition(key="name", label="Name", type="text")
        for lead in command.lead_ids:
            key = str(lead)
            values = []
            for definition in definitions:
                raw = rows.values[key].get(definition.key)
                cell = export_value(
                    definition, tuple(raw) if isinstance(raw, list) else raw, self.desk.viewer.role
                )
                values.append(cell or "")
            writer.writerow(
                [key, export_value(name_field, rows.names[key], self.desk.viewer.role), *values]
            )
        if stream.tell() > 16 * 1024 * 1024:
            raise DeskError(413, "Export fewer leads at a time.")
        await self.audit(
            "fields_exported",
            "organisation",
            self.tenant,
            {"leads": len(command.lead_ids), "fields": [d.key for d in definitions]},
        )
        return stream.getvalue()

    async def export(self, lead_id: UUID) -> dict[str, str]:
        view = await self.read(lead_id)
        out: dict[str, str] = {}
        for item in view.fields:
            raw = view.values.get(item.definition.key)
            value: Value = tuple(raw) if isinstance(raw, list) else raw
            text = export_value(item.definition, value, self.desk.viewer.role)
            if text is not None:
                out[item.definition.key] = text
        return out

    async def audit(self, action: str, kind: str, resource: UUID, payload: dict[str, Any]) -> None:
        await AuditRepository(self.db).append(
            tenant_id=self.tenant,
            actor_person_id=self.desk.viewer.person_id,
            actor_type="person",
            action="lead_desk.packs." + action,
            resource_type=kind,
            resource_id=resource,
            payload=payload,
            now=self.desk.now,
        )
