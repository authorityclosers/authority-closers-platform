"""Confirmed payments on PostgreSQL (owner, 19 Dec 2026): Won can need money that really
arrived.

Razorpay's signed webhook confirms a payment, finds its lead and marks it Won; a wrong
signature, a repeat, a test payment or an unfinished one changes nothing. What an app says
was paid only waits, and no key can confirm it. Under the rule, Won is refused to apps (or
everyone) until the money is there, on every path. Fictional people and payments only.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import func, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.integrations import lead_imports
from ac_platform.integrations.api_http import install_integrations_api
from ac_platform.integrations.http import install_integrations_http
from ac_platform.lead_desk import deletion
from ac_platform.lead_desk.journey.http import install_journey_http
from ac_platform.lead_desk.models import Lead, LeadDealAmount
from ac_platform.lead_desk.payments.http import install as install_payments
from ac_platform.lead_desk.payments.models import LeadPayment
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _organisation

WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
DESK = "/v1/lead-desk"
PAY = f"{DESK}/payments"


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


@asynccontextmanager
async def _world(harness: Any, tmp_path: Path, monkeypatch: Any) -> AsyncIterator[Any]:
    monkeypatch.setenv("AC_LEAD_DESK_TOKEN_KEY", base64.b64encode(b"k" * 32).decode())
    setup = await _setup(harness, tmp_path)
    try:
        await _organisation(setup)
        context = RouteContext(setup.settings, setup.require_actor, setup.sessions)
        install_integrations_http(setup.app, context)
        install_integrations_api(setup.app, context)
        desk_context = RouteContext(
            setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()}),
            setup.require_actor,
            setup.sessions,
        )
        install_journey_http(setup.app, desk_context)
        install_payments(setup.app, desk_context)
        transport = httpx.ASGITransport(app=setup.app)
        async with (
            httpx.AsyncClient(transport=transport, base_url=ORIGIN) as person,
            httpx.AsyncClient(transport=transport, base_url=ORIGIN) as app,
        ):
            person.cookies.set(setup.settings.session_cookie_name, setup.token)
            made = await person.post(
                "/v1/sales-xray/integrations/keys",
                headers=WRITE,
                json={
                    "name": "Fictional sales bot",
                    "scopes": ["leads:read", "leads:write", "leads:stage", "payments:write"],
                },
            )
            assert made.status_code == 200, made.text
            switch = (await person.get(f"{DESK}/ai-writes")).json()
            on = await person.put(
                f"{DESK}/ai-writes",
                headers=WRITE,
                json={
                    "expected_revision": switch["revision"],
                    "paused": False,
                    "note": True,
                    "task": True,
                    "outcome": True,
                    "stage": True,
                },
            )
            assert on.status_code == 200, on.text
            app.headers["Authorization"] = f"Bearer {made.json()['key']}"
            yield World(setup, person, app)
    finally:
        await setup.engine.dispose()


class World:
    def __init__(self, setup: Any, person: httpx.AsyncClient, app: httpx.AsyncClient) -> None:
        self.setup, self.person, self.app = setup, person, app

    async def lead(self, name: str, **fields: Any) -> str:
        added = await self.app.post("/v1/api/leads", json={"name": name, **fields})
        assert added.status_code == 201, added.text
        return str(added.json()["id"])

    async def stored(self, lead: str) -> Any:
        async with self.setup.sessions() as db:
            return await db.get(Lead, UUID(lead))

    async def worth(self, lead: str) -> int | None:
        async with self.setup.sessions() as db:
            return cast(
                "int | None",
                await db.scalar(
                    select(LeadDealAmount.amount)
                    .where(LeadDealAmount.lead_id == UUID(lead))
                    .order_by(LeadDealAmount.created_at.desc())
                    .limit(1)
                ),
            )

    async def payments(self) -> int:
        async with self.setup.sessions() as db:
            return await db.scalar(select(func.count()).select_from(LeadPayment)) or 0

    async def rules(self, **chosen: Any) -> Any:
        now = (await self.person.get(f"{PAY}/settings")).json()
        saved = await self.person.put(
            f"{PAY}/settings",
            headers=WRITE,
            json={
                "expected_revision": now["revision"],
                "won_needs": now["won_needs"],
                "auto_won": now["auto_won"],
                "min_amount": now["min_amount"],
                **chosen,
            },
        )
        assert saved.status_code == 200, saved.text
        return saved.json()

    async def connect(self, mode: str = "live") -> Any:
        made = await self.person.post(f"{PAY}/razorpay", headers=WRITE, json={"mode": mode})
        assert made.status_code == 200, made.text
        return SimpleNamespace(
            path=httpx.URL(made.json()["account"]["url"]).path,
            id=made.json()["account"]["account_id"],
            secret=made.json()["secret"],
        )

    async def hook(self, account: Any, *, secret: str | None = None, **payment: Any) -> Any:
        link = payment.pop("link", None)
        payload: dict[str, Any] = {
            "payment": {
                "entity": {
                    "id": "pay_Fictional0001",
                    "amount": 19900,
                    "currency": "INR",
                    "status": "captured",
                    "method": "upi",
                    "amount_refunded": 0,
                    "contact": None,
                    "email": "void@razorpay.com",
                    "notes": [],
                    "acquirer_data": {"rrn": None},
                    "created_at": int(datetime.now(UTC).timestamp()) - 60,
                    **payment,
                }
            }
        }
        if link is not None:
            payload["payment_link"] = {"entity": {"reference_id": link, "notes": []}}
        raw = json.dumps({"account_id": "acc_Fictional0001", "payload": payload}).encode()
        sign = hmac.new((secret or account.secret).encode(), raw, hashlib.sha256).hexdigest()
        # Razorpay has no session and no origin: the bare app client, without its key.
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.setup.app), base_url=ORIGIN
        ) as outside:
            return await outside.post(
                account.path, content=raw, headers={"X-Razorpay-Signature": sign}
            )

    async def won(self, lead: str, request: str, **more: Any) -> Any:
        return await self.app.post(
            f"/v1/api/leads/{lead}/stage",
            json={"step": "won", "reason": "Bought it", "request_id": request, **more},
        )


def test_razorpay_confirms_finds_the_lead_and_marks_it_won_once(
    postgres_harness: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    async def exercise() -> None:
        async with _world(postgres_harness, tmp_path, monkeypatch) as here:
            by_id = await here.lead("Ravi Fictional", phone="+919876500001")
            by_ref = await here.lead("Asha Fictional", external_id="ORDER-77")
            by_phone = await here.lead("Meera Fictional", phone="+919876500003")
            account = await here.connect()
            settings = (await here.person.get(f"{PAY}/settings")).json()
            assert settings["accounts"][0]["last_event_at"] is None
            assert account.secret not in json.dumps(settings)
            await here.rules(won_needs="apps", auto_won=True)

            # Not Razorpay: nothing is kept, nothing moves.
            forged = await here.hook(account, secret="guess", notes={"lead_id": by_id})  # noqa: S106
            assert forged.status_code == 400 and await here.payments() == 0
            # Money that hasn't arrived isn't a payment.
            for status in ("authorized", "failed"):
                assert (
                    await here.hook(account, status=status, notes={"lead_id": by_id})
                ).status_code == 200
            assert await here.payments() == 0 and (await here.stored(by_id)).stage == "new"

            paid = {"notes": {"lead_id": by_id}, "contact": "+919876500003"}
            assert (await here.hook(account, **paid)).status_code == 200
            assert (await here.stored(by_id)).stage == "won"
            assert (await here.stored(by_phone)).stage == "new"  # its name beats the phone
            assert await here.worth(by_id) == 199
            # Razorpay sends the same payment in several events, and again.
            for _ in range(2):
                assert (await here.hook(account, **paid)).status_code == 200
            assert await here.payments() == 1
            detail = (await here.person.get(f"{DESK}/leads/{by_id}")).json()
            # The phone apps leave out what a payment wrote, so each such line says so.
            told = [item for item in detail["events"] if "pay_Fictional0001" in json.dumps(item)]
            assert told and all(item["payment"] for item in told)

            await here.hook(account, id="pay_Fictional0002", link="ORDER-77")
            assert (await here.stored(by_ref)).stage == "won"
            await here.hook(account, id="pay_Fictional0003", contact="+919876500003")
            assert (await here.stored(by_phone)).stage == "won"

            # A refund is said, and the lead stays where a person can decide.
            back = await here.hook(account, **{**paid, "amount_refunded": 19900})
            assert back.status_code == 200
            money = (await here.app.get(f"/v1/api/payments?lead_id={by_id}")).json()
            assert money["paid"] is False and money["rows"][0]["refunded_minor"] == 19900
            assert (await here.stored(by_id)).stage == "won"

            # Nobody's: it waits for a manager, who says whose it is.
            lost = await here.lead("Kiran Fictional")
            await here.hook(account, id="pay_Fictional0004", contact="+919876509999")
            page = (await here.person.get(f"{PAY}?view=no_lead")).json()
            assert page["no_lead"] == 1 and page["payments"][0]["payer"] == "•••• 9999"
            linked = await here.person.post(
                f"{PAY}/{page['payments'][0]['payment_id']}/lead",
                headers=WRITE,
                json={"lead_id": lost},
            )
            assert linked.status_code == 200, linked.text
            assert (await here.stored(lost)).stage == "won"

            # Disconnected, or connected again: the old address stops.
            fresh = await here.connect()
            assert (await here.hook(account, id="pay_Fictional0005")).status_code == 404
            assert (await here.hook(fresh, id="pay_Fictional0005")).status_code == 200
            gone = await here.person.delete(f"{PAY}/razorpay/{fresh.id}", headers=WRITE)
            assert gone.status_code == 204
            assert (await here.hook(fresh, id="pay_Fictional0006")).status_code == 404

    run(exercise())


def test_an_app_cannot_mark_won_or_confirm_money_by_itself(
    postgres_harness: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    async def exercise() -> None:
        async with _world(postgres_harness, tmp_path, monkeypatch) as here:
            lead = await here.lead("Ravi Fictional", phone="+919876500001")
            # Until an owner chooses, an owner's key closes as before.
            free = await here.lead("Asha Fictional")
            assert (await here.won(free, "req-free-01", amount=500)).status_code == 200

            await here.rules(won_needs="apps", auto_won=False)
            for more in ({"amount": 199}, {"amount": 199, "preview": True}, {}):
                refused = await here.won(lead, f"req-no-{len(more)}00", **more)
                assert refused.status_code == 422, refused.text
                assert refused.json()["error"]["code"] == "payment_missing"
            said = {
                "amount": "199",
                "reference": "4351 0000 0001",
                "request_id": "req-paid-01",
            }
            first = await here.app.post(f"/v1/api/leads/{lead}/payments", json=said)
            assert first.status_code == 201, first.text
            assert first.json()["status"] == "waiting" and first.json()["confirmed_by"] is None
            again = await here.app.post(f"/v1/api/leads/{lead}/payments", json=said)
            assert again.status_code == 200 and again.json()["replayed"] is True
            # The same bank reference never pays for a second lead.
            other = await here.lead("Meera Fictional")
            twice = await here.app.post(
                f"/v1/api/leads/{other}/payments", json={**said, "request_id": "req-paid-02"}
            )
            assert twice.status_code == 409
            still = await here.won(lead, "req-no-900", amount=199)
            assert still.json()["error"]["code"] == "payment_missing"
            # No key reaches the decision or the settings.
            payment = first.json()["payment_id"]
            for path in (f"{PAY}/{payment}/decision", f"{PAY}/razorpay"):
                locked = await here.app.post(path, headers=WRITE, json={"decision": "confirm"})
                assert locked.status_code in (401, 403, 422), locked.text
            assert (await here.stored(lead)).stage == "new"

            # A manager saw the money: now the app may say Won, for no more than came.
            yes = await here.person.post(
                f"{PAY}/{payment}/decision", headers=WRITE, json={"decision": "confirm"}
            )
            assert yes.status_code == 200 and yes.json()["confirmed_by"] == "person"
            assert (await here.stored(lead)).stage == "new"  # auto_won is off
            more_than = await here.won(lead, "req-no-901", amount=5000)
            assert more_than.json()["error"]["code"] == "payment_missing"
            won = await here.won(lead, "req-yes-01")
            assert won.status_code == 200, won.text
            assert await here.worth(lead) == 199

            # An app's import can't put a lead in Won either; it arrives, and the report says.
            job = await here.app.post(
                "/v1/api/leads/imports",
                headers={"Idempotency-Key": "fictional-won-1"},
                json={"leads": [{"name": "Back Door", "phone": "+919876500055", "stage": "Won"}]},
            )
            assert job.status_code == 202, job.text
            while await lead_imports.process_next(here.setup.sessions, app_url=ORIGIN):
                pass
            async with here.setup.sessions() as db:
                stage = await db.scalar(select(Lead.stage).where(Lead.phone == "+919876500055"))
            assert stage == "new"

    run(exercise())


def test_everyone_waits_when_the_workspace_says_so(
    postgres_harness: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    async def exercise() -> None:
        async with _world(postgres_harness, tmp_path, monkeypatch) as here:
            lead = await here.lead("Ravi Fictional")
            await here.rules(won_needs="everyone", auto_won=True, min_amount=500)
            detail = (await here.person.get(f"{DESK}/leads/{lead}")).json()
            assert detail["payments"]["won_locked"] is True

            async def person_won() -> Any:
                row = await here.stored(lead)
                return await here.person.post(
                    f"{DESK}/leads/{lead}/stage",
                    headers=WRITE,
                    json={
                        "commandId": str(uuid4()),
                        "expectedRevision": row.revision,
                        "step": "won",
                        "amount": 900,
                        "via": "sheet",
                    },
                )

            refused = await person_won()
            assert refused.status_code == 422 and "confirmed payment" in refused.text
            # A token below what counts as a sale is kept, and isn't one yet.
            token = {"command_id": str(uuid4()), "amount": "199.50", "method": "cash"}
            kept = await here.person.post(f"{PAY}/leads/{lead}", headers=WRITE, json=token)
            assert kept.status_code == 200, kept.text
            assert kept.json()["received"] == "199.50" and kept.json()["won_locked"] is True
            assert (await here.stored(lead)).stage == "new"
            rest = {"command_id": str(uuid4()), "amount": "400", "method": "bank"}
            await here.person.post(f"{PAY}/leads/{lead}", headers=WRITE, json=rest)
            assert (await here.stored(lead)).stage == "won"
            assert await here.worth(lead) == 599

            # A seller's own entry waits, and they can't decide it.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == here.setup.state.person_id)
                    .values(role="member")
                )
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(
                        owner_person_id=here.setup.state.person_id, assigned_at=datetime.now(UTC)
                    )
                )
            mine = {"command_id": str(uuid4()), "amount": "100", "reference": "UTR0000001"}
            waiting = await here.person.post(f"{PAY}/leads/{lead}", headers=WRITE, json=mine)
            assert waiting.status_code == 200, waiting.text
            row = next(r for r in waiting.json()["rows"] if r["status"] == "waiting")
            assert row["can_decide"] is False
            no = await here.person.post(
                f"{PAY}/{row['payment_id']}/decision", headers=WRITE, json={"decision": "confirm"}
            )
            assert no.status_code == 403
            assert (await here.person.get(PAY)).status_code == 403

    run(exercise())


def test_razorpay_proves_what_an_app_said_and_tests_never_count(
    postgres_harness: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    async def exercise() -> None:
        async with _world(postgres_harness, tmp_path, monkeypatch) as here:
            lead = await here.lead("Ravi Fictional")
            await here.rules(won_needs="apps", auto_won=True)
            testing = await here.connect("test")
            await here.hook(testing, id="pay_FictionalTest1", notes={"lead_id": lead})
            money = (await here.app.get(f"/v1/api/payments?lead_id={lead}")).json()
            assert money["rows"][0]["test"] is True and money["paid"] is False
            assert (await here.stored(lead)).stage == "new"

            live = await here.connect("live")
            said = {"amount": "199", "reference": "435100000009", "request_id": "req-paid-09"}
            assert (
                await here.app.post(f"/v1/api/leads/{lead}/payments", json=said)
            ).status_code == 201
            proof = {"id": "pay_FictionalLive1", "acquirer_data": {"rrn": "435100000009"}}
            assert (await here.hook(live, **proof)).status_code == 200
            assert (await here.stored(lead)).stage == "won"
            rows = (await here.app.get(f"/v1/api/payments?lead_id={lead}")).json()["rows"]
            assert len(rows) == 2  # the test, and one real payment
            assert {row["confirmed_by"] for row in rows} == {"razorpay"}

            # A second order from a buyer already Won, told by Razorpay's own id: it adds up,
            # and what Razorpay then says is that same payment.
            more = {"amount": "199", "reference": "pay_FictionalMore1", "request_id": "req-paid-m1"}
            sent = await here.app.post(f"/v1/api/leads/{lead}/payments", json=more)
            assert sent.status_code == 201 and sent.json()["status"] == "waiting"
            again = {"id": "pay_FictionalMore1", "acquirer_data": {"rrn": "435100000077"}}
            assert (await here.hook(live, **again)).status_code == 200
            money = (await here.app.get(f"/v1/api/payments?lead_id={lead}")).json()
            assert money["received_minor"] == 39800 and money["waiting"] == 0
            assert len(money["rows"]) == 3

            # Razorpay first, then the buyer sends the reference: the same one payment.
            later = await here.lead("Asha Fictional")
            await here.hook(live, id="pay_FictionalLive2", acquirer_data={"rrn": "435100000010"})
            told = await here.app.post(
                f"/v1/api/leads/{later}/payments",
                json={"amount": "199", "reference": "435100000010", "request_id": "req-paid-10"},
            )
            assert told.status_code == 201, told.text
            assert told.json()["confirmed_by"] == "razorpay"
            assert (await here.stored(later)).stage == "won"
            # A wrong amount is never joined to Razorpay's payment.
            await here.hook(live, id="pay_FictionalLive3", acquirer_data={"rrn": "435100000011"})
            wrong = await here.app.post(
                f"/v1/api/leads/{later}/payments",
                json={"amount": "999", "reference": "435100000011", "request_id": "req-paid-11"},
            )
            assert wrong.status_code == 409

    run(exercise())


def test_deleting_a_lead_forgets_who_paid_even_where_no_lead_was_found(
    postgres_harness: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    async def exercise() -> None:
        async with _world(postgres_harness, tmp_path, monkeypatch) as here:
            account = await here.connect()
            # They paid first and became leads later, so each payment still has no lead.
            await here.hook(account, id="pay_Early1", contact="+919876500011")
            await here.hook(account, id="pay_Early2", email="Meera@Fictional.example")
            await here.hook(account, id="pay_Other1", contact="+919876500099")
            await here.hook(
                account, id="pay_Shared1", contact="+919876500098", email="family@fictional.example"
            )
            ravi = await here.lead(
                "Ravi Fictional", phone="+919876500011", email="family@fictional.example"
            )
            meera = await here.lead("Meera Fictional", email="meera@fictional.example")
            asha = await here.lead(
                "Asha Fictional", phone="+919876500013", email="Family@fictional.example"
            )
            await here.hook(
                account, id="pay_Linked1", notes={"lead_id": ravi}, contact="+919876500012"
            )

            async def remove(*leads: str) -> int:
                async with here.setup.sessions() as db, db.begin():
                    tenant = (await db.get(Lead, UUID(leads[0]))).tenant_id
                    ids = [UUID(lead) for lead in leads]
                    gone = await deletion.remove(db, tenant, ids, datetime.now(UTC))
                    return gone.emptied["payments"]

            async def payers() -> dict[str, tuple[str | None, str | None]]:
                async with here.setup.sessions() as db:
                    rows = (await db.scalars(select(LeadPayment))).all()
                    assert all(row.amount_minor == 19900 for row in rows)  # the money stays
                    return {
                        str(row.provider_payment_id): (row.payer_phone, row.payer_email)
                        for row in rows
                    }

            assert await remove(ravi, meera) == 3
            left = await payers()
            assert left["pay_Early1"] == left["pay_Early2"] == left["pay_Linked1"] == (None, None)
            # Someone else's stays; so does one whose email another lead still has, until that
            # lead goes too.
            assert left["pay_Other1"] == ("+919876500099", None)
            assert left["pay_Shared1"] == ("+919876500098", "family@fictional.example")
            assert await remove(asha) == 1
            assert (await payers())["pay_Shared1"] == (None, None)
            # The same event again never brings the person back.
            await here.hook(account, id="pay_Early1", contact="+919876500011")
            assert (await payers())["pay_Early1"] == (None, None)

    run(exercise())
