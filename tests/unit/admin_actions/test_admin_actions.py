"""The admin actions' catalog, safety helpers and channels, without a database."""

from uuid import uuid4

import pytest

from ac_platform.admin_actions import REGISTRY
from ac_platform.admin_actions import mcp as admin_mcp
from ac_platform.admin_actions.core import ActionError, Caller
from ac_platform.admin_actions.runner import LIMITS, WRITES_PER_MINUTE, catalog, scrub
from ac_platform.admin_actions.superadmins import is_owner_account
from ac_platform.admin_settings.staff_keys import OPERATOR_ROUTES, route_scope
from ac_platform.integrations import mcp_http, scopes


def test_every_action_is_complete():
    for name, item in REGISTRY.items():
        assert name.count(".") == 1 and name == name.lower(), name
        assert item.title and item.area, name
        schema = item.input.model_json_schema()
        assert schema.get("additionalProperties") is False, name
        if item.tier == "org_admin":
            assert item.org_scope in {*scopes.SCOPES, *scopes.KEY_SCOPES, "*"}, name
        if item.example:
            # Every example fits its own schema (images aside).
            example = {
                k: ("aGVsbG8gd29ybGQ=" if k == "image_base64" else v)
                for k, v in item.example.items()
            }
            item.input.model_validate(example)


def test_tiers_see_only_their_actions():
    org_key = Caller(
        person_id=uuid4(),
        tier="org_admin",
        channel="api",
        tenant_id=uuid4(),
        scopes=frozenset({"team:read"}),
    )
    names = {row["name"] for row in catalog(org_key)}
    assert names and all(REGISTRY[n].org_scope in {"team:read", "*"} for n in names)
    operator = Caller(person_id=uuid4(), tier="operator", channel="api")
    boss = Caller(person_id=uuid4(), tier="superadmin", channel="api")
    op_names = {row["name"] for row in catalog(operator)}
    boss_names = {row["name"] for row in catalog(boss)}
    assert op_names < boss_names
    assert "people.view_as" in boss_names - op_names
    assert "people.find" in op_names - names


def test_scrub_hides_secrets_and_blobs():
    cleaned = scrub(
        {
            "password": "hunter2",
            "image_base64": "A" * 100,
            "note": "key " + "sxk_" + "live_" + "a" * 16 + " leaked",
            "nested": [{"api_key": "x"}],
        }
    )
    assert cleaned["password"] == "[redacted]"  # noqa: S105
    assert cleaned["image_base64"]["chars"] == 100
    assert "sxk_live_" not in cleaned["note"]
    assert cleaned["nested"][0]["api_key"] == "[redacted]"


def test_rate_limit():
    LIMITS.reset()
    person = uuid4()
    for _ in range(WRITES_PER_MINUTE):
        LIMITS.take(person, True)
    with pytest.raises(ActionError) as error:
        LIMITS.take(person, True)
    assert error.value.status == 429
    LIMITS.take(person, False)  # reads have their own budget
    LIMITS.reset()


def test_owner_accounts_only_by_verified_digest():
    assert not is_owner_account("someone@example.com", True)
    assert not is_owner_account(None, True)
    import hashlib

    extra = frozenset({hashlib.sha256(b"boss@example.com").hexdigest()})
    assert is_owner_account("Boss@Example.com ", True, extra=extra)
    assert not is_owner_account("boss@example.com", False, extra=extra)


def test_mcp_lists_org_actions_only():
    names = {tool["name"] for tool in admin_mcp.TOOLS}
    assert "admin_people_set_role" in names and "admin_org_set_logo" in names
    assert "admin_undo" in names
    # Superadmin and operator actions are never Sales X-Ray MCP tools.
    assert "admin_people_view_as" not in names and "admin_people_find" not in names
    for tool in admin_mcp.TOOLS:
        assert "tenant_id" not in tool["inputSchema"]["properties"]
        assert tool["scope"] in {*scopes.SCOPES, *scopes.KEY_SCOPES}
        assert tool["name"] in mcp_http._BY_NAME


def test_staff_keys_reach_actions_with_operator_scopes():
    assert route_scope({}, "GET", "/v1/platform/actions") == "operator:read"
    assert route_scope({}, "POST", "/v1/platform/actions/people.set_role") == "operator:read"
    # Billing words stay browser-only, whatever the action is called.
    assert route_scope({}, "POST", "/v1/platform/actions/billing.set_plan") is None
    assert route_scope({}, "POST", "/v1/platform/actions/../organisations") is None
    assert any(p.pattern.startswith("^/v1/platform/actions") for _, p, _ in OPERATOR_ROUTES)


def test_org_manage_is_a_key_scope():
    assert "org:manage" in scopes.KEY_SCOPES
    assert "org:manage" not in scopes.SCOPES  # never offered to a connected app
