"""What a list is for, and moving many people between lists, with Undo, on PostgreSQL through
the Sales XRay CRM's HTTP API (26 Dec 2026). Fictional names and numbers only."""

from __future__ import annotations

import time
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4, uuid5

import httpx
import pytest
from sqlalchemy import Engine, func, select

from ac_platform.audit.models import AuditEvent
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import store
from ac_platform.lead_desk.lists_http import install_lists_http
from ac_platform.lead_desk.models import (
    Lead,
    LeadDealAmount,
    LeadDeskSettings,
    LeadEvent,
    LeadPipeline,
    LeadTask,
)
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world

NOW = datetime(2026, 12, 16, 6, 30, tzinfo=UTC)
# (desk stage, the list's own stage) in turn, as a sales list holds them.
STAGES = (
    ("new", None),
    ("follow_up", "discussion_incomplete"),
    ("interested", "interested"),
    ("not_connected", "not_connected"),
    ("lost", "lost"),
)
KEPT = (
    "pipeline_key",
    "stage",
    "step",
    "stage_at",
    "outcome_reason",
    "next_action_at",
    "next_action_note",
    "owner_person_id",
    "archived_at",
)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


class Desk:
    """The company under test, and the day it is there."""

    def __init__(self, here: World) -> None:
        self.here = here
        self.now = NOW

    @property
    def admin(self) -> UUID:
        return UUID(str(self.here.setup.state.person_id))

    @property
    def seller(self) -> UUID:
        return UUID(str(self.here.seller.person_id))

    async def post(self, path: str, **body: Any) -> httpx.Response:
        return await self.here.client.post(f"{BASE}{path}", json=body, headers=WRITE)

    async def patch(self, path: str, **body: Any) -> httpx.Response:
        return await self.here.client.patch(f"{BASE}{path}", json=body, headers=WRITE)

    async def done(self, answer: httpx.Response) -> dict[str, Any]:
        assert answer.status_code in (200, 201), answer.text
        body: dict[str, Any] = answer.json()
        return body

    async def new_list(self, name: str, purpose: str = "sales", **more: Any) -> str:
        self.here.as_admin()
        body = {"name": name, "purpose": purpose, **more}
        if purpose == "sales":
            body["template"] = "b2b_services"
        made = await self.done(await self.post("/pipelines", **body))
        return str(made["pipelines"][-1]["key"])

    async def people(
        self,
        count: int,
        *,
        won: tuple[int, ...] = (),
        first: int = 0,
        pipeline: str = "main",
        owner: UUID | None = None,
    ) -> list[UUID]:
        """This many people in a list, some won, each with a follow-up of their own."""
        ids = [uuid5(self.here.tenant_id, f"p-{first + n}") for n in range(count)]
        rows: list[Any] = []
        later: list[Any] = []
        for n, lead_id in enumerate(ids):
            stage, step = STAGES[n % len(STAGES)]
            if n < len(won):
                stage, step = "won", "won"
            open_ = stage not in ("won", "lost")
            rows.append(
                Lead(
                    id=lead_id,
                    tenant_id=self.here.tenant_id,
                    revision=1,
                    pipeline_key=pipeline,
                    pipeline="live",
                    source="csv",
                    payload={},
                    name=f"Fictional Person {first + n}",
                    phone=f"+9197{first + n:08d}",
                    stage=stage,
                    step=step,
                    stage_at=NOW - timedelta(days=3, minutes=n),
                    owner_person_id=owner or self.seller,
                    assigned_at=NOW - timedelta(days=9),
                    next_action_at=NOW + timedelta(hours=n % 30) if open_ else None,
                    next_action_note="Ask about the file" if open_ else None,
                    outcome_reason="budget" if stage == "lost" else None,
                    archived_at=NOW - timedelta(days=1) if stage == "lost" else None,
                    test_data=False,
                    attempts=0,
                    calls=0,
                    repeats=0,
                    created_at=NOW - timedelta(days=9),
                    updated_at=NOW - timedelta(days=3),
                )
            )
            if n < len(won):
                later.append(
                    LeadDealAmount(
                        id=uuid5(lead_id, "deal"),
                        tenant_id=self.here.tenant_id,
                        lead_id=lead_id,
                        amount=won[n],
                        currency="INR",
                        won_at=NOW - timedelta(days=3),
                        credited_person_id=self.seller,
                        side="inbound",
                        created_at=NOW - timedelta(days=3),
                    )
                )
        async with self.here.setup.sessions() as db, db.begin():
            db.add_all(rows)
            await db.flush()
            db.add_all(later)
        return ids

    async def rows(self, ids: list[UUID]) -> dict[UUID, dict[str, Any]]:
        async with self.here.setup.sessions() as db:
            found = await db.scalars(select(Lead).where(Lead.id.in_(ids)))
            return {lead.id: {name: getattr(lead, name) for name in KEPT} for lead in found}

    async def config(self) -> dict[str, Any]:
        async with self.here.setup.sessions() as db:
            row = await db.get(LeadDeskSettings, self.here.tenant_id)
            return dict(row.config) if row is not None else {}

    async def count(self, table: Any, *where: Any) -> int:
        """How many of this company's rows."""
        mine = (table.tenant_id == self.here.tenant_id, *where)
        async with self.here.setup.sessions() as db:
            return int(await db.scalar(select(func.count()).where(*mine)) or 0)


@asynccontextmanager
async def desk(harness: Any, tmp_path: Path, patch: pytest.MonkeyPatch) -> AsyncIterator[Desk]:
    async with world(harness, tmp_path) as here:
        settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
        install_lists_http(
            here.setup.app, RouteContext(settings, here.setup.require_actor, here.setup.sessions)
        )
        found = Desk(here)
        patch.setattr(store, "utcnow", lambda: found.now)
        here.as_admin()
        yield found


def test_a_company_that_changes_nothing_reads_its_lists_as_before(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with desk(postgres_harness, tmp_path, monkeypatch) as here:
            read = (await here.here.client.get(f"{BASE}/pipelines")).json()
            assert set(read) == {"pipelines", "sources", "canEdit"}
            keys = {"key", "name", "position", "main", "sources", "industry", "leads"}
            assert [set(item) for item in read["pipelines"]] == [keys]
            await here.new_list("Partner outreach")
            read = (await here.here.client.get(f"{BASE}/pipelines")).json()
            assert [set(item) for item in read["pipelines"]] == [keys, keys]
            assert "lists" not in await here.config()

    run(exercise())


def test_a_list_of_partners_its_word_and_its_people(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with desk(postgres_harness, tmp_path, monkeypatch) as here:
            key = await here.new_list("Partners", "partners")
            view = (await here.here.client.get(f"{BASE}/pipelines")).json()["pipelines"][1]
            assert (view["purpose"], view["word"], view["people"]) == ("partners", "creator", [])
            stages = (await here.here.client.get(f"{BASE}/journey?pipeline={key}")).json()
            assert [s["label"] for s in stages["stages"]][0] == "To contact"
            assert "won" not in {s["kind"] for s in stages["stages"]}
            named = (await here.here.client.get(f"{BASE}/journey/templates?pipeline={key}")).json()
            assert [t["id"] for t in named][0] == "list_partners"

            # A seller sees it once they are let in, and never who else may.
            here.here.as_seller()
            seen = (await here.here.client.get(f"{BASE}/pipelines")).json()["pipelines"]
            assert [item["key"] for item in seen] == ["main"]
            shut = await here.here.client.get(f"{BASE}/journey?pipeline={key}")
            missing = await here.here.client.get(f"{BASE}/journey?pipeline=nope")
            assert shut.status_code == missing.status_code == 422
            assert shut.json() == missing.json()
            assert (await here.patch(f"/pipelines/{key}", word="maker")).status_code == 403
            preview = await here.post(f"/pipelines/{key}/purpose/preview", purpose="sales")
            assert preview.status_code == 403

            here.here.as_admin()
            await here.done(
                await here.patch(f"/pipelines/{key}", word="maker", people=[str(here.seller)])
            )
            here.here.as_seller()
            seen = (await here.here.client.get(f"{BASE}/pipelines")).json()["pipelines"][1]
            assert (seen["key"], seen["word"]) == (key, "maker") and "people" not in seen

            here.here.as_admin()
            stranger = await here.patch(f"/pipelines/{key}", people=[str(uuid4())])
            assert stranger.status_code == 422
            main = await here.patch("/pipelines/main", purpose="partners")
            assert main.status_code == 422 and "always Sales" in main.json()["detail"]
            changes = await here.count(AuditEvent, AuditEvent.action == "lead_desk.list.changed")
            assert changes == 2

    run(exercise())


def test_changing_what_a_list_is_for_asks_first_and_can_be_undone(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with desk(postgres_harness, tmp_path, monkeypatch) as here:
            key = await here.new_list("Outreach")
            ids = await here.people(12, won=(3000, 1200), pipeline=key)
            before = await here.rows(ids)
            config = await here.config()
            stages = (await here.here.client.get(f"{BASE}/journey?pipeline={key}")).json()

            seen = await here.done(
                await here.post(f"/pipelines/{key}/purpose/preview", purpose="partners")
            )
            assert (seen["people"], seen["joins"], seen["won"], seen["amount"]) == (
                12,
                False,
                2,
                4200,
            )
            assert seen["owners_without_access"][0]["leads"] == 12
            assert {row["to"] for row in seen["stages_to_map"]} <= {
                item["key"] for item in seen["targets"]
            }
            assert await here.rows(ids) == before

            for confirm in (
                {},
                {"confirmPeople": 12},
                {"confirmPeople": 11, "confirmAmount": 4200},
            ):
                refused = await here.patch(f"/pipelines/{key}", purpose="partners", **confirm)
                assert refused.status_code == 409, refused.text
                assert "12 people will leave your sales numbers." in refused.json()["detail"]
                assert "2 won deals, ₹4,200" in refused.json()["detail"]
            assert await here.rows(ids) == before and await here.config() == config

            command = {
                "commandId": str(uuid4()),
                "purpose": "partners",
                "confirmPeople": 12,
                "confirmAmount": 4200,
            }
            changed = await here.done(await here.patch(f"/pipelines/{key}", **command))
            job = changed["job"]
            assert job["undoable"] is True and job["changed"] == 12
            after = await here.rows(ids)
            assert {row["stage"] for row in after.values()} <= {
                "new",
                "not_connected",
                "follow_up",
                "lost",
            }
            assert {after[lead]["step"] for lead in ids[:2]} == {"live"}
            for lead in ids:
                for same in ("owner_person_id", "pipeline_key", "archived_at"):
                    assert after[lead][same] == before[lead][same]
            # The same request again is the same change.
            again = await here.done(await here.patch(f"/pipelines/{key}", **command))
            assert again["job"]["job_id"] == job["job_id"]
            assert await here.count(AuditEvent, AuditEvent.action == "lead_desk.list.changed") == 1

            here.now = NOW + timedelta(hours=47, minutes=59)
            back = await here.done(await here.post(f"/leads/bulk-jobs/{job['job_id']}/undo"))
            assert (back["restored"], back["skipped"]) == (12, 0)
            assert await here.rows(ids) == before
            assert (await here.config()).get("lists") is None
            now = (await here.here.client.get(f"{BASE}/journey?pipeline={key}")).json()
            live = [s["key"] for s in now["stages"] if not s["archived"]]
            assert live == [s["key"] for s in stages["stages"] if not s["archived"]]

            # A list with nobody won asks for the people alone, and Sales has no word.
            other = await here.new_list("Print shops", "suppliers")
            await here.people(3, first=100, pipeline=other)
            joins = await here.done(
                await here.post(f"/pipelines/{other}/purpose/preview", purpose="sales")
            )
            assert (joins["people"], joins["joins"], joins["won"]) == (3, True, 0)
            turned = await here.done(
                await here.patch(f"/pipelines/{other}", purpose="sales", confirm_people=3)
            )
            assert "purpose" not in turned["pipelines"][-1]
            read = (await here.here.client.get(f"{BASE}/journey?pipeline={other}")).json()
            assert "won" in {s["kind"] for s in read["stages"] if not s["archived"]}

    run(exercise())


def test_moving_many_out_of_sales_and_back(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with desk(postgres_harness, tmp_path, monkeypatch) as here:
            key = await here.new_list("Partners", "partners")
            ids = await here.people(1600, won=(3000, 1200))
            async with here.here.setup.sessions() as db, db.begin():
                db.add(
                    LeadTask(
                        id=uuid4(),
                        tenant_id=here.here.tenant_id,
                        lead_id=ids[5],
                        owner_person_id=here.seller,
                        command_id=uuid4(),
                        revision=1,
                        kind="other",
                        title="Send the file",
                        starts_at=NOW + timedelta(days=1),
                        status="open",
                        original_due_at=NOW + timedelta(days=1),
                        snoozes=0,
                        rollovers=0,
                        source="seller",
                        created_at=NOW,
                        updated_at=NOW,
                    )
                )
            before = await here.rows(ids)
            who = {"lead_ids": [str(lead) for lead in ids], "to": key}

            here.here.as_seller()
            assert (await here.post("/lists/move/preview", **who)).status_code == 403
            assert (
                await here.post("/lists/move", command_id=str(uuid4()), **who)
            ).status_code == 403

            here.here.as_admin()
            seen = await here.done(await here.post("/lists/move/preview", **who))
            assert (seen["total"], seen["move"], seen["already"]) == (1600, 1600, 0)
            assert (seen["leaving"], seen["joining"]) == (1600, 0)
            assert (seen["won"], seen["amount"]) == (2, 4200)
            assert seen["archived"] == sum(row["stage"] == "lost" for row in before.values())
            assert [item["leads"] for item in seen["owners_without_access"]] == [1600]
            assert sum(row["count"] for row in seen["stages"]) == 1600
            assert await here.rows(ids) == before

            command = {**who, "command_id": str(uuid4()), "expected_total": 1600}
            for confirm in ({}, {"confirm_amount": 4199}):
                refused = await here.post("/lists/move", **command, **confirm)
                assert refused.status_code == 409 and "₹4,200" in refused.json()["detail"]
            assert await here.rows(ids) == before

            interested = next(r for r in seen["stages"] if r["from_step"] == "interested")
            command |= {
                "confirm_amount": 4200,
                "let_owners_open": True,
                "places": {interested["key"]: "agreed"},
            }
            wrong = await here.post(
                "/lists/move", **{**command, "places": {interested["key"]: "won"}}
            )
            assert wrong.status_code == 422
            began = time.monotonic()
            job = await here.done(await here.post("/lists/move", **command))
            took = time.monotonic() - began
            print(f"moved 1,600 in {took:.1f} s")
            assert took < 20
            assert (job["action"], job["changed"], job["undoable"]) == ("list_move", 1600, True)
            after = await here.rows(ids)
            assert {row["pipeline_key"] for row in after.values()} == {key}
            assert after[ids[2]]["step"] in ("asked", "agreed")
            assert {after[lead]["step"] for lead in ids[:2]} == {"live"}
            for lead in ids:
                assert after[lead]["owner_person_id"] == before[lead]["owner_person_id"]
                if after[lead]["stage"] != "lost":
                    assert after[lead]["next_action_at"] == before[lead]["next_action_at"]
            assert (await here.config())["lists"][key]["people"] == [str(here.seller)]
            deals = await here.count(LeadDealAmount)
            assert deals == 2

            # One line each: who, when, from where to where; the same request is not a second.
            async with here.here.setup.sessions() as db:
                lines = (
                    await db.scalars(
                        select(LeadEvent).where(
                            LeadEvent.lead_id == ids[0], LeadEvent.kind == "stage"
                        )
                    )
                ).all()
            assert len(lines) == 1 and lines[0].actor_person_id == here.admin
            assert (lines[0].data["from_pipeline"], lines[0].data["pipeline"]) == ("main", key)
            twice = await here.done(await here.post("/lists/move", **command))
            assert twice["job_id"] == job["job_id"]
            assert await here.count(LeadEvent, LeadEvent.kind == "stage") == 1600
            stale = await here.post(
                "/lists/move",
                **{**command, "command_id": str(uuid4()), "expected_total": 1599},
            )
            assert stale.status_code == 409

            # Since: a note on one, another stage for the second, the third let be.
            here.now = NOW + timedelta(hours=47, minutes=59)
            noted = await here.post(
                f"/leads/{ids[5]}/notes",
                command_id=str(uuid4()),
                note="Spoke about the date",
            )
            assert noted.status_code in (200, 201), noted.text
            changed = await here.here.move(str(ids[6]), "talking")
            assert changed.status_code == 200, changed.text

            began = time.monotonic()
            back = await here.done(await here.post(f"/leads/bulk-jobs/{job['job_id']}/undo"))
            print(f"undid 1,600 in {time.monotonic() - began:.1f} s")
            assert (back["restored"], back["skipped"]) == (1599, 1)
            now = await here.rows(ids)
            assert now[ids[6]]["pipeline_key"] == key and now[ids[6]]["step"] == "talking"
            assert {lead: row for lead, row in now.items() if lead != ids[6]} == {
                lead: row for lead, row in before.items() if lead != ids[6]
            }
            still = (LeadTask.status == "open", LeadTask.lead_id == ids[5])
            assert await here.count(LeadTask, *still) == 1
            again = await here.done(await here.post(f"/leads/bulk-jobs/{job['job_id']}/undo"))
            assert (again["restored"], again["skipped"]) == (1599, 1)

    run(exercise())


def test_undo_closes_after_48_hours_and_companies_stay_apart(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with desk(postgres_harness, tmp_path, monkeypatch) as here:
            key = await here.new_list("Suppliers", "suppliers", people=[str(here.seller)])
            ids = await here.people(6)
            elsewhere = await seed(here.here.setup.engine)
            other = UUID(str(elsewhere.tenant_id))
            async with here.here.setup.sessions() as db, db.begin():
                db.add(
                    LeadPipeline(
                        tenant_id=other,
                        key="theirs",
                        name="Theirs",
                        position=0,
                        sources=[],
                        created_at=NOW,
                        updated_at=NOW,
                    )
                )
                theirs = Lead(
                    id=uuid4(),
                    tenant_id=other,
                    revision=1,
                    pipeline_key="main",
                    pipeline="live",
                    source="csv",
                    payload={},
                    name="Fictional Elsewhere",
                    stage="new",
                    test_data=False,
                    attempts=0,
                    calls=0,
                    repeats=0,
                    created_at=NOW,
                    updated_at=NOW,
                )
                db.add(theirs)
                theirs_id = theirs.id
            assert (
                await here.post("/lists/move/preview", lead_ids=[str(ids[0])], to="theirs")
            ).status_code == 422
            seen = await here.done(
                await here.post(
                    "/lists/move/preview", lead_ids=[str(ids[0]), str(theirs_id)], to=key
                )
            )
            assert seen["move"] == 1

            job = await here.done(
                await here.post(
                    "/lists/move",
                    command_id=str(uuid4()),
                    lead_ids=[*(str(lead) for lead in ids), str(theirs_id)],
                    to=key,
                    unarchive=True,
                )
            )
            assert (job["changed"], job["not_found"]) == (6, 1)
            after = await here.rows([*ids, theirs_id])
            assert after[theirs_id]["pipeline_key"] == "main"
            assert all(after[lead]["archived_at"] is None for lead in ids)

            # Nobody goes back into Won, and a sales list is asked for nothing.
            home = await here.done(
                await here.post("/lists/move/preview", lead_ids=[str(ids[0])], to="main")
            )
            assert (home["joining"], home["leaving"], home["won"]) == (1, 0, 0)
            assert "won" not in home["stages"][0]["choices"]
            refused = await here.post(
                "/lists/move",
                command_id=str(uuid4()),
                lead_ids=[str(ids[0])],
                to="main",
                places={home["stages"][0]["key"]: "won"},
            )
            assert refused.status_code == 422 and "nobody is moved into Won" in refused.text

            # The old request between lists of different kinds goes the same careful way.
            old = await here.post(
                "/leads/bulk-jobs",
                command_id=str(uuid4()),
                lead_ids=[str(ids[1])],
                action="pipeline",
                pipeline="main",
            )
            assert old.status_code == 200, old.text
            moved = (await here.rows([ids[1]]))[ids[1]]
            assert moved["pipeline_key"] == "main"

            here.now = NOW + timedelta(hours=48, minutes=1)
            late = await here.post(f"/leads/bulk-jobs/{job['job_id']}/undo")
            assert late.status_code == 409 and "48 hours" in late.json()["detail"]
            assert (await here.rows([ids[2]]))[ids[2]]["pipeline_key"] == key

    run(exercise())
