"""Migration 0177's banners are counted by every backup and restore consumer."""

from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill

HEAD = "20261218_0177"
CONTRACT = "ac-postgres-parity-v141-person-banners"


def test_person_banners_head_has_a_reviewed_contract_in_every_consumer() -> None:
    for module in (backup, proof, drill):
        assert module.parity_contract_for_head(HEAD) == CONTRACT
        assert module.parity_tables_for_head(HEAD) == module.parity_tables_for_head(
            "20261214_0176"
        ) + ("person_banners",)
