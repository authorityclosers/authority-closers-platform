"""Release what removed members still hold (data change, NOT approved; dry run by default).

Team audit B15/B15b (8 Dec 2026), Sales X-Ray bug B06: before fix/sx-team-roles-seats,
removing someone from an organisation ended only their membership. People removed before
that fix may still have:
  1. API keys they made in that organisation that are not revoked (an organisation key
     acts as the owner). After the fix the API already refuses them (``access_ended``),
     so this step only makes the stored state say so;
  2. platform-app connections acting as them there (already refused while removed);
  3. open leads still on their name, which nobody works.
For each such (organisation, person), ``--apply`` does what a removal now does, through
the same code (``organisations.member_exit.release_member_work``: the keys revoked, the
connections ended, the open leads put back in the unassigned pool through the lead desk's
own owner change), plus one audit event naming the approver and the issue. Somebody who
was re-added since (an active membership) is skipped.

Modes:
  --read      read-only counts (``SET TRANSACTION READ ONLY``); works on a server that
              predates the fix: plain SQL only. Prints counts and id prefixes, never a
              name, email, phone or key.
  (default)   dry run: makes the whole change in its transaction, reports it, rolls back.
              Needs the fix deployed (it imports member_exit).
  --apply     commits. Only with an owner approval ("approve data change: ...") in the
              input. Take a database snapshot first (AGENTS.md, OWNER-APPROVED DATA
              CHANGES).

Run inside the API container with the deployed settings:
    docker exec -i <api> python - '<input JSON>' [--read | --apply] < removed-members-release.py
input: {"command_id", "approver_email", "approver", "issue", "tenant"? (one organisation's
        id; default every organisation)}. ``--read`` needs only "{}".
"""

from __future__ import annotations

import asyncio
import json
import sys
from collections import Counter
from datetime import UTC, datetime
from typing import Any, Final, Literal
from uuid import UUID, uuid5

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from ac_platform.application.settings import get_settings

Mode = Literal["dry-run", "apply", "read"]
ACTION: Final = "organisation.removed_member_released_data_change"

# Ended memberships in organisations, and what each person still holds there. A person
# with an active membership now (re-added) is never listed. Closed = won, lost, junk.
_HELD: Final = text(
    """
    WITH ended AS (
        SELECT m.tenant_id, m.person_id, m.role, m.ended_at
        FROM memberships m
        JOIN organisations o ON o.tenant_id = m.tenant_id
        WHERE m.role <> 'processing'
          AND (m.status <> 'active' OR m.ended_at IS NOT NULL)
          AND (CAST(:tenant AS uuid) IS NULL OR m.tenant_id = CAST(:tenant AS uuid))
    ),
    keys AS (
        SELECT k.tenant_id, k.created_by_person_id AS person_id, count(*) AS n
        FROM integration_api_keys k
        WHERE k.revoked_at IS NULL
          AND (k.expires_at IS NULL OR k.expires_at > now())
        GROUP BY 1, 2
    ),
    grants AS (
        SELECT g.tenant_id, g.person_id, count(*) AS n
        FROM integration_oauth_grants g
        JOIN integration_oauth_clients c ON c.client_id = g.client_id
        WHERE g.revoked_at IS NULL AND c.tenant_id IS NULL
        GROUP BY 1, 2
    ),
    leads AS (
        SELECT l.tenant_id, l.owner_person_id AS person_id, count(*) AS n
        FROM lead_desk_leads l
        WHERE l.owner_person_id IS NOT NULL
          AND l.stage NOT IN ('won', 'lost', 'junk')
          AND l.merged_into_id IS NULL
          AND l.binned_at IS NULL
        GROUP BY 1, 2
    )
    SELECT e.tenant_id, e.person_id, e.role, e.ended_at,
           coalesce(k.n, 0) AS api_keys, coalesce(g.n, 0) AS app_connections,
           coalesce(l.n, 0) AS open_leads
    FROM ended e
    LEFT JOIN keys k ON k.tenant_id = e.tenant_id AND k.person_id = e.person_id
    LEFT JOIN grants g ON g.tenant_id = e.tenant_id AND g.person_id = e.person_id
    LEFT JOIN leads l ON l.tenant_id = e.tenant_id AND l.person_id = e.person_id
    WHERE coalesce(k.n, 0) + coalesce(g.n, 0) + coalesce(l.n, 0) > 0
    ORDER BY e.tenant_id, e.person_id
    """
)


# Every live API key whose maker is not an active member of its organisation now: the
# fix's API check refuses these at once on deploy (``access_ended``), with no data change.
_ORPHAN_KEYS: Final = text(
    """
    SELECT count(*) AS keys, count(DISTINCT k.tenant_id) AS organisations
    FROM integration_api_keys k
    WHERE k.revoked_at IS NULL
      AND (k.expires_at IS NULL OR k.expires_at > now())
      AND (CAST(:tenant AS uuid) IS NULL OR k.tenant_id = CAST(:tenant AS uuid))
      AND NOT EXISTS (
          SELECT 1 FROM memberships m
          WHERE m.tenant_id = k.tenant_id AND m.person_id = k.created_by_person_id
            AND m.status = 'active' AND m.ended_at IS NULL
      )
    """
)


def _input(path: str) -> dict[str, Any]:
    if path.lstrip().startswith("{"):
        return dict(json.loads(path))
    with open(path, encoding="utf-8") as file:
        return dict(json.load(file))


async def held(db: AsyncSession, tenant: str | None) -> list[Any]:
    return list((await db.execute(_HELD, {"tenant": tenant})).all())


def _summary(rows: list[Any]) -> dict[str, Any]:
    return {
        "people": len(rows),
        "organisations": len({row.tenant_id for row in rows}),
        "api_keys": sum(row.api_keys for row in rows),
        "app_connections": sum(row.app_connections for row in rows),
        "open_leads": sum(row.open_leads for row in rows),
        "by_former_role": dict(Counter(row.role for row in rows)),
        "rows": [
            {
                "tenant": str(row.tenant_id)[:8],
                "person": str(row.person_id)[:8],
                "role": row.role,
                "ended": row.ended_at.date().isoformat() if row.ended_at else None,
                "api_keys": row.api_keys,
                "app_connections": row.app_connections,
                "open_leads": row.open_leads,
            }
            for row in rows
        ],
    }


async def run(
    db: AsyncSession, spec: dict[str, Any], *, mode: Mode, now: datetime
) -> dict[str, Any]:
    tenant = spec.get("tenant")
    if mode == "read":
        await db.execute(text("SET TRANSACTION READ ONLY"))
        orphans = (await db.execute(_ORPHAN_KEYS, {"tenant": tenant})).one()
        return {
            "mode": mode,
            "status": "read",
            **_summary(await held(db, tenant)),
            "keys_refused_on_deploy": {
                "keys": orphans.keys,
                "organisations": orphans.organisations,
            },
        }

    # Dry run and apply use the fix's own release (deployed code only).
    from ac_platform.audit.service import append_audit_event
    from ac_platform.organisations.member_exit import release_member_work

    if mode == "apply" and not (spec.get("approver") and spec.get("issue")):
        raise SystemExit(json.dumps({"refused": "owner_approval_and_issue_required"}))
    command_id = UUID(str(spec["command_id"]))
    approver = (
        await db.execute(
            text("SELECT id FROM persons WHERE lower(email) = lower(:email)"),
            {"email": str(spec["approver_email"])},
        )
    ).scalar_one_or_none()
    if approver is None:
        raise SystemExit(json.dumps({"refused": "approver_not_found"}))
    rows = await held(db, tenant)
    report: dict[str, Any] = {"mode": mode, "before": _summary(rows)}
    done: Counter[str] = Counter()
    for row in rows:
        released = await release_member_work(
            db,
            row.tenant_id,
            row.person_id,
            actor_person_id=approver,
            actor_role="owner",
            now=now,
        )
        done["api_keys"] += len(released.api_keys_revoked)
        done["app_connections"] += len(released.app_connections_ended)
        done["open_leads"] += released.open_leads_unassigned
        await append_audit_event(
            db,
            tenant_id=row.tenant_id,
            actor_person_id=approver,
            actor_type="operator",
            action=ACTION,
            resource_type="organisation_membership",
            resource_id=row.person_id,
            request_id=str(uuid5(command_id, f"{row.tenant_id}:{row.person_id}")),
            reason="Release what a removed member still held (team audit B15)",
            payload={
                "issue": spec.get("issue"),
                "approver": spec.get("approver"),
                "command_id": str(command_id),
                "released": released.audit(),
            },
        )
    await db.flush()
    report["done"] = dict(done)
    report["after"] = _summary(await held(db, tenant))
    report["status"] = "applied" if mode == "apply" else "rehearsed_and_rolled_back"
    return report


async def execute(
    sessions: async_sessionmaker[AsyncSession], spec: dict[str, Any], *, mode: Mode, now: datetime
) -> dict[str, Any]:
    async with sessions() as db:
        try:
            report = await run(db, spec, mode=mode, now=now)
        except BaseException:
            await db.rollback()
            raise
        if mode == "apply":
            await db.commit()
        else:
            await db.rollback()
    return report


async def main(path: str, mode: Mode) -> int:
    engine = create_async_engine(get_settings().database_url)
    try:
        report = await execute(
            async_sessionmaker(engine, expire_on_commit=False),
            _input(path),
            mode=mode,
            now=datetime.now(UTC),
        )
    finally:
        await engine.dispose()
    print(json.dumps(report, ensure_ascii=False, default=str))
    return 0


if __name__ == "__main__":
    flags = {a for a in sys.argv[1:] if a.startswith("--")}
    args = [a for a in sys.argv[1:] if not a.startswith("--")] or ["{}"]
    chosen: Mode = "apply" if "--apply" in flags else "read" if "--read" in flags else "dry-run"
    raise SystemExit(asyncio.run(main(args[0], chosen)))
