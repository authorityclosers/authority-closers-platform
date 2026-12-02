"""The additive practice-answer column stays in all three full-table restore paths."""

from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill


def test_practice_answer_revision_is_known_to_all_backup_consumers() -> None:
    for module in (backup, proof, drill):
        assert module.parity_contract_for_head("20261202_0167") == "ac-postgres-parity-v132"
        assert module.parity_tables_for_head("20261202_0167") == module.parity_tables_for_head(
            "20261123_0166"
        )
