"""Migration 0173 (coaching-v10 setting) adds no tables: every backup/restore consumer has a
reviewed parity contract for it, with 0172's tables."""

from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill

HEAD = "20261211_0173"
CONTRACT = "ac-postgres-parity-v137-coaching-v10"


def test_coaching_v10_head_has_a_reviewed_contract_in_every_consumer() -> None:
    for module in (backup, proof, drill):
        assert module.parity_contract_for_head(HEAD) == CONTRACT
        assert module.parity_tables_for_head(HEAD) == module.parity_tables_for_head("20261204_0172")
