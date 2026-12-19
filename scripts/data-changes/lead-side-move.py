"""Move one organisation's leads from Cold to Inbound by the source they were loaded with
(approved data change).

Owner, 19 Dec 2026: an organisation's generated leads (ads, forms, chats, calls in, walk-ins) are
enquiries, so they belong on Inbound; only bought and old lists stay on Cold. Changes the side
only: stage, seller, follow-up, notes and calls stay. Each lead keeps the day it really came
(``received_at``, from the sheet, or the last day its monthly tab covers) so it never reads as
new today, and its hand-over counts as already told (``alerted_assigned_at``), so no phone gets a
"New lead" alert for it. One transaction, one audit event naming the approver and the issue.

Dry run (the default) changes nothing; a rerun after --apply finds nothing to do.

Run inside the API container with the deployed settings:
    docker exec -i <api> python - '<input JSON>' [--apply] < lead-side-move.py
input: {"command_id", "tenant_id", "approver_email", "issue", "sources": ["<Lead source>", ...],
        "tab_days": {"<sheet tab>": "31 Oct 2026", ...} (for leads with no date of their own),
        "expected": <count, required with --apply>}
Prints counts only; never a lead's name or number.
"""

from __future__ import annotations

import asyncio
import json
import sys
from collections import Counter
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid5
from zoneinfo import ZoneInfo

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.application.settings import get_settings
from ac_platform.audit.service import append_audit_event
from ac_platform.lead_desk.models import Lead

IST = ZoneInfo("Asia/Kolkata")


def _day(value: Any) -> datetime | None:
    try:
        return datetime.strptime(str(value), "%d %b %Y").replace(hour=12, tzinfo=IST)
    except ValueError:
        return None


async def main(raw: str, apply: bool) -> int:
    spec = dict(json.loads(raw))
    command_id, tenant_id = UUID(spec["command_id"]), UUID(spec["tenant_id"])
    sources = {str(item) for item in spec["sources"]}
    tab_days = {str(tab): _day(day) for tab, day in dict(spec.get("tab_days") or {}).items()}
    now = datetime.now(UTC)
    engine = create_async_engine(get_settings().database_url)
    report: dict[str, Any] = {"mode": "apply" if apply else "dry-run", "sources": sorted(sources)}
    try:
        async with async_sessionmaker(engine)() as db, db.begin():
            approver = (
                await db.execute(
                    text("select id from persons where lower(email) = :e"),
                    {"e": spec["approver_email"].strip().lower()},
                )
            ).scalar_one()
            query = select(Lead).where(Lead.tenant_id == tenant_id, Lead.pipeline == "cold")
            if apply:
                query = query.with_for_update()
            leads = [
                lead
                for lead in (await db.scalars(query)).all()
                if lead.source == "csv"
                and (lead.payload or {}).get("Lead source") in sources
                and lead.merged_into_id is None
                and lead.archived_at is None
                and lead.binned_at is None
            ]
            days: dict[UUID, datetime | None] = {}
            by_tab = 0
            for lead in leads:
                found = _day((lead.payload or {}).get("First date in sheet"))
                if found is None:
                    tabs = str((lead.payload or {}).get("Sheet tabs") or "").split(", ")
                    known = [day for tab in tabs if (day := tab_days.get(tab)) is not None]
                    found = min(known) if known else None
                    by_tab += found is not None
                days[lead.id] = found
            report.update(
                leads=len(leads),
                by_stage=dict(Counter(lead.stage for lead in leads)),
                by_seller=dict(Counter(str(lead.owner_person_id or "pool")[:8] for lead in leads)),
                by_source=dict(Counter(str(lead.payload["Lead source"]) for lead in leads)),
                dated_by_tab=by_tab,
                without_a_date=sum(day is None for day in days.values()),
                alerts_held=sum(
                    lead.owner_person_id is not None and lead.alerted_assigned_at is None
                    for lead in leads
                ),
            )
            if not leads:
                report["status"] = "already_applied"
            elif not apply:
                report["status"] = "eligible"
            elif spec.get("expected") != len(leads):
                raise SystemExit(json.dumps({"refused": "count_changed", "leads": len(leads)}))
            else:
                for lead in leads:
                    lead.pipeline = "live"
                    if lead.received_at is None and days[lead.id] is not None:
                        lead.received_at = days[lead.id]
                    if lead.owner_person_id is not None:
                        lead.alerted_assigned_at = now
                    lead.revision += 1
                    lead.updated_at = now
                await append_audit_event(
                    db,
                    tenant_id=tenant_id,
                    actor_person_id=approver,
                    actor_type="operator",
                    action="lead_desk.side_move_data_change",
                    resource_type="tenant",
                    resource_id=tenant_id,
                    request_id=str(uuid5(command_id, "audit")),
                    reason="Owner request: generated leads belong on Inbound",
                    payload={
                        "issue": spec.get("issue"),
                        "command_id": str(command_id),
                        "from": "cold",
                        "to": "inbound",
                        "sources": sorted(sources),
                        "leads": len(leads),
                        "lead_ids": [str(lead.id) for lead in leads],
                    },
                )
                report["status"] = "applied"
    finally:
        await engine.dispose()
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    raise SystemExit(asyncio.run(main(args[0], "--apply" in sys.argv[1:])))
