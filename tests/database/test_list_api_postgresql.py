"""The company's lists through its API key, a connected app, an import and a website's form,
on PostgreSQL (26 Dec 2026). Fictional names and numbers only."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.integrations import lead_imports
from ac_platform.integrations.api_http import install_integrations_api
from ac_platform.integrations.http import install_integrations_http
from ac_platform.integrations.mcp_http import install_mcp_http
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.websites_http import install_websites_http
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN
from tests.database.test_lead_desk_websites_postgresql import SITE, _from, _lead
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE
from tests.database.test_list_moves_postgresql import Desk, desk

API = "/v1/api"
FIELDS = _lead("")["fields"]
SCOPES = ["leads:read", "leads:write", "leads:notes", "leads:stage", "leads:assign"]


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def _install(here: Desk) -> None:
    setup = here.here.setup
    settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    context = RouteContext(settings, setup.require_actor, setup.sessions)
    install_integrations_http(setup.app, context)
    install_integrations_api(setup.app, context)
    install_mcp_http(setup.app, context)
    install_websites_http(setup.app, context)
    # The app has answered before: its handlers are read again, the new ones with them.
    setup.app.middleware_stack = setup.app.build_middleware_stack()


async def _key(here: Desk, *, scopes: list[str] | None = None) -> dict[str, str]:
    """An organisation's API key made by whoever is signed in."""
    made = await here.here.client.post(
        "/v1/sales-xray/integrations/keys",
        json={"name": "Fictional CRM", "scopes": scopes or SCOPES},
        headers=WRITE,
    )
    assert made.status_code == 200, made.text
    return {"Authorization": f"Bearer {made.json()['key']}"}


async def _switch_on(here: Desk) -> None:
    now = (await here.here.client.get(f"{BASE}/ai-writes")).json()
    on = await here.here.client.put(
        f"{BASE}/ai-writes",
        headers=WRITE,
        json={
            "expected_revision": now["revision"],
            "paused": False,
            "note": True,
            "task": True,
            "outcome": True,
            "update": False,
            "stage": True,
        },
    )
    assert on.status_code == 200, on.text


async def _tool(client: httpx.AsyncClient, key: dict[str, str], name: str, **args: Any) -> Any:
    answer = await client.post(
        "/v1/mcp",
        headers=key,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": name, "arguments": args},
        },
    )
    assert answer.status_code == 200, answer.text
    result = answer.json()["result"]
    return result.get("structuredContent") or result["content"][0]["text"]


def test_an_admins_key_moves_people_to_another_list_and_takes_it_back(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with desk(postgres_harness, tmp_path, monkeypatch) as here:
            _install(here)
            await _switch_on(here)
            key = await _key(here)
            ids = await here.people(12, won=(3000, 1200))
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=here.here.setup.app), base_url=ORIGIN
            ) as app:

                async def get(path: str) -> Any:
                    found = await app.get(f"{API}{path}", headers=key)
                    assert found.status_code == 200, found.text
                    return found.json()

                # Every list is Sales: an answer says nothing new.
                assert "lists" not in await get("/leads")
                only = (await get("/lists"))["lists"]
                assert [(item["key"], item["purpose"]) for item in only] == [("main", "sales")]

                made = await here.new_list("Print shops", "suppliers", people=[str(here.seller)])
                move = {
                    "to": "print shops",  # by its name, in any case
                    "lead_ids": [str(lead) for lead in ids],
                    "request_id": "move-printers-01",
                }
                path = f"{API}/lists/move"
                blind = await app.post(path, headers=key, json=move)
                assert blind.status_code == 409
                assert blind.json()["error"]["code"] == "preview_first"
                seen = await app.post(path, headers=key, json={**move, "preview": True})
                assert seen.status_code == 200, seen.text
                shown = seen.json()
                assert (shown["move"], shown["won"], shown["amount"]) == (12, 2, 4200)
                assert shown["confirm"].startswith("2 won deals, ₹4,200")
                move["preview_sha"] = shown["preview_sha"]
                unsaid = await app.post(path, headers=key, json=move)
                assert unsaid.status_code == 409 and "₹4,200" in unsaid.text
                before = await here.rows(ids)
                assert {row["pipeline_key"] for row in before.values()} == {"main"}

                move["confirm_amount"] = 4200
                done = await app.post(path, headers=key, json=move)
                assert done.status_code == 200, done.text
                assert done.json()["moved"] == 12 and done.json()["status"] == "applied"
                again = (await app.post(path, headers=key, json=move)).json()
                assert again["replayed"] is True
                assert again["change_id"] == done.json()["change_id"]
                after = await here.rows(ids)
                assert {row["pipeline_key"] for row in after.values()} == {made}
                async with here.here.setup.sessions() as db:
                    line = await db.scalar(
                        select(LeadEvent).where(
                            LeadEvent.lead_id == ids[0], LeadEvent.kind == "stage"
                        )
                    )
                assert line is not None and line.data["by_app"]["label"].startswith("API key")

                page = await get(f"/leads?pipeline={made}&limit=50")
                assert page["total"] == sum(r["archived_at"] is None for r in after.values())
                assert {row["list"]["purpose"] for row in page["leads"]} == {"suppliers"}
                assert [item["key"] for item in page["lists"]] == ["main", made]
                assert "price_asked" in {stage["key"] for stage in page["stages"]}
                asked = await get(f"/leads?pipeline={made}&stage=price_asked")
                assert asked["total"] >= 1
                wrong = await app.get(f"{API}/leads?pipeline=nobody", headers=key)
                assert wrong.status_code == 422
                assert wrong.json()["error"]["code"] == "list_unknown"
                assert "price_asked" not in {s["key"] for s in (await get("/leads"))["stages"]}

                listed = await get("/changes")
                assert listed["list_moves"][0]["can_undo"] is True
                back = await app.post(
                    f"{API}/changes/{done.json()['change_id']}/undo", headers=key, json={}
                )
                assert back.status_code == 200, back.text
                assert (back.json()["restored"], back.json()["stayed"]) == (12, 0)
                assert await here.rows(ids) == before

                # By a filter, from an AI app's tools, and back by the request's own id.
                names = await _tool(app, key, "list_lists")
                assert [item["name"] for item in names["lists"]][1] == "Print shops"
                some = {
                    "to": made,
                    "filter": {"pipeline": "main", "stage": "new"},
                    "request_id": "move-printers-02",
                }
                first = await _tool(app, key, "move_to_list", **some, preview=True)
                assert first["won"] == 0 and first["move"] >= 1
                gone = await _tool(
                    app, key, "move_to_list", **some, preview_sha=first["preview_sha"]
                )
                assert gone["moved"] == first["move"]
                taken = await app.post(
                    f"{API}/changes/undo-request",
                    headers=key,
                    json={"request_id": "move-printers-02"},
                )
                assert taken.status_code == 200, taken.text
                assert taken.json()["undone"] == first["move"]
                assert await here.rows(ids) == before

    run(exercise())


def test_a_salespersons_key_sees_the_lists_they_may_open(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with desk(postgres_harness, tmp_path, monkeypatch) as here:
            _install(here)
            await _switch_on(here)
            made = await here.new_list("Partners", "partners")
            ids = await here.people(2)
            key = await _key(here)
            setup = here.here.setup
            # The person whose key it is sells now.
            async with setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == here.admin)
                    .values(role="member")
                )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as app:
                lists = await app.get(f"{API}/lists", headers=key)
                assert lists.status_code == 200, lists.text
                assert [item["key"] for item in lists.json()["lists"]] == ["main"]
                shut = await app.get(f"{API}/leads?pipeline={made}", headers=key)
                missing = await app.get(f"{API}/leads?pipeline=nobody", headers=key)
                assert shut.status_code == 422 and shut.json() == missing.json()
                refused = await app.post(
                    f"{API}/lists/move",
                    headers=key,
                    json={
                        "to": "main",
                        "lead_ids": [str(ids[0])],
                        "request_id": "seller-moves-01",
                        "preview": True,
                    },
                )
                assert refused.status_code == 403
                sent = await app.post(
                    f"{API}/leads/imports",
                    headers=key,
                    json={"list": made, "leads": [{"name": "Fictional", "phone": "9876500001"}]},
                )
                assert sent.status_code == 422
                assert sent.json()["error"]["code"] == "list_unknown"

    run(exercise())


def test_an_import_a_lead_and_a_form_name_their_list(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with desk(postgres_harness, tmp_path, monkeypatch) as here:
            _install(here)
            setup = here.here.setup
            key = await _key(here)

            async def where(phone: str) -> tuple[str | None, str, str | None]:
                async with setup.sessions() as db:
                    lead = await db.scalar(
                        select(Lead).where(
                            Lead.tenant_id == here.here.tenant_id, Lead.phone == phone
                        )
                    )
                assert lead is not None, phone
                return lead.pipeline_key, lead.stage, lead.step

            source = await here.post("/sources", kind="webhook", label="Fictional site")
            assert source.status_code == 201, source.text
            hook = f"{BASE}/capture/{source.json()['source_id']}"
            token = {"X-Lead-Desk-Key": source.json()["token"]}
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as app:

                async def form(phone: str, name: str) -> None:
                    sent = await app.post(
                        hook, headers=token, json={"name": "A Person", "phone": phone, "list": name}
                    )
                    assert sent.status_code == 202, sent.text

                # A field of that name was a field like any other, and stays one.
                await form("9876500010", "Partners")
                assert (await where("+919876500010"))[0] == "main"

                made = await here.new_list("Partners", "partners")
                await form("9876500011", " partners ")
                assert await where("+919876500011") == (made, "new", None)
                await form("9876500012", "Somewhere else")
                await form("9876500013", "Leads")
                assert (await where("+919876500012"))[0] == "main"
                assert (await where("+919876500013"))[0] == "main"

                # The website line's own forms say it the same way.
                started = await here.done(await here.post("/websites/start"))
                site = await app.post(
                    f"{BASE}/site/lead",
                    json=_lead(started["key"], fields=[*FIELDS, {"k": "List", "v": "Partners"}]),
                    headers=_from(SITE),
                )
                assert site.status_code == 202, site.text
                assert (await where("+919876500041"))[0] == made

                added = await app.post(
                    f"{API}/leads",
                    headers=key,
                    json={"name": "Fictional Maker", "phone": "9876500014", "list": "Partners"},
                )
                assert added.status_code == 201, added.text
                assert (await where("+919876500014"))[0] == made

                rows = [
                    {"name": "One", "phone": "9876500021", "stage": "Talking"},
                    {"name": "Two", "phone": "9876500022", "stage": "Won"},
                    {"name": "Three", "phone": "9876500023", "stage": "Lost"},
                ]
                sent = await app.post(
                    f"{API}/leads/imports", headers=key, json={"list": "partners", "leads": rows}
                )
                assert sent.status_code == 202, sent.text
                both = await app.post(
                    f"{API}/leads/imports",
                    headers=key,
                    json={"list": made, "pipeline": made, "leads": rows},
                )
                assert both.status_code == 422
                while await lead_imports.process_next(setup.sessions, app_url=ORIGIN):
                    pass
                done = await app.get(f"{API}/leads/imports/{sent.json()['id']}", headers=key)
                assert done.json()["created"] == 3
                assert done.json()["unmatched_stages"] == ["Won"]
                assert await where("+919876500021") == (made, "follow_up", "talking")
                assert (await where("+919876500022"))[:2] == (made, "new")
                assert await where("+919876500023") == (made, "lost", "not_a_fit")

    run(exercise())


def test_a_click_to_pay_is_one_sign_from_them(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with desk(postgres_harness, tmp_path, monkeypatch) as here:
            _install(here)
            await _switch_on(here)
            key = await _key(here)
            (lead,) = await here.people(1)
            path = f"{API}/leads/{lead}/signals"
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=here.here.setup.app), base_url=ORIGIN
            ) as app:
                sign = {"kind": "pay_click", "ref": "order-0001"}
                first = await app.post(path, headers=key, json=sign)
                assert first.status_code == 201, first.text
                assert first.json()["counts_as"] == "new"
                twice = await app.post(path, headers=key, json=sign)
                assert twice.status_code == 200 and twice.json()["replayed"] is True
                assert twice.json()["id"] == first.json()["id"]
                assert await here.count(LeadEvent, LeadEvent.kind == "edited") == 1
                nobody = await app.post(f"{API}/leads/{uuid4()}/signals", headers=key, json=sign)
                assert nobody.status_code == 404
                odd = await app.post(path, headers=key, json={"kind": "smile"})
                assert odd.status_code == 422

                moved = await app.post(
                    f"{API}/leads/{lead}/stage",
                    headers=key,
                    json={
                        "step": "interested",
                        "reason": "They asked for it",
                        "next_action_at": "2026-12-18T10:00:00+05:30",
                        "request_id": "stage-one-0001",
                    },
                )
                assert moved.status_code == 200, moved.text
                assert moved.json()["counts_as"] == "interested"
            assert UUID(first.json()["lead_id"]) == lead

    run(exercise())
