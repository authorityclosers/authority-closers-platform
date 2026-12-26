"""Migration 0178, an iPhone in the table of phones that get alerts: passes the schema gate,
matches the model, goes back while no iPhone is there and refuses after; and an iPhone that is
taken on hears of a customer's message, on Apple's way, until its person signs out.

Disposable loopback PostgreSQL, fictional people only; no phone and no Apple.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any, cast

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import inspect, select

from ac_platform.db.models import model_metadata
from ac_platform.lead_desk import apns, chat_push
from ac_platform.lead_desk.contracts import DeviceCommand
from ac_platform.lead_desk.models import LeadDevice
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_lead_desk_chat_send_postgresql import Desk, scene

ROOT = Path(__file__).resolve().parents[2]
FILE = "20261225_0178_lead_devices_ios.py"
IPHONE = "apns:" + "0a" * 32


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def migration() -> Any:
    path = ROOT / "db/migrations/versions" / FILE
    spec = importlib.util.spec_from_file_location("lead_devices_ios_migration", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _mine(db: Any, desk: Desk) -> LeadDesk:
    me = Viewer(person_id=desk.person, tenant_id=desk.tenant, role="admin", name="Fictional")
    return LeadDesk(db, me, now=desk.now)


def _platforms(connection: Any) -> list[str]:
    checks = inspect(connection).get_check_constraints("lead_desk_devices")
    return [one["sqltext"] for one in checks if "platform" in str(one["name"])]


def _there_and_back(connection: Any) -> None:
    module = migration()
    context = MigrationContext.configure(connection, opts={"target_metadata": model_metadata()})
    with Operations.context(context):
        module.downgrade()
        assert ["ios" in rule for rule in _platforms(connection)] == [False]
        module.upgrade()
    assert ["ios" in rule for rule in _platforms(connection)] == [True]
    assert compare_metadata(MigrationContext.configure(connection), model_metadata()) == []


def _refuses(connection: Any) -> None:
    context = MigrationContext.configure(connection, opts={"target_metadata": model_metadata()})
    with Operations.context(context), pytest.raises(RuntimeError, match="forward recovery"):
        migration().downgrade()


def test_migration_chain_and_schema_gate_rules() -> None:
    from scripts.ci.migration_schema_gate import check_operations
    from scripts.ops.migration_safety import classify_source

    module = migration()
    assert (module.revision, module.down_revision) == ("20261225_0178", "20261218_0177")
    path = Path(module.__file__)
    check_operations([classify_source(path.read_text(), str(path))], set())


def test_an_iphone_is_taken_on_hears_a_message_and_is_forgotten(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    on = apns.ApnsConfig("FICTTEAM01", "FICTKEY001", "not used here")
    monkeypatch.setattr(apns, "config", lambda: on)

    async def play(desk: Desk) -> None:
        async with desk.setup.sessions() as db, db.begin():
            await (await db.connection()).run_sync(_there_and_back)
        number = await desk.number("20001")
        lead = await desk.lead()
        await desk.message(lead, number, 0.5, body="Can I come on Saturday?")
        phone = DeviceCommand(token=IPHONE, platform="ios", app_version="1.0.30")
        async with desk.setup.sessions() as db, db.begin():
            assert await _mine(db, desk).register_device(phone)
        async with desk.setup.sessions() as db, db.begin():
            assert (await db.scalars(select(LeadDevice.platform))).all() == ["ios"]
            await (await db.connection()).run_sync(_refuses)
        async with desk.setup.sessions() as db, db.begin():
            [alert] = await chat_push.collect(db, desk.now)
        assert alert.tokens == [IPHONE]
        assert apns.payload(alert.data())["open"] == chat_push.url(lead)
        async with desk.setup.sessions() as db, db.begin():
            await _mine(db, desk).forget_device(phone)
        async with desk.setup.sessions() as db, db.begin():
            assert (await db.scalars(select(LeadDevice.id))).all() == []

    scene(postgres_harness, tmp_path, monkeypatch, play)
