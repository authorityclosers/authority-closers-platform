"""What an owner or admin lets their own connected app do ("Amended 19 Dec"): who is shown
the tools, who is refused, and what a file's own columns become. No database."""

from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from ac_platform.integrations import (
    import_uploads,
    lead_imports,
    manager_tools,
    mcp_http,
    scopes,
    tiers,
)
from ac_platform.integrations import write_policy as policy
from ac_platform.integrations.api_http import ApiError, BulkFilter, Caller, Reader
from ac_platform.integrations.keys import KeyContext
from ac_platform.lead_desk.capture import bounded_payload
from ac_platform.lead_desk.journey import model as journeys

GIVEN = frozenset({"leads:read", "leads:write", *scopes.MANAGER_SCOPES})


def _reader(
    role: str | None = "owner",
    given: frozenset[str] = GIVEN,
    *,
    advertised: bool = True,
    personal: bool = False,
    prefix: str = "app fixture",
    reach: Any = "person",
) -> Reader:
    key = KeyContext(uuid4(), uuid4(), given, prefix, uuid4())
    return Reader(
        AsyncMock(),
        Caller(key, reach, role, personal),
        "https://sales.example.test",
        "test",
        platform=tiers.platform_from({"advertise_writes": advertised}),
    )


def _shown(reader: Reader) -> set[str]:
    return {tool["name"] for tool in mcp_http.tools_for(reader)}


@pytest.mark.parametrize("advertised", [False, True])
@pytest.mark.parametrize("role", ["owner", "admin"])
def test_an_owner_and_an_admin_are_shown_what_they_allowed(role: str, advertised: bool) -> None:
    shown = _shown(_reader(role, advertised=advertised))
    assert shown >= manager_tools.NAMES
    assert {"update_lead", "move_stage", "assign_lead", "update_leads", "list_team"} <= shown
    only = _shown(
        _reader(role, frozenset({"leads:read", scopes.LEADS_GIVE}), advertised=advertised)
    )
    assert only & manager_tools.NAMES == {
        "leads_to_give",
        "give_leads",
        "get_lead_rules",
        "set_lead_rules",
        "undo_request",
    }


@pytest.mark.parametrize("advertised", [False, True])
def test_everyone_else_sees_none_of_it(advertised: bool) -> None:
    for reader in (
        # Someone no longer an owner or admin, the scopes still on their connection.
        *(
            _reader(role, advertised=advertised)
            for role in ("manager", "member", "viewer", "finance")
        ),
        _reader(None, personal=True, advertised=advertised),
        # A connection from before.
        _reader("owner", frozenset({"leads:read", "leads:write"}), advertised=advertised),
        # An organisation's own key, whatever it carries.
        _reader("owner", prefix="sxk_test", reach="organisation", advertised=advertised),
    ):
        assert not reader.consented()
        assert reader.effective_scopes().isdisjoint(scopes.MANAGER_SCOPES)
        assert _shown(reader).isdisjoint(manager_tools.NAMES)


def test_a_connected_app_is_not_shown_tools_only_a_key_can_use() -> None:
    app = _shown(_reader())
    assert "reassign_leads" not in app
    assert not any(name.startswith("admin_") for name in app)
    key = _shown(
        _reader("owner", frozenset({"leads:assign"}), prefix="sxk_test", reach="organisation")
    )
    assert "reassign_leads" in key and any(name.startswith("admin_") for name in key)


@pytest.mark.asyncio
async def test_each_tool_refuses_anyone_but_an_owner_or_admin_who_allowed_it() -> None:
    cases = (
        (_reader("member"), "owners_admins_only"),
        (_reader("manager"), "owners_admins_only"),
        (_reader(None, personal=True), "organisation_only"),
        (_reader("owner", frozenset({"leads:read"})), "scope_missing"),
    )
    for tool in manager_tools.TOOLS:
        for reader, code in cases:
            with pytest.raises(ApiError) as refused:
                await manager_tools.run(reader, tool["name"], {"request_id": "req-refused-1"})
            assert refused.value.code == code, (tool["name"], code)
    missing = refused.value.message
    assert "remove Sales XRay" in missing and "add it again" in missing


def test_the_scopes_are_for_apps_only_and_follow_the_plan() -> None:
    for scope in scopes.MANAGER_SCOPES:
        assert scopes.validate([scope], app=True) == [scope]
        with pytest.raises(scopes.ScopeError):
            scopes.validate([scope])
    platform = tiers.platform_from(
        {"tiers": {"trial": {"scopes": ["leads:write"]}, "enterprise": {"scopes": ["leads:read"]}}}
    )
    for tier in platform.tiers.values():
        for scope in scopes.MANAGER_SCOPES:
            assert tier.allows(scope) == tier.allows("leads:write")


def test_a_consented_connection_passes_the_switch_but_never_the_pause() -> None:
    settings = dict(policy.SWITCH_DEFAULTS)
    quiet = policy.Counts(connection={}, lead=0, workspace=0, minute=0)
    for action, scope in policy.SCOPES.items():
        # A reported payment has no switch: it only waits for Razorpay or a manager.
        if action in ("note", "task", "payment"):
            continue
        given = frozenset({scope})
        refused = policy.decide(action, scopes=given, settings=settings, counts=quiet)
        assert not refused.allowed
        assert policy.decide(
            action, scopes=given, settings=settings, counts=quiet, consented=True
        ).allowed
        paused = policy.decide(
            action,
            scopes=given,
            settings={**settings, "paused": True},
            counts=quiet,
            consented=True,
        )
        assert paused.code == "writes_paused"
        full = policy.Counts(
            connection={action: policy.CONSENTED_PER_CONNECTION}, lead=0, workspace=0, minute=0
        )
        over = policy.decide(action, scopes=given, settings=settings, counts=full, consented=True)
        assert over.status == 429


def test_a_filter_says_which_leads() -> None:
    assert BulkFilter(unassigned=True).unassigned
    assert BulkFilter(stage="open", search="x").search == "x"
    for wrong in (
        {},
        {"search": "x"},
        {"after": uuid4()},
        {"unassigned": True, "owner_id": uuid4()},
    ):
        with pytest.raises(ValueError):
            BulkFilter(**wrong)


def test_a_files_own_columns_are_kept_as_plain_text() -> None:
    more = ",".join(f"Extra {n}" for n in range(30))
    values = ",".join(f"v{n}" for n in range(30))
    raw = (
        f"Name,Phone,Budget,Owner Name,Lead Id,{more}\n"
        f"Asha Fictional,+919876000001,=1+1,Someone,42,{values}\n"
    ).encode()
    (lead,) = import_uploads.rows(raw)
    assert lead.other is not None and len(lead.other) == 33
    kept = lead_imports.other_fields(lead.other)
    # A formula is text like any other; one named like a desk field is never that field.
    assert kept["Budget"] == "=1+1"
    assert kept["Extra 29"] == "v29"
    assert kept["Lead Id (column)"] == "42" and "Lead Id" not in kept
    assert lead_imports.other_fields({"Phone Number": "1", "_x": "2"}) == {
        "Phone Number (column)": "1",
        "x": "2",
    }
    for wrong in (
        {f"c{n}": "x" for n in range(lead_imports.OTHER_MAX + 1)},
        {"Budget": "x" * (lead_imports.OTHER_VALUE + 1)},
        {" ": "x"},
    ):
        with pytest.raises(ValueError):
            lead_imports.ImportLead(name="A", other=wrong)


def test_a_files_own_columns_never_refuse_the_file() -> None:
    """Files with long remarks or many columns came in before those were kept; they still do."""
    long = b"name,Budget\nAsha Fictional," + b"9" * (lead_imports.OTHER_VALUE + 1) + b"\n"
    (lead,) = import_uploads.rows(long)
    assert lead.other is not None and len(lead.other["Budget"]) == lead_imports.OTHER_VALUE
    wide = ",".join(f"Column {n}" for n in range(90))
    for cell in ("x", "\u0915" * 900, "\\" * 900):
        raw = f"name,{wide}\nAsha Fictional,{','.join([cell] * 90)}\n".encode()
        (lead,) = import_uploads.rows(raw)
        assert lead.other is not None and 0 < len(lead.other) <= lead_imports.OTHER_MAX
        bounded_payload(lead_imports._row(lead)["fields"])


def test_a_new_stage_lands_before_won_and_can_be_reached() -> None:
    before = journeys.default_journey()
    body = manager_tools.StagesBody(
        request_id="stages-0001", add=[manager_tools.NewStage(name="Site visit done")]
    )
    stages = manager_tools._stage_list(body, before, {})
    live = [stage for stage in stages if not stage.archived]
    place = next(i for i, stage in enumerate(live) if stage.label == "Site visit done")
    assert live[place].kind not in journeys.CLOSED_KINDS
    assert live[place + 1].kind in journeys.CLOSED_KINDS
    for stage in live:
        if stage.moves is not None and stage.kind not in journeys.CLOSED_KINDS:
            assert live[place].key in stage.moves
    keys = [stage.key for stage in before.live]
    with pytest.raises(journeys.JourneyError):
        manager_tools._stage_list(
            manager_tools.StagesBody(request_id="stages-0002", order=keys[1:]), before, {}
        )


def test_every_tool_describes_its_input_without_references() -> None:
    for tool in manager_tools.TOOLS:
        schema = tool["inputSchema"]
        assert schema["type"] == "object" and schema["additionalProperties"] is False
        assert "$ref" not in str(schema) and "$defs" not in str(schema)
    give = next(tool for tool in manager_tools.TOOLS if tool["name"] == "give_leads")
    assert "unassigned" in str(give["inputSchema"]["properties"]["where"])


def test_an_app_is_told_it_can_send_a_files_own_columns() -> None:
    tools = {tool["name"]: tool for tool in mcp_http.tools_for(_reader())}
    one = tools["add_lead"]["inputSchema"]["properties"]
    many = tools["import_leads"]["inputSchema"]["properties"]["leads"]["items"]["properties"]
    for shown in (one, many):
        assert shown["other"]["additionalProperties"] == {"type": "string"}
