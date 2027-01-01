"""Every way to write on a lead's money, products, offers, prices and list, sent whole and
right by somebody who may not: a seller of the same company whose lead it isn't, and the owner of
another company. Each is turned away for who they are and changes nothing; then the lead's own
people send the very same and it goes through. Made-up people."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import func, select

from ac_platform.audit.models import AuditEvent
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.lists_http import install_lists_http
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent, LeadPipeline
from ac_platform.lead_desk.say.http import install_say_http
from ac_platform.tenancy.models import Organisation
from tests.database import test_company_razorpay_postgresql as rp
from tests.database.test_commission_postgresql import pays, sell
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_money_links_merged_postgresql import linked, razorpay  # noqa: F401
from tests.database.test_money_to_collect_postgresql import days, owes
from tests.database.test_offer_orders_merged_postgresql import HALF, WHOLE, opened
from tests.database.test_whatsapp_budget_postgresql import postgres_harness  # noqa: F401

BOOK = "a" * 12


async def _others(here: World) -> dict[str, str]:
    """A second seller here, and the owner of another company with a desk of its own."""
    colleague = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
    stranger = await seed(here.setup.engine, role="owner")
    async with here.setup.sessions() as db, db.begin():
        db.add(
            Organisation(
                tenant_id=stranger.tenant_id,
                created_by_person_id=stranger.person_id,
                creation_command_id=uuid4(),
                domain_verification_token=uuid4().hex + uuid4().hex,
            )
        )
        mine = await db.get(LeadDeskSettings, here.tenant_id)
        assert mine is not None
        db.add(
            LeadDeskSettings(
                tenant_id=stranger.tenant_id,
                revision=1,
                config=dict(mine.config),
                updated_at=datetime.now(UTC),
            )
        )
    return {
        "a colleague": await _session(here.setup, colleague),
        "another company": await _session(here.setup, stranger),
    }


def ids(path: str, body: dict[str, Any]) -> list[str]:
    """The leads a write names, in its address or in what it says."""
    return [*path.split("/"), str(body.get("lead_id")), *map(str, body.get("lead_ids", ()))]


async def _all(here: World) -> Any:
    """Everything a write could touch: the leads, their histories, the settings, its audit."""
    async with here.setup.sessions() as db:
        leads = (
            await db.execute(
                select(Lead.id, Lead.tenant_id, Lead.stage, Lead.revision, Lead.pipeline_key)
                .add_columns(Lead.payload)
                .order_by(Lead.id)
            )
        ).all()
        config = (
            await db.execute(
                select(LeadDeskSettings.tenant_id, LeadDeskSettings.config).order_by(
                    LeadDeskSettings.tenant_id
                )
            )
        ).all()
        counts = [
            await db.scalar(select(func.count()).where(table.tenant_id == here.tenant_id))
            for table in (LeadEvent, AuditEvent)
        ]
    return [tuple(row) for row in leads], [tuple(row) for row in config], counts


def test_stale_tab_cannot_read_or_change_the_selected_company(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await opened(here, tmp_path, razorpay)
            here.as_admin()
            settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_say_http(
                here.setup.app,
                RouteContext(settings, here.setup.require_actor, here.setup.sessions),
            )
            before = await _all(here)
            stale = {**WRITE, "x-lead-desk-sender": f"{uuid4()}:{uuid4()}"}
            for method, path, body in (
                ("POST", "/razorpay/disconnect", None),
                ("PUT", "/money/commission", {"on": False}),
                ("POST", "/products", {"command_id": str(uuid4()), "name": "Pen", "prices": []}),
                ("GET", "/say", None),
            ):
                result = await here.client.request(
                    method, f"{BASE}{path}", json=body, headers=stale
                )
                assert result.status_code == 425, path
            assert await _all(here) == before

    run(exercise())


def test_who_may_not_write_changes_nothing(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await opened(here, tmp_path, razorpay)
            settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_lists_http(
                here.setup.app,
                RouteContext(settings, here.setup.require_actor, here.setup.sessions),
            )
            cookie = here.setup.settings.session_cookie_name

            async def send(method: str, path: str, body: dict[str, Any]) -> Any:
                return await here.client.request(
                    method, f"{BASE}{path}", json={**body}, headers=WRITE
                )

            # A sale with money on it, and an open lead that wants something.
            here.as_seller()
            won = await sell(here, "Fictional Asha", "+919811710001")
            here.as_admin()
            await owes(here, lead_id=won, amount=WHOLE, source="sale")
            sheet = await pays(here, won, HALF)
            due, pay = sheet["dues"][0]["due_id"], sheet["pays"][0]["pay_id"]
            await rp.link(here, won, 600)
            here.as_seller()
            keen = await here.add("Fictional Ravi", "+919811710002")
            here.as_admin()
            old = await linked(here, keen, 700)
            until = (datetime.now(UTC) + timedelta(days=3)).date().isoformat()
            offer = {"product_id": BOOK, "pieces": 5, "buyer": "Fictional Ravi", "until": until}

            def once(**body: Any) -> dict[str, Any]:
                return {"command_id": str(uuid4()), **body}

            agreed = {"channel": "call", "state": "yes", "how": "On the phone, call after 5"}
            by_lead: list[tuple[str, str, dict[str, Any]]] = [
                ("POST", f"/leads/{keen}/worth", once(amount=900)),
                ("POST", f"/leads/{keen}/permission", once(**agreed)),
                ("PUT", f"/products/leads/{keen}", once(wants=[{"product_id": BOOK, "pieces": 5}])),
                ("POST", f"/products/leads/{keen}/offers/check", once(**offer)),
                ("POST", f"/products/leads/{keen}/offers", once(**offer)),
                ("POST", f"/razorpay/leads/{keen}/links", once(amount=800)),
                ("POST", f"/razorpay/leads/{keen}/links/{old}/look", {}),
                ("POST", f"/razorpay/leads/{keen}/links/{old}/end", {}),
                ("PUT", f"/money/{won}/dues/{due}", once(amount=9000)),
                ("POST", f"/money/{won}/paid", once(amount=100)),
                ("POST", f"/money/{won}/promise", once(day=days(2).isoformat())),
                ("POST", f"/money/{won}/paid/{pay}/undo", once()),
                ("POST", f"/money/{won}/dues/{due}/off", once()),
                ("POST", f"/leads/{won}/refund", once(amount=1000)),
            ]
            person = here.seller.person_id
            by_manager: list[tuple[str, str, dict[str, Any]]] = [
                ("POST", "/lists/move/preview", {"lead_ids": [keen], "to": "partners"}),
                ("PUT", "/money/commission", {"repeat": "business"}),
                (
                    "POST",
                    "/money/commission/decide",
                    {"lead_id": won, "due_id": due, "person_id": str(person)},
                ),
                ("POST", "/money/commission/cost", {"lead_id": won, "due_id": due, "cost": 10}),
                (
                    "PUT",
                    f"/money/commission/{person}/rule",
                    {
                        "first_percent": 7,
                        "repeat_percent": 3,
                        "start": days(-30).isoformat(),
                        "pay_day": 5,
                    },
                ),
                ("PATCH", f"/products/{BOOK}", {"code": "QB-1"}),
                ("POST", "/products", once(name="Fictional Lamp", prices=[])),
                ("POST", "/lists/move", once(lead_ids=[keen], to="partners")),
            ]
            asking = {"on": True, "calls": "open"}
            assert (await send("PUT", "/permission", asking)).status_code == 200
            for lead in (won, keen):
                assert (await here.stored(lead)).owner_person_id == person
            others = await _others(here)
            # Everybody has the same two lists, so a move names one that is there for all.
            async with here.setup.sessions() as db, db.begin():
                for tenant_id in (await db.scalars(select(Organisation.tenant_id))).all():
                    for place, key in enumerate(("main", "partners")):
                        db.add(
                            LeadPipeline(
                                tenant_id=tenant_id,
                                key=key,
                                name=key.capitalize(),
                                position=place,
                                sources=[],
                                created_at=datetime.now(UTC),
                                updated_at=datetime.now(UTC),
                            )
                        )
            before = await _all(here)
            for who, session in others.items():
                here.client.cookies.set(cookie, session)
                # They have a desk of their own that opens, so what follows is about this lead.
                assert (await here.client.get(f"{BASE}/leads")).status_code == 200, who
                for method, path, body in (*by_lead, *by_manager):
                    if who == "another company" and not {won, keen} & set(ids(path, body)):
                        continue  # their own settings: they may
                    said = await send(method, path, body)
                    told = (who, path, said.status_code, said.text)
                    assert said.text != '{"detail":"Not Found"}', "no such address"
                    if who == "another company" and path.startswith("/lists/move"):
                        # A manager's move of their own, with an id they don't have in it.
                        assert said.status_code in (200, 404), told
                        assert said.status_code == 404 or not said.json().get("moved"), told
                        assert said.status_code == 404 or not said.json().get("move"), told
                    elif who == "another company" and "/commission/" in path:
                        # Looked for among their own orders only, where nothing waits.
                        assert said.status_code in (403, 404, 409), told
                    else:
                        assert said.status_code in (403, 404), told
                    for word in ("Asha", "Ravi", "9198117", "9950"):
                        assert word not in said.text, (who, path)
            assert await _all(here) == before

            # The very same, from those who may. Three are heard and answered with where the
            # money stands now, after what was done before them.
            stands = ("/off", "/commission/decide", "/commission/cost")
            for method, path, body in (*by_lead, *by_manager):
                if (method, path, body) in by_manager:
                    here.as_admin()
                else:
                    here.as_seller()
                said = await send(method, path, body)
                if said.status_code == 403:
                    here.as_admin()  # what only a manager may do here
                    said = await send(method, path, body)
                fine = (200, 201, 409) if path.endswith(stands) else (200, 201)
                assert said.status_code in fine, (path, said.status_code, said.text)

    run(exercise())
