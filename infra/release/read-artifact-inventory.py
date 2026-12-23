#!/usr/bin/env python3
"""Read a complete repository artifact inventory, retrying without partial output."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from collections.abc import Callable, Collection
from datetime import UTC, datetime, timedelta
from typing import Any

ATTEMPTS = 5
TIMEOUT_SECONDS = 120
PAGE_SIZE = 100
EXPIRY_MARGIN_SECONDS = 300


def unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


class SnapshotChanged(ValueError):
    """An artifact in the fixed snapshot changed identity or size."""


class InventorySnapshot:
    """Keep each sweep's boundary and cross-sweep identity and byte bounds."""

    def __init__(
        self, started_at: datetime | None = None, *, removed: Collection[int] = ()
    ) -> None:
        # GitHub timestamps have second precision. Exclude the boundary second
        # so an in-flight upload cannot be mistaken for an older artifact.
        self.started_at = (started_at or datetime.now(UTC)).replace(microsecond=0)
        self.expected_count: int | None = None
        self.sweep: dict[int, tuple[int, str, str]] = {}
        self.reported_counts: list[int] = []
        self.known: dict[int, dict[str, Any]] = {}
        self.recent: dict[int, dict[str, Any]] = {}
        # Rows this job itself deleted just before the read. GitHub's list can
        # still show one for a moment; it is neither charged nor missed later.
        self.removed = frozenset(removed)


def artifact_created_at(artifact: dict[str, Any]) -> datetime:
    try:
        created = datetime.fromisoformat(artifact["created_at"].replace("Z", "+00:00"))
        if created.tzinfo is None:
            raise ValueError
        return created
    except (KeyError, AttributeError, TypeError, ValueError):
        raise ValueError("invalid artifact schema: created_at") from None


def expiry_can_remove(artifact: dict[str, Any], now: datetime) -> bool:
    """Only explicit expiry evidence can explain an absent older identity."""
    if artifact["expired"]:
        return True
    try:
        expires = datetime.fromisoformat(artifact["expires_at"].replace("Z", "+00:00"))
        return expires.tzinfo is not None and expires <= now + timedelta(
            seconds=EXPIRY_MARGIN_SECONDS
        )
    except (KeyError, AttributeError, TypeError, ValueError):
        return False


def validate_inventory(
    raw: str, *, snapshot: InventorySnapshot | None = None, now: datetime | None = None
) -> tuple[list[dict[str, Any]], int]:
    snapshot = snapshot or InventorySnapshot()
    now = now or datetime.now(UTC)
    try:
        pages = json.loads(raw, object_pairs_hook=unique_object)
    except ValueError:
        raise ValueError("invalid JSON") from None
    if not isinstance(pages, list) or not pages:
        raise ValueError("missing inventory pages")
    artifacts: dict[int, dict[str, Any]] = {}
    older: dict[int, dict[str, Any]] = {}
    reported_counts = []
    for index, page in enumerate(pages):
        if (
            not isinstance(page, dict)
            or type(page.get("total_count")) is not int
            or page["total_count"] < 0
            or not isinstance(page.get("artifacts"), list)
        ):
            raise ValueError("invalid page schema")
        # gh --paginate follows Link headers through the terminal page. Counts
        # can include invisible rows, so they are diagnostics, not page lengths.
        length = len(page["artifacts"])
        if length > PAGE_SIZE or (index < len(pages) - 1 and length != PAGE_SIZE):
            raise ValueError("incomplete inventory page")
        if not length and (index or len(pages) != 1):
            raise ValueError("unexpected empty inventory page")
        reported_counts.append(page["total_count"])
        recent: set[int] = set()
        for artifact in page["artifacts"]:
            if (
                not isinstance(artifact, dict)
                or type(artifact.get("id")) is not int
                or artifact["id"] <= 0
                or type(artifact.get("size_in_bytes")) is not int
                or artifact["size_in_bytes"] < 0
                or not isinstance(artifact.get("name"), str)
                or not artifact["name"]
                or type(artifact.get("expired")) is not bool
            ):
                raise ValueError("invalid artifact schema")
            identity = artifact["id"]
            if identity in snapshot.removed:
                continue
            in_snapshot = artifact_created_at(artifact) < snapshot.started_at
            previous = snapshot.known.get(identity) or snapshot.recent.get(identity)
            if (
                previous
                and (in_snapshot or identity in snapshot.known)
                and any(
                    previous[key] != artifact[key]
                    for key in ("size_in_bytes", "name", "created_at")
                )
            ):
                raise SnapshotChanged("artifact identity or size changed during inventory")
            if identity in artifacts:
                raise ValueError("incomplete inventory: duplicate artifact id")
            artifacts[identity] = (
                previous
                if previous and previous["size_in_bytes"] > artifact["size_in_bytes"]
                else artifact
            )
            if in_snapshot:
                older[identity] = artifact
                snapshot.known[identity] = artifact
            else:
                recent.add(identity)
                snapshot.recent[identity] = artifacts[identity]
        # GitHub lists newest artifacts first. Keep the existing refusal when
        # a whole page of uploads hides the fixed snapshot boundary.
        if index == 0 and len(recent) == PAGE_SIZE and page["total_count"] > PAGE_SIZE:
            raise ValueError("inventory snapshot boundary is not visible")
    # Pagination can skip a still-live row when an earlier row expires. Known
    # identities may disappear only with explicit expiry evidence. Two matching
    # sweeps below must independently establish the replacement enumeration.
    missing = snapshot.known.keys() - older.keys()
    expired_missing = {
        identity for identity in missing if expiry_can_remove(snapshot.known[identity], now)
    }
    if missing != expired_missing:
        raise ValueError("incomplete inventory")
    # Record this sweep separately from conservative byte bounds retained from
    # earlier reads. In particular, an in-flight upload may shrink or vanish;
    # neither can manufacture agreement between two different API enumerations.
    snapshot.expected_count = len(older)
    snapshot.sweep = {
        artifact["id"]: (artifact["size_in_bytes"], artifact["name"], artifact["created_at"])
        for page in pages
        for artifact in page["artifacts"]
        if artifact["id"] not in snapshot.removed
    }
    snapshot.reported_counts = reported_counts
    # Charge the largest recent size across attempts, including recent IDs
    # missing from a later sweep. Repeated IDs are charged only once.
    return list((snapshot.recent | artifacts).values()), len(pages)


def read_inventory(
    executable: str,
    repository: str,
    operation: str,
    *,
    fetch: Callable[[], str] | None = None,
    removed: Collection[int] = (),
) -> list[dict[str, Any]]:
    command = [
        executable,
        "api",
        "--paginate",
        "--slurp",
        "--header",
        "Accept: application/vnd.github+json",
        "--header",
        "X-GitHub-Api-Version: 2026-03-10",
        f"/repos/{repository}/actions/artifacts?per_page={PAGE_SIZE}",
    ]
    snapshot = InventorySnapshot(removed=removed)
    previous_sweep: dict[int, tuple[int, str, str]] | None = None
    for attempt in range(1, ATTEMPTS + 1):
        # Each bounded read is a full sweep. Refresh the boundary while retaining
        # known identities and conservative byte bounds across all five reads.
        snapshot.started_at = datetime.now(UTC).replace(microsecond=0)
        prefix = f"Artifact inventory operation={operation} attempt={attempt}/{ATTEMPTS}"
        try:
            # Each invocation starts at page one. Capture/suppress CLI diagnostics
            # and publish no bytes until both transport and completeness pass.
            if fetch is not None:
                raw = fetch()
            else:
                result = subprocess.run(  # noqa: S603 - resolved gh executable, no shell
                    command, capture_output=True, text=True, check=False, timeout=TIMEOUT_SECONDS
                )
                if result.returncode != 0:
                    raise ValueError(f"gh exit={result.returncode}")
                raw = result.stdout
            artifacts, pages = validate_inventory(raw, snapshot=snapshot)
            counts = sorted(set(snapshot.reported_counts))
            gaps = [count - len(snapshot.sweep) for count in counts]
            receipt = f"reported_total_count={counts} observed={len(snapshot.sweep)} gap={gaps}"
            if any(gaps):
                print(f"{prefix} warning: {receipt}", file=sys.stderr)
            if previous_sweep is None:
                previous_sweep = snapshot.sweep
                print(f"{prefix} awaiting confirmation pages={pages} {receipt}", file=sys.stderr)
                continue
            if previous_sweep != snapshot.sweep:
                raise ValueError("inconsistent consecutive inventory sweeps")
            digest = hashlib.sha256(
                json.dumps(sorted(snapshot.sweep.items()), separators=(",", ":")).encode()
            ).hexdigest()
            print(
                f"{prefix} complete pages={pages} artifacts={len(artifacts)} "
                f"bytes={sum(a['size_in_bytes'] for a in artifacts)} "
                f"stable_sweeps=2 sha256={digest} {receipt}",
                file=sys.stderr,
            )
            return artifacts
        except SnapshotChanged:
            raise
        except subprocess.TimeoutExpired:
            reason = f"timeout={TIMEOUT_SECONDS}s"
        except UnicodeError:
            reason = "invalid response encoding"
        except ValueError as error:
            reason = str(error)
        # A transport/schema failure or a differing pair breaks consecutiveness.
        previous_sweep = None
        print(f"{prefix} rejected: {reason}; discarded attempt", file=sys.stderr)
        if attempt < ATTEMPTS:
            # Spread retries over a few minutes so an expiry burst can finish.
            time.sleep(min(60, 30 * attempt))
    raise ValueError(f"Artifact inventory operation={operation} exhausted {ATTEMPTS} attempts")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--operation", choices=("admission", "after-upload", "final"), required=True
    )
    parser.add_argument(
        "--removed",
        type=int,
        nargs="*",
        default=[],
        metavar="ID",
        help="artifacts this job deleted just before (only with --operation final)",
    )
    args = parser.parse_args()
    if args.removed and args.operation != "final":
        parser.error("--removed belongs to --operation final")
    repository = os.environ.get("GITHUB_REPOSITORY", "")
    executable = shutil.which("gh")
    if re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository) is None or not executable:
        print("Artifact inventory requires a repository identity and GitHub CLI", file=sys.stderr)
        return 1
    try:
        artifacts = read_inventory(executable, repository, args.operation, removed=args.removed)
    except (ValueError, OSError):
        print(f"Artifact inventory operation={args.operation} could not be proven", file=sys.stderr)
        return 1
    print(json.dumps(artifacts))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
