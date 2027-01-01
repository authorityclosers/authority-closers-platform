"""Real PostgreSQL: what open leads may bring where the price differs from sale to sale, what
stays as it was where one price is enough, and money given back on a sale. Made-up leads,
names and amounts only."""

from __future__ import annotations

import time
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, func, insert, select

from ac_platform.http.routes import RouteContext
from ac_platform.integrations.api_http import install_integrations_api
from ac_platform.integrations.http import install_integrations_http
from ac_platform.lead_desk.models import Lead, LeadDealAmount, LeadDeskSettings, LeadEvent
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_leakage_report_postgresql import DAY, HOUR, NOW, loaded, written
from tests.database.test_one_sale_postgresql import sells as says_what_it_sells
from tests.database.test_one_sale_postgresql import sold

ROOT = Path(__file__).resolve().parents[2]
LIST = [{"from": 1, "price": 300}, {"from": 25, "price": 240}, {"from": 100, "price": 200}]


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def sells(here: World, trade: str) -> None:
    async with here.setup.sessions() as db, db.begin():
        db.add(LeadDeskSettings(tenant_id=here.tenant_id, revision=1, config={}, updated_at=NOW))
    await says_what_it_sells(here, trade)


async def pages(here: World, **more: Any) -> dict[str, Any]:
    here.as_admin()
    found = await here.client.get(
        f"{BASE}/leads", params={"scope": "team", "offset": 100000, "worth": "1", **more}
    )
    assert found.status_code == 200, found.text
    body: dict[str, Any] = found.json()
    return body


async def prices(here: World, lines: list[dict[str, int]]) -> httpx.Response:
    now = (await here.client.get(f"{BASE}/revenue/targets")).json()["revision"]
    return await here.client.put(
        f"{BASE}/revenue/prices",
        json={"expected_revision": now, "prices": lines},
        headers=WRITE,
    )


async def say(here: World, lead: Any, key: str | None = None, **body: Any) -> httpx.Response:
    return await here.client.post(
        f"{BASE}/leads/{lead}/worth",
        json={"command_id": key or str(uuid4()), **body},
        headers=WRITE,
    )


async def refund(here: World, lead: Any, key: str | None = None, **body: Any) -> httpx.Response:
    return await here.client.post(
        f"{BASE}/leads/{lead}/refund",
        json={"command_id": key or str(uuid4()), **body},
        headers=WRITE,
    )


async def month(here: World) -> tuple[int, int, int]:
    here.as_admin()
    body = (await here.client.get(f"{BASE}/revenue", params={"scope": "team"})).json()
    return body["won"], body["deals"], body["amount_not_set"]


async def amounts(here: World, lead: Any) -> list[int]:
    async with here.setup.sessions() as db:
        return list(
            await db.scalars(
                select(LeadDealAmount.amount)
                .where(LeadDealAmount.lead_id == UUID(str(lead)))
                .order_by(LeadDealAmount.created_at)
            )
        )


def test_every_lead_counts_as_what_is_known_of_it(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await sells(here, "gym")
            async with written(here) as desk:
                mine = {"owner_person_id": desk.seller}
                for number in range(9):
                    await sold(desk, f"Fictional {number}", 300, NOW - (3 + number) * DAY)
                for number, big in enumerate((5_000, 20_000)):
                    await sold(desk, f"Fictional lot {number}", big, NOW - (20 + number) * DAY)
                plain = await desk.lead("Fictional Plain", NOW - DAY, **mine)
                form = await desk.lead(
                    "Fictional Form",
                    NOW - DAY,
                    payload={"field_data": [{"name": "quantity", "values": ["50"]}]},
                    **mine,
                )
                again = await desk.lead(
                    "Fictional Again", NOW - 9 * DAY, payload={"Quantity": "25"}, **mine
                )
                await desk.line(again, "repeat", NOW - DAY, payload={"Quantity": "100"})
                quoted = await desk.lead("Fictional Quoted", NOW - DAY, stage="interested", **mine)
                await desk.line(
                    quoted,
                    "result",
                    NOW - HOUR,
                    desk.seller,
                    price={"said": "quoted", "amount": 9_000},
                )
                budget = await desk.lead("Fictional Budget", NOW - DAY, **mine)
                await desk.line(
                    budget,
                    "result",
                    NOW - HOUR,
                    desk.seller,
                    price={"said": "budget", "amount": 90_000},
                )
                # A test lead and a closed one are no estimate.
                await desk.lead("Test Asha", NOW - DAY, payload={"Quantity": "100"}, test_data=True)

            here.as_admin()
            one = (await here.client.get(f"{BASE}/revenue/targets")).json()
            assert (one["one_sale"]["amount"], one["one_sale"]["source"]) == (300, "own")
            assert (one["one_sale"]["low"], one["one_sale"]["high"]) == (300, 20_000)
            assert "prices" not in one

            # No price list yet: only the quote is a figure of a lead's own.
            page = await pages(here, test="none")
            assert page["stage_worth"] == {"interested": {"leads": 1, "amount": 9_000}}
            assert page["stage_counts"]["new"] == 4

            here.as_seller()
            assert (await prices(here, LIST)).status_code == 403
            here.as_admin()
            saved = await prices(here, list(reversed(LIST)))
            assert saved.status_code == 200, saved.text
            assert saved.json()["prices"] == LIST
            twice = await prices(here, [LIST[0], LIST[0]])
            assert twice.status_code == 422

            # 50 at 240, and the newest form of the one that asked again: 100 at 200.
            page = await pages(here, test="none")
            assert page["stage_worth"] == {
                "new": {"leads": 2, "amount": 12_000 + 20_000},
                "interested": {"leads": 1, "amount": 9_000},
            }

            # The lead's own page says the same, and how it is known.
            async def worth(lead: UUID) -> dict[str, Any]:
                found: dict[str, Any] = (await here.detail(str(lead)))["worth"]
                return found

            assert (await worth(plain))["amount"] == 300
            assert (await worth(plain))["by"] == "usual"
            assert (await worth(plain))["high"] == 20_000
            shown = await worth(form)
            assert (shown["amount"], shown["by"]) == (12_000, "pieces")
            assert (shown["pieces"], shown["each"], shown["pieces_from"]) == (50, 240, "form")
            assert (await worth(quoted))["by"] == "quoted"
            assert (await worth(budget))["amount"] == 300

            # A person says how many; then an amount, which counts first; then takes it off.
            here.as_seller()
            key = str(uuid4())
            assert (await say(here, plain, key, pieces=30)).status_code == 200
            assert (await say(here, plain, key, pieces=30)).json()["worth"]["amount"] == 7_200
            assert (await say(here, form, amount=15_000)).json()["worth"]["by"] == "set"
            assert (await say(here, form, key, amount=1)).status_code == 409
            page = await pages(here, test="none")
            assert page["stage_worth"]["new"] == {"leads": 3, "amount": 7_200 + 15_000 + 20_000}
            here.as_seller()
            assert (await say(here, form)).json()["worth"]["amount"] == 12_000
            lines = [e for e in await here.events(str(plain)) if "worth" in e.data]
            assert [line.data["worth"] for line in lines] == [{"pieces": 30}]
            told = [e for e in (await here.detail(str(plain)))["events"] if e.get("worth")]
            assert told[0]["worth"] == {"amount": None, "pieces": 30}

            # The late list counts as the whole list does, and a plain page says nothing new.
            late = await pages(here, test="none", stage="interested")
            assert late["stage_worth"]["interested"]["leads"] == 1
            bare = await here.client.get(f"{BASE}/leads", params={"scope": "team"})
            assert "stage_worth" not in bare.json()

            # The leakage report reads the same figures.
            paths = {path.lead_id: path.worth for path in (await loaded(here)).paths}
            assert (paths[form], paths[plain], paths[quoted]) == (12_000, 7_200, 9_000)
            assert paths[budget] is None

    run(exercise())


def test_one_usual_price_counts_as_before(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await sells(here, "gym")
            async with written(here) as desk:
                for number in range(6):
                    amount = 40_000 + 1_000 * number
                    await sold(desk, f"Fictional {number}", amount, NOW - (3 + number) * DAY)
                lead = await desk.lead(
                    "Fictional Form",
                    NOW - DAY,
                    owner_person_id=desk.seller,
                    payload={"Quantity": "50", "Deal value": "9,00,000"},
                )
                await desk.line(
                    lead,
                    "result",
                    NOW - HOUR,
                    desk.seller,
                    price={"said": "quoted", "amount": 9_000},
                )
            here.as_admin()
            one = (await here.client.get(f"{BASE}/revenue/targets")).json()["one_sale"]
            assert one == {
                "amount": 42_500,
                "source": "own",
                "sales": 6,
                "can_type": False,
                "stays": False,
                "earned": False,
            }
            assert (await pages(here))["stage_worth"] == {}
            assert "worth" not in await here.detail(str(lead))
            # Only what somebody says of this very lead.
            assert (await say(here, lead, amount=70_000)).json()["worth"]["amount"] == 70_000
            assert (await pages(here))["stage_worth"] == {"new": {"leads": 1, "amount": 70_000}}

    run(exercise())


def test_a_kind_of_sale_counts_where_sales_lie_far_apart(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await sells(here, "gym")
            async with written(here) as desk:
                for number in range(5):
                    ago = NOW - (3 + number) * DAY
                    await sold(desk, f"Fictional a{number}", 20_000, ago, interest="Big Box")
                    await sold(desk, f"Fictional b{number}", 300, ago, interest="Notebook")
                    await sold(desk, f"Fictional c{number}", 300, ago, interest="notebook")
                await desk.lead("Fictional Box", NOW - DAY, interest="big-box")
                await desk.lead("Fictional Book", NOW - DAY, interest="Notebook")
            assert (await pages(here))["stage_worth"] == {"new": {"leads": 2, "amount": 20_300}}

    run(exercise())


def test_money_given_back_leaves_revenue_and_keeps_the_story(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            async with written(here) as desk:
                lead = await sold(desk, "Fictional Buyer", 20_000, NOW - HOUR)
                bare = await desk.lead("Fictional Bare", NOW - DAY, owner_person_id=desk.seller)
                await desk.stage(bare, "won", NOW - HOUR)
                still = await desk.lead("Fictional Open", NOW - DAY, owner_person_id=desk.seller)
            before = await month(here)
            assert before == (20_000, 1, 1)

            # A part, by its seller; the same message twice is one refund.
            here.as_seller()
            key = str(uuid4())
            first = await refund(here, lead, key, amount=5_000, note="Two were damaged")
            assert first.status_code == 200, first.text
            again = await refund(here, lead, key, amount=5_000, note="Two were damaged")
            assert again.json()["won_amount"] == first.json()["won_amount"] == 15_000
            assert first.json()["lead"]["stage"] == "won"
            assert first.json()["events"][0]["refund"] == {"amount": 5_000, "left": 15_000}
            assert await month(here) == (15_000, 1, 1)
            assert await amounts(here, lead) == [140_000, 20_000, 15_000]
            here.as_seller()
            assert (await refund(here, still, key, amount=1)).status_code == 409
            assert (await refund(here, still, amount=1)).status_code == 409
            assert (await refund(here, lead, amount=15_001)).status_code == 422
            assert (await refund(here, bare, amount=100)).status_code == 409
            # The whole sale is a manager's to take back.
            assert (await refund(here, lead)).status_code == 403
            assert (await refund(here, lead, amount=15_000)).status_code == 403

            here.as_admin()
            assert (await refund(here, lead, step="lost")).status_code == 422
            key = str(uuid4())
            whole = await refund(here, lead, key)
            assert whole.status_code == 200, whole.text
            assert (await refund(here, lead, key)).status_code == 200
            assert whole.json()["lead"]["stage"] == "interested"
            assert whole.json()["lead"]["next_action_at"] is not None
            assert whole.json()["won_amount"] is None
            assert whole.json()["events"][0]["refund"] == {"amount": 15_000, "left": 0}
            assert await month(here) == (0, 0, 1)
            # Nothing of the story is gone, and the lead can be won again.
            assert await amounts(here, lead) == [140_000, 20_000, 15_000]
            assert sum("refund" in e.data for e in await here.events(str(lead))) == 2
            async with here.setup.sessions() as db:
                stored = await db.scalar(select(Lead.stage).where(Lead.id == lead))
            assert stored == "interested"

    run(exercise())


def test_an_app_says_the_same(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            context = RouteContext(
                here.setup.settings, here.setup.require_actor, here.setup.sessions
            )
            install_integrations_http(here.setup.app, context)
            install_integrations_api(here.setup.app, context)
            # The app has answered before: its handlers are read again, the new one with them.
            here.setup.app.middleware_stack = here.setup.app.build_middleware_stack()
            here.as_admin()
            assert (await prices(here, LIST)).status_code == 200
            switched = (await here.client.get(f"{BASE}/ai-writes")).json()
            kept = await here.client.put(
                f"{BASE}/ai-writes",
                headers=WRITE,
                json={
                    "expected_revision": switched["revision"],
                    **{"paused": False, "note": True, "task": True, "outcome": True},
                    **{"update": True, "stage": True},
                },
            )
            assert kept.status_code == 200, kept.text
            made = await here.client.post(
                "/v1/sales-xray/integrations/keys",
                headers=WRITE,
                json={
                    "name": "Fictional shop",
                    "scopes": ["leads:read", "leads:write", "leads:update", "leads:stage"],
                },
            )
            assert made.status_code == 200, made.text
            bearer = {"Authorization": f"Bearer {made.json()['key']}"}

            async def send(path: str, **body: Any) -> httpx.Response:
                return await here.client.post(f"/v1/api{path}", headers=bearer, json=body)

            added = await send("/leads", name="Fictional Shopper", pieces=50)
            assert added.status_code == 201, added.text
            lead = added.json()["id"]
            other = (await send("/leads", name="Fictional Other", may_bring=4_500)).json()["id"]
            assert (await here.detail(lead))["worth"]["amount"] == 12_000
            assert (await here.detail(other))["worth"]["amount"] == 4_500

            said = {"may_bring": 8_000, "request_id": "worth-0001"}
            first = await send(f"/leads/{lead}/worth", **said)
            assert first.status_code == 200, first.text
            assert (await send(f"/leads/{lead}/worth", **said)).json()["replayed"] is True
            assert (await here.detail(lead))["worth"]["amount"] == 8_000
            assert (await send(f"/leads/{lead}/refund", request_id="refund-000")).status_code == 409

            won = await here.move(lead, "won", amount=20_000)
            assert won.status_code == 200, won.text
            asked = {"amount": 5_000, "reason": "Damaged", "request_id": "refund-0001"}
            for replayed in (False, True):
                part = await send(f"/leads/{lead}/refund", **asked)
                assert part.status_code == 200, part.text
                assert part.json()["replayed"] is replayed
            assert await month(here) == (15_000, 1, 0)
            whole = {"request_id": "refund-0002"}
            assert (await send(f"/leads/{lead}/refund", **whole)).status_code == 200
            assert (await send(f"/leads/{lead}/refund", **whole)).json()["replayed"] is True
            assert await month(here) == (0, 0, 0)
            assert (await here.detail(lead))["lead"]["stage"] != "won"
            changes = (await here.client.get(f"{BASE}/ai-writes/changes")).json()
            for change in changes.get("changes", []):
                assert change["can_undo"] is False or change["action"] != "update"

    run(exercise())


def test_ten_thousand_leads_stay_fast(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await sells(here, "gym")
            here.as_admin()
            assert (await prices(here, LIST)).status_code == 200
            tenant = here.tenant_id
            ids = [uuid4() for _ in range(10_000)]
            async with here.setup.sessions() as db, db.begin():
                for start in range(0, len(ids), 1_000):
                    await db.execute(
                        insert(Lead),
                        [
                            {
                                "id": lead,
                                "tenant_id": tenant,
                                "revision": 1,
                                "source": "webhook",
                                "source_label": "Website",
                                "payload": {
                                    "Quantity": str(10 + number % 90),
                                    **{f"Answer {n}": "Made-up words " * 3 for n in range(12)},
                                },
                                "name": f"Fictional {start + number}",
                                "stage": "new",
                                "attempts": 0,
                                "calls": 0,
                                "repeats": 0,
                                "test_data": False,
                                "created_at": NOW - timedelta(minutes=number),
                                "updated_at": NOW,
                            }
                            for number, lead in enumerate(ids[start : start + 1_000])
                        ],
                    )
                    await db.execute(
                        insert(LeadEvent),
                        [
                            {
                                "id": uuid4(),
                                "tenant_id": tenant,
                                "lead_id": lead,
                                "kind": "edited",
                                "data": {"changed": ["worth"], "worth": {"amount": 500}}
                                if turn == 0 and number % 10 == 0
                                else {"changed": ["city"]},
                                "created_at": NOW - timedelta(minutes=turn),
                            }
                            for number, lead in enumerate(ids[start : start + 1_000])
                            for turn in range(3)
                        ],
                    )
            await pages(here)
            began = time.perf_counter()
            page = await pages(here)
            took = time.perf_counter() - began
            assert page["stage_worth"]["new"]["leads"] == 10_000
            assert took < 4, took
            async with here.setup.sessions() as db:
                assert await db.scalar(select(func.count()).select_from(Lead)) >= 10_000
            began = time.perf_counter()
            await here.detail(str(ids[0]))
            assert time.perf_counter() - began < 2

    run(exercise())
