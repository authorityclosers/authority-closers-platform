"""Give a workspace's Meta leads their campaign, ad set and ad (approved data change).

Owner, 8 Dec 2026: Work -> Leads -> Filter showed only "All" for Campaign, Ad set and Ad
because the leads held no campaign or ad. This re-reads each lead from Meta by its Meta lead
id (``payload.leadgen_id``) and adds to ``payload.meta`` whatever is missing of: ad_id, ad_name,
adset_id, adset_name, campaign_id, campaign_name, platform, form_id, is_organic. When Meta's
lead names the ad but not its ad set or campaign, the ad is read with the workspace's
Continue with Meta (ads_read) token, as the live intake now does.

Safe by design:
  * ONE workspace (``tenant`` is required); other workspaces are never read or written.
  * Only adds missing keys; never replaces a value a lead already has, and never touches the
    person's answers, stage, owner, revision or times. Only ``payload.meta`` grows.
  * Idempotent: every lead read gets ``meta.attribution_read`` (the date), organic and test
    leads too, and a lead with that mark is not read again. A rerun changes nothing.
  * Meta is read first, holding no database lock; then the leads are locked and written in
    one transaction with one audit event naming the approver and the issue.
  * At most ``limit`` leads per run (default 200, up to 1000); run again for more.
  * A lead Meta no longer holds (it keeps leads 90 days) or refuses is left as it is, unmarked,
    and counted; nothing is written for it.

A dry run (the default) reads Meta, makes the change in its transaction, reports it and rolls it
back. ``--apply`` commits. ``--read`` counts the leads still to read, read-only, asking Meta
nothing.

Run inside the API container, with the deployed settings (the Meta app and token key), the
input inline (the container's filesystem is read-only):
    docker exec -i <api> python - '<input JSON>' [--apply | --read] \\
        < backfill-meta-campaign-attribution.py
input: {"command_id": "<new uuid>", "tenant": "<workspace id>", "approver_email": "...",
"issue": "...", "limit": 200}.
Prints counts only; never a lead's name, number or email.
"""

from __future__ import annotations

import asyncio
import json
import sys
from datetime import UTC, datetime
from typing import Any, Final, Literal
from uuid import UUID, uuid5

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from ac_platform.application.settings import get_settings
from ac_platform.audit.service import append_audit_event
from ac_platform.identity.models import Person
from ac_platform.lead_desk.connectors import meta, meta_capi
from ac_platform.lead_desk.models import Lead, LeadSource

Mode = Literal["dry-run", "apply", "read"]
ACTION: Final = "lead_desk.meta_campaign_attribution_data_change"
FIELDS: Final = frozenset({"command_id", "tenant", "approver_email", "issue"})
MAX_LIMIT: Final = 1000
FILL: Final = (*meta.ATTRIBUTION, "ad_id", "platform", "form_id", "is_organic")
MARK: Final = "attribution_read"


def refuse(reason: str, **facts: Any) -> SystemExit:
    return SystemExit(json.dumps({"refused": reason, **facts}))


def spec_of(raw: str) -> dict[str, Any]:
    spec = dict(json.loads(raw))
    missing = FIELDS - set(spec)
    if missing:
        raise refuse("missing_input", fields=sorted(missing))
    UUID(str(spec["command_id"]))
    UUID(str(spec["tenant"]))
    limit = int(spec.get("limit", 200))
    if not 1 <= limit <= MAX_LIMIT:
        raise refuse("limit_out_of_range", max=MAX_LIMIT)
    spec["limit"] = limit
    return spec


def to_read(tenant: UUID, limit: int | None = None) -> Any:
    """The workspace's Meta leads not yet read for their campaign (oldest first)."""
    query = (
        select(Lead.id, Lead.source_label, Lead.payload)
        .where(
            Lead.tenant_id == tenant,
            Lead.source == "meta",
            Lead.payload["leadgen_id"].as_string().is_not(None),
            Lead.payload["meta", MARK].as_string().is_(None),
        )
        .order_by(Lead.created_at, Lead.id)
    )
    return query if limit is None else query.limit(limit)


def merged(payload: dict[str, Any], found: dict[str, Any], today: str) -> dict[str, Any]:
    """The lead's record with Meta's missing details added; nothing present is replaced."""
    record = dict(payload)
    details = dict(record["meta"]) if isinstance(record.get("meta"), dict) else {}
    for name in FILL:
        value = found.get(name)
        if name not in details and isinstance(value, (str, int, bool)) and str(value).strip():
            details[name] = value
    details[MARK] = today
    record["meta"] = details
    return record


async def run(
    sessions: async_sessionmaker[AsyncSession],
    spec: dict[str, Any],
    *,
    mode: Mode,
    graph: Any = None,
    cfg: meta.MetaConfig | None = None,
    today: str | None = None,
) -> dict[str, Any]:
    tenant = UUID(str(spec["tenant"]))
    async with sessions() as db, db.begin():
        total = await db.scalar(select(func.count()).select_from(to_read(tenant).subquery()))
        report: dict[str, Any] = {"mode": mode, "tenant": str(tenant)[:8], "left_before": total}
        if mode == "read":
            report["status"] = "read"
            return report
        email = str(spec["approver_email"]).lower()
        approver = await db.scalar(select(Person.id).where(func.lower(Person.email) == email))
        if approver is None:
            raise refuse("approver_not_found")
        leads = (await db.execute(to_read(tenant, int(spec.get("limit", 200))))).all()
        sources = {
            row.label: dict(row.config or {})
            for row in await db.scalars(
                select(LeadSource).where(LeadSource.tenant_id == tenant, LeadSource.kind == "meta")
            )
        }
        cfg = cfg or meta.config()
        if cfg is None or cfg.token_key is None:
            raise refuse("meta_not_configured")
        ads = await meta_capi.ads_token(db, cfg, tenant)
    graph = graph or meta.Graph(cfg)
    # Meta is read here, with no database lock held.
    counts = {"read": 0, "no_page": 0, "meta_refused": 0, "with_campaign": 0, "organic_or_none": 0}
    reads: dict[UUID, dict[str, Any]] = {}
    for lead_id, label, payload in leads:
        config = sources.get(str(label))
        if config is None or "token" not in config:
            counts["no_page"] += 1
            continue
        page_id = str(config.get("page_id") or "")
        try:
            token = meta.unseal(cfg.token_key, config["token"], page_id=page_id)
            lead = await graph.lead(str(payload["leadgen_id"]), token)
        except (meta.MetaError, KeyError):
            counts["meta_refused"] += 1
            continue
        await meta.enrich_leads(graph, [lead], ads)
        reads[lead_id] = lead
        counts["read"] += 1
        counts["with_campaign" if lead.get("campaign_id") else "organic_or_none"] += 1
    stamp = today or datetime.now(UTC).date().isoformat()
    async with sessions() as db, db.begin() as transaction:
        locked = {
            row.id: row
            for row in (
                await db.execute(
                    select(Lead.id, Lead.payload)
                    .where(Lead.tenant_id == tenant, Lead.id.in_(list(reads)))
                    .with_for_update()
                )
            ).all()
        }
        changed = 0
        for lead_id, lead in reads.items():
            row = locked.get(lead_id)
            if row is None or MARK in (row.payload.get("meta") or {}):
                continue  # gone, or another run read it meanwhile
            await db.execute(
                update(Lead)
                .where(Lead.id == lead_id, Lead.tenant_id == tenant)
                .values(payload=merged(row.payload, lead, stamp))
            )
            changed += 1
        if changed:
            command = UUID(str(spec["command_id"]))
            await append_audit_event(
                db,
                tenant_id=tenant,
                actor_person_id=approver,
                actor_type="operator",
                action=ACTION,
                resource_type="tenant",
                resource_id=tenant,
                request_id=str(uuid5(command, f"audit:{tenant}")),
                reason="Meta leads take their campaign, ad set and ad from Meta",
                payload={
                    "issue": spec["issue"],
                    "command_id": str(command),
                    "changed": changed,
                },
            )
        report.update(counts, changed=changed)
        report["left_after"] = (total or 0) - changed
        report["status"] = "applied" if mode == "apply" else "rehearsed_and_rolled_back"
        if mode != "apply":
            await transaction.rollback()
    return report


async def main(raw: str, mode: Mode) -> int:
    engine = create_async_engine(get_settings().database_url)
    try:
        report = await run(
            async_sessionmaker(engine, expire_on_commit=False), spec_of(raw), mode=mode
        )
    finally:
        await engine.dispose()
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    flags = {a for a in sys.argv[1:] if a.startswith("--")}
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    chosen: Mode = "apply" if "--apply" in flags else "read" if "--read" in flags else "dry-run"
    raise SystemExit(asyncio.run(main(args[0], chosen)))
