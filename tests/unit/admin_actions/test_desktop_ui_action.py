"""org.set_desktop_ui (switch desktop_calm, BUILD-PLAN S0) without a database: the catalog
entry, its input, the handler's before/after/undo, and the settings reader."""

from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from pydantic import ValidationError

from ac_platform.admin_actions import REGISTRY, workspaces
from ac_platform.admin_actions.core import ActionError, Caller, Ctx
from ac_platform.lead_desk.contracts import SettingsCommand, SettingsView
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.store import DEFAULT_SETTINGS, desktop_ui


def test_catalog_entry() -> None:
    item = REGISTRY["org.set_desktop_ui"]
    assert item.writes and item.tier == "operator" and item.takes_tenant
    assert not item.destructive and not item.bulk
    tenant = str(uuid4())
    assert item.input.model_validate({"tenant_id": tenant, "ui": "calm"}).ui == "calm"
    for bad in ({"tenant_id": tenant}, {"tenant_id": tenant, "ui": "dark"}):
        with pytest.raises(ValidationError):
            item.input.model_validate(bad)


def test_settings_reader_defaults_to_classic() -> None:
    assert DEFAULT_SETTINGS["desktop_ui"] == "classic"
    assert desktop_ui({}) == "classic"
    assert desktop_ui({"desktop_ui": "calm"}) == "calm"
    for odd in ("Calm", "", None, 1, "new"):
        assert desktop_ui({"desktop_ui": odd}) == "classic"
    assert (
        SettingsView(
            revision=0, auto_reassign=False, reassign_minutes=10, default_country="91"
        ).desktop_ui
        == "classic"
    )
    # Only the platform admin action sets it: the app's settings command does not carry it.
    assert "desktop_ui" not in SettingsCommand.model_fields


class _Desk:
    def __init__(self, before: str, fail: bool = False) -> None:
        self.before, self.fail, self.asked = before, fail, []

    async def set_desktop_ui(self, ui: str) -> str:
        if self.fail:
            raise DeskError(403, "Only owners and admins manage the team's lead rules.")
        self.asked.append(ui)
        return self.before


def _ctx() -> Ctx:
    return Ctx(
        db=SimpleNamespace(),
        caller=Caller(person_id=uuid4(), tier="operator", channel="cli"),
        tenant_id=uuid4(),
        settings=None,
        apply=True,
        command_id=uuid4(),
        reason="S0 fictional",
    )


async def test_handler_before_after_and_undo(monkeypatch: pytest.MonkeyPatch) -> None:
    desk = _Desk("classic")
    monkeypatch.setattr(workspaces, "desk", lambda ctx: desk)
    ctx = _ctx()
    data: Any = REGISTRY["org.set_desktop_ui"].input.model_validate(
        {"tenant_id": str(ctx.tenant_id), "ui": "calm"}
    )
    outcome = await workspaces.org_set_desktop_ui(ctx, data)
    assert desk.asked == ["calm"]
    assert outcome.before == {"desktop_ui": "classic"}
    assert outcome.after == {"desktop_ui": "calm"}
    assert outcome.changed
    assert outcome.undo == {
        "action": "org.set_desktop_ui",
        "input": {"tenant_id": str(ctx.tenant_id), "ui": "classic"},
    }
    # The undo input is itself a valid input.
    REGISTRY["org.set_desktop_ui"].input.model_validate(outcome.undo["input"])


async def test_handler_same_value_is_no_change(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(workspaces, "desk", lambda ctx: _Desk("calm"))
    ctx = _ctx()
    data: Any = REGISTRY["org.set_desktop_ui"].input.model_validate(
        {"tenant_id": str(ctx.tenant_id), "ui": "calm"}
    )
    outcome = await workspaces.org_set_desktop_ui(ctx, data)
    assert not outcome.changed and outcome.undo is None


async def test_handler_refusal_is_an_action_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(workspaces, "desk", lambda ctx: _Desk("classic", fail=True))
    ctx = _ctx()
    data: Any = REGISTRY["org.set_desktop_ui"].input.model_validate(
        {"tenant_id": str(ctx.tenant_id), "ui": "calm"}
    )
    with pytest.raises(ActionError) as error:
        await workspaces.org_set_desktop_ui(ctx, data)
    assert error.value.status == 403


async def test_older_after_action_restores_never(monkeypatch: pytest.MonkeyPatch) -> None:
    item = REGISTRY["org.set_older_after"]
    assert item.writes and item.tier == "org_admin" and item.org_scope == "org:manage"

    class OlderDesk:
        async def set_older_after(self, days: int) -> None:
            assert days == 60

    monkeypatch.setattr(workspaces, "desk", lambda ctx: OlderDesk())
    ctx = _ctx()
    data = workspaces.OlderAfterInput(older_after_days=60)
    outcome = await workspaces.org_set_older_after(ctx, data)
    assert outcome.before == {"older_after_days": None}
    assert outcome.after == {"older_after_days": 60}
    assert outcome.undo == {
        "action": "org.set_older_after",
        "input": {"tenant_id": str(ctx.tenant_id), "older_after_days": None},
    }
    for bad in (0, 7, "30", True):
        with pytest.raises(ValidationError):
            item.input.model_validate({"older_after_days": bad})
