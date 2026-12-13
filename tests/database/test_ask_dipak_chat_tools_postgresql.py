"""Sales X-Ray MCP reads from authenticated private chat, against disposable PostgreSQL."""

from __future__ import annotations

import json
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.http import install_lead_desk_http
from ac_platform.provider_hub import mentor
from ac_platform.provider_hub import server_identity as source
from ac_platform.provider_hub.adapters import Answer, Usage
from ac_platform.provider_hub.storage import ATTEMPTS
from ac_platform.tenancy.models import Membership, Organisation
from tests.database.test_ask_dipak_chat_postgresql import BASE, WRITE
from tests.database.test_ask_dipak_chat_postgresql import postgres_harness as postgres_harness
from tests.database.test_ask_dipak_gemini_postgresql import runtime
from tests.database.test_coaching_access_postgresql import team
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import ORIGIN
from tests.database.test_lead_desk_postgresql import _admin_sells

DESK = "/v1/lead-desk"


def call(name: str, **arguments: Any) -> dict[str, Any]:
    return {"name": name, "arguments": arguments}


def batch(*calls: dict[str, Any]) -> str:
    return json.dumps({"tool_calls": calls})


async def ask(
    client: httpx.AsyncClient, question: str, *, thread: str | None = None, **extra: Any
) -> httpx.Response:
    return await client.post(
        f"{BASE}/{thread or uuid4()}/messages",
        headers=WRITE,
        json={"request_id": str(uuid4()), "text": question, **extra},
    )


def body(response: httpx.Response) -> str:
    assert response.status_code == 200, response.text
    return str(response.json()["messages"][-1]["text"])


def test_chat_mcp_tools_ground_reads_and_keep_workspace_role_and_write_boundaries(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        setup, seller, owner_call, seller_call, _ = await team(postgres_harness, tmp_path)
        try:
            viewer = await seed(setup.engine, tenant_id=setup.state.tenant_id, role="viewer")
            stranger = await seed(setup.engine, role="owner")
            manager = await seed(setup.engine, tenant_id=setup.state.tenant_id, role="manager")
            operations = await seed(setup.engine)
            async with setup.sessions() as db, db.begin():
                db.add(
                    Organisation(
                        tenant_id=stranger.tenant_id,
                        created_by_person_id=stranger.person_id,
                        creation_command_id=uuid4(),
                        domain_verification_token=uuid4().hex * 2,
                    )
                )
            setup.settings.public_learner_tenant_id = uuid4()
            setup.settings.operations_tenant_id = operations.tenant_id
            setup.settings.ask_dipak_gemini_enabled = True
            setup.settings.external_side_effects_hold = False
            context = RouteContext(setup.settings, setup.require_actor, setup.sessions)
            install_lead_desk_http(setup.app, context)
            install_ask_dipak_chat_http(setup.app, context)
            await _admin_sells(setup)

            instance = runtime(postgres_harness, operations.tenant_id)
            monkeypatch.setattr(mentor, "runtime_for", lambda settings: instance)
            monkeypatch.setattr(
                instance,
                "launcher",
                lambda: source.InfisicalLauncher(
                    "/opt/infisical",
                    "gemini",
                    "fictional-project",
                    "test",
                    "/sales-xray-test/gemini",
                    str(tmp_path / "fictional-token-reference"),
                ),
            )

            script: list[Any] = []
            frames: list[dict[str, Any]] = []

            async def model(argv: Any, payload: bytes, **options: Any) -> bytes:
                request = json.loads(payload)["request"]
                frame = json.loads(request["messages"][0]["content"])
                assert request["model"] == source.MODEL
                assert request["tools"] == [] and request["schema"] is None
                assert "synthetic@example.test" not in json.dumps(frame)
                assert "9000000000" not in json.dumps(frame)
                frames.append(frame)
                reply = script.pop(0)
                text = reply(frame) if callable(reply) else reply
                return json.dumps({"answer": asdict(Answer(text, [], Usage(1500, 100)))}).encode()

            monkeypatch.setattr(source, "_run_subprocess", model)
            cookie = setup.settings.session_cookie_name
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(cookie, setup.token)

                async def lead(name: str, phone: str, **fields: Any) -> str:
                    response = await client.post(
                        f"{DESK}/leads",
                        headers=WRITE,
                        json={
                            "command_id": str(uuid4()),
                            "name": name,
                            "phone": phone,
                            **fields,
                        },
                    )
                    assert response.status_code == 201, response.text
                    return str(response.json()["lead"]["lead_id"])

                owner_lead = await lead("Jordan Fictional", "9000000000", assign="me")
                seller_lead = await lead(
                    "Ari Fictional",
                    "9000000001",
                    email="synthetic@example.test",
                    assign="person",
                    person_id=str(seller.person_id),
                )
                tokens = {
                    who.person_id: await _session(setup, who)
                    for who in (seller, viewer, stranger, manager)
                }
                client.cookies.set(cookie, tokens[stranger.person_id])
                other_lead = await lead("Other Workspace Fictional", "9000000002", assign="me")
                client.cookies.set(cookie, tokens[seller.person_id])
                response = await client.post(
                    f"{DESK}/leads/{seller_lead}/notes",
                    headers=WRITE,
                    json={
                        "command_id": str(uuid4()),
                        "note": "Asked for a demo. Email synthetic@example.test.",
                    },
                )
                assert response.status_code == 200, response.text
                task = await client.post(
                    f"{DESK}/tasks",
                    headers=WRITE,
                    json={
                        "command_id": str(uuid4()),
                        "kind": "meeting",
                        "title": "Fictional demo",
                        "starts_at": (datetime.now(UTC) + timedelta(days=2)).isoformat(),
                    },
                )
                assert task.status_code == 200, task.text

                # The current count is deterministic and reads only the seller's scope.
                assert "1 visible lead" in body(await ask(client, "current leads kitne hain"))
                assert frames == []

                def latest(frame: dict[str, Any]) -> str:
                    assert frame["available_sales_xray_tools"] == []
                    report = frame["tool_results"][0]["result"]
                    assert report["call"]["id"] == str(seller_call)
                    assert report["report"]["dimensions"]
                    quote = report["report"]["next_action"]["evidence"][0]["quote"]
                    return f"Try a clear follow-up question. The report quotes “{quote}”."

                script.append(latest)
                latest_answer = body(await ask(client, "What should I improve from my last call?"))
                assert (
                    "The report quotes" in latest_answer and "Sales X-Ray source" in latest_answer
                )

                def leads_and_tasks(frame: dict[str, Any]) -> str:
                    results = {row["tool"]: row["result"] for row in frame["tool_results"]}
                    leads = results["list_leads"]
                    assert leads["breakdown"]["complete"]
                    assert leads["breakdown"]["rows_counted"] == leads["total"] == 1
                    for key in ("stage", "source", "owner"):
                        assert leads["breakdown"][key]["groups"][0]["count"] == 1
                    assert [hit["id"] for hit in results["search"]["results"]] == [
                        f"lead:{seller_lead}"
                    ]
                    detail = results["get_lead"]
                    assert detail["lead"]["lead_id"] == seller_lead
                    assert any(
                        "Asked for a demo" in (item["note"] or "") for item in detail["history"]
                    )
                    assert results["list_tasks"]["tasks"][0]["title"] == "Fictional demo"
                    count = results["list_tasks"]["counts"]["upcoming"]
                    return f"Sales X-Ray shows {leads['total']} lead and {count} upcoming task."

                script.extend(
                    [
                        batch(
                            call("list_leads"),
                            call("search", query="Ari Fictional"),
                            call("get_lead", lead_id=seller_lead),
                            call("list_tasks", view="upcoming"),
                        ),
                        leads_and_tasks,
                    ]
                )
                assert "1 lead and 1 upcoming task" in body(
                    await ask(client, "Show my leads by source and my upcoming tasks.")
                )

                def denied(frame: dict[str, Any]) -> str:
                    observed = frame["tool_results"]
                    assert all("error" in row["result"] for row in observed)
                    return "I fetched 999 leads."

                script.extend(
                    [
                        batch(
                            call("get_call", call_id=str(owner_call)),
                            call("get_lead", lead_id=owner_lead),
                            call("get_lead", lead_id=other_lead),
                            call("list_team"),
                        ),
                        denied,
                    ]
                )
                assert "999" not in body(await ask(client, "Show my leads and calls."))

                def own_lists(frame: dict[str, Any]) -> str:
                    results = {row["tool"]: row["result"] for row in frame["tool_results"]}
                    assert {row["id"] for row in results["list_calls"]["calls"]} == {
                        str(seller_call)
                    }
                    assert {row["id"] for row in results["list_reports"]["reports"]} == {
                        str(seller_call)
                    }
                    assert results["get_call"]["id"] == str(seller_call)
                    return "Sales X-Ray has one report for your calls."

                script.extend(
                    [
                        batch(
                            call("list_calls"),
                            call("list_reports"),
                            call("get_call", call_id=str(seller_call)),
                        ),
                        own_lists,
                    ]
                )
                assert "one report" in body(await ask(client, "List my calls and reports."))

                def team_results(frame: dict[str, Any]) -> str:
                    team_data, wrong_call, blocked_write, wrong_org = (
                        row["result"] for row in frame["tool_results"]
                    )
                    assert {row["role"] for row in team_data["people"]} >= {"owner", "member"}
                    assert wrong_call["error"] == "call_missing"
                    assert blocked_write["error"] == "tool_refused"
                    assert "error" in wrong_org
                    return f"Sales X-Ray shows {team_data['people_total']} team members."

                for who in (viewer, manager):
                    client.cookies.set(cookie, tokens[who.person_id])
                    script.extend(
                        [
                            batch(
                                call("list_team"),
                                call("get_report", call_id=str(seller_call)),
                                call("add_note", lead_id=seller_lead, note="Forbidden note"),
                                call("get_lead", lead_id=other_lead),
                            ),
                            team_results,
                        ]
                    )
                    assert "3 team members" in body(await ask(client, "Show my team overview."))
                client.cookies.set(cookie, tokens[viewer.person_id])
                assert (
                    await ask(client, "Confirm this", confirm_token=str(uuid4()))
                ).status_code == 422
                assert not script

                # Losing team access while the model is selecting a read fences the next round.
                client.cookies.set(cookie, tokens[manager.person_id])

                def demote(frame: dict[str, Any]) -> str:
                    assert any(
                        t["name"] == "list_team" for t in frame["available_sales_xray_tools"]
                    )
                    with postgres_harness.begin() as db:
                        db.execute(
                            update(Membership)
                            .where(Membership.person_id == manager.person_id)
                            .values(role="member")
                        )
                    return batch(call("list_team"))

                script.append(demote)
                assert (await ask(client, "Show my team overview again.")).status_code == 404
                assert not script

                with postgres_harness.connect() as db:
                    attempts = db.execute(
                        select(ATTEMPTS).where(ATTEMPTS.c.feature == "ask_dipak")
                    ).all()
                assert len(attempts) == len(frames) == 12
                assert all(row.outcome == "succeeded" and row.cost_usd > 0 for row in attempts)
        finally:
            await setup.engine.dispose()

    run(exercise())
