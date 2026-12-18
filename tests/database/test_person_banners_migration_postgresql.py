"""Migration 0177, each person's banner, one new table: passes the schema gate, reversible
while unused, matches the model, its constraints hold, and history in use requires forward
recovery."""

from __future__ import annotations

import importlib.util
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Engine, inspect
from sqlalchemy.exc import IntegrityError

from ac_platform.db.models import model_metadata
from ac_platform.identity.models import Person
from ac_platform.identity.sales_xray_profile_models import PersonBanner
from tests.database.conversation_harness import conversation_harness

ROOT = Path(__file__).resolve().parents[2]
FILE = "20261218_0177_person_banners.py"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def migration() -> Any:
    path = ROOT / "db/migrations/versions" / FILE
    spec = importlib.util.spec_from_file_location("person_banners_migration", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_migration_chain_and_schema_gate_rules() -> None:
    from scripts.ci.migration_schema_gate import check_operations
    from scripts.ops.migration_safety import classify_source

    module = migration()
    assert (module.revision, module.down_revision) == ("20261218_0177", "20261214_0176")
    path = Path(module.__file__)
    check_operations([classify_source(path.read_text(), str(path))], set())


def test_unused_migration_downgrades_reupgrades_and_matches_the_model(
    postgres_harness: Engine,
) -> None:
    module = migration()
    with postgres_harness.begin() as connection:
        context = MigrationContext.configure(connection, opts={"target_metadata": model_metadata()})
        with Operations.context(context):
            module.downgrade()
            assert "person_banners" not in inspect(connection).get_table_names()
            module.upgrade()
        assert compare_metadata(MigrationContext.configure(connection), model_metadata()) == []


def test_constraints_hold_and_used_history_needs_forward_recovery(
    postgres_harness: Engine,
) -> None:
    good = {"preset": "aurora", "animated": False, "revision": 1, "updated_at": datetime.now(UTC)}
    picture = {"preset": None, "sha256": "a" * 64, "byte_size": 3}
    with postgres_harness.connect() as connection, connection.begin() as outer:
        person_id = uuid4()
        connection.execute(
            Person.__table__.insert().values(
                id=person_id,
                email=f"seller-{person_id.hex}@example.test",
                display_name="Fictional Seller",
                email_verified_at=datetime.now(UTC),
            )
        )
        table = PersonBanner.__table__
        for wrong in (
            {"preset": None},  # neither a preset nor a picture
            {"sha256": "a" * 64, "picture": b"abc", "byte_size": 3},  # both
            picture,  # a picture kept nowhere
            {**picture, "picture": b"abc", "byte_size": 4_194_305},
            {"revision": 0},
        ):
            with pytest.raises(IntegrityError), connection.begin_nested():
                connection.execute(table.insert().values(person_id=person_id, **{**good, **wrong}))
        connection.execute(
            table.insert().values(person_id=person_id, **{**good, **picture, "picture": b"abc"})
        )
        context = MigrationContext.configure(connection, opts={"target_metadata": model_metadata()})
        with Operations.context(context), pytest.raises(RuntimeError, match="forward recovery"):
            migration().downgrade()
        outer.rollback()
