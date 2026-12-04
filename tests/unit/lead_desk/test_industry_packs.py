"""The industry manifest, explicit selection boundary and shared typed value contract."""

import copy
import json
from datetime import datetime
from importlib.resources import files

import pytest
from pydantic import ValidationError

from ac_platform.lead_desk.journey.templates import KINDS, MILESTONES, template
from ac_platform.lead_desk.packs.registry import (
    FEATURES,
    FieldDefinition,
    build,
    feature_enabled,
    pack,
    registry,
)
from ac_platform.lead_desk.packs.service import Choice
from ac_platform.lead_desk.packs.values import InvalidField, ad_value, export_value, normalise


def test_manifest_seeds_all_eight_packs_and_97_fields_without_activating_them() -> None:
    packs = registry()
    assert tuple(packs) == (
        "real_estate",
        "education",
        "insurance",
        "loans",
        "solar",
        "healthcare",
        "b2b_services",
        "other",
    )
    assert sum(len(p.fields) for p in packs.values()) == 97
    assert all(p.version == 1 for p in packs.values())
    assert len(pack("real_estate").subtypes) == 4
    assert pack("other").stage_profiles["automotive"] == "automotive"
    for p in packs.values():
        for subtype, profile in p.stage_profiles.items():
            p.require_subtype(subtype)
            t = template(profile)
            assert t is not None
            assert all(s.kind in KINDS and s.milestone in MILESTONES for s in t.stages)
    with pytest.raises(TypeError):
        packs["unknown"] = packs["other"]  # type: ignore[index]


def test_no_selection_preserves_each_existing_feature_and_never_auto_selects() -> None:
    assert Choice().pack_id is None
    for feature in FEATURES:
        for old in (False, True):
            assert feature_enabled(None, 1, feature, {feature: not old}, legacy=old) is old
        assert feature_enabled("real_estate", 1, feature, {}, legacy=False)
        assert not feature_enabled("education", 1, feature, {}, legacy=True)
        assert feature_enabled("education", 1, feature, {feature: True}, legacy=False)


def test_subtype_fields_are_scoped_and_version_errors_fail_closed() -> None:
    assert "pack.real_estate.brokerage_pct" not in {
        f.key for f in pack("real_estate").fields_for("developer")
    }
    assert "pack.real_estate.brokerage_pct" in {
        f.key for f in pack("real_estate").fields_for("channel_partner")
    }
    assert "pack.healthcare.years_trying" not in {
        f.key for f in pack("healthcare").fields_for("clinic")
    }
    for args in [("unknown", 1), ("real_estate", 2)]:
        with pytest.raises(ValueError):
            pack(*args)
    for value in [
        dict(pack_id="education", subtype="developer"),
        dict(pack_id="education"),
        dict(subtype="developer"),
        dict(features={"projects": True}),
        dict(pack_id="education", subtype="coaching", features={"projects": 1}),
    ]:
        with pytest.raises(ValidationError):
            Choice(**value)


@pytest.mark.parametrize(
    "change", ["duplicate", "unknown_type", "unknown_profile", "bad_subtype", "duplicate_field"]
)
def test_invalid_manifest_is_rejected_as_one_unit(change: str) -> None:
    raw = json.loads(
        files("ac_platform.lead_desk.packs").joinpath("industry-packs-v1.json").read_text()
    )
    if change == "duplicate":
        raw["packs"].append(copy.deepcopy(raw["packs"][0]))
    if change == "unknown_type":
        raw["packs"][0]["fields"][0]["type"] = "anything"
    if change == "unknown_profile":
        raw["packs"][0]["stage_profile"] = "invented"
    if change == "bad_subtype":
        raw["packs"][0]["fields"][0]["subtypes"] = ["invented"]
    if change == "duplicate_field":
        raw["packs"][0]["fields"].append(copy.deepcopy(raw["packs"][0]["fields"][0]))
    with pytest.raises(ValueError):
        build(raw, 1)


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("80 lakh", "8000000"),
        ("1.2 crore", "12000000"),
        ("1.265 crore", "12650000"),
        ("0.001 lakh", "100"),
        ("₹1,20,000.50", "120000.5"),
        ("10.25", "10.25"),
        (0, "0"),
        ("2 cr", "20000000"),
        ("12L", "1200000"),
    ],
)
def test_money_is_exact_rupees(raw: object, expected: str) -> None:
    field = FieldDefinition(key="custom.price", label="Price", type="money_inr")
    assert normalise(field, raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        True,
        False,
        "80 lakh to 1 crore",
        "about 80 lakh",
        "1e8",
        "NaN",
        "Infinity",
        float("nan"),
        -1,
        "1.005",
        "99999999999999999",
        {},
        [1],
    ],
)
def test_money_never_guesses_or_accepts_nonfinite_ranges(raw: object) -> None:
    field = FieldDefinition(key="custom.price", label="Price", type="money_inr")
    with pytest.raises(InvalidField):
        normalise(field, raw)


@pytest.mark.parametrize(
    "kind,raw,expected",
    [
        ("text", "  hello  ", "hello"),
        ("number", "12.500", "12.5"),
        ("percent", "99.25", "99.25"),
        ("date", "2028-02-29", "2028-02-29"),
        ("datetime", "2026-12-04T18:30:00+05:30", "2026-12-04T13:00:00+00:00"),
        ("yes_no", False, False),
        ("phone", "+65 6123 4567", "+6561234567"),
        ("tags", [" A ", "B", "A"], ("A", "B")),
        (
            "link_project",
            "11111111-1111-4111-8111-111111111111",
            "11111111-1111-4111-8111-111111111111",
        ),
    ],
)
def test_shared_field_types_round_trip(kind: str, raw: object, expected: object) -> None:
    field = FieldDefinition(key="custom.field", label="Field", type=kind)
    assert normalise(field, raw) == expected
    assert normalise(field, None) is None


@pytest.mark.parametrize(
    "kind,raw",
    [
        ("date", "2026-02-29"),
        ("date", "2026-1-01"),
        ("datetime", "2026-12-04T12:00:00"),
        ("yes_no", "false"),
        ("number", True),
        ("number", "1e6"),
        ("percent", 101),
        ("percent", -1),
        ("text", {"secret": "value"}),
        ("text", "hi\x00there"),
        ("phone", "123"),
        ("link_project", "not-a-uuid"),
        ("tags", [False]),
        ("tags", "A,B"),
    ],
)
def test_invalid_field_values_are_errors_with_field_binding(kind: str, raw: object) -> None:
    field = FieldDefinition(key="custom.field", label="Field", type=kind)
    with pytest.raises(InvalidField) as raised:
        normalise(field, raw)
    assert raised.value.key == "custom.field"


def test_choice_values_visibility_sensitive_exports_and_formula_injection() -> None:
    field = FieldDefinition(
        key="custom.choice", label="Choice", type="multi_select", options=("A", "B")
    )
    assert normalise(field, ["B", "B", "A"]) == ("B", "A")
    with pytest.raises(InvalidField):
        normalise(field, ["C"])
    hidden = FieldDefinition(
        key="custom.health",
        label="Private",
        type="text",
        sensitive=True,
        visible_to=("owner", "admin"),
    )
    assert hidden.visible("admin") and not hidden.visible("member")
    assert export_value(hidden, "private", "admin") is None
    assert ad_value(hidden, "private") is None
    text = FieldDefinition(key="custom.note", label="Note", type="text")
    assert export_value(text, '=HYPERLINK("test")', "admin") == '\'=HYPERLINK("test")'
    assert ad_value(text, "ordinary") is None
    assert (
        datetime.fromisoformat(
            normalise(
                FieldDefinition(key="custom.at", label="At", type="datetime"),
                "2026-12-04T13:00:00Z",
            )
        )
        .utcoffset()
        .total_seconds()
        == 0
    )


@pytest.mark.parametrize("pack_id", tuple(registry()))
def test_each_pack_has_valid_typed_field_fixtures_without_provider_activation(pack_id: str) -> None:
    for field in pack(pack_id).fields:
        sample: object
        if field.type in {"select", "select_dynamic"}:
            sample = field.options[0] if field.options else None
        elif field.type == "multi_select":
            sample = [field.options[0]]
        elif field.type == "tags":
            sample = ["Fictional sample"]
        elif field.type == "yes_no":
            sample = True
        elif field.type == "date":
            sample = "2026-12-04"
        elif field.type == "datetime":
            sample = "2026-12-04T18:30:00+05:30"
        elif field.type == "phone":
            sample = "+65 6123 4567"
        elif field.type == "link_project":
            sample = "00000000-0000-4000-8000-000000000011"
        elif field.type == "money_inr":
            sample = "1.2 crore"
        elif field.type in {"number", "percent"}:
            sample = "25"
        else:
            sample = "Fictional sample"
        value = normalise(field, sample)
        assert ad_value(field, value) is None
        if field.sensitive:
            assert export_value(field, value, "owner") is None


@pytest.mark.parametrize(
    "text", ["=SUM(1,2)", " +CMD", "＠example", "＝formula", "\tstart", "－123", "＋42"]
)
def test_export_formula_guards_match_the_existing_csv_contract(text: str) -> None:
    field = FieldDefinition(key="custom.text", label="Text", type="text")
    assert export_value(field, text, "admin") == "'" + text


@pytest.mark.parametrize("raw", ["1,23", "1,234,56", "1234,567", "1,2,000"])
def test_money_rejects_malformed_comma_groups(raw: str) -> None:
    with pytest.raises(InvalidField):
        normalise(FieldDefinition(key="custom.amount", label="Amount", type="money_inr"), raw)


def test_invalid_datetime_refusal_does_not_echo_a_private_answer() -> None:
    private = "Fictional private appointment detail"
    with pytest.raises(InvalidField) as raised:
        normalise(
            FieldDefinition(key="custom.appointment", label="Appointment", type="datetime"), private
        )
    assert private not in str(raised.value)
    assert "valid date and time" in str(raised.value)


@pytest.mark.parametrize("kind", ["multi_select", "tags"])
def test_exported_lists_round_trip_separator_labels_and_empty_lists_are_unset(kind: str) -> None:
    from ac_platform.lead_desk.packs.values import from_cell

    values = ("Physics, Chemistry", 'Maths; "advanced"')
    field = FieldDefinition(
        key="custom.modules",
        label="Modules",
        type=kind,
        options=values if kind == "multi_select" else (),
    )
    encoded = export_value(field, values, "admin")
    assert encoded is not None
    assert normalise(field, from_cell(field, encoded)) == values
    assert normalise(field, []) is None


def test_mapped_meta_lists_retain_single_answer_boundaries_before_type_validation() -> None:
    from ac_platform.lead_desk.packs.source_mapping import mapped_record
    from ac_platform.lead_desk.packs.values import from_cell

    record = {"field_data": [{"name": "Modules answer", "values": ["Physics, Chemistry"]}]}
    cleaned, values = mapped_record(
        record, {"custom_field_mapping": {"custom.modules": "Modules answer"}}
    )
    field = FieldDefinition(
        key="custom.modules", label="Modules", type="multi_select", options=("Physics, Chemistry",)
    )
    assert values and normalise(field, from_cell(field, values[field.key])) == (
        "Physics, Chemistry",
    )
    assert "Physics, Chemistry" not in str(cleaned)
    scalar = FieldDefinition(key="custom.note", label="Note", type="text")
    assert normalise(scalar, from_cell(scalar, ["One answer"])) == "One answer"


@pytest.mark.parametrize("raw", ["-12.5", "-0.000001", "-999999999999999", "0", "12.5"])
def test_signed_numeric_csv_values_round_trip_without_text_escaping(raw: str) -> None:
    from ac_platform.lead_desk.packs.values import from_cell

    field = FieldDefinition(key="custom.adjustment", label="Adjustment", type="number")
    value = normalise(field, raw)
    cell = export_value(field, value, "admin")
    assert cell is not None
    assert normalise(field, from_cell(field, cell)) == value


@pytest.mark.parametrize("kind", ["text", "number", "money_inr", "percent"])
@pytest.mark.parametrize("raw", ["-1+2", "=SUM(1,2)"])
def test_numeric_export_does_not_allow_formula_expressions(kind: str, raw: str) -> None:
    field = FieldDefinition(key="custom.value", label="Value", type=kind)
    assert export_value(field, raw, "admin") == "'" + raw


@pytest.mark.parametrize("raw", ["9999-12-31T23:59:59-23:59", "0001-01-01T00:00:00+23:59"])
def test_datetime_timezone_overflow_is_a_field_error(raw: str) -> None:
    field = FieldDefinition(key="custom.appointment", label="Appointment", type="datetime")
    with pytest.raises(InvalidField) as raised:
        normalise(field, raw)
    assert raised.value.key == field.key
    assert raw not in str(raised.value)
