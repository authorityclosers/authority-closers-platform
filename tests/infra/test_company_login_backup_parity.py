"""All three consumers preserve the new credential rows."""

from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill


def test_company_login_history_is_included() -> None:
    for module in (backup, proof, drill):
        head = "20270101_0179"
        assert module.parity_contract_for_head(head) == "ac-postgres-parity-v143-company-logins"
        assert module.parity_tables_for_head(head) == (
            *module.parity_tables_for_head("20261225_0178"),
            "company_logins",
        )
