"""Eligibility history survives every normal backup/restore consumer."""

from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill


def test_organisation_trial_claims_in_every_backup_restore_contract():
    for module in (backup, proof, drill):
        assert (
            module.parity_contract_for_head("20261203_0170") == "ac-postgres-parity-v134-org-trial"
        )
        assert module.parity_tables_for_head("20261203_0170") == module.parity_tables_for_head(
            "20261203_0169"
        ) + ("organisation_trial_claims",)
