"""7,600 made-up people in six lists, on PostgreSQL (27 Dec 2026): Home, Leads, Results, the
sheet export and the API say one number for the same people; Leads opens in under half a
second; a list's purpose changed and changed back moves every number both ways; two leads of
two lists merge into one; and a seller has only their own. Fictional names and numbers only."""

from __future__ import annotations

import csv
import io
import time
from collections import Counter
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import Engine, func, literal, select, text, update

from ac_platform.http.routes import RouteContext
from ac_platform.integrations.api_http import install_integrations_api
from ac_platform.integrations.http import install_integrations_http
from ac_platform.integrations.models import IntegrationApiKey
from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.models import Lead, LeadDealAmount
from ac_platform.lead_desk.vocabulary import OPEN_STAGES
from tests.database.conversation_harness import conversation_harness
from tests.database.purpose_world import NOW, STAGES, Company, company
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE

# (group, the list it stands in, how many). "Enquiries" says no purpose, and some leads have no
# list at all, as those from before lists: both are Sales.
GROUPS: tuple[tuple[str, str | None, int], ...] = (
    ("sales", "main", 3600),
    ("early", None, 400),
    ("asked", "enquiries", 600),
    ("creator", "creators", 2100),
    ("printer", "printers", 520),
    ("adviser", "advisers", 380),
)
SIZE = {group: count for group, _, count in GROUPS}
SOLD_TO = ("sales", "early", "asked")
PURPOSES = {"creators": "partners", "printers": "suppliers", "advisers": "experts"}
HALF_A_SECOND = 0.5


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def _here(*groups: str, owned_by_seller: bool = False) -> Counter[str]:
    """How many of these people stand in each stage, as ``Company.people`` makes them: worked
    out here and not asked of the code under test."""
    found: Counter[str] = Counter()
    for group in groups:
        for number in range(SIZE[group]):
            hers = number % 8 == 0 or number % 4 == 0
            if hers or not owned_by_seller:
                found[STAGES[number % len(STAGES)][0]] += 1
    return found


def _deals(group: str) -> Iterator[tuple[int, int, int]]:
    """This group's sales: (which person, whole rupees, days ago)."""
    for number in range(SIZE[group]):
        if STAGES[number % len(STAGES)][0] == "won":
            yield number, 1000 + 7 * number, number % 20


def _won(*groups: str) -> tuple[int, int]:
    """December's sales up to the 16th and what they brought together."""
    amounts = [rupees for group in groups for _, rupees, ago in _deals(group) if ago < 16]
    return len(amounts), sum(amounts)


async def _world(here: Company) -> None:
    await here.lists("enquiries", "creators", "printers", "advisers")
    for place, (group, pipeline, count) in enumerate(GROUPS):
        await here.people(group, pipeline, count, first=100_000 * (place + 1), apart=place)
    async with here.here.setup.sessions() as db, db.begin():
        # Nobody is archived: Results counts an archived open lead and Leads does not, in Sales
        # too, and that is not what is asked here.
        await db.execute(
            update(Lead).where(Lead.tenant_id == here.tenant_id).values(archived_at=None)
        )
        db.add_all(
            LeadDealAmount(
                id=uuid4(),
                tenant_id=here.tenant_id,
                lead_id=here.lead_id(group, number),
                amount=rupees,
                currency="INR",
                won_at=NOW - timedelta(days=ago),
                credited_person_id=(here.seller, here.second)[number % 3 % 2],
                side="inbound",
                created_at=NOW,
            )
            for group in SIZE
            for number, rupees, ago in _deals(group)
        )
    await here.config()
    async with here.here.setup.engine.connect() as link:
        await link.execution_options(isolation_level="AUTOCOMMIT")
        await link.execute(text("ANALYZE"))
        assert (
            await link.scalar(
                select(func.count()).select_from(Lead).where(Lead.tenant_id == here.tenant_id)
            )
            == sum(SIZE.values())
            == 7600
        )


async def _export(here: Company, who: str, **filters: Any) -> list[dict[str, str]]:
    """The whole sheet, a few days of arrivals at a time: one file holds 2,000 leads."""
    here.sign_in(who)
    rows: list[dict[str, str]] = []
    first = NOW.date() - timedelta(days=21)
    for start in range(0, 24, 2):
        days = {
            "since": (first + timedelta(days=start)).isoformat(),
            "until": (first + timedelta(days=start + 1)).isoformat(),
        }
        made = await here.here.client.post(
            "/v1/lead-desk/leads/export",
            json={"filter": {**filters, **days}, "format": "csv", "preset": "details"},
            headers=WRITE,
        )
        if made.status_code == 422 and "No leads" in made.text:
            continue
        assert made.status_code == 200, made.text[:300]
        rows += csv.DictReader(io.StringIO(made.text.lstrip("\ufeff")))
    return rows


async def _key(here: Company, who: str) -> dict[str, str]:
    """An API key that reads as this person. An admin makes it: a seller can't."""
    here.sign_in("admin")
    made = await here.here.client.post(
        "/v1/sales-xray/integrations/keys",
        json={"name": f"Fictional CRM of {who}", "scopes": ["leads:read"]},
        headers=WRITE,
    )
    assert made.status_code == 200, made.text
    if who == "seller":
        async with here.here.setup.sessions() as db, db.begin():
            await db.execute(
                update(IntegrationApiKey)
                .where(IntegrationApiKey.name == f"Fictional CRM of {who}")
                .values(created_by_person_id=here.seller)
            )
    return {"Authorization": f"Bearer {made.json()['key']}"}


def _install(here: Company) -> None:
    setup = here.here.setup
    settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    context = RouteContext(settings, setup.require_actor, setup.sessions)
    install_integrations_http(setup.app, context)
    install_integrations_api(setup.app, context)
    # The app has answered before: its handlers are read again, the new ones with them.
    setup.app.middleware_stack = setup.app.build_middleware_stack()


async def _everywhere(
    here: Company, api: httpx.AsyncClient, key: dict[str, str]
) -> dict[str, dict[str, Any]]:
    """The same facts from every place that says them, by fact and by place."""
    page = await here.get("admin", "/leads", scope="team")
    counted = await here.get("admin", "/leads", scope="team", test="none", worth="1", offset=9999)
    desk = await here.get("admin", "")
    now = await here.get("admin", "/home/now")
    results = await here.get("admin", "/reports/performance", days="30")
    month = await here.get("admin", "/revenue", scope="team")
    team = await here.get("admin", "/team")
    rows = await _export(here, "admin", scope="team")
    listed = (await api.get("/v1/api/leads", headers=key)).json()
    pages = [
        (await api.get("/v1/api/leads", headers=key, params={"stage": stage})).json()["total"]
        for stage in ("open", "won")
    ]
    stages = Counter(page["stage_counts"])
    won = await here.get("admin", "/leads", scope="team", stage="won")
    first = desk["lists"][0]["leads"] if desk.get("lists") else None
    return {
        "leads": {
            "Leads": page["total"],
            "Leads, by stage": sum(stages.values()),
            "Team": sum(team["by_stage"].values()),
            "Home": now["leads"],
            **({"Home's lists": first} if first is not None else {}),
            "Home's money": sum(counted["stage_counts"].values()),
            "export": len(rows),
            "API": listed["total"],
        },
        "open": {
            "Leads": sum(stages[stage] for stage in OPEN_STAGES),
            "Home": now["open"],
            "Results": sum(results["pipeline"].values()),
            "API": pages[0],
        },
        "won": {
            "Leads": stages["won"],
            "Home": now["sold"],
            "Leads, won": won["total"],
            "API": pages[1],
        },
        "brought": {
            "Home": month["won"],
            "its days": sum(month["won_by_day"]),
        },
        "deals": {"Home": month["deals"]},
        "came in": {
            "Results": results["current"]["new_leads"],
            "its days": sum(day["new_leads"] for day in results["daily"]),
        },
        "called": {"Results": results["current"]["leads_called"]},
        "open, by seller": {
            "Team": sum(one["open_leads"] for one in team["reps"]),
            "Results": sum(one["open_leads"] for one in results["sellers"]),
        },
    }


def _one(found: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Every place says the same."""
    split = {fact: said for fact, said in found.items() if len(set(said.values())) > 1}
    assert not split, split
    return {fact: next(iter(said.values())) for fact, said in found.items()}


def _expected(*groups: str) -> dict[str, Any]:
    stages, (deals, brought) = _here(*groups), _won(*groups)
    return {
        "leads": sum(stages.values()),
        "open": sum(stages[stage] for stage in OPEN_STAGES),
        "won": stages["won"],
        "deals": deals,
        "brought": brought,
    }


@asynccontextmanager
async def _seven_thousand(
    harness: Any, tmp_path: Path, patch: pytest.MonkeyPatch
) -> AsyncIterator[tuple[Company, httpx.AsyncClient]]:
    async with company(harness, tmp_path, patch, uuid4()) as here:
        await _world(here)
        _install(here)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=here.here.setup.app), base_url=ORIGIN
        ) as api:
            yield here, api


def test_one_number_everywhere_both_ways(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _seven_thousand(postgres_harness, tmp_path, monkeypatch) as (here, api):
            key = await _key(here, "admin")
            # No purpose said: everybody is a lead, as before there were purposes.
            everybody = _one(await _everywhere(here, api, key))
            assert everybody | _expected(*SIZE) == everybody

            await here.purposes(**PURPOSES)
            buyers = _one(await _everywhere(here, api, key))
            assert buyers | _expected(*SOLD_TO) == buyers
            assert all(buyers[fact] < everybody[fact] for fact in buyers), buyers

            # Each list by its own name: on the screen, in the file, through the API.
            for group, pipeline, _ in GROUPS[2:]:
                many = sum(_here(group).values())
                page = await here.get("admin", "/leads", scope="team", pipeline=pipeline)
                rows = await _export(here, "admin", scope="team", pipeline=pipeline)
                asked = await api.get(
                    "/v1/api/leads", headers=key, params={"pipeline": str(pipeline)}
                )
                assert page["total"] == len(rows) == asked.json()["total"] == many, group
                assert all(group in row["name"] for row in asked.json()["leads"])

            # Creators are sold to after all; then they are experts and not partners; then
            # nobody has a purpose; then all is as it was: the numbers follow each time, and
            # come back to the rupee.
            await here.purposes(printers="suppliers", advisers="experts")
            wider = _one(await _everywhere(here, api, key))
            assert wider | _expected(*SOLD_TO, "creator") == wider
            await here.purposes(**{**PURPOSES, "creators": "experts"})
            assert _one(await _everywhere(here, api, key)) == buyers
            await here.purposes(creators="sales", printers="sales", advisers="sales")
            assert _one(await _everywhere(here, api, key)) == everybody
            await here.purposes(**PURPOSES)
            assert _one(await _everywhere(here, api, key)) == buyers

            # Taken out, the rule is missed: nothing above holds by chance.
            with monkeypatch.context() as patch:
                patch.setattr(purposes, "sales", lambda tenant: literal(True))
                without = await _everywhere(here, api, key)
            assert without["leads"]["Leads"] > buyers["leads"]
            assert without["brought"]["Home"] > buyers["brought"]

    run(exercise())


def test_leads_opens_in_under_half_a_second(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _seven_thousand(postgres_harness, tmp_path, monkeypatch) as (here, _):
            await here.purposes(**PURPOSES)
            await _opens_fast(here)

    run(exercise())


def test_two_leads_of_two_lists_merge_into_one(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _seven_thousand(postgres_harness, tmp_path, monkeypatch) as (here, api):
            await here.purposes(**PURPOSES)
            key = await _key(here, "admin")
            await _merged_across_lists(here, api, key, _one(await _everywhere(here, api, key)))

    run(exercise())


def test_a_seller_has_only_their_own(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with _seven_thousand(postgres_harness, tmp_path, monkeypatch) as (here, api):
            await here.purposes(**PURPOSES)
            await _a_seller_has_her_own(here, api, await _key(here, "seller"))

    run(exercise())


async def _opens_fast(here: Company) -> None:
    """What the page asks when it opens, in every list and for a seller."""
    slow: dict[str, float] = {}
    for who, params in (
        ("admin", {"scope": "team"}),
        ("admin", {"scope": "team", "side": "inbound"}),
        ("admin", {"scope": "team", "side": "inbound", "view": "to_call"}),
        ("admin", {"scope": "team", "test": "none", "worth": "1", "offset": "9999"}),
        ("admin", {"scope": "team", "pipeline": "creators"}),
        ("admin", {"scope": "team", "pipeline": "printers"}),
        ("seller", {"side": "inbound"}),
    ):
        took = []
        for _ in range(4):
            began = time.perf_counter()
            assert (await here.ask(who, "/leads", **params)).status_code == 200
            took.append(time.perf_counter() - began)
        slow[f"{who} {params}"] = round(min(took), 3)
    print("LEADS OPENS IN", slow)
    assert max(slow.values()) < HALF_A_SECOND, slow


async def _merged_across_lists(
    here: Company, api: httpx.AsyncClient, key: dict[str, str], before: dict[str, Any]
) -> None:
    """A creator who also asked to buy is one person: merged, they stand open in one list.
    The lead merged away stays in its own list as Junk, as within one list."""

    async def creators() -> Counter[str]:
        page = await here.get("admin", "/leads", scope="team", pipeline="creators")
        return Counter(page["stage_counts"])

    # Both in the "interested" stage and in no archive.
    lead, creator = here.lead_id("sales", 2), here.lead_id("creator", 2)
    partners = await creators()
    for keep, sales, others in ((lead, 0, -1), (creator, -1, 0)):
        here.sign_in("admin")
        made = await here.here.client.post(
            "/v1/lead-desk/duplicates/merge",
            json={
                "command_id": str(uuid4()),
                "lead_ids": [str(lead), str(creator)],
                "keep": str(keep),
            },
            headers=WRITE,
        )
        assert made.status_code == 200, made.text
        assert made.json()["kept_lead_id"] == str(keep)
        found = await _everywhere(here, api, key)
        everybody = found.pop("leads")
        # Home counts no lead that was merged away; Leads lists it, as Junk.
        assert everybody["Home"] == before["leads"] + sales
        assert everybody["Leads"] == before["leads"]
        now = _one(found)
        assert now["open"] == before["open"] + sales
        assert [now[fact] for fact in ("won", "deals", "brought")] == [
            before[fact] for fact in ("won", "deals", "brought")
        ]
        theirs = await creators()
        assert theirs["interested"] == partners["interested"] + others
        assert theirs["junk"] == partners["junk"] - others
        undone = await here.here.client.post(
            f"/v1/lead-desk/merges/{made.json()['merge_id']}/undo",
            json={"command_id": str(uuid4())},
            headers=WRITE,
        )
        assert undone.status_code == 200, undone.text
        assert _one(await _everywhere(here, api, key)) == before
        assert await creators() == partners


async def _a_seller_has_her_own(here: Company, api: httpx.AsyncClient, key: dict[str, str]) -> None:
    mine = _here(*SOLD_TO, owned_by_seller=True)
    page = await here.get("seller", "/leads")
    listed = (await api.get("/v1/api/leads", headers=key)).json()
    assert page["total"] == sum(mine.values()) == listed["total"]
    assert page["stage_counts"] == {stage: count for stage, count in mine.items() if count}
    assert "lists" not in await here.get("seller", "")
    # The lists she is not named on are as if they weren't there, for her key too.
    for pipeline in PURPOSES:
        gone = await here.ask("seller", "/leads", pipeline=pipeline)
        never = await here.ask("seller", "/leads", pipeline="nowhere")
        assert (gone.status_code, gone.json()) == (never.status_code, never.json())
        assert gone.status_code == 422
        asked = await api.get("/v1/api/leads", headers=key, params={"pipeline": pipeline})
        assert asked.status_code == 422, asked.text
    creator = here.lead_id("creator", 0)  # hers by name
    assert (await here.ask("seller", f"/leads/{creator}")).status_code == 404

    # Named on the list, she has her own creators there and no more; her sales number stays.
    await here.purposes(
        **{**PURPOSES, "creators": {"purpose": "partners", "people": [str(here.seller)]}}
    )
    theirs = await here.get("seller", "/leads", pipeline="creators")
    assert theirs["total"] == sum(_here("creator", owned_by_seller=True).values())
    assert (await here.get("seller", "/leads"))["total"] == sum(mine.values())
    asked = await api.get("/v1/api/leads", headers=key, params={"pipeline": "creators"})
    assert asked.json()["total"] == theirs["total"]
    await here.purposes(**PURPOSES)
