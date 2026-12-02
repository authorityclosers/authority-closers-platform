from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill


def test_private_chat_in_every_backup_restore_contract():
    for module in (backup, proof, drill):
        assert (
            module.parity_contract_for_head("20261203_0169")
            == "ac-postgres-parity-v133-ask-dipak-chat"
        )
        assert module.parity_tables_for_head("20261203_0169") == module.parity_tables_for_head(
            "20261202_0168"
        ) + ("sales_xray_ask_dipak_conversations",)
