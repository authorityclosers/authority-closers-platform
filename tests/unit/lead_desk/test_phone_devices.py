"""Each of a seller's phones, kept by install (phone personas ph1-55 and ph1-46, 1 Nov 2026:
one report per seller hid their second phone from Team and Connections)."""

from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock
from uuid import uuid4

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
