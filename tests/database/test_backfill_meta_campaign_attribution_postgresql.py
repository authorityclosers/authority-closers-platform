"""The approved data change that fills Meta leads' campaign, ad set and ad
(scripts/data-changes/backfill-meta-campaign-attribution.py; owner, 8 Dec 2026), on PostgreSQL:
the dry run reads Meta and leaves nothing; the apply adds only the missing keys to
payload.meta, never replaces one, touches no other lead, workspace, stage or revision; a lead
Meta no longer holds is left unmarked; one audit event; a rerun reads nothing and changes
nothing. Meta is a fake. Made-up people only."""

from __future__ import annotations

import importlib.util
import json
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.identity.models import Person
from ac_platform.lead_desk.connectors import meta
from ac_platform.lead_desk.models import Lead, LeadSource
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT, world

SCRIPT = (
    Path(__file__).resolve().parents[2]
    / "scripts/data-changes/backfill-meta-campaign-attribution.py"
)
LOADER = importlib.util.spec_from_file_location("backfill_meta_campaign", SCRIPT)
assert LOADER is not None and LOADER.loader is not None
tool = importlib.util.module_from_spec(LOADER)
LOADER.loader.exec_module(tool)

KEY = b"k" * 32
CFG = meta.MetaConfig("app", "secret", "login", "verify", KEY, "v23.0")
LABEL = "Meta · Fictional Homes"


class FakeMeta:
    """Meta's answers by lead id; counts the reads."""

    def __init__(self, leads: dict[str, dict[str, Any]]) -> None:
        self.leads = leads
        self.reads: list[str] = []

    async def lead(self, leadgen_id: str, token: str) -> dict[str, Any]:
        assert token == "page-token"  # noqa: S105
        self.reads.append(leadgen_id)
        if leadgen_id not in self.leads:
            raise meta.MetaError("gone")
        return dict(self.leads[leadgen_id])

    async def ad_lineage(self, ad_id: str, token: str) -> dict[str, str]:
        return {}


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_dry_run_apply_and_rerun(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            sessions = here.setup.sessions
            async with sessions() as db:
                admin = await db.scalar(
                    select(Person.email).where(Person.id == here.setup.state.person_id)
                )
            assert admin
            ad = UUID(await here.add("Fictional From Ad", "98760 75001"))
            organic = UUID(await here.add("Fictional Organic", "98760 75002"))
            gone = UUID(await here.add("Fictional Gone", "98760 75003"))
            had = UUID(await here.add("Fictional Has Campaign", "98760 75004"))
            manual = UUID(await here.add("Fictional By Hand", "98760 75005"))
            payloads = {
                ad: {"leadgen_id": "L-ad", "meta": {"form_id": "F1", "is_organic": False}},
                organic: {"leadgen_id": "L-org", "meta": {"is_organic": True}},
                gone: {"leadgen_id": "L-gone", "meta": {}},
                had: {
                    "leadgen_id": "L-had",
                    "meta": {"campaign_id": "OLD", "campaign_name": "Mine"},
                },
            }
            async with sessions() as db, db.begin():
                db.add(
                    LeadSource(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        kind="meta",
                        label=LABEL,
                        token_sha256=None,
                        config={
                            "page_id": "p1",
                            "token": meta.seal(KEY, "page-token", page_id="p1"),
                        },
                        active=True,
                        received=0,
                        created_by_person_id=here.setup.state.person_id,
                        created_at=datetime.now(UTC),
                        updated_at=datetime.now(UTC),
                    )
                )
                for lead_id, payload in payloads.items():
                    await db.execute(
                        update(Lead)
                        .where(Lead.id == lead_id)
                        .values(source="meta", source_label=LABEL, payload=payload)
                    )
            fake = FakeMeta(
                {
                    "L-ad": {
                        "id": "L-ad",
                        "ad_id": "A1",
                        "ad_name": "Clip",
                        "adset_id": "S1",
                        "adset_name": "Set one",
                        "campaign_id": "C1",
                        "campaign_name": "AI Video | 08 Dec",
                        "platform": "ig",
                        "form_id": "F-other",
                    },
                    "L-org": {"id": "L-org", "is_organic": True},
                    "L-had": {"id": "L-had", "campaign_id": "NEW", "campaign_name": "Theirs"},
                }
            )

            async def meta_of(lead_id: UUID) -> Any:
                async with sessions() as db:
                    lead = await db.get(Lead, lead_id)
                    assert lead is not None
                    return lead.payload.get("meta"), lead.revision, lead.updated_at

            before = {lid: await meta_of(lid) for lid in (ad, organic, gone, had, manual)}
            spec = {
                "command_id": str(uuid4()),
                "tenant": str(here.tenant_id),
                "approver_email": admin,
                "issue": "AUT-test",
            }
            read = await tool.run(sessions, spec, mode="read", cfg=CFG)
            assert read["left_before"] == 4 and fake.reads == []

            dry = await tool.run(
                sessions, spec, mode="dry-run", graph=fake, cfg=CFG, today="2026-12-08"
            )
            assert dry["status"] == "rehearsed_and_rolled_back" and dry["changed"] == 3
            assert await meta_of(ad) == before[ad]

            done = await tool.run(
                sessions, spec, mode="apply", graph=fake, cfg=CFG, today="2026-12-08"
            )
            assert done["status"] == "applied" and done["changed"] == 3
            assert done["meta_refused"] == 1 and done["with_campaign"] == 2
            now = {lid: await meta_of(lid) for lid in (ad, organic, gone, had, manual)}
            assert now[ad][0] == {
                "form_id": "F1",  # kept, not replaced by Meta's
                "is_organic": False,
                "ad_id": "A1",
                "ad_name": "Clip",
                "adset_id": "S1",
                "adset_name": "Set one",
                "campaign_id": "C1",
                "campaign_name": "AI Video | 08 Dec",
                "platform": "ig",
                "attribution_read": "2026-12-08",
            }
            assert now[organic][0] == {"is_organic": True, "attribution_read": "2026-12-08"}
            assert now[had][0]["campaign_id"] == "OLD" and now[had][0]["campaign_name"] == "Mine"
            assert now[gone] == before[gone] and now[manual] == before[manual]
            for lead_id in (ad, organic, had):
                assert now[lead_id][1:] == before[lead_id][1:]  # revision, updated_at
            async with sessions() as db:
                audits = await db.scalar(
                    select(func.count())
                    .select_from(AuditEvent)
                    .where(AuditEvent.action == tool.ACTION)
                )
            assert audits == 1

            fake.reads.clear()
            again = await tool.run(sessions, spec, mode="apply", graph=fake, cfg=CFG)
            assert fake.reads == ["L-gone"]  # only the one Meta no longer held is asked again
            assert again["changed"] == 0
            assert {lid: await meta_of(lid) for lid in (ad, organic, gone, had)} == {
                lid: now[lid] for lid in (ad, organic, gone, had)
            }

    run(exercise())


def test_refuses_a_missing_or_bad_input() -> None:
    with pytest.raises(SystemExit) as refused:
        tool.spec_of(json.dumps({"command_id": str(uuid4())}))
    assert json.loads(str(refused.value))["refused"] == "missing_input"
    with pytest.raises(SystemExit) as big:
        tool.spec_of(
            json.dumps(
                {
                    "command_id": str(uuid4()),
                    "tenant": str(uuid4()),
                    "approver_email": "a@b.c",
                    "issue": "x",
                    "limit": 5000,
                }
            )
        )
    assert json.loads(str(big.value))["refused"] == "limit_out_of_range"
