"""The map's reads on real PostgreSQL: each person sees only the leads he may read, test leads
and the Bin never count, an ad's leads are told only to who manages leads, and a city nobody
can place is counted and never put anywhere. All names are made up."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import insert, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.lead_map.http import install_lead_map_http
from ac_platform.lead_desk.models import Lead
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _organisation
from tests.database.test_lists_no_buyers_postgresql import stands_in

MAP = "/v1/lead-desk/map"


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


async def _role(setup: Any, role: str) -> None:
    async with setup.sessions() as db, db.begin():
        await db.execute(
            update(Membership)
            .where(Membership.person_id == setup.state.person_id)
            .values(role=role)
        )


async def _leads(setup: Any, rows: list[dict[str, Any]]) -> list[UUID]:
    now = datetime.now(UTC)
    ids = [uuid4() for _ in rows]
    async with setup.sessions() as db, db.begin():
        for at, (lead, row) in enumerate(zip(ids, rows, strict=True)):
            mine = row.pop("mine", True)
            await db.execute(
                insert(Lead).values(
                    **{
                        "id": lead,
                        "tenant_id": setup.state.tenant_id,
                        "revision": 1,
                        "source": "manual",
                        "payload": {},
                        "name": f"Asha Sample {at}",
                        "stage": "new",
                        "attempts": 0,
                        "calls": 0,
                        "repeats": 0,
                        "test_data": False,
                        "owner_person_id": setup.state.person_id if mine else None,
                        "assigned_at": now if mine else None,
                        "created_by_person_id": setup.state.person_id if mine else None,
                        "created_at": now - timedelta(minutes=at),
                        "updated_at": now,
                        **row,
                    }
                )
            )
    return ids


def _client(setup: Any) -> httpx.AsyncClient:
    settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    install_lead_map_http(setup.app, RouteContext(settings, setup.require_actor, setup.sessions))
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN)
    client.cookies.set(setup.settings.session_cookie_name, setup.token)
    return client


def test_the_map_counts_what_each_person_may_read(postgres_harness: Any, tmp_path: Any) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            meta = {"meta": {"campaign_id": "1", "campaign_name": "Sample ad"}}
            click = {"attribution": {"gclid": "abc"}}
            ids = await _leads(
                setup,
                [
                    {"city": "Pune"},
                    {"city": "Baner, Pune", "stage": "interested"},
                    {"city": "poona", "source": "meta", "payload": meta, "mine": False},
                    {"city": "Pune", "stage": "won", "pipeline": "history"},
                    {"city": "Pune", "stage": "lost", "outcome_reason": "price"},
                    {"city": "Pune", "test_data": True},
                    {"city": "Pune", "binned_at": datetime.now(UTC)},
                    {"city": "Leh", "payload": click},
                    {"city": "Dubai", "stage": "won"},
                    {"city": "asdf"},
                    {"city": None},
                    {"city": "Itanagar", "pipeline": "history"},
                ],
            )
            async with _client(setup) as client:
                await _role(setup, "owner")
                answer = await client.get(MAP)
                assert answer.status_code == 200, answer.text
                assert answer.headers["cache-control"] == "private, no-store"
                seen = answer.json()
                assert (seen["scope"], seen["leads"], seen["customers"]) == ("team", 6, 2)
                assert (seen["without"], seen["unplaced"]) == (1, 1)
                assert seen["unplaced_most"] == [{"typed": "asdf", "count": 1}]
                pune, *others = seen["places"]
                assert pune["key"] == "in-27-pune" and pune["state"] == 27
                assert (pune["leads"], pune["interested"], pune["customers"]) == (3, 1, 1)
                assert (pune["meta"], pune["google"]) == (1, 0)
                rest = {one["key"]: one for one in others}
                assert set(rest) == {"in-37-leh", "ae-dubai"}  # history is no open lead
                assert rest["in-37-leh"]["google"] == 1 and rest["ae-dubai"]["customers"] == 1

                here = f"{MAP}/places/in-27-pune"
                leads = (await client.get(here)).json()
                assert leads["total"] == 3 and leads["next_offset"] is None
                assert [one["lead_id"] for one in leads["people"]] == [str(i) for i in ids[:3]]
                assert [one["typed"] for one in leads["people"]] == [None, "Baner, Pune", "poona"]
                won = (await client.get(here, params={"kind": "customers"})).json()
                assert [one["lead_id"] for one in won["people"]] == [str(ids[3])]
                ads = (await client.get(here, params={"kind": "ads"})).json()
                assert [(one["lead_id"], one["ad"]) for one in ads["people"]] == [
                    (str(ids[2]), "meta")
                ]
                assert (await client.get(f"{MAP}/places/in-27-nowhere")).status_code == 404
                away = await client.get(f"{MAP}/places/in-29-bengaluru")
                assert away.json()["total"] == 0

                # Who only reads: the team's places, never which ad brought whom.
                await _role(setup, "viewer")
                seen = (await client.get(MAP)).json()
                assert (seen["scope"], seen["leads"], seen["shows_ads"]) == ("team", 6, False)
                assert seen["places"][0]["meta"] is None
                assert (await client.get(here, params={"kind": "ads"})).status_code == 403
                assert (await client.get(here)).json()["people"][2]["ad"] is None

                # A seller: his own alone, on the map and in the list.
                await _role(setup, "member")
                seen = (await client.get(MAP)).json()
                assert (seen["scope"], seen["leads"]) == ("mine", 5)
                assert seen["places"][0]["leads"] == 2
                assert (await client.get(here)).json()["total"] == 2

                client.cookies.clear()
                assert (await client.get(MAP)).status_code in (401, 403)
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_no_row_leads_to_a_map_without_a_place(postgres_harness: Any, tmp_path: Any) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            await _role(setup, "owner")
            async with _client(setup) as client:

                async def door() -> bool:
                    answer = await client.get(f"{MAP}/door")
                    assert answer.status_code == 200, answer.text
                    assert answer.headers["cache-control"] == "private, no-store"
                    return bool(answer.json()["places"])

                assert await door() is False  # a new company
                ids = await _leads(
                    setup,
                    [
                        {"city": None},
                        {"city": " "},
                        {"city": "asdf"},
                        {"city": "Pune", "stage": "lost", "outcome_reason": "price"},
                        {"city": "Pune", "test_data": True},
                        {"city": "Pune", "binned_at": datetime.now(UTC)},
                        {"city": "Pune"},
                        {"city": "Pune", "stage": "won"},
                    ],
                )
                assert await door() is True
                for supplier in ids[-2:]:  # no lead and no customer
                    await stands_in(setup, setup.state.tenant_id, supplier, "suppliers")
                assert await door() is False
                seen = (await client.get(MAP)).json()
                assert (seen["places"], seen["customers"]) == ([], 0)
                await _leads(setup, [{"city": "poona", "mine": False}])
                assert await door() is True
                # A seller with none of his own has no map yet.
                await _role(setup, "member")
                assert await door() is False
                client.cookies.clear()
                assert (await client.get(f"{MAP}/door")).status_code in (401, 403)
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_long_list_comes_thirty_at_a_time(postgres_harness: Any, tmp_path: Any) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            await _role(setup, "owner")
            await _leads(setup, [{"city": "Nagpur"} for _ in range(65)])
            async with _client(setup) as client:
                here, found, at = f"{MAP}/places/in-27-nagpur", [], 0
                while at is not None:
                    page = (await client.get(here, params={"offset": at})).json()
                    found += [one["lead_id"] for one in page["people"]]
                    at = page["next_offset"]
                assert len(found) == len(set(found)) == 65 == page["total"]
        finally:
            await setup.engine.dispose()

    run(exercise())
