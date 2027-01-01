"""Somebody in a list that is not Sales is no buyer, on PostgreSQL (27 Dec 2026): the AI writes
nobody there as a seller, their money is in no number of Money to collect and earns no
commission, they bring no estimate, and all of it is back when they are back in Sales. Each
test also stands the same person in Sales, so it fails when the rule is taken out. Fictional
people only; Meta and the model are stand-ins."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadPipeline
from tests.database.conversation_harness import conversation_harness
from tests.database.test_ai_replies_trust_postgresql import BASE as CHAT
from tests.database.test_ai_replies_trust_postgresql import World as Chats
from tests.database.test_commission_postgresql import mine, pays, sell, set_up
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_chat_turn_postgresql import SUGGEST, play, turn
from tests.database.test_lead_desk_permission_postgresql import be_owner
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world
from tests.database.test_lead_worth_postgresql import LIST, prices, sells
from tests.database.test_money_to_collect_postgresql import ask, install, owes

CREATORS = "creators"


@pytest.fixture
def postgres_harness() -> Iterator[Engine]:
    """A database for each test: the made-up business has one Page, and a Page one business."""
    yield from conversation_harness(ROOT)


async def stands_in(setup: Any, tenant: UUID, lead: UUID | str, purpose: str | None) -> None:
    """The lead stands in the list "creators", which is for this; None: it is Sales again."""
    async with setup.sessions() as db, db.begin():
        if (
            await db.scalar(select(LeadPipeline.key).where(LeadPipeline.tenant_id == tenant))
            is None
        ):
            now = await db.scalar(select(Lead.created_at).where(Lead.id == UUID(str(lead))))
            for place, key in enumerate(("main", CREATORS)):
                db.add(
                    LeadPipeline(
                        tenant_id=tenant,
                        key=key,
                        name=key.capitalize(),
                        position=place,
                        sources=[],
                        created_at=now,
                        updated_at=now,
                    )
                )
        await db.execute(
            update(Lead).where(Lead.id == UUID(str(lead))).values(pipeline_key=CREATORS)
        )
        row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
        if row is None:
            now = await db.scalar(select(Lead.created_at).where(Lead.id == UUID(str(lead))))
            row = LeadDeskSettings(tenant_id=tenant, revision=1, config={}, updated_at=now)
            db.add(row)
        lists = {CREATORS: {"purpose": purpose, "people": []}} if purpose else {}
        row.config = {**row.config, "lists": lists}


# ----- the AI -------------------------------------------------------------------------------


def test_the_ai_answers_buyers_and_no_partner(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(here: Chats) -> None:
        asha = here.ids.asha
        await stands_in(here.setup, here.ids.tenant, asha, "partners")
        await here.writes("whatsapp", "Is parking covered?")
        for _ in range(3):
            assert (await here.tick())["sent"] == 0
            here.later(minutes=2)
        assert FakeCloud.sent == [] and here.model.asked == []
        # It waits for a person, who hears of it, and is offered no seller's words.
        now_is = await turn(here)
        assert (now_is.state, now_is.back_at) == ("waiting_for_person", None)
        shown = (await here.http.get(f"{CHAT}/leads/{asha}/ai")).json()  # type: ignore[attr-defined]
        assert (shown["mode"], shown["readyNow"]) == ("off", {})

        # The same person in Sales is answered at once.
        await stands_in(here.setup, here.ids.tenant, asha, None)
        await here.writes("whatsapp", "And is there a lift?")
        assert (await here.tick())["sent"] == 1

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_an_answer_on_its_way_stops_when_they_leave_sales(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(here: Chats) -> None:
        import httpx

        from ac_platform.lead_desk.ai_replies import cli, runner

        await here.writes("whatsapp", "Is parking covered?")
        async with httpx.AsyncClient() as client:
            here.later(seconds=1)
            await runner.tick(here.setup.sessions, client, now=here.now)
            await cli.thinking_pass(here.setup.sessions, lambda _: here.model, now=here.now)
            await stands_in(here.setup, here.ids.tenant, here.ids.asha, "partners")
            await runner.tick(here.setup.sessions, client, now=here.now)
        assert FakeCloud.sent == []

    play(postgres_harness, tmp_path, monkeypatch, story)


def test_no_draft_for_a_partner(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(here: Chats) -> None:
        await here.configure(SUGGEST)
        await stands_in(here.setup, here.ids.tenant, here.ids.asha, "partners")
        await here.writes("whatsapp", "Is parking covered?")
        here.later(seconds=30)
        await here.tick()
        assert await here.rows() == []
        await stands_in(here.setup, here.ids.tenant, here.ids.asha, None)
        await here.writes("whatsapp", "And is there a lift?")
        here.later(seconds=30)
        await here.tick()
        assert [row.outcome for row in await here.rows()] == ["drafted"]

    play(postgres_harness, tmp_path, monkeypatch, story)


# ----- money --------------------------------------------------------------------------------


def test_money_and_commission_follow_the_purpose_both_ways(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            await be_owner(here)
            await set_up(here)
            buyer = await sell(here, "Fictional Buyer", "+919811100101", 8000)
            other = await sell(here, "Fictional Creator", "+919811100102", 6000)
            for lead, amount in ((buyer, 8000), (other, 6000)):
                await owes(here, lead_id=lead, amount=amount, source="sale")
                await pays(here, lead, amount / 4)

            async def says() -> tuple[Any, ...]:
                here.as_admin()
                page = await ask(here, "GET", "")
                month = (await here.client.get(f"{BASE}/revenue?scope=team")).json()
                here.as_seller()
                earned = await mine(here)
                return (
                    page["total"],
                    page["people"],
                    page["came_in"],
                    month["won"],
                    month["deals"],
                    earned["to_pay"],
                )

            both = (10500, 2, 3500, 14000, 2, 350)
            alone = (6000, 1, 2000, 8000, 1, 200)
            assert await says() == both
            for purpose in ("partners", "suppliers"):
                await stands_in(here.setup, here.tenant_id, other, purpose)
                assert await says() == alone
                # Their own page keeps what a person wrote there.
                own = await ask(here, "GET", f"/{other}")
                assert own["person"]["left"] == 4500
                await stands_in(here.setup, here.tenant_id, other, None)
                assert await says() == both

    run(exercise())


def test_only_a_buyer_may_bring_something(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            lead = await here.add("Fictional Creator", "+919811100103")
            await sells(here, "gym")
            here.as_admin()
            # Prices that differ, so each lead has a figure of its own.
            assert (await prices(here, LIST)).status_code == 200

            async def say(amount: int) -> int:
                said = await here.client.post(
                    f"{BASE}/leads/{lead}/worth",
                    json={"command_id": str(uuid4()), "amount": amount},
                    headers=WRITE,
                )
                return said.status_code

            async def shown() -> tuple[Any, Any, Any]:
                sums = []
                for where in ("", f"&pipeline={CREATORS}"):
                    page = await here.client.get(f"{BASE}/leads?scope=team&worth=1{where}")
                    sums.append(
                        sum(one["amount"] for one in (page.json()["stage_worth"] or {}).values())
                    )
                own = (await here.client.get(f"{BASE}/leads/{lead}")).json().get("worth")
                return sums[0], sums[1], own and own["amount"]

            assert await say(7000) == 200
            await stands_in(here.setup, here.tenant_id, lead, None)
            assert await shown() == (7000, 7000, 7000)
            await stands_in(here.setup, here.tenant_id, lead, "partners")
            assert await shown() == (0, 0, None)
            assert await say(9000) == 409
            await stands_in(here.setup, here.tenant_id, lead, None)
            assert await shown() == (7000, 7000, 7000)

    run(exercise())
