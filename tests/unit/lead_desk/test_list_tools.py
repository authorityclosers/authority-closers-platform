"""Importable exports are safe spreadsheet text, with exact source selections."""

import io
import zipfile
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.dialects import postgresql

from ac_platform.lead_desk.capture import extract, read_file, suggest_mapping
from ac_platform.lead_desk.list_tools import (
    attribution,
    contact_numbers,
    encode_file,
    export_source_fields,
    number_candidates,
    safe_cell,
    source_clauses,
    unique_number_leads,
)
from ac_platform.lead_desk.models import Lead


def test_export_groups_webhook_sources_but_preserves_the_technical_kind() -> None:
    # Port of Growth OS lead-export-source-fields.test.ts @67bc5d1c.
    assert export_source_fields("webhook") == {"source_label": "Website form", "source": "webhook"}


def test_export_unknown_source_never_leaks_an_invalid_display_label() -> None:
    # SX keeps unknown origins explicit instead of guessing website traffic.
    assert export_source_fields(" LEGACY_FORM ") == {
        "source_label": "Other source",
        "source": "LEGACY_FORM",
    }
    assert export_source_fields(None) == {"source_label": "Other source", "source": ""}


@pytest.mark.parametrize("format", ["csv", "xlsx"])
@pytest.mark.parametrize("phone", ["+919876543210", "+12025550123", "+442079460958"])
def test_export_round_trips_phone_and_unicode(format: str, phone: str) -> None:
    data = encode_file(
        [
            ["name", "phone", "email", "company", "city", "language", "interest"],
            [
                "Fictional José",
                phone,
                "fictional@example.test",
                "A & B",
                "Pune",
                "Hindi",
                "Course",
            ],
        ],
        format,
    )
    imported = read_file(f"leads.{format}", data)
    assert len(imported.rows) == 1
    value = extract(imported.rows[0], suggest_mapping(imported.headers))
    assert value.phone == phone
    assert value.name == "Fictional José"
    assert value.email == "fictional@example.test"
    assert value.company == "A & B"


@pytest.mark.parametrize("value", ["=1+1", " +cmd", "\t@SUM(1)", "-12"])
def test_csv_neutralizes_formula_cells(value: str) -> None:
    assert safe_cell(value).startswith("'")


def test_xlsx_never_has_formula_elements_and_removes_xml_control_characters() -> None:
    data = encode_file([["name"], ["=SUM(1)\x00"]], "xlsx")
    with zipfile.ZipFile(io.BytesIO(data)) as book:
        xml = book.read("xl/worksheets/sheet1.xml")
    assert b"<f>" not in xml
    assert b"inlineStr" in xml
    assert b"\x00" not in xml
    assert read_file("leads.xlsx", data).rows[0]["name"] == "=SUM(1)"


def test_numbers_are_normalized_deduplicated_and_bounded() -> None:
    assert contact_numbers(
        "+919876543210", {"phone_numbers": ["98765 43210", "9123456780", "invalid"]}
    ) == (
        "+919876543210",
        "+919123456780",
    )
    assert contact_numbers(None, {"phone_numbers": [["9123456780"], {"9123456780": 0}, True]}) == ()


def test_ambiguous_number_never_picks_one_lead_over_another() -> None:
    first = Lead(id=uuid4(), phone="+919876543210", payload={"phone_numbers": ["91234 56780"]})
    second = Lead(id=uuid4(), phone="+919123456780", payload={})
    wanted = {"+919876543210", "+919123456780"}
    assert unique_number_leads([first], wanted) == {number: first for number in wanted}
    assert unique_number_leads([first, second], wanted) == {"+919876543210": first}
    # Retired aliases and malformed payloads cannot create a false exact match.
    first.payload = {"phone_numbers": [], "alternate_phone": "+919123456780"}
    assert unique_number_leads([first], wanted) == {"+919876543210": first}
    first.payload = {"phone_numbers": {"bad": True}, "alternate_phone": "91234 56780"}
    assert unique_number_leads([first], wanted)["+919123456780"] is first


def test_number_lookup_uses_bound_values_and_handles_non_array_payloads() -> None:
    query = select(Lead).where(Lead.tenant_id == uuid4(), number_candidates({"+919123456780"}))
    compiled = query.compile(dialect=postgresql.dialect())
    sql = str(compiled)
    assert "jsonb_array_elements_text(CASE WHEN" in sql
    assert "lead_desk_leads.tenant_id =" in sql
    assert "+919123456780" not in sql
    assert any(
        "09123456780" in value
        for value in compiled.params.values()
        if isinstance(value, (set, list, tuple))
    )


def test_attribution_only_exposes_known_scalar_fields() -> None:
    assert attribution(
        {
            "campaign_name": "Spring",
            "ad_id": 12,
            "gclid": "click",
            "secret": "hidden",
            "form_name": {"bad": True},
        }
    ) == {
        "campaign": "Spring",
        "ad": "12",
        "gclid": "click",
    }


def test_import_filter_is_correlated_to_the_lead_workspace() -> None:
    query = select(Lead.id).where(*source_clauses({"import_batch": uuid4(), "campaign": "100%"}))
    sql = str(query.compile(dialect=postgresql.dialect()))
    assert "lead_desk_events.tenant_id = lead_desk_leads.tenant_id" in sql
    assert "100%" not in sql  # values are bound parameters, never SQL patterns


def test_nested_live_ad_attribution_is_available() -> None:
    assert attribution(
        {
            "meta": {"campaign_name": "Spring", "adset_name": "Course"},
            "attribution": {"utm_source": "search"},
        }
    ) == {"campaign": "Spring", "ad_set": "Course", "utm_source": "search"}


def test_month_presets_follow_business_midnight_at_year_boundary() -> None:
    from datetime import UTC, datetime
    from types import SimpleNamespace

    from ac_platform.lead_desk.store import LeadDesk

    # Already January in the business timezone, still December in UTC.
    now = datetime(2026, 12, 31, 20, tzinfo=UTC)
    desk = SimpleNamespace(now=now, _day_start=lambda: datetime(2026, 12, 31, 18, 30, tzinfo=UTC))
    values = LeadDesk._list_filters(desk, source=None, due=None, contact=None, created="this_month")
    compiled = select(Lead.id).where(*values).compile(dialect=postgresql.dialect())
    assert datetime(2026, 12, 31, 18, 30, tzinfo=UTC) in compiled.params.values()
    assert datetime(2027, 1, 31, 18, 30, tzinfo=UTC) in compiled.params.values()
