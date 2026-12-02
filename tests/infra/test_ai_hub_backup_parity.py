from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill


def test_ai_hub_tables_are_in_every_backup_and_restore_contract() -> None:
    for module in (backup, proof, drill):
        assert module.parity_contract_for_head("20261202_0168") == "ac-postgres-parity-v132-ai-hub"
        assert module.parity_tables_for_head("20261202_0168") == module.parity_tables_for_head(
            "20261123_0166"
        ) + ("ai_feature_routes", "ai_provider_attempts")
