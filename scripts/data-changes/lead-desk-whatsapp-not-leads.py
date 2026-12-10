#!/usr/bin/env python3
"""Seed an organisation's WhatsApp "Not leads" list from a file (approved data change).

sx-wa-inbound-ignore: a connected WhatsApp number files every new sender as a lead,
except team members (their profile phone) and the numbers on the workspace's Not leads
list (``lead_desk/whatsapp/not_leads.py``; Settings → WhatsApp). This puts the partner,
owner, business and test-phone numbers on that list before a number is connected, the
same way the Settings page saves it (normalised, at most 200, one audit event), plus one
audit event naming the approver, the issue and the snapshot.

The list only stops NEW leads: a lead that already has one of these numbers is not
touched, moved or removed.

The file (any path, never committed): one number per line, optionally a label after a
comma or a tab, e.g. ``+91 98765 43210, Partner``; blank lines and ``#`` lines are
skipped. Numbers are read with the organisation's default country.

By default the file's numbers are added to the list (``--replace``: the list becomes
exactly the file). Dry run unless ``--apply``; ``--apply`` needs ``--snapshot`` (the
database snapshot taken first), in every environment. One transaction. A rerun with the
same file changes nothing. Prints counts and the last 4 digits of numbers only; never a
full number or a label.

    set -a; . /etc/authority-closers/<environment>/api-live.env; set +a
    <venv python> scripts/data-changes/lead-desk-whatsapp-not-leads.py \\
      --org <organisation tenant id> --by <owner or admin email in it> \\
      --file <path to the numbers file> --approver <name> --issue <ref> \\
      [--replace] [--snapshot <id>] [--apply]
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4, uuid5

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from ac_platform.application.settings import Settings
from ac_platform.audit.service import AuditRepository
from ac_platform.identity.models import Person
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.lead_desk.whatsapp import not_leads
from ac_platform.tenancy.models import Membership, Organisation

ACTION = "lead_desk.whatsapp.not_leads_data_change"
# A stable namespace: the same organisation and file give the same save command.
NAMESPACE = UUID("6f1f3c52-1d0b-4c39-9a51-6e0b7f2d4a11")


def last4(number: str) -> str:
    return "…" + number[-4:]


def read_file(path: Path) -> list[dict[str, str]]:
    """The file's lines as {number, label}; numbers are checked later, with the org's country."""
    found: list[dict[str, str]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        text = line.strip()
        if not text or text.startswith("#"):
            continue
        number, _, label = text.replace("\t", ",").partition(",")
        found.append({"number": number.strip(), "label": label.strip()})
    if not found:
        raise SystemExit("The file has no numbers.")
    return found


async def change(
    db: AsyncSession,
    *,
    environment: str,
    org: UUID,
    by: str,
    rows: list[dict[str, str]],
    replace: bool,
    approver: str,
    issue: str,
    snapshot: str | None,
    apply: bool,
) -> dict[str, Any]:
    if apply and not (snapshot or "").strip():
        raise SystemExit("--apply needs --snapshot: take a database snapshot first.")
    if not approver.strip() or not issue.strip():
        raise SystemExit("--approver and --issue are required.")
    if await db.get(Organisation, org) is None:
        raise SystemExit("That organisation isn't here.")
    found = (
        await db.execute(
            select(Person, Membership.role)
            .join(Membership, Membership.person_id == Person.id)
            .where(
                func.lower(Person.email) == by.strip().lower(),
                Membership.tenant_id == org,
                Membership.status == "active",
                Membership.ended_at.is_(None),
                Membership.role.in_(("owner", "admin")),
            )
        )
    ).first()
    if found is None:
        raise SystemExit("--by must be an active owner or admin of that organisation.")
    person, role = found
    settings_row = await db.get(LeadDeskSettings, org)
    config = dict(settings_row.config or {}) if settings_row is not None else {}
    try:
        wanted = not_leads.clean(rows, not_leads.country_of(config))
    except DeskError as error:
        raise SystemExit(f"The file: {error}") from None
    current = not_leads.entries(config)
    if not replace:
        given = {str(item["number"]) for item in wanted}
        wanted = [item for item in current if str(item["number"]) not in given] + wanted
        if len(wanted) > not_leads.MOST:
            raise SystemExit(f"That makes {len(wanted)} numbers; the list holds {not_leads.MOST}.")
    before = {str(item["number"]) for item in current}
    after = {str(item["number"]) for item in wanted}
    digest = hashlib.sha256(
        json.dumps([org.hex, replace, wanted], sort_keys=True).encode()
    ).hexdigest()
    command_id = uuid5(NAMESPACE, digest)
    team = await not_leads.team_phones(db, org, not_leads.country_of(config))
    result: dict[str, Any] = {
        "run_id": str(uuid4()),
        "environment": environment,
        "issue": issue,
        "approver": approver,
        "snapshot": snapshot,
        "organisation": str(org),
        "by": person_name(person),
        "mode": "replace" if replace else "add",
        "revision_before": not_leads.revision_of(config),
        "count_before": len(before),
        "count_after": len(after),
        "added": sorted(last4(n) for n in after - before),
        "removed": sorted(last4(n) for n in before - after),
        "already_members": sorted(last4(n) for n in after & set(team)),
        "applied": False,
    }
    if not apply:
        result["would"] = "save this list as Settings → WhatsApp → Not leads does"
        return result
    now = datetime.now(UTC)
    desk = LeadDesk(
        db, Viewer(person_id=person.id, tenant_id=org, role=role, name=person_name(person)), now=now
    )
    saved = await not_leads.save(
        desk,
        wanted,
        expected_revision=not_leads.revision_of(config),
        command_id=command_id,
    )
    await AuditRepository(db).append(
        tenant_id=org,
        actor_person_id=person.id,
        action=ACTION,
        resource_type="lead_desk_settings",
        resource_id=str(org),
        payload={
            "run_id": result["run_id"],
            "command_id": str(command_id),
            "count": len(saved.entries),
            "added": len(after - before),
            "removed": len(before - after),
            "approver": approver,
            "issue": issue,
            "snapshot": snapshot,
        },
        reason=f"WhatsApp Not leads list, approved by {approver} ({issue})",
        now=now,
    )
    result.update(applied=True, revision_after=saved.revision, count_saved=len(saved.entries))
    return result


async def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--org", type=UUID, required=True)
    parser.add_argument("--by", required=True, help="an owner or admin email in the org")
    parser.add_argument("--file", type=Path, required=True, help="the numbers, one per line")
    parser.add_argument("--replace", action="store_true", help="the list becomes the file")
    parser.add_argument("--approver", required=True)
    parser.add_argument("--issue", required=True)
    parser.add_argument("--snapshot", help="the database snapshot taken first")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    rows = read_file(args.file)
    settings = Settings()
    engine = create_async_engine(settings.database_url)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db, db.begin():
            result = await change(
                db,
                environment=settings.environment,
                org=args.org,
                by=args.by,
                rows=rows,
                replace=args.replace,
                approver=args.approver,
                issue=args.issue,
                snapshot=args.snapshot,
                apply=args.apply,
            )
    finally:
        await engine.dispose()
    print(json.dumps(result, indent=2, default=str, ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())
