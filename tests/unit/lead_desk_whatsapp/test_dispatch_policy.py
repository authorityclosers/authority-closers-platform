"""Synthetic send matrix; no provider, account or token is used."""

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud, dispatch, inbox

PHONE = "+12025550123"


@pytest.fixture(autouse=True)
def settings(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "1")
    monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "0")
    monkeypatch.setenv("AC_WHATSAPP_STOP_FILE", str(tmp_path / "stop"))


def config(mode: str, *, paused: bool = False, allowlist: list[str] | None = None) -> dict:
    return {dispatch.KEY: {"mode": mode, "paused": paused, "allowlist": allowlist or []}}


@pytest.mark.parametrize(
    ("mode", "automatic", "allowed"),
    [
        ("MANUAL_ONLY", False, True),
        ("MANUAL_ONLY", True, False),
        ("DRY_RUN", False, False),
        ("DRY_RUN", True, False),
        ("ALLOWLIST_ONLY", False, True),
        ("ALLOWLIST_ONLY", True, True),
        ("LIVE", False, True),
        ("LIVE", True, True),
        ("bad", False, False),
        ("", True, False),
    ],
)
def test_send_matrix(mode: str, automatic: bool, allowed: bool) -> None:
    if allowed:
        dispatch.check(config(mode, allowlist=[PHONE]), to=PHONE[1:], automatic=automatic)
    else:
        with pytest.raises(cloud.WhatsAppError):
            dispatch.check(config(mode, allowlist=[PHONE]), to=PHONE[1:], automatic=automatic)


@pytest.mark.parametrize(
    "value",
    ["5550123", "+5550123", "12025550123", "+012025550123", "+1 202 555 0123", "+1202555012345678"],
)
def test_short_or_noncanonical_entries_are_rejected(value: str) -> None:
    with pytest.raises(DeskError):
        dispatch.validate_allowlist([value])
    with pytest.raises(cloud.WhatsAppError):
        dispatch.check(config("ALLOWLIST_ONLY", allowlist=[value]), to=PHONE[1:], automatic=False)


def test_equal_suffix_and_other_country_never_match() -> None:
    for other in ("442025550123", "2025550123", "12025550124"):
        with pytest.raises(cloud.WhatsAppError):
            dispatch.check(config("ALLOWLIST_ONLY", allowlist=[PHONE]), to=other, automatic=True)


@pytest.mark.parametrize("raw", [None, {}, {dispatch.KEY: None}, {dispatch.KEY: {"mode": "LIVE"}}])
def test_missing_policy_and_missing_pause_state_fail_closed(raw: dict | None) -> None:
    with pytest.raises(cloud.WhatsAppError):
        dispatch.check(raw, to=PHONE[1:], automatic=False)


def test_stop_file_is_rechecked_after_job_loaded_policy(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    current = config("LIVE")
    dispatch.check(current, to=PHONE[1:], automatic=True)
    (tmp_path / "stop").touch()
    with pytest.raises(cloud.WhatsAppError, match="stopped"):
        dispatch.check(current, to=PHONE[1:], automatic=True)
    # Even rollback to legacy cannot bypass the emergency stop.
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "0")
    with pytest.raises(cloud.WhatsAppError, match="stopped"):
        dispatch.check({}, to=PHONE[1:], automatic=False)


def test_legacy_behavior_requires_exact_rollout_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "0")
    dispatch.check({}, to=PHONE[1:], automatic=True)
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "typo")
    with pytest.raises(cloud.WhatsAppError):
        dispatch.check({}, to=PHONE[1:], automatic=True)
    with pytest.raises(cloud.WhatsAppError):
        dispatch.check(config("LIVE"), to=PHONE[1:], automatic=False)


@pytest.mark.parametrize("mode", sorted(dispatch.MODES))
@pytest.mark.parametrize("automatic", [False, True])
def test_ported_global_stop_overrides_account_mode(
    monkeypatch: pytest.MonkeyPatch, mode: str, automatic: bool
) -> None:
    # Growth OS whatsapp-cloud-api-adapter.test.ts:1035 @67bc5d1c,
    # extended to cover every SX mode and both dispatch origins.
    monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "1")
    with pytest.raises(cloud.WhatsAppError, match="stopped"):
        dispatch.check(config(mode, allowlist=[PHONE]), to=PHONE[1:], automatic=automatic)


def test_ported_account_allowlist_has_no_global_or_personal_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Growth OS adapter tests:370,444,684; canonical equality replaces suffix matches.
    monkeypatch.setenv("AC_WHATSAPP_SEND_ALLOWLIST", PHONE)
    with pytest.raises(cloud.WhatsAppError, match="test numbers"):
        dispatch.check(config("ALLOWLIST_ONLY"), to=PHONE[1:], automatic=False)
    dispatch.check(config("ALLOWLIST_ONLY", allowlist=[PHONE]), to=PHONE[1:], automatic=False)


def test_auto_reply_settings_preserve_policy() -> None:
    row = SimpleNamespace(config=config("DRY_RUN"))
    inbox.save_auto_replies(row, {"first_reply": {"on": False}}, set())
    assert dispatch.policy(row.config)["mode"] == "DRY_RUN"


async def test_guard_reads_fresh_scalar_columns_and_scopes_number() -> None:
    tenant, number = uuid4(), uuid4()
    db = SimpleNamespace(
        execute=AsyncMock(return_value=Mock()), scalars=AsyncMock(return_value=[tenant])
    )
    db.execute.return_value.one_or_none.return_value = SimpleNamespace(
        config=config("LIVE"), status="active"
    )
    await dispatch.guard(db, tenant_id=tenant, number_id=number, to=PHONE[1:], automatic=True)
    sql = db.execute.call_args.args[0]
    assert set(sql.compile().params.values()) == {tenant, number}
    # A closed company sends nothing, though its number would let it.
    db.scalars.return_value = []
    with pytest.raises(cloud.WhatsAppError, match="closed"):
        await dispatch.guard(db, tenant_id=tenant, number_id=number, to=PHONE[1:], automatic=True)
    db.scalars.return_value = [tenant]
    db.execute.return_value.one_or_none.return_value = SimpleNamespace(
        config=config("LIVE", paused=True), status="active"
    )
    with pytest.raises(cloud.WhatsAppError, match="paused"):
        await dispatch.guard(db, tenant_id=tenant, number_id=number, to=PHONE[1:], automatic=True)
    db.execute.return_value.one_or_none.return_value = None
    with pytest.raises(cloud.WhatsAppError):
        await dispatch.guard(db, tenant_id=tenant, number_id=number, to=PHONE[1:], automatic=True)


async def test_non_manager_cannot_change_policy() -> None:
    db = SimpleNamespace(scalar=AsyncMock())
    desk = LeadDesk(db, Viewer(person_id=uuid4(), tenant_id=uuid4(), role="member", name="Member"))
    with pytest.raises(DeskError) as refused:
        await dispatch.change(
            desk,
            uuid4(),
            mode="LIVE",
            allowlist=[],
            paused=False,
            revision=0,
            command_id=uuid4(),
            reason="rollout",
            confirm_live=True,
        )
    assert refused.value.status == 403
    db.scalar.assert_not_called()


@pytest.mark.parametrize("raw", [None, [], "LIVE", {"mode": "bad", "revision": "bad"}])
def test_malformed_saved_policy_has_safe_control_defaults(raw: object) -> None:
    current = dispatch.policy({dispatch.KEY: raw})
    assert current["mode"] is None
    assert current["paused"] is True
    assert current["revision"] == 0
