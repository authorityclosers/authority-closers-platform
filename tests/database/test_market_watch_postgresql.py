"""Real migrated PostgreSQL: Your market is off by default, looks nothing up while its money is
at ₹0, keeps every fact with its page and its day, never shows one company another's, and gives
a seller only the cards his founder gave to the team. The maker is a fake; all names are made up."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import insert, select, update

from ac_platform.ai_spend import ledger, policy
from ac_platform.ai_spend.models import AiSpendSettings
from ac_platform.ask_dipak import founders_brain
from ac_platform.call_data.models import CallObject
from ac_platform.call_data.provider import Answer, ProviderFailure
from ac_platform.http.routes import RouteContext
from ac_platform.knowledge.models import KnowledgeChunk, KnowledgeChunkACL, KnowledgeSource
from ac_platform.lead_desk.models import Lead
from ac_platform.market_watch import maker, rules, runner, store
from ac_platform.market_watch.http import install_market_watch_http
from ac_platform.market_watch.rules import Piece
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import application, run, seed
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lists_no_buyers_postgresql import stands_in

MARKET = "/v1/sales-xray/market-watch"
WRITE = {"Origin": ORIGIN}
ASKS = {
    "area": "Kothrud",
    "city": "Pune",
    "sells": "Home interiors",
    "price": {"low": 1600, "high": 1600, "unit": "sq_ft"},
    "names": ["Gokul Interiors"],
}
USED = {"input_tokens": 20_000, "output_tokens": 500, "server_tool_use": {"web_search_requests": 3}}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class Fake:
    """Answers like the maker; ``asked`` holds every word that would have left."""

    ready = True

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.broken: ProviderFailure | None = None

    def search(self, *, system: str, user: str, city: str, searches: int) -> maker.Found:
        self.asked.append(user)
        if self.broken:
            raise self.broken
        today = store.today(datetime.now(UTC)).isoformat()
        if "trade in India this week" in system:
            said = "Tax on ply falls to 12% from January"
            return maker.Found(
                [Piece(said, "https://press.example/ply", "Tax on ply", said, today)], USED
            )
        words = [
            ("Gokul Interiors, Baner: full home from ₹1,450 per sq ft", "https://gokul.example/a"),
            ("Mohini Decor designs homes in Aundh", "https://mohini.example/b"),
        ]
        return maker.Found([Piece(said, url, said[:20], said, today) for said, url in words], USED)

    def arrange(self, *, system: str, user: str, schema: dict[str, Any]) -> Answer:
        self.asked.append(user)
        used = {"input_tokens": 1000, "output_tokens": 200}
        if "news" in schema["properties"]:
            means = "Tell people who wait for ply."
            news = [{"piece": 1, "line": "Tax on ply falls to 12%", "means": means}]
            return Answer({"news": news}, used)
        if "cards" in schema["properties"]:
            say = "Gokul does good work. We give 10 years warranty in writing. Shall I show you?"
            card = {"company": rules.key_of("rival", "Gokul Interiors"), "say": say}
            return Answer({"cards": [card]}, used)
        none = {"price_piece": 0, "price_low": 0, "price_high": 0, "price_unit": "once"}
        told = {"price_piece": 1, "price_low": 1450, "price_high": 1450, "price_unit": "sq_ft"}
        return Answer(
            {
                "companies": [
                    {
                        "name": "Gokul Interiors",
                        "area": "Baner",
                        "piece": 1,
                        "price_for": "",
                        **told,
                    },
                    {"name": "Mohini Decor", "area": "Aundh", "piece": 2, "price_for": "", **none},
                    {"name": "Not on a page", "area": "", "piece": 2, "price_for": "", **none},
                ]
            },
            used,
        )


class Map:
    def find(self, area: str, city: str) -> tuple[float, float] | None:
        return {"Kothrud": (18.507, 73.807), "Baner": (18.559, 73.786)}.get(area)


async def _role(setup: Any, role: str) -> None:
    async with setup.sessions() as db, db.begin():
        await db.execute(
            update(Membership)
            .where(
                Membership.tenant_id == setup.state.tenant_id,
                Membership.person_id == setup.state.person_id,
            )
            .values(role=role)
        )


async def _money(setup: Any, cap: int) -> None:
    config = {"background_enabled": True, "feature_caps_inr": {"market_watch": cap}}
    config |= {"daily_cap_inr": 1000, "monthly_cap_inr": 8000}
    async with setup.sessions() as db, db.begin():
        revision = await db.scalar(
            select(AiSpendSettings.revision).order_by(AiSpendSettings.revision.desc()).limit(1)
        )
        await db.execute(
            insert(AiSpendSettings).values(
                id=uuid4(),
                revision=(revision or 0) + 1,
                config=policy.validate("staging", config),
                reason="test",
                created_by_person_id=None,
                created_at=datetime.now(UTC),
            )
        )


async def _lead_that_named(setup: Any, name: str) -> Any:
    """One of this person's leads, on whose call the customer named another company."""
    now, lead = datetime.now(UTC), uuid4()
    async with setup.sessions() as db, db.begin():
        record = await application(db, setup.state).register(
            setup.state.actor, setup.state.recording_intent, key=f"market-{uuid4().hex}"
        )
        tenant, person = setup.state.tenant_id, setup.state.person_id
        await db.execute(
            insert(Lead).values(
                id=lead,
                tenant_id=tenant,
                revision=1,
                source="manual",
                payload={},
                name="Asha Kulkarni",
                stage="new",
                attempts=0,
                calls=1,
                repeats=0,
                test_data=False,
                owner_person_id=person,
                assigned_at=now,
                created_by_person_id=person,
                created_at=now,
                updated_at=now,
            )
        )
        await db.execute(
            insert(CallObject).values(
                id=uuid4(),
                tenant_id=tenant,
                recording_id=record["id"],
                person_id=person,
                lead_id=lead,
                type_key="market.competitor",
                category="market",
                taxonomy_version="1",
                value={"text": name},
                display=name,
                evidence=[],
                confidence=Decimal("0.9"),
                basis="person",
                mentions=1,
                pipeline="person",
                pipeline_version="1",
                created_at=now,
            )
        )
    return lead


def _app(setup: Any) -> httpx.AsyncClient:
    ctx = RouteContext(setup.settings, setup.require_actor, setup.sessions)
    install_market_watch_http(setup.app, ctx)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN)
    client.cookies.set(setup.settings.session_cookie_name, setup.token)
    return client


async def _round(setup: Any, fake: Fake, **more: Any) -> list[dict[str, Any]]:
    return await runner.look_round(setup.sessions, fake, environment="staging", **more)


def test_from_off_to_a_card_on_the_sellers_lead(postgres_harness, tmp_path):
    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        tenant, fake = setup.state.tenant_id, Fake()
        async with _app(setup) as client:
            await _role(setup, "owner")
            # Off: nothing shows, nothing can be written, nothing is looked up.
            assert (await client.get(MARKET)).json() == {"enabled": False}
            assert (await client.put(f"{MARKET}/asks", json=ASKS, headers=WRITE)).status_code == 404
            assert await _round(setup, fake) == []

            async with setup.sessions() as db, db.begin():
                assert await store.set_enabled(db, tenant, True, None) is False
                await founders_brain.set_enabled(db, tenant, True, None)
                await founders_brain.save(
                    db, tenant, "q118", "We give 10 years warranty in writing."
                )
                await founders_brain.save(
                    db,
                    tenant,
                    "q117",
                    "My lowest price is ₹1,300. Another company is cheaper.",
                    True,
                )
            first = (await client.get(MARKET)).json()
            assert first["enabled"] and first["can_edit"] and first["asks"] is None
            assert first["waiting"] is None and first["rivals"] == []
            assert await _round(setup, fake) == []  # nobody said where to look
            assert (await client.put(f"{MARKET}/asks", json=ASKS)).status_code == 403  # no origin
            saved = await client.put(f"{MARKET}/asks", json=ASKS, headers=WRITE)
            assert saved.status_code == 200, saved.text
            assert saved.json()["waiting"] == "rivals"

            # The money starts at ₹0: nobody is asked, and it says so once.
            (stop,) = await _round(setup, fake)
            assert stop["stopped"] == "ai_spend_feature_cap" and fake.asked == []
            fake.ready = False
            assert await _round(setup, fake) == [{"stopped": "market_maker_not_ready"}]
            fake.ready = True

            await _money(setup, 200)
            lead = await _lead_that_named(setup, "gokul interiors")
            await _lead_that_named(setup, "Gokul Interiors Pune")
            lines = await _round(setup, fake, places=Map())
            assert [line["look"] for line in lines] == ["rivals", "news", "says"]
            assert {line["outcome"] for line in lines} == {"ok"}
            assert await _round(setup, fake) == []  # nothing is looked up twice

            # What left names no customer, and no owner-only answer.
            left = " ".join(fake.asked)
            assert "Asha" not in left and "1,300" not in left and "10 years warranty" in left

            seen = (await client.get(MARKET)).json()
            assert [one["name"] for one in seen["rivals"]] == ["Gokul Interiors", "Mohini Decor"]
            gokul, mohini = seen["rivals"]
            assert gokul["price"]["low"] == 1450 and gokul["price"]["source"]["seen"]
            assert gokul["price"]["source"]["url"] == "https://gokul.example/a"
            assert 5 < gokul["at"]["km"] < 7 and gokul["named"] == 2
            assert mohini["price"] is None and mohini["at"] is None and mohini["source"]["url"]
            assert seen["map_credit"] == "OpenStreetMap contributors"
            (news,) = seen["news"]
            assert news["source"]["on"] and news["source"]["site"] == "press.example"
            (card,) = seen["says"]
            assert card["state"] == "draft" and card["who"] == "Gokul Interiors"
            assert seen["waiting"] is None and seen["again_left"] == 2
            assert "cost" not in str(seen) and "inr" not in str(seen)

            # A seller: no page, and no card before the founder gave it.
            await _role(setup, "member")
            assert (await client.get(MARKET)).json() == {"enabled": False}
            theirs = f"{MARKET}/says/for/{lead}"
            assert (await client.get(theirs)).json() == {"enabled": True, "says": []}
            give = f"{MARKET}/says/{card['id']}"
            refused = await client.put(give, json={"state": "team"}, headers=WRITE)
            assert refused.status_code == 403
            await _role(setup, "owner")
            changed = {"say": "Good people. We give 10 years warranty in writing.", "state": "team"}
            assert (await client.put(give, json=changed, headers=WRITE)).status_code == 200
            mine = await client.post(
                f"{MARKET}/says",
                json={"who": "Mohini Decor", "say": "They do.", "team": True},
                headers=WRITE,
            )
            assert mine.status_code == 200
            await _role(setup, "member")
            said = (await client.get(theirs)).json()["says"]
            assert [(one["who"], one["named"]) for one in said] == [
                ("Gokul Interiors", True),  # the one this customer named stands first
                ("Mohini Decor", False),
            ]
            assert said[0]["say"].startswith("Good people")
            assert (await client.get(f"{MARKET}/says/for/{uuid4()}")).status_code == 404
            # Moved to the suppliers' list: not on a seller's desk, and sold nothing, so no card.
            await stands_in(setup, tenant, lead, "suppliers")
            assert (await client.get(theirs)).status_code == 404
            await _role(setup, "owner")
            assert (await client.get(theirs)).json() == {
                "enabled": True,
                "sells": False,
                "says": [],
            }
            await stands_in(setup, tenant, lead, None)
            assert len((await client.get(theirs)).json()["says"]) == 2

            # The founder's own: a price he knows, a company taken off, one of his own.
            await _role(setup, "owner")
            price = {"price": {"low": 1500, "high": 1500, "unit": "sq_ft"}}
            path = f"{MARKET}/rivals/{mohini['id']}"
            told = (await client.put(path, json=price, headers=WRITE)).json()["rivals"][1]
            assert told["price"]["source"]["by"] == "you" and told["price"]["low"] == 1500
            off = await client.put(
                f"{MARKET}/rivals/{gokul['id']}", json={"away": True}, headers=WRITE
            )
            assert [one["name"] for one in off.json()["rivals"]] == ["Mohini Decor"]
            assert off.json()["also_named"] == []  # taken off, so not offered again
            own = {"name": "Madhav Woodworks", "area": "Karve Nagar"}
            assert (
                await client.post(f"{MARKET}/rivals", json=own, headers=WRITE)
            ).status_code == 200
            twice = await client.post(f"{MARKET}/rivals", json=own, headers=WRITE)
            assert twice.status_code == 409

            # Another trade for a moment: nothing found for the old one stands under it.
            async with setup.sessions() as db:
                stood = (await store.page(db, tenant, "asks")).head
            async with setup.sessions() as db, db.begin():
                later = datetime.now(UTC).isoformat()
                await store.write(db, tenant, "asks", {**stood, "sells": "Gym", "placed": later})
            moved = (await client.get(MARKET)).json()
            assert [one["name"] for one in moved["rivals"]] == ["Madhav Woodworks"]
            assert moved["rivals_on"] is None and moved["news"] == [] and moved["news_on"] is None
            async with setup.sessions() as db, db.begin():
                await store.write(db, tenant, "asks", stood)

            # Again, twice a month and no more; what he did stays.
            for left_over in (1, 0):
                again = await client.post(f"{MARKET}/again/rivals", headers=WRITE)
                assert again.status_code == 200, again.text
                assert again.json()["again_left"] == left_over
                assert again.json()["waiting"] == "rivals"
                assert (await _round(setup, fake))[0]["look"] == "rivals"
            stop_again = await client.post(f"{MARKET}/again/rivals", headers=WRITE)
            assert stop_again.status_code == 409
            after = (await client.get(MARKET)).json()
            assert [one["name"] for one in after["rivals"]] == ["Madhav Woodworks", "Mohini Decor"]
            assert after["rivals"][1]["price"]["low"] == 1500
            texts = {one["who"]: one["say"] for one in after["says"]}
            assert texts["Gokul Interiors"].startswith("Good people")

        # The spend page counts every look with its searches.
        async with setup.sessions() as db:
            since = datetime.now(UTC) - timedelta(hours=1)
            rows = await db.run_sync(lambda s: ledger.read(s.connection(), since))
            spent = ledger.totals(rows).by_feature["market_watch"]
            history = await store.history(db, tenant, datetime.now(UTC))
            assert spent == sum(one.cost for one in history.looks) > 0
            # Every passage stands behind an access entry, so no general search meets it.
            open_ones = await db.scalar(
                select(KnowledgeChunk.id)
                .join(KnowledgeSource, KnowledgeSource.tenant_id == KnowledgeChunk.tenant_id)
                .outerjoin(KnowledgeChunkACL, KnowledgeChunkACL.chunk_id == KnowledgeChunk.id)
                .where(
                    KnowledgeSource.source_kind == store.KIND,
                    KnowledgeChunk.locator.startswith("market-watch/"),
                    KnowledgeChunkACL.chunk_id.is_(None),
                )
                .limit(1)
            )
            assert open_ones is None

    run(exercise())


def test_limits_and_two_companies(postgres_harness, tmp_path):
    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        tenant, fake = setup.state.tenant_id, Fake()
        other = await seed(setup.sessions.kw["bind"], role="owner")
        await _role(setup, "owner")
        await _money(setup, 1000)
        async with _app(setup) as client:
            async with setup.sessions() as db, db.begin():
                for company in (tenant, other.tenant_id):
                    await store.set_enabled(db, company, True, None)
                head = {**ASKS, "city": "Nashik"}
                head["since"] = head["placed"] = datetime.now(UTC).isoformat()
                await store.write(db, other.tenant_id, "asks", head)
            # The other company's look gives this one nothing.
            lines = await _round(setup, fake)
            assert {line["company"] for line in lines} == {str(other.tenant_id)}
            mine = (await client.get(MARKET)).json()
            assert mine["asks"] is None and mine["rivals"] == [] and mine["says"] == []

            await client.put(f"{MARKET}/asks", json=ASKS, headers=WRITE)
            # A look that breaks: said, paid for when it may be on the bill, and rested a day.
            fake.broken = ProviderFailure("timeout")
            lines = await _round(setup, fake)
            assert [(line["look"], line["outcome"]) for line in lines] == [
                ("rivals", "timeout"),
                ("news", "timeout"),
            ]
            asked = len(fake.asked)
            assert await _round(setup, fake) == [] and len(fake.asked) == asked
            async with setup.sessions() as db:
                seen = await store.history(db, tenant, datetime.now(UTC))
            aside = store.RESERVE_INR["rivals"] + store.RESERVE_INR["news"]
            assert seen.spent(datetime.now(UTC)) == aside

            # The company's month: what is left does not hold another board.
            fake.broken = None
            tomorrow = datetime.now(UTC) + timedelta(days=1, minutes=1)
            async with setup.sessions() as db, db.begin():
                look = {"look": str(uuid4()), "kind": "news", "reserved_inr": "100"}
                await store.note(db, tenant, store.RESERVED, look, now=tomorrow)
            if store.month_start(tomorrow) == store.month_start(datetime.now(UTC)):
                lines = await _round(setup, fake, now=tomorrow)
                mine_only = [line for line in lines if line["company"] == str(tenant)]
                assert mine_only == [{"company": str(tenant), "stopped": "market_company_month"}]

            # Two changes at one moment: the one that began first and came last says so.
            async with setup.sessions() as early, setup.sessions() as late:
                await early.begin()
                await store.page(early, tenant, "asks")
                async with late.begin():
                    await store.write(late, tenant, "asks", {**ASKS, "since": "later"})
                with pytest.raises(store.ChangedMeanwhile):
                    await store.write(early, tenant, "asks", {**ASKS, "since": "earlier"})
                await early.rollback()
            async with setup.sessions() as db:
                assert (await store.page(db, tenant, "asks")).head["since"] == "later"

            # Turned off while it looks: nothing found is kept.
            async with setup.sessions() as db, db.begin():
                await store.set_enabled(db, tenant, False, None)
            assert (await client.get(MARKET)).json() == {"enabled": False}
            assert (await client.get(f"{MARKET}/says/for/{uuid4()}")).json() == {"enabled": False}

    run(exercise())


def test_the_staff_action_turns_it_on_and_back(postgres_harness, tmp_path):
    from ac_platform.admin_actions import workspaces

    async def exercise():
        setup = await _setup(postgres_harness, tmp_path)
        tenant = setup.state.tenant_id
        async with setup.sessions() as db, db.begin():
            ctx = SimpleNamespace(db=db, tenant_id=tenant)
            data = workspaces.MarketWatchInput(tenant_id=tenant, on=True)
            done = await workspaces.org_set_market_watch(cast(Any, ctx), data)
            assert done.changed and done.undo["input"]["on"] is False
            again = await workspaces.org_set_market_watch(cast(Any, ctx), data)
            assert again.changed is False
            assert await store.enabled(db, tenant)

    run(exercise())
