"""Bounded, workspace-scoped lead exports, source filters and removal previews."""

from __future__ import annotations

import csv
import io
import zipfile
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any, Literal
from uuid import UUID
from xml.sax.saxutils import escape

from pydantic import BaseModel, Field
from sqlalchemy import case, func, select

from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk.capture import flatten, normalise_phone
from ac_platform.lead_desk.contracts import LeadFilter
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadEvent, LeadMeeting, LeadTask

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

MAX_EXPORT = 2000  # Same bound as the importer: every file can be brought back in.
SOURCE_FIELDS = {
    "catalogue": ("catalogue", "project", "project_name", "interest"),
    "campaign": ("campaign_name", "campaign_id", "campaign"),
    "ad_set": ("adset_name", "adset_id", "ad_set"),
    "ad": ("ad_name", "ad_id", "ad"),
    "form": ("form_name", "form_id", "form"),
    "page": ("page_name", "page_id", "page"),
}


class ExportCommand(BaseModel):
    filter: LeadFilter
    format: Literal["csv", "xlsx"] = "csv"
    preset: Literal["reimport", "details"] = "reimport"


class ImpactCommand(BaseModel):
    lead_ids: tuple[UUID, ...] = Field(min_length=1, max_length=500)


class RemovalImpact(BaseModel):
    leads: int
    calls: int
    notes: int
    tasks: int
    meetings: int


def source_clauses(values: Mapping[str, str | UUID | None]) -> list[Any]:
    """Match literal source values, with aliases from file and form intake."""
    from sqlalchemy import or_

    clauses: list[Any] = []
    for name, raw in values.items():
        if raw is None:
            continue
        value = str(raw)
        if name == "import_batch":
            clauses.append(
                Lead.id.in_(
                    select(LeadEvent.lead_id).where(
                        LeadEvent.tenant_id == Lead.tenant_id,
                        LeadEvent.data["import"].as_string() == value,
                    )
                )
            )
        elif name in SOURCE_FIELDS:
            clauses.append(or_(*(column == value for column in source_columns(name))))
    return clauses


def source_columns(name: str) -> list[Any]:
    columns = [
        Lead.payload[path].as_string()
        for key in SOURCE_FIELDS[name]
        for path in (key, ("meta", key), ("attribution", key))
    ]
    if name == "page":
        columns.append(case((Lead.source == "meta", Lead.source_label), else_=None))
    return columns


def contact_numbers(phone: str | None, payload: Mapping[str, Any]) -> tuple[str, ...]:
    """Main number first, then valid alternate numbers; never show arbitrary payload text."""
    values: list[Any] = [phone]
    canonical = payload.get("phone_numbers")
    if isinstance(canonical, list):
        values.extend(canonical)
    else:
        values.extend(
            payload.get(key)
            for key in ("alternate_phone", "secondary_phone", "phone_2", "mobile_2")
        )
    numbers = []
    for raw in values:
        number = normalise_phone(str(raw)) if raw else None
        if number and number not in numbers:
            numbers.append(number)
    return tuple(numbers[:6])


def attribution(payload: Mapping[str, Any]) -> dict[str, str]:
    combined = flatten(payload)
    for name in ("meta", "attribution"):
        nested = payload.get(name)
        if isinstance(nested, dict):
            combined.update(nested)
    payload = combined
    out = {}
    for name, aliases in SOURCE_FIELDS.items():
        for key in aliases:
            value = payload.get(key)
            if value is not None and isinstance(value, (str, int)):
                out[name] = str(value)[:500]
                break
    for key in (
        "utm_source",
        "utm_medium",
        "utm_campaign",
        "utm_content",
        "utm_term",
        "gclid",
        "fbclid",
        "fbc",
        "fbp",
    ):
        value = payload.get(key)
        if isinstance(value, (str, int)):
            out[key] = str(value)[:500]
    return out


async def impact(desk: LeadDesk, command: ImpactCommand) -> RemovalImpact:
    if not desk.viewer.can_delete:
        raise DeskError(403, "Only owners and admins move leads to the Bin.")
    ids = list(
        (
            await desk.db.scalars(
                select(Lead.id).where(desk._seen(), Lead.id.in_(command.lead_ids))
            )
        ).all()
    )

    async def count(model: Any, *extra: Any) -> int:
        return int(
            await desk.db.scalar(
                select(func.count())
                .select_from(model)
                .where(model.tenant_id == desk.tenant_id, model.lead_id.in_(ids), *extra)
            )
            or 0
        )

    return RemovalImpact(
        leads=len(ids),
        calls=await count(LeadEvent, LeadEvent.kind == "call"),
        notes=await count(LeadEvent, LeadEvent.kind == "note"),
        tasks=await count(LeadTask),
        meetings=await count(LeadMeeting),
    )


def safe_cell(raw: Any) -> str:
    """Keep spreadsheet cells as text; reject formula execution in CSV consumers."""
    value = "" if raw is None else str(raw)
    value = "".join(ch for ch in value if ch in "\n\r\t" or ord(ch) >= 32)
    return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) else value


def encode_file(rows: Sequence[Sequence[Any]], format: str) -> bytes:
    if format == "csv":
        output = io.StringIO(newline="")
        csv.writer(output).writerows([[safe_cell(cell) for cell in row] for row in rows])
        return output.getvalue().encode("utf-8-sig")
    # Inline strings prevent formulas and preserve leading zeros. No dependency needed.
    sheet_rows = []
    for row_index, row in enumerate(rows, 1):
        cells = "".join(
            f'<c r="{chr(65 + column)}{row_index}" t="inlineStr"><is><t xml:space="preserve">'
            + escape(
                "".join(ch for ch in str(cell) if ord(ch) >= 32 or ch in "\t\n\r")
                if cell is not None
                else ""
            )
            + "</t></is></c>"
            for column, cell in enumerate(row)
        )
        sheet_rows.append(f'<row r="{row_index}">{cells}</row>')
    output_bytes = io.BytesIO()
    with zipfile.ZipFile(output_bytes, "w", zipfile.ZIP_DEFLATED) as book:
        book.writestr(
            "[Content_Types].xml",
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relatio'
            'nships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-off'
            'icedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlfo'
            'rmats-officedocument.spreadsheetml.worksheet+xml"/>'
            "</Types>",
        )
        book.writestr(
            "_rels/.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/r'
            'elationships/officeDocument" Target="xl/workbook.xml"/>'
            "</Relationships>",
        )
        book.writestr(
            "xl/workbook.xml",
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="'
            'http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
            '<sheet name="Leads" sheetId="1" r:id="rId1"/></sheets>'
            "</workbook>",
        )
        book.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/r'
            'elationships/worksheet" Target="worksheets/sheet1.xml"/>'
            "</Relationships>",
        )
        book.writestr(
            "xl/worksheets/sheet1.xml",
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
            + "".join(sheet_rows)
            + "</sheetData></worksheet>",
        )
    return output_bytes.getvalue()


async def export_file(desk: LeadDesk, command: ExportCommand) -> bytes:
    chosen = command.filter.model_dump(exclude={"test", "older"})
    page = await desk.leads(
        **chosen,
        test_only=command.filter.test,
        older_only=command.filter.older,
        offset=0,
        freeze=MAX_EXPORT,
    )
    if page.total > MAX_EXPORT:
        raise DeskError(422, "Choose fewer leads. Export up to 2,000 at a time.")
    ids = desk.frozen_ids or []
    leads = (
        await desk.db.scalars(select(Lead).where(desk._seen(), Lead.id.in_(ids)).order_by(Lead.id))
    ).all()
    columns = ["name", "phone", "email", "company", "city", "language", "interest"]
    if command.preset == "details":
        columns += ["stage", "source", "created_at", "next_action_at"]
    rows: list[list[Any]] = [columns]
    for lead in leads:
        rows.append(
            [
                getattr(lead, key).isoformat()
                if hasattr(getattr(lead, key), "isoformat")
                else getattr(lead, key)
                for key in columns
            ]
        )
    content = encode_file(rows, command.format)
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        session_id=desk.viewer.session_id,
        action="lead_desk.leads.exported",
        resource_type="lead_desk.export",
        resource_id=None,
        payload={"count": len(leads), "format": command.format, "preset": command.preset},
        now=desk.now,
    )
    return content


async def source_options(desk: LeadDesk) -> dict[str, list[dict[str, str]]]:
    """Pick actual sources on visible leads; bounded values, no unscoped metadata."""
    options: dict[str, list[dict[str, str]]] = {}
    for name in SOURCE_FIELDS:
        column = func.coalesce(*source_columns(name))
        values = await desk.db.scalars(
            select(column)
            .where(desk._seen(), Lead.binned_at.is_(None), column.is_not(None))
            .distinct()
            .order_by(column)
            .limit(100)
        )
        options[name] = [
            {"value": str(value), "label": str(value)} for value in values if str(value).strip()
        ]
    imports = (
        await desk.db.execute(
            select(LeadEvent.data["import"].as_string(), LeadEvent.data["import_file"].as_string())
            .join(Lead, (Lead.id == LeadEvent.lead_id) & (Lead.tenant_id == LeadEvent.tenant_id))
            .where(desk._seen(), LeadEvent.data["import"].as_string().is_not(None))
            .distinct()
            .limit(100)
        )
    ).all()
    options["import_batch"] = [
        {"value": str(key), "label": name or "Imported file"} for key, name in imports
    ]
    return options
