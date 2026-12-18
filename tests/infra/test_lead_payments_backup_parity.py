"""Migration 0177's lead payments are counted by every backup and restore consumer."""

from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill


def test_lead_payments_head_has_a_reviewed_contract_in_every_consumer() -> None:
    for module in (backup, proof, drill):
        assert module.parity_contract_for_head("20261219_0177") == (
            "ac-postgres-parity-v141-lead-payments"
        )
        assert module.parity_tables_for_head("20261219_0177") == module.parity_tables_for_head(
            "20261214_0176"
        ) + ("lead_desk_payment_accounts", "lead_desk_payments")
