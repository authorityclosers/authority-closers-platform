"""Concurrent artifact pagination must not undermine pool admission proofs."""

from __future__ import annotations

import json
import runpy
from datetime import UTC, datetime, timedelta
from itertools import chain, repeat
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
READER = runpy.run_path(str(ROOT / "infra/release/read-artifact-inventory.py"))
RECLAIMER = runpy.run_path(str(ROOT / "infra/release/reclaim-artifact-pool.py"))
START = datetime(2026, 10, 11, tzinfo=UTC)


def artifact(identity: int, *, size: int = 10, recent: bool = False) -> dict:
    return {
        "id": identity,
        "name": f"diagnostic-{identity}",
        "size_in_bytes": size,
        "expired": False,
        "created_at": "2099-01-01T00:00:00Z" if recent else "2026-10-01T00:00:00Z",
    }


def snapshot():
    return READER["InventorySnapshot"](START)


def changing_pages() -> list[dict]:
    older = [artifact(identity) for identity in range(201, 0, -1)]
    # One upload before each subsequent request shifts the older rows right.
    return [
        {"total_count": 201, "artifacts": older[:100]},
        {"total_count": 202, "artifacts": older[99:199]},
        {"total_count": 203, "artifacts": older[198:]},
    ]


def complete_pages(items: list[dict]) -> list[dict]:
    return [
        {"total_count": len(items), "artifacts": items[start : start + 100]}
        for start in range(0, max(1, len(items)), 100)
    ]


def replies(*pages: list[dict]):
    return iter(chain(pages, repeat(pages[-1])))


def read(pages, monkeypatch, *, reader=READER, operation="admission", **also):
    monkeypatch.setattr(reader["time"], "sleep", lambda _: None)
    return reader["read_inventory"](
        "/fixture/gh",
        "fixture/repository",
        operation,
        fetch=lambda: json.dumps(next(pages)),
        **also,
    )


def test_a_bundle_this_job_deleted_may_linger_in_the_list(monkeypatch) -> None:
    # 23 Dec 2026: the first sweep after a delete still showed the row, so every
    # later sweep missed a "known" artifact and three good builds were refused.
    kept = [artifact(identity) for identity in range(201, 0, -1) if identity != 150]
    lingering = complete_pages([artifact(identity) for identity in range(201, 0, -1)])
    gone = complete_pages(kept)
    with pytest.raises(ValueError, match="exhausted"):
        read(replies(lingering, gone), monkeypatch, operation="final")
    assert read(replies(lingering, gone), monkeypatch, operation="final", removed=[150]) == kept
    # A row that slipped between two pages while the list shifted: one more pair.
    shifted = [
        {"total_count": 201, "artifacts": lingering[0]["artifacts"]},
        {"total_count": 200, "artifacts": kept[100:200]},
    ]
    result = read(replies(shifted, gone), monkeypatch, operation="final", removed=[150])
    assert result == kept
    # Any other loss is still refused.
    with pytest.raises(ValueError, match="exhausted"):
        read(
            replies(complete_pages(kept), complete_pages(kept[:-1])),
            monkeypatch,
            operation="final",
            removed=[150],
        )


def test_persistent_count_gap_requires_two_complete_identical_sweeps(
    monkeypatch,
    capsys,
) -> None:
    items = [artifact(i) for i in range(201, 0, -1)]
    pages = complete_pages(items)
    for page in pages:
        page["total_count"] += 4
    calls = []

    def fetch():
        calls.append(True)
        return json.dumps(pages)

    result = READER["read_inventory"](
        "/fixture/gh",
        "fixture/repository",
        "admission",
        fetch=fetch,
    )
    assert result == items
    assert len(calls) == 2
    receipt = capsys.readouterr()
    assert receipt.out == ""
    assert "attempt=1/5 awaiting confirmation" in receipt.err
    assert "attempt=2/5 complete pages=3 artifacts=201 bytes=2010" in receipt.err
    assert "stable_sweeps=2 sha256=" in receipt.err
    assert "warning: reported_total_count=[205] observed=201 gap=[4]" in receipt.err


@pytest.mark.parametrize("count", [0, 1, 500])
def test_counts_are_diagnostics_for_stable_nonempty_enumeration(monkeypatch, count) -> None:
    pages = [{"total_count": count, "artifacts": [artifact(1)]}]
    assert read(replies(pages), monkeypatch) == [artifact(1)]


@pytest.mark.parametrize("items", [[], [artifact(i) for i in range(100, 0, -1)]])
def test_terminal_empty_or_full_page_also_requires_two_sweeps(monkeypatch, items) -> None:
    calls = []
    pages = complete_pages(items)

    def fetch():
        calls.append(True)
        return json.dumps(pages)

    assert (
        READER["read_inventory"](
            "/fixture/gh",
            "fixture/repository",
            "final",
            fetch=fetch,
        )
        == items
    )
    assert len(calls) == 2


@pytest.mark.parametrize(
    "change", ["add", "remove_recent", "recent_size", "old_size", "name", "created"]
)
def test_differing_sweeps_fail_closed_without_output(monkeypatch, capsys, change) -> None:
    first = [artifact(1, recent=True), artifact(2)]
    second = [dict(item) for item in first]
    if change == "add":
        second.insert(0, artifact(3, recent=True))
    elif change == "remove_recent":
        second.pop(0)
    elif change in ("recent_size", "old_size"):
        second[0 if change == "recent_size" else 1]["size_in_bytes"] += 1
    else:
        second[1]["name" if change == "name" else "created_at"] = (
            "changed" if change == "name" else "2026-10-02T00:00:00Z"
        )
    pages = iter([complete_pages(items) for items in (first, second, first, second, first)])
    with pytest.raises(ValueError):
        read(pages, monkeypatch)
    receipt = capsys.readouterr()
    assert receipt.out == ""
    assert " complete pages=" not in receipt.err


def test_inconsistent_pair_needs_a_fresh_pair_not_one_good_read(monkeypatch, capsys) -> None:
    first = complete_pages([artifact(1)])
    second = complete_pages([artifact(2, recent=True), artifact(1)])
    items = read(replies(first, second), monkeypatch)
    assert {item["id"] for item in items} == {1, 2}
    receipt = capsys.readouterr()
    assert "attempt=2/5 rejected: inconsistent consecutive inventory sweeps" in receipt.err
    assert "attempt=3/5 awaiting confirmation" in receipt.err
    assert "attempt=4/5 complete" in receipt.err


def test_failed_read_breaks_consecutiveness(monkeypatch, capsys) -> None:
    good = complete_pages([artifact(1)])
    pages = iter([json.dumps(good), "invalid", json.dumps(good), "invalid", json.dumps(good)])
    monkeypatch.setattr(READER["time"], "sleep", lambda _: None)
    with pytest.raises(ValueError, match="exhausted 5 attempts"):
        READER["read_inventory"](
            "/fixture/gh",
            "fixture/repository",
            "admission",
            fetch=lambda: next(pages),
        )
    receipt = capsys.readouterr()
    assert receipt.out == ""
    assert " complete pages=" not in receipt.err


@pytest.mark.parametrize("duplicate", ["same_page", "across_pages", "changed_size"])
def test_duplicate_ids_always_fail_closed(monkeypatch, duplicate) -> None:
    items = [artifact(i) for i in range(201, 0, -1)]
    pages = complete_pages(items)
    if duplicate == "same_page":
        pages[0]["artifacts"][1] = items[0]
    else:
        pages[1]["artifacts"][0] = {
            **items[0],
            "size_in_bytes": 11 if duplicate == "changed_size" else 10,
        }
    with pytest.raises(ValueError):
        read(replies(pages), monkeypatch)


@pytest.mark.parametrize("length", [0, 1, 99, 101])
def test_short_or_oversized_middle_page_cannot_be_confirmed(monkeypatch, length) -> None:
    items = [artifact(i) for i in range(201, 0, -1)]
    pages = complete_pages(items)
    pages[0]["artifacts"] = items[:length]
    with pytest.raises(ValueError, match="exhausted 5 attempts"):
        read(replies(pages), monkeypatch)


def test_shifted_uploads_retry_then_charge_all_observed_bytes(monkeypatch) -> None:
    recovered = [artifact(203, recent=True, size=5000), artifact(202, recent=True)]
    recovered.extend(artifact(i) for i in range(201, 0, -1))
    items = read(replies(changing_pages(), complete_pages(recovered)), monkeypatch)
    assert {item["id"] for item in items} == set(range(1, 204))
    assert RECLAIMER["projection"](items, 100, None) == 7120


@pytest.mark.parametrize("still_present", [True, False])
def test_recent_size_bounds_survive_rejected_sweep_pairs(monkeypatch, still_present) -> None:
    older = [artifact(i) for i in range(100, 0, -1)]
    recent = artifact(101, size=500, recent=True)
    first = complete_pages([recent, *older])
    final = complete_pages([{**recent, "size_in_bytes": 1}, *older] if still_present else older)
    items = read(replies(first, final), monkeypatch)
    assert {item["id"] for item in items} == set(range(1, 102))
    assert sum(item["size_in_bytes"] for item in items) == 1500
    assert RECLAIMER["projection"](items, 100, None) == 1600


@pytest.mark.parametrize("expiry", ["expired", "past", "margin"])
def test_known_expiry_requires_a_fresh_stable_pair(monkeypatch, expiry) -> None:
    older = [artifact(i) for i in range(101, 0, -1)]
    if expiry == "expired":
        older[0]["expired"] = True
    else:
        older[0]["expires_at"] = (
            datetime.now(UTC)
            + timedelta(
                seconds=250 if expiry == "margin" else -1,
            )
        ).isoformat()
    items = read(replies(complete_pages(older), complete_pages(older[1:])), monkeypatch)
    assert {item["id"] for item in items} == set(range(1, 101))
    assert RECLAIMER["projection"](items, 100, None) == 1100


@pytest.mark.parametrize("expiry", [None, "invalid", 1, "2026-10-11T00:00:00", "future"])
def test_nonexpiring_or_invalid_expiry_disappearance_is_refused(monkeypatch, expiry) -> None:
    older = [artifact(i) for i in range(101, 0, -1)]
    older[0]["expires_at"] = (
        (datetime.now(UTC) + timedelta(days=1)).isoformat() if expiry == "future" else expiry
    )
    older[0]["name"] = "ac-sales-xray-web-" + "a" * 40
    with pytest.raises(ValueError, match="exhausted 5 attempts"):
        read(replies(complete_pages(older), complete_pages(older[1:])), monkeypatch)


def test_expiry_cannot_hide_a_nonexpiring_loss_or_old_size_change() -> None:
    older = [artifact(i) for i in range(101, 0, -1)]
    older[0]["expired"] = True
    state = snapshot()
    READER["validate_inventory"](json.dumps(complete_pages(older)), snapshot=state)
    with pytest.raises(ValueError, match="incomplete inventory"):
        READER["validate_inventory"](json.dumps(complete_pages(older[2:])), snapshot=state)
    changed = [{**older[1], "size_in_bytes": 1}, *older[2:]]
    with pytest.raises(READER["SnapshotChanged"], match="size changed"):
        READER["validate_inventory"](json.dumps(complete_pages(changed)), snapshot=state)


def test_sizes_from_rejected_duplicate_sweep_are_still_guarded(monkeypatch) -> None:
    older = [artifact(i) for i in range(101, 0, -1)]
    duplicate = complete_pages([*older[:100], older[0]])
    changed = [{**older[0], "size_in_bytes": 1}, *older[1:]]
    with pytest.raises(READER["SnapshotChanged"]):
        read(replies(duplicate, complete_pages(changed)), monkeypatch)


@pytest.mark.parametrize("created", [None, "invalid", "2026-10-01T00:00:00", 1])
def test_created_at_is_required_for_boundary_proof(created: object) -> None:
    item = {**artifact(1), "created_at": created}
    with pytest.raises(ValueError, match="created_at"):
        READER["validate_inventory"](json.dumps(complete_pages([item])), snapshot=snapshot())


def test_second_precision_keeps_inflight_size_bounds() -> None:
    item = {**artifact(1), "created_at": START.isoformat()}
    state = READER["InventorySnapshot"](START.replace(microsecond=500000))
    READER["validate_inventory"](json.dumps(complete_pages([item])), snapshot=state)
    items, _ = READER["validate_inventory"](
        json.dumps(complete_pages([{**item, "size_in_bytes": 1}])),
        snapshot=state,
    )
    assert state.expected_count == 0
    assert not state.known
    assert items[0]["size_in_bytes"] == 10
    assert state.sweep[1][0] == 1


def test_snapshot_boundary_hidden_by_uploads_refuses_to_guess(monkeypatch) -> None:
    pages = complete_pages([artifact(i, recent=True) for i in range(101, 0, -1)])
    with pytest.raises(ValueError, match="exhausted 5 attempts"):
        read(replies(pages), monkeypatch)


def test_reclaimer_uses_same_pair_proof_and_count_warning(monkeypatch, capsys) -> None:
    github = RECLAIMER["GitHub"]("fixture/repository")
    pages = complete_pages([artifact(1)])
    pages[0]["total_count"] = 5
    calls = []

    def api(*args, **kwargs):
        calls.append((args, kwargs))
        return pages

    monkeypatch.setattr(github, "api", api)
    assert github.artifacts() == [artifact(1)]
    assert len(calls) == 2
    assert all(
        args == ("/actions/artifacts?per_page=100",) and kwargs == {"paginate": True}
        for args, kwargs in calls
    )
    assert "operation=reclamation attempt=2/5 complete" in capsys.readouterr().err


def test_reclaimer_reader_recovers_known_expiry(monkeypatch) -> None:
    github = RECLAIMER["GitHub"]("fixture/repository")
    older = [artifact(i) for i in range(101, 0, -1)]
    older[0]["expired"] = True
    pages = replies(complete_pages(older), complete_pages(older[1:]))
    monkeypatch.setattr(github, "api", lambda *args, **kwargs: next(pages))
    monkeypatch.setattr(RECLAIMER["INVENTORY"]["time"], "sleep", lambda _: None)
    items = github.artifacts()
    assert {item["id"] for item in items} == set(range(1, 101))
    assert RECLAIMER["projection"](items, 100, None) == 1100


def test_only_diagnostic_retention_changes() -> None:
    workflow = yaml.safe_load((ROOT / ".github/workflows/application.yml").read_text())
    uploads = {
        step["with"]["name"]: step["with"]["retention-days"]
        for job in workflow["jobs"].values()
        for step in job["steps"]
        if step.get("uses", "").startswith("actions/upload-artifact@")
    }
    assert len(uploads) == 4
    for name, days in uploads.items():
        assert days == (1 if name.startswith(("ac-application-", "python-test-shard-")) else 14)


def test_all_image_builds_disable_automatic_docker_record_uploads() -> None:
    count = 0
    for path in (ROOT / ".github/workflows").glob("*.yml"):
        if path.name == "sales-xray-native-image.yml":
            continue  # v0.88 hold: native workflow stays at main
        workflow = yaml.safe_load(path.read_text())
        for job in workflow["jobs"].values():
            for step in job.get("steps", []):
                if not step.get("uses", "").startswith("docker/build-push-action@"):
                    continue
                effective = {
                    **workflow.get("env", {}),
                    **job.get("env", {}),
                    **step.get("env", {}),
                }
                assert effective["DOCKER_BUILD_RECORD_UPLOAD"] == "false"
                count += 1
    # application.yml 4, sales-xray web 1; arm64-readiness and release-images-arm64 1 each
    # (their matrices cover all six images).
    assert count == 7


def test_release_reclaimers_share_one_cross_workflow_lock() -> None:
    # GitHub concurrency groups are repository-wide; both the inventory and
    # deletion steps must stay inside this same job lock, including recovery.
    jobs = [
        ("application.yml", "package-release-images"),
        ("application-recovery.yml", "package-release-images"),
        ("sales-xray-web-image.yml", "build-sales-xray-web"),
        ("sales-xray-native-image.yml", "build-native-image"),
    ]
    for filename, job_name in jobs:
        workflow = yaml.safe_load((ROOT / ".github/workflows" / filename).read_text())
        job = workflow["jobs"][job_name]
        assert job["concurrency"] == {
            "group": "application-release-packaging",
            "cancel-in-progress": False,
        }
        assert any("reclaim-artifact-pool.py" in step.get("run", "") for step in job["steps"])


def test_transport_uses_identical_pinned_full_sweep_commands(monkeypatch, capsys) -> None:
    calls = []

    def fetch(command, **options):
        calls.append((command, options))
        return type(
            "Response", (), {"returncode": 0, "stdout": json.dumps(complete_pages([artifact(1)]))}
        )()

    monkeypatch.setattr(READER["subprocess"], "run", fetch)
    assert READER["read_inventory"]("/fixture/gh", "fixture/repository", "admission") == [
        artifact(1)
    ]
    assert len(calls) == 2
    assert calls[0] == calls[1]
    command, options = calls[0]
    assert command == [
        "/fixture/gh",
        "api",
        "--paginate",
        "--slurp",
        "--header",
        "Accept: application/vnd.github+json",
        "--header",
        "X-GitHub-Api-Version: 2026-03-10",
        "/repos/fixture/repository/actions/artifacts?per_page=100",
    ]
    assert options == {"capture_output": True, "text": True, "check": False, "timeout": 120}
    assert capsys.readouterr().out == ""
