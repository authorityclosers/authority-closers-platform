"""Estimate or enqueue missing Brain 4.0 reads, oldest calls first.

Run as python -m ac_platform.conversation_intelligence.brain4_backfill
--database-url-file PATH --environment production. Add --apply to enqueue.
"""

from __future__ import annotations

import argparse
import asyncio
import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from ac_platform.ai_spend import guard, ledger, policy
from ac_platform.conversation_intelligence import brain4_queue
from ac_platform.conversation_intelligence.admin_pricing import tokens_inr
from ac_platform.conversation_intelligence.gemini_tiers import flex

MODEL = "gemini-3.8-flash"
BATCH_SIZE = 25
SAMPLE_DAYS = 30
# Standalone read fit in analysis_engine/registry.py, for environments without usage.
DEFAULT_INPUT_TOKENS = 4_472
DEFAULT_OUTPUT_TOKENS = 1_376


def estimate(connection: Any, *, now: datetime, days: int, environment: str) -> dict[str, Any]:
    since = now - timedelta(days=days)
    count = brain4_queue.missing_count(connection, since)
    samples = (
        connection.execute(
            text("""
            SELECT model_id, count(*) AS samples, count(cost_inr) AS recorded,
                   coalesce(sum(cost_inr), 0) AS cost,
                   coalesce(sum(input_tokens) FILTER (WHERE cost_inr IS NULL), 0) AS inputs,
                   coalesce(sum(output_tokens) FILTER (WHERE cost_inr IS NULL), 0) AS outputs
            FROM conversation_brain4_reviews
            WHERE state = 'saved' AND created_at >= :sample_since
              AND created_by <> 'automatic:brain4-one-pass'
              AND (cost_inr IS NOT NULL OR input_tokens IS NOT NULL OR output_tokens IS NOT NULL)
            GROUP BY model_id
        """),
            {"sample_since": now - timedelta(days=SAMPLE_DAYS)},
        )
        .mappings()
        .all()
    )
    total, sample_count, recorded_count = Decimal(0), 0, 0
    for sample in samples:
        calculated, _ = ledger.price_inr(
            "gemini", sample["model_id"], int(sample["inputs"]), int(sample["outputs"]), 0
        )
        total += sample["cost"] + calculated
        sample_count += sample["samples"]
        recorded_count += sample["recorded"]
    if sample_count:
        per_read = total / sample_count
    else:
        per_read = tokens_inr(
            "gemini", flex(MODEL), DEFAULT_INPUT_TOKENS, DEFAULT_OUTPUT_TOKENS, at=now
        )
    uploads, tenants = connection.execute(
        text("""
            SELECT count(*), count(DISTINCT tenant_id)
            FROM conversation_recordings
            WHERE created_at >= :since AND deleted_at IS NULL
        """),
        {"since": since},
    ).one()
    settings, _ = guard.read_settings(connection, environment)
    return {
        "days": days,
        "missing_reads": count,
        "estimated_inr": f"{count * per_read:.2f}",
        "estimated_inr_per_read": f"{per_read:.4f}",
        "cost_samples": sample_count,
        "recorded_cost_samples": recorded_count,
        "uploads": uploads,
        "upload_tenants": tenants,
        "estimated_inr_per_day_all_uploads": f"{uploads * per_read / days:.2f}",
        "brain4_daily_cap_inr": settings["feature_caps_inr"]["brain4_shadow"],
        "backfill_daily_cap_inr": settings["backfill_daily_cap_inr"],
    }


async def execute(
    url: str, *, days: int, environment: str, apply: bool = False, now: datetime | None = None
) -> dict[str, Any]:
    now = now or datetime.now(UTC)
    engine = create_async_engine(url, hide_parameters=True)
    try:
        async with engine.begin() as database:
            await database.execute(text("SET TRANSACTION READ ONLY"))
            await database.execute(text("SET LOCAL statement_timeout = '15s'"))
            result = await database.run_sync(
                lambda sync: estimate(sync, now=now, days=days, environment=environment)
            )
        if not apply:
            return result
        queued = 0
        since = now - timedelta(days=days)
        while True:
            async with engine.begin() as database:
                batch, inserted = await database.run_sync(
                    lambda sync: _enqueue_batch(sync, since, now)
                )
            queued += inserted
            if batch < BATCH_SIZE:
                return {**result, "queued": queued}
            await asyncio.sleep(1)
    finally:
        await engine.dispose()


def _enqueue_batch(connection: Any, since: datetime, now: datetime) -> tuple[int, int]:
    batch = brain4_queue.missing_batch(connection, since, BATCH_SIZE)
    inserted = sum(
        brain4_queue.enqueue(connection, recording_id, revision, now, trigger="backfill")
        for recording_id, revision in batch
    )
    return len(batch), inserted


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--apply", action="store_true", help="enqueue without dispatching")
    parser.add_argument("--database-url-file", type=Path, required=True)
    parser.add_argument("--environment", choices=tuple(policy.ENVIRONMENTS), required=True)
    args = parser.parse_args()
    if args.days < 1:
        parser.error("--days must be positive")
    try:
        url = args.database_url_file.read_text().strip()
        result = asyncio.run(
            execute(url, days=args.days, environment=args.environment, apply=args.apply)
        )
    except Exception as error:  # noqa: BLE001 - do not print connection or customer data
        parser.exit(1, f"brain4_backfill_failed: {type(error).__name__}\n")
    print(json.dumps({"apply": args.apply, **result}, sort_keys=True))


if __name__ == "__main__":
    main()
