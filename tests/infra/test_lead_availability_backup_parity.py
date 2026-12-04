"""Leave decisions are counted and retained by every backup/restore consumer."""

import json
from pathlib import Path

import pytest

from tests.infra.test_postgres_backup import backup
from tests.infra.test_postgres_restore_proof import proof
from tests.infra.test_postgres_restore_proof import restore_drill_contract as drill

HEAD = "20261203_0171"
CONTRACT = "ac-postgres-parity-v135-lead-availability"


def test_leave_history_in_every_backup_restore_contract() -> None:
    for module in (backup, proof, drill):
        assert module.parity_contract_for_head(HEAD) == CONTRACT
        assert module.parity_tables_for_head(HEAD) == module.parity_tables_for_head(
            "20261203_0170"
        ) + ("lead_desk_availability",)


@pytest.mark.parametrize("lost", [None, 0, 2])
def test_restore_refuses_missing_or_changed_leave_history(tmp_path: Path, lost: int | None) -> None:
    counts = dict.fromkeys(backup.parity_tables_for_head(HEAD), 0)
    counts["lead_desk_availability"] = 3
    metadata = tmp_path / "metadata.json"
    metadata.write_text(
        json.dumps({"migration_head": HEAD, "parity_contract": CONTRACT, "row_counts": counts})
    )
    drill._verify_backup_row_count_parity(metadata, HEAD, counts)
    schema = {
        "expected_migration_head": HEAD,
        "actual_migration_versions": [HEAD],
        "canonical_tables_checked": len(counts),
    }
    evidence = tmp_path / "evidence.json"
    evidence.write_text(
        json.dumps({"row_counts": counts, "schema": schema, "parity_contract": CONTRACT})
    )
    proof._verify_row_count_parity(evidence, counts, expected_migration_head=HEAD)
    changed = dict(counts)
    if lost is None:
        changed.pop("lead_desk_availability")
    else:
        changed["lead_desk_availability"] = lost
    with pytest.raises(drill.DrillError, match="row-count parity"):
        drill._verify_backup_row_count_parity(metadata, HEAD, changed)
    evidence.write_text(
        json.dumps({"row_counts": changed, "schema": schema, "parity_contract": CONTRACT})
    )
    with pytest.raises(proof.RestoreProofError, match="row-count parity"):
        proof._verify_row_count_parity(evidence, counts, expected_migration_head=HEAD)
