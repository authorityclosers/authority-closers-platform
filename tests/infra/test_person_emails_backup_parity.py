"""Migration 0174 (extra sign-in addresses) is counted and retained by every backup/restore
consumer."""

from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill

HEAD = "20261212_0174"
CONTRACT = "ac-postgres-parity-v138-person-emails"


def test_person_emails_head_has_a_reviewed_contract_in_every_consumer() -> None:
    for module in (backup, proof, drill):
        assert module.parity_contract_for_head(HEAD) == CONTRACT
        assert module.parity_tables_for_head(HEAD) == module.parity_tables_for_head(
            "20261211_0173"
        ) + ("person_emails", "person_merges")
