"""Add stages to one organisation's lead stages and set which stages a lead may move to
(approved data change).

Owner, 19 Dec 2026: a training company needs "Demo Done" (the lead attended the trainer's demo)
after "Meeting Done" (the person visited and talked one to one); an open lead may go straight to
either, and after that Won or Lost. The product's own save (Leads -> Lead stages): a new version,
the old one kept, nothing deleted and no lead moved. In one transaction, with one audit event
naming the approver and the issue.

Dry run (the default) changes nothing; a rerun after --apply finds nothing to do.

Run inside the API container with the deployed settings:
    docker exec -i <api> python - '<input JSON>' [--apply] < lead-stages-edit.py
input: {"command_id", "tenant_id", "approver_email", "issue", "pipeline": "main" (default),
        "add": [{"key", "label", "milestone", "after": "<stage key>"}, ...],
        "moves": {"<stage key>": ["<stage key>", ...], ...}}
Prints stage names, keys and counts only; never a lead's name or number.
"""

from __future__ import annotations

import asyncio
import json
import sys
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid5

from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.application.settings import get_settings
from ac_platform.audit.service import append_audit_event
from ac_platform.lead_desk.journey import model as journeys


def _shape(stages: Any) -> list[dict[str, Any]]:
    return [stage.as_json() for stage in stages]


def _show(stages: Any) -> list[dict[str, Any]]:
    return [{"key": s.key, "label": s.label, "moves": s.moves} for s in stages if not s.archived]


async def main(raw: str, apply: bool) -> int:
    spec = dict(json.loads(raw))
    command_id, tenant_id = UUID(spec["command_id"]), UUID(spec["tenant_id"])
    pipeline = str(spec.get("pipeline") or journeys.MAIN_PIPELINE)
    moves = {str(k): [str(v) for v in vs] for k, vs in dict(spec.get("moves") or {}).items()}
    engine = create_async_engine(get_settings().database_url)
    report: dict[str, Any] = {"mode": "apply" if apply else "dry-run", "tenant_id": str(tenant_id)}
    try:
        async with async_sessionmaker(engine)() as db, db.begin():
            approver = (
                await db.execute(
                    text("select id from persons where lower(email) = :e"),
                    {"e": spec["approver_email"].strip().lower()},
                )
            ).scalar_one()
            if apply:
                await db.execute(
                    text("select id from tenants where id = :t for update"), {"t": tenant_id}
                )
            before = await journeys.read(db, tenant_id, pipeline)
            counts = await journeys.lead_counts(db, tenant_id, before)
            wanted: list[dict[str, Any]] = [
                {"key": s.key, "label": s.label, "archived": s.archived} for s in before.stages
            ]
            for item in spec.get("add") or []:
                if item["key"] in before.by_key:
                    continue
                place = [stage["key"] for stage in wanted].index(item["after"]) + 1
                wanted.insert(
                    place,
                    {"key": item["key"], "label": item["label"], "milestone": item["milestone"]},
                )
            known = {stage["key"] for stage in wanted if not stage.get("archived")}
            unknown = sorted({k for k, vs in moves.items() for k in (k, *vs)} - known)
            if unknown:
                raise SystemExit(json.dumps({"refused": "stage_not_on_list", "stages": unknown}))
            for stage in wanted:
                if stage["key"] in moves:
                    stage["moves"] = moves[stage["key"]]
            after = journeys.build(wanted, before, counts)
            report.update(
                version=before.version,
                leads=counts,
                before=_show(before.stages),
                after=_show(after),
            )
            if _shape(after) == _shape(before.stages):
                report["status"] = "already_applied"
            elif not apply:
                report["status"] = "eligible"
            else:
                now = datetime.now(UTC)
                saved = await journeys.save(
                    db,
                    tenant_id,
                    stages=after,
                    industry=before.industry,
                    expected_version=before.version,
                    note=journeys.change_note(before, after),
                    by=approver,
                    now=now,
                    pipeline=pipeline,
                )
                await append_audit_event(
                    db,
                    tenant_id=tenant_id,
                    actor_person_id=approver,
                    actor_type="operator",
                    action="lead_desk.stages_edit_data_change",
                    resource_type="tenant",
                    resource_id=tenant_id,
                    request_id=str(uuid5(command_id, "audit")),
                    reason="Owner request: add lead stages and their moves",
                    payload={
                        "issue": spec.get("issue"),
                        "command_id": str(command_id),
                        "version": saved.version,
                        "stages": [s.label for s in after if not s.archived],
                    },
                )
                report.update(status="applied", new_version=saved.version)
    finally:
        await engine.dispose()
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    raise SystemExit(asyncio.run(main(args[0], "--apply" in sys.argv[1:])))
