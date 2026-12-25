"""Migration 0178 (alerts take an iPhone) adds no tables: every backup/restore consumer has a
reviewed parity contract for it, with 0177's tables."""

from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill

HEAD = "20261225_0178"
CONTRACT = "ac-postgres-parity-v142-lead-devices-ios"


def test_lead_devices_ios_head_has_a_reviewed_contract_in_every_consumer() -> None:
    for module in (backup, proof, drill):
        assert module.parity_contract_for_head(HEAD) == CONTRACT
        assert module.parity_tables_for_head(HEAD) == module.parity_tables_for_head("20261218_0177")
