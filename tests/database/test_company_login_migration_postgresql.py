"""Rehearse the additive migration against the disposable schema."""

import importlib.util
from pathlib import Path
from typing import Any

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import inspect

from ac_platform.db.models import model_metadata
from scripts.ci.migration_schema_gate import check_operations
from scripts.ops.migration_safety import classify_source
from tests.database.test_conversation_postgresql import postgres_harness  # noqa: F401

PATH = Path("db/migrations/versions/20270101_0179_company_logins.py")


def migration() -> Any:
    spec = importlib.util.spec_from_file_location("company_login_migration", PATH)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_schema_gate() -> None:
    module = migration()
    assert (module.revision, module.down_revision) == ("20270101_0179", "20261225_0178")
    check_operations([classify_source(PATH.read_text(), str(PATH))], set())


def test_round_trip(postgres_harness: Any) -> None:  # noqa: F811
    module = migration()
    with postgres_harness.begin() as connection:
        context = MigrationContext.configure(connection, opts={"target_metadata": model_metadata()})
        with Operations.context(context):
            module.downgrade()
            assert not inspect(connection).has_table("company_logins")
            module.upgrade()
        assert compare_metadata(MigrationContext.configure(connection), model_metadata()) == []
