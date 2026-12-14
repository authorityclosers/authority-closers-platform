"""Migration 0175's provider lane state is counted by every backup and restore consumer."""

from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill

HEAD = "20261214_0175"
CONTRACT = "ac-postgres-parity-v139-provider-lane-state"


def test_lane_cap_head_has_a_reviewed_contract_in_every_consumer() -> None:
    for module in (backup, proof, drill):
        assert module.parity_contract_for_head(HEAD) == CONTRACT
        assert module.parity_tables_for_head(HEAD) == module.parity_tables_for_head(
            "20261212_0174"
        ) + ("conversation_provider_lane_state",)
