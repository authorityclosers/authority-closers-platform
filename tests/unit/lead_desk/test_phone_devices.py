"""Each of a seller's phones, kept by install (phone personas ph1-55 and ph1-46, 1 Nov 2026:
one report per seller hid their second phone from Team and Connections)."""

from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.contracts import PhoneReport
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.store import (
    PHONE_DEVICES_KEPT,
    PHONE_DEVICES_KEY,
    PHONES_KEY,
    LeadDesk,
    Viewer,
    keep_device,
    phone_devices,
    phone_health,
)

NOW = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)


def report(device: str, at: datetime, **extra: object) -> dict[str, object]:
    return {"device_id": device, "reported_at": at.isoformat(), **extra}


def test_each_install_keeps_its_own_report_and_look():
    mine = keep_device(None, report("install-a", NOW, checks={"calls": True}), NOW)
    mine = keep_device(mine, report("install-b", NOW + timedelta(minutes=1)), NOW)
    assert set(mine) == {"install-a", "install-b"}
    # A call-history look keeps that install's checklist, and a checklist its look.
    looked = keep_device(mine, {"device_id": "install-a", "synced_at": NOW.isoformat()}, NOW)
    assert looked["install-a"]["checks"] == {"calls": True}
    assert looked["install-a"]["synced_at"] == NOW.isoformat()
    again = keep_device(looked, report("install-a", NOW, checks={"calls": False}), NOW)
    assert again["install-a"]["synced_at"] == NOW.isoformat()
    assert again["install-a"]["checks"] == {"calls": False}
    # Its newest recording is kept with it too.
    recorded = keep_device(
        again,
        {"device_id": "install-b", "recording_reported_at": NOW.isoformat()},
        NOW,
    )
    assert recorded["install-b"]["recording_reported_at"] == NOW.isoformat()


def test_old_installs_drop_out_and_at_most_five_stay():
    stale = report("install-old", NOW - timedelta(days=31))
    mine = keep_device({"install-old": stale}, report("install-new", NOW), NOW)
    assert set(mine) == {"install-new"}
    many: dict[str, object] = {}
    for minute in range(PHONE_DEVICES_KEPT + 2):
        many = keep_device(many, report(f"install-{minute}", NOW + timedelta(minutes=minute)), NOW)
    assert len(many) == PHONE_DEVICES_KEPT
    assert "install-0" not in many and f"install-{PHONE_DEVICES_KEPT + 1}" in many


def test_a_sellers_phones_newest_first_or_their_one_report_before():
    config = {
        PHONE_DEVICES_KEY: {
            "person": {
                "install-a": report("install-a", NOW - timedelta(hours=2)),
                "install-b": report("install-b", NOW - timedelta(hours=1)),
            }
        },
        PHONES_KEY: {"person": report("install-b", NOW), "other": report("install-c", NOW)},
    }
    assert [entry["device_id"] for entry in phone_devices(config, "person", NOW)] == [
        "install-b",
        "install-a",
    ]
    # A phone that hasn't reported since installs were kept apart: its one report.
    assert [entry["device_id"] for entry in phone_devices(config, "other", NOW)] == ["install-c"]
    assert phone_devices(config, "nobody", NOW) == []


async def test_other_phones_call_history_does_not_take_over_the_checklist():
    person, tenant, first, other = (uuid4() for _ in range(4))
    saved = LeadDeskSettings(tenant_id=tenant, config={})
    session = MagicMock(spec=AsyncSession)
    session.get.return_value = saved
    viewer = Viewer(person_id=person, tenant_id=tenant, role="member", name="Synthetic Seller")
    await LeadDesk(session, viewer, now=NOW).report_phone(
        PhoneReport(device_id=first, checks={"callLog": True})
    )

    synced_at = NOW + timedelta(minutes=1)
    desk = LeadDesk(session, viewer, now=synced_at)
    await desk._phone_seen(other)

    latest = saved.config[PHONES_KEY][str(person)]
    assert latest["device_id"] == str(first)
    assert latest["checks"] == {"callLog": True}
    assert latest.get("synced_at") is None
    devices = {entry["device_id"]: entry for entry in phone_devices(saved.config, str(person), NOW)}
    assert "checks" not in devices[str(other)]
    assert await desk._phones_synced() == {person: synced_at}

    result = await LeadDesk(session, viewer, now=synced_at + timedelta(minutes=1)).report_phone(
        PhoneReport(device_id=other, checks={"callLog": False})
    )
    assert not result.call_log_on
    assert result.synced_at == synced_at
    assert saved.config[PHONES_KEY][str(person)]["device_id"] == str(other)

    first_again = await desk.report_phone(PhoneReport(device_id=first, checks={"callLog": True}))
    assert first_again.synced_at is None
    assert await desk._phones_synced() == {person: synced_at}
    summary = saved.config[PHONES_KEY][str(person)]
    assert summary["device_id"] == str(other)
    assert phone_health(summary) == result


@pytest.fixture
def phone_settings():
    viewer = Viewer(person_id=uuid4(), tenant_id=uuid4(), role="member", name="Seller")
    row = LeadDeskSettings(tenant_id=viewer.tenant_id, revision=4, config={})
    session = MagicMock(spec=AsyncSession)
    session.get.return_value = row
    return viewer, row, session


async def test_delayed_checklist_keeps_the_same_installs_newer_permissions(phone_settings):
    viewer, row, session = phone_settings
    device = uuid4()
    newer = LeadDesk(session, viewer, now=NOW + timedelta(minutes=1))
    expected = await newer.report_phone(
        PhoneReport(device_id=device, checks={"callLog": True}, app_version="2", model="New")
    )
    delayed = await LeadDesk(session, viewer, now=NOW).report_phone(
        PhoneReport(device_id=device, checks={"callLog": False}, app_version="1", model="Old")
    )
    assert delayed == expected
    summary = row.config[PHONES_KEY][str(viewer.person_id)]
    assert phone_health(summary) == expected
    assert phone_devices(row.config, str(viewer.person_id), newer.now)[0]["model"] == "New"


@pytest.mark.parametrize("same_install", [True, False], ids=["same-install", "two-installs"])
async def test_delayed_history_preserves_seller_and_install_sync(phone_settings, same_install):
    viewer, row, session = phone_settings
    first = uuid4()
    other = first if same_install else uuid4()
    newer = LeadDesk(session, viewer, now=NOW + timedelta(minutes=1))
    await newer.report_phone(PhoneReport(device_id=first, checks={"callLog": True}))
    await newer._phone_seen(first)
    await LeadDesk(session, viewer, now=NOW)._phone_seen(other)

    assert await newer._phones_synced() == {viewer.person_id: newer.now}
    summary = row.config[PHONES_KEY][str(viewer.person_id)]
    assert summary["device_id"] == str(first)
    assert summary["synced_at"] == newer.now.isoformat()
    devices = row.config[PHONE_DEVICES_KEY][str(viewer.person_id)]
    assert devices[str(first)]["synced_at"] == newer.now.isoformat()
    if not same_install:
        assert devices[str(other)]["synced_at"] == NOW.isoformat()
        assert "checks" not in devices[str(other)]


@pytest.mark.parametrize("has_device_sync", [False, True], ids=["single-entry", "partial-install"])
async def test_delayed_reports_preserve_legacy_checklist_and_valid_history(
    phone_settings, has_device_sync
):
    viewer, row, session = phone_settings
    first, other = uuid4(), uuid4()
    person = str(viewer.person_id)
    # Legacy naive checklist times are UTC. The sync offset puts it one minute later.
    legacy = {
        "device_id": str(first),
        "reported_at": "2026-11-01T09:02:00",
        "checks": {"callLog": True},
        "synced_at": "2026-11-01T04:03:00-05:00",
        "last_history_sync_at": "invalid",
    }
    row.config = {PHONES_KEY: {person: legacy}}
    if has_device_sync:
        row.config[PHONE_DEVICES_KEY] = {
            person: {str(first): {"device_id": str(first), "synced_at": NOW.isoformat()}}
        }
    desk = LeadDesk(session, viewer, now=NOW)
    expected_sync = NOW + timedelta(minutes=3)
    assert await desk._phones_synced() == {viewer.person_id: expected_sync}
    await desk._phone_seen(first)
    delayed = await desk.report_phone(PhoneReport(device_id=first, checks={"callLog": False}))
    assert delayed.call_log_on and delayed.synced_at == expected_sync
    other_health = await desk.report_phone(PhoneReport(device_id=other, checks={"callLog": False}))
    assert other_health.synced_at is None
    summary = row.config[PHONES_KEY][person]
    assert summary["device_id"] == str(first)
    assert summary["checks"] == {"callLog": True}
    assert datetime.fromisoformat(summary["synced_at"]) == expected_sync
    assert await desk._phones_synced() == {viewer.person_id: expected_sync}
    assert row.revision == 4


async def test_next_write_recovers_newer_install_data_than_the_saved_summary(phone_settings):
    viewer, row, session = phone_settings
    first, second, third = uuid4(), uuid4(), uuid4()
    person = str(viewer.person_id)
    newer = NOW + timedelta(minutes=2)
    newest_sync = newer + timedelta(minutes=1)
    stale = report(str(first), NOW, checks={"callLog": False})
    winner = report(str(second), newer, checks={"callLog": True}, synced_at="invalid")
    row.config = {
        PHONES_KEY: {person: stale},
        PHONE_DEVICES_KEY: {
            person: {
                str(first): stale,
                str(second): winner,
                str(third): {"device_id": str(third), "synced_at": newest_sync.isoformat()},
            }
        },
    }
    desk = LeadDesk(session, viewer, now=NOW + timedelta(minutes=1))
    await desk._phone_seen(first)
    summary = row.config[PHONES_KEY][person]
    assert summary["device_id"] == str(second)
    health = phone_health(summary)
    assert health is not None and health.call_log_on and health.synced_at is None
    assert await desk._phones_synced() == {viewer.person_id: newest_sync}


async def test_legacy_history_that_copied_another_phones_checklist_uses_the_reporting_install(
    phone_settings,
):
    viewer, row, session = phone_settings
    person = str(viewer.person_id)
    first, second = str(uuid4()), uuid4()
    checklist = report(first, NOW, checks={"callLog": True})
    sync = {"device_id": str(second), "synced_at": (NOW + timedelta(minutes=1)).isoformat()}
    row.config = {
        PHONES_KEY: {person: {**checklist, **sync}},
        PHONE_DEVICES_KEY: {person: {first: checklist, str(second): sync}},
    }
    await LeadDesk(session, viewer, now=NOW)._phone_seen(second)
    assert row.config[PHONES_KEY][person]["device_id"] == first
    assert "checks" not in row.config[PHONE_DEVICES_KEY][person][str(second)]
