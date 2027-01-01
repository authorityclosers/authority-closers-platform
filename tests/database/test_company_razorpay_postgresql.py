"""A company's own Razorpay on PostgreSQL, against a made-up Razorpay: keys kept sealed, a link
for a lead, paid means Won with its true amount, money back takes it back, and each message
counts once however and whenever it comes. Made-up people, keys and amounts."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.lead_desk.models import Lead, LeadDealAmount, LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.money.http import install_money_http
from ac_platform.lead_desk.razorpay.http import install_company_razorpay_http
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world
from tests.database.test_products_postgresql import install as install_products

PAY = f"{BASE}/razorpay"
KEY_ID, KEY_SECRET = "rzp_live_FICTIONAL0001", "fictional-key-secret"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


@pytest.fixture(autouse=True)
def seal(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AC_INTEGRATIONS_SEAL_KEY", base64.urlsafe_b64encode(b"f" * 32).decode())


class Razorpay:
    """It keeps links and payments as the real one does, and signs what it sends."""

    def __init__(self) -> None:
        self.links: dict[str, dict[str, Any]] = {}
        self.payments: dict[str, dict[str, Any]] = {}
        self.refunds: dict[str, list[dict[str, Any]]] = {}
        self.made = 0
        self.down = False
        self.http = httpx.AsyncClient(transport=httpx.MockTransport(self.answer))

    def answer(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            return httpx.Response(503, json={})
        wanted = base64.b64encode(f"{KEY_ID}:{KEY_SECRET}".encode()).decode()
        test = base64.b64encode(f"rzp_test_FICTIONAL0002:{KEY_SECRET}".encode()).decode()
        if request.headers["authorization"] not in (f"Basic {wanted}", f"Basic {test}"):
            return httpx.Response(401, json={"error": {"description": "Authentication failed"}})
        path = request.url.path.removeprefix("/v1")
        if request.method == "POST" and path == "/payment_links":
            body = json.loads(request.content)
            assert body["notify"] == {"sms": False, "email": False}
            if any(one["reference_id"] == body["reference_id"] for one in self.links.values()):
                words = "payment link with given reference_id already exists"
                return httpx.Response(400, json={"error": {"description": words}})
            self.made += 1
            link_id = f"plink_Fictional{self.made:04d}"
            self.links[link_id] = {
                **body,
                "id": link_id,
                "short_url": f"https://rzp.example/i/{self.made}",
                "status": "created",
                "payments": None,
            }
            return httpx.Response(200, json=self.links[link_id])
        if path == "/payment_links":
            asked = request.url.params.get("reference_id")
            found = [one for one in self.links.values() if one["reference_id"] == asked]
            return httpx.Response(200, json={"payment_links": found})
        if path.endswith("/cancel"):
            one = self.links[path.split("/")[2]]
            if one["status"] == "paid":
                return httpx.Response(400, json={"error": {"description": "already paid"}})
            one["status"] = "cancelled"
            return httpx.Response(200, json=one)
        if path.endswith("/refunds"):
            return httpx.Response(200, json={"items": self.refunds.get(path.split("/")[2], [])})
        store = self.links if path.startswith("/payment_links/") else self.payments
        found_one = store.get(path.split("/")[2])
        return httpx.Response(200 if found_one else 404, json=found_one or {"error": {}})

    def pay(self, link_id: str, amount: int | None = None, currency: str = "INR") -> dict[str, Any]:
        """The customer pays; returns the message Razorpay sends."""
        link = self.links[link_id]
        payment = {
            "id": f"pay_Fictional{len(self.payments):04d}",
            "amount": amount or link["amount"],
            "amount_refunded": 0,
            "currency": currency,
            "status": "captured",
        }
        self.payments[payment["id"]] = payment
        link["payments"] = [
            *(link["payments"] or []),
            {"payment_id": payment["id"], "amount": payment["amount"], "status": "captured"},
        ]
        came = sum(one["amount"] for one in link["payments"])
        link["status"] = "paid" if came >= link["amount"] else "partially_paid"
        return self.message(f"payment_link.{link['status']}", payment_link=link, payment=payment)

    def refund(self, payment_id: str, amount: int, status: str = "processed") -> dict[str, Any]:
        """Money goes back. One that is only asked for is in the payment's sum already."""
        payment = self.payments[payment_id]
        if status != "failed":
            payment["amount_refunded"] += amount
        refund = {
            "id": f"rfnd_{uuid4().hex[:14]}",
            "amount": amount,
            "payment_id": payment_id,
            "status": status,
        }
        self.refunds.setdefault(payment_id, []).append(refund)
        event = "refund.created" if status == "pending" else f"refund.{status}"
        return self.message(event, refund=refund, payment=payment)

    @staticmethod
    def message(event: str, **parts: Any) -> dict[str, Any]:
        said = {
            "entity": "event",
            "event": event,
            "payload": {name: {"entity": dict(one)} for name, one in parts.items()},
        }
        return json.loads(json.dumps(said))


def install(here: World, razorpay: Razorpay) -> None:
    settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    context = RouteContext(settings, here.setup.require_actor, here.setup.sessions)
    install_company_razorpay_http(here.setup.app, context, http=razorpay.http)
    install_money_http(here.setup.app, context)


async def ask(here: World, method: str, path: str = "", status: int = 200, **body: Any) -> Any:
    answer = await here.client.request(method, f"{PAY}{path}", json=body or None, headers=WRITE)
    assert answer.status_code == status, answer.text
    return answer.json()


class Hook:
    def __init__(self, here: World, address: str, secret: str) -> None:
        self.here, self.secret = here, secret
        self.path = "/v1" + address.split("/v1", 1)[1]

    async def send(
        self, message: dict[str, Any], *, event_id: str | None = None, secret: str | None = None
    ) -> httpx.Response:
        raw = json.dumps(message).encode()
        key = (secret or self.secret).encode()
        return await self.here.client.post(
            self.path,
            content=raw,
            headers={
                "x-razorpay-signature": hmac.new(key, raw, hashlib.sha256).hexdigest(),
                "x-razorpay-event-id": event_id or f"evt_{uuid4().hex}",
            },
        )

    async def says(self, message: dict[str, Any], **more: Any) -> str:
        answer = await self.send(message, **more)
        assert answer.status_code == 200, answer.text
        return str(answer.json()["status"])


async def connected(here: World, key_id: str = KEY_ID) -> Hook:
    here.as_admin()
    made = await ask(here, "POST", "/connect", key_id=key_id, key_secret=KEY_SECRET)
    here.as_seller()
    return Hook(here, made["account"]["webhook"], made["secret"])


async def link(here: World, lead: str, amount: int, **more: Any) -> Any:
    return await ask(
        here,
        "POST",
        f"/leads/{lead}/links",
        201,
        **{"command_id": str(uuid4()), "amount": amount, **more},
    )


async def money(here: World, lead: str) -> tuple[str, int | None]:
    found = await here.detail(lead)
    return found["lead"]["stage"], found["won_amount"]


def test_keys_are_tried_sealed_and_put_away(
    postgres_harness: Any, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("DEBUG")

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            lead = await here.add("Fictional Asha", "+919811100051")
            off = await ask(here, "GET")
            assert off["account"]["connected"] is False and off["account"]["can_change"] is False
            assert "sales" not in await here.detail(lead)
            keys = {"key_id": KEY_ID, "key_secret": KEY_SECRET}
            await ask(here, "POST", "/connect", 403, **keys)
            first = await ask(
                here, "POST", f"/leads/{lead}/links", 409, command_id=str(uuid4()), amount=5
            )
            assert first["detail"] == "Connect Razorpay first."

            here.as_admin()
            await ask(here, "POST", "/connect", 422, key_id="nonsense", key_secret=KEY_SECRET)
            wrong = await ask(here, "POST", "/connect", 409, key_id=KEY_ID, key_secret="x" * 20)
            assert "didn't accept" in wrong["detail"]
            made = await ask(here, "POST", "/connect", **keys)
            assert made["account"]["key"] == "rzp_live_…0001" and made["account"]["test"] is False
            assert made["secret"] and made["secret"] not in json.dumps(made["account"])

            # Nothing that opens anything stands in the settings or in an answer.
            async with here.setup.sessions() as db:
                row = await db.get(LeadDeskSettings, here.tenant_id)
                kept = json.dumps(row.config)
                rows = (await db.scalars(select(IntegrationSecret))).all()
            assert KEY_SECRET not in kept and made["secret"] not in kept
            assert all(KEY_SECRET not in one.sealed for one in rows)
            assert {one.purpose for one in rows} == {"partner_key", "webhook_signing"}

            # New keys keep the address of the messages and its secret.
            again = await ask(here, "POST", "/connect", **keys)
            assert again["secret"] is None
            assert again["account"]["webhook"] == made["account"]["webhook"]
            # Neither key nor secret is said again, by any answer.
            page = await here.client.get(PAY)
            assert KEY_SECRET not in page.text and made["secret"] not in page.text
            here.as_seller()
            seen = await ask(here, "GET")
            assert seen["account"]["connected"] and seen["account"]["webhook"] is None
            await ask(here, "POST", "/hook", 403)
            here.as_admin()
            gone = await ask(here, "POST", "/disconnect")
            assert gone["account"]["connected"] is False
            async with here.setup.sessions() as db:
                open_keys = await db.scalar(
                    select(func.count()).where(
                        IntegrationSecret.purpose == "partner_key",
                        IntegrationSecret.retired_at.is_(None),
                    )
                )
            assert open_keys == 0
            # A key that is too long to be one is refused in our words, without it.
            long = await here.client.post(
                f"{PAY}/connect",
                json={"key_id": KEY_ID, "key_secret": KEY_SECRET * 20},
                headers=WRITE,
            )
            assert long.status_code == 422 and KEY_SECRET not in long.text
            assert KEY_SECRET not in caplog.text and made["secret"] not in caplog.text

    run(exercise())


def test_a_lost_secret_is_made_anew(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            old = await connected(here)
            lead = await here.add("Fictional Farah", "+919811100061")
            one, two = await link(here, lead, 100), await link(here, lead, 200)
            here.as_admin()
            made = await ask(here, "POST", "/hook")
            new = Hook(here, made["account"]["webhook"], made["secret"])
            assert new.path != old.path and new.secret != old.secret
            # New keys in between keep both addresses.
            await ask(here, "POST", "/connect", key_id=KEY_ID, key_secret=KEY_SECRET)
            # Until Razorpay is told the new address, the old one works on.
            assert await old.says(razorpay.pay(one["link_id"])) == "paid"
            message = razorpay.pay(two["link_id"])
            mixed = Hook(here, made["account"]["webhook"], old.secret)
            assert (await mixed.send(message)).status_code == 401
            assert await new.says(message) == "paid"
            here.as_seller()
            assert await money(here, lead) == ("won", 300)
            # Heard at the new one, the old one is put away.
            assert (await old.send(message)).status_code == 401
            assert await new.says(message) == "paid"
            assert await money(here, lead) == ("won", 300)

    run(exercise())


def test_a_message_reaches_only_its_own_company(postgres_harness: Any, tmp_path: Path) -> None:
    """Two companies on one server, each with its own Razorpay and its own secret."""

    for name in ("a", "b"):
        (tmp_path / name).mkdir()

    async def exercise() -> None:
        async with (
            world(postgres_harness, tmp_path / "a") as ours,
            world(postgres_harness, tmp_path / "b") as theirs,
        ):
            razorpay, other = Razorpay(), Razorpay()
            install(ours, razorpay)
            install(theirs, other)
            assert ours.tenant_id != theirs.tenant_id
            hook, their_hook = await connected(ours), await connected(theirs)
            lead = await ours.add("Fictional Ours", "+919811100062")
            # The same phone number and, by chance, the same link id at both.
            twin = await theirs.add("Fictional Theirs", "+919811100062")
            made = await link(ours, lead, 1200)
            message = razorpay.pay(made["link_id"])

            # Their secret opens nothing at our address, nor ours at theirs.
            assert (await hook.send(message, secret=their_hook.secret)).status_code == 401
            assert (await their_hook.send(message, secret=hook.secret)).status_code == 401
            # Signed rightly for them, it is about no link of theirs.
            assert await their_hook.says(message, event_id="evt_same") == "other"
            assert (await money(ours, lead))[0] != "won"

            twins = await link(theirs, twin, 900)
            assert twins["link_id"] == made["link_id"]
            # The same event id at another company doesn't use ours up.
            assert await hook.says(message, event_id="evt_same") == "paid"
            assert await money(ours, lead) == ("won", 1200)
            assert (await money(theirs, twin))[0] != "won"
            assert await their_hook.says(other.pay(twins["link_id"])) == "paid"
            assert await money(theirs, twin) == ("won", 900)

            # Money back at one of them leaves the other's sale, by the same payment id.
            payment = message["payload"]["payment"]["entity"]["id"]
            assert payment in other.payments
            await hook.says(razorpay.refund(payment, 120000))
            assert (await money(ours, lead))[0] != "won"
            assert await money(theirs, twin) == ("won", 900)
            # Nobody looks at or ends a link through another company's session.
            await ask(theirs, "POST", f"/leads/{lead}/links/{made['link_id']}/look", 404)

    run(exercise())


def test_two_messages_of_one_payment_at_once_count_once(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """The same payment under different event ids, at the same moment, with a look between."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Gita", "+919811100063")
            made = await link(here, lead, 2500)
            message = razorpay.pay(made["link_id"])
            look = f"/leads/{lead}/links/{made['link_id']}/look"
            await asyncio.gather(*(hook.says(message) for _ in range(5)), ask(here, "POST", look))
            assert await money(here, lead) == ("won", 2500)
            async with here.setup.sessions() as db:
                amounts = await db.scalar(
                    select(func.count()).where(LeadDealAmount.lead_id == UUID(lead))
                )
            assert amounts == 1
            # Changed on its way, the signature no longer fits.
            raw = json.dumps(message).encode()
            signature = hmac.new(hook.secret.encode(), raw, hashlib.sha256).hexdigest()
            for body, said in ((raw + b" ", signature), (raw, ""), (raw, signature[:-1] + "x")):
                answer = await here.client.post(
                    hook.path, content=body, headers={"x-razorpay-signature": said}
                )
                assert answer.status_code == 401

    run(exercise())


def test_payment_link_retries_stay_with_the_original_lead_and_company(
    postgres_harness: Any, tmp_path: Path
) -> None:
    for name in ("a", "b"):
        (tmp_path / name).mkdir()

    async def exercise() -> None:
        async with (
            world(postgres_harness, tmp_path / "a") as ours,
            world(postgres_harness, tmp_path / "b") as theirs,
        ):
            merchant = Razorpay()
            install(ours, merchant)
            install(theirs, merchant)
            await connected(ours)
            await connected(theirs)
            first = await ours.add("Fictional One", "+919811100081")
            second = await ours.add("Fictional Two", "+919811100082")
            other = await theirs.add("Fictional Three", "+919811100083")
            command = {"command_id": str(uuid4()), "amount": 700}
            made = await link(ours, first, **command)
            await ask(ours, "POST", f"/leads/{second}/links", 409, **command)
            different = await link(theirs, other, **command)
            assert different["link_id"] != made["link_id"]
            assert merchant.made == 2
            # An existing provider reference alone is not enough to recover a link.
            original = merchant.links[made["link_id"]]
            original["notes"] = {"lead": second}
            await ask(ours, "POST", f"/leads/{first}/links", 409, **command)
            assert original["status"] == "created"
            original["notes"] = {"lead": first}
            assert (await link(ours, first, **command))["link_id"] == made["link_id"]

    run(exercise())


def test_a_paid_link_wins_the_lead_once(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Asha", "+919811100052")
            command = {"command_id": str(uuid4()), "words": "Two lamps"}
            made = await link(here, lead, 1500, **command)
            assert made["message"] == "Two lamps: ₹1,500\nhttps://rzp.example/i/1"
            assert (await link(here, lead, 1500, **command))["link_id"] == made["link_id"]
            assert razorpay.made == 1
            assert razorpay.links[made["link_id"]]["amount"] == 150000

            message = razorpay.pay(made["link_id"])
            forged = await hook.send(message, secret="somebody else's secret")  # noqa: S106
            assert forged.status_code == 401
            other = await here.client.post(
                f"{PAY}/{uuid4()}/webhook", content=b"{}", headers={"x-razorpay-signature": "0"}
            )
            assert other.status_code == 401
            assert (await money(here, lead))[0] != "won"

            # The same message at the same moment, again later, and a look at the link: once.
            says = await asyncio.gather(
                hook.says(message, event_id="evt_1"), hook.says(message, event_id="evt_1")
            )
            assert sorted(says) == ["paid", "seen"]
            assert await hook.says(message, event_id="evt_2") == "paid"
            looked = await ask(here, "POST", f"/leads/{lead}/links/{made['link_id']}/look")
            assert (looked["links"][0]["state"], looked["links"][0]["paid"]) == ("paid", 1500)
            assert await money(here, lead) == ("won", 1500)
            async with here.setup.sessions() as db:
                amounts = await db.scalar(
                    select(func.count()).where(LeadDealAmount.lead_id == UUID(lead))
                )
            assert amounts == 1
            detail = await here.detail(lead)
            said = [one["sale"] for one in detail["events"] if one.get("sale")]
            assert [one["did"] for one in said] == ["paid", "link"]
            assert said[0] == {"did": "paid", "words": "Two lamps", "amount": 1500}

            page = await ask(here, "GET")
            assert page["account"]["heard_at"] and page["links"][0]["lead_name"] == "Fictional Asha"

    run(exercise())


def test_money_back_takes_the_sale_back(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Binu", "+919811100053")
            before = (await here.detail(lead))["lead"]["stage"]
            one = await link(here, lead, 5000)
            two = await link(here, lead, 3000)
            paid = razorpay.pay(one["link_id"])
            await hook.says(paid)
            await hook.says(razorpay.pay(two["link_id"]))
            assert await money(here, lead) == ("won", 8000)

            payment = paid["payload"]["payment"]["entity"]["id"]
            part = razorpay.refund(payment, 200000)
            assert await hook.says(part) == "paid"
            assert await money(here, lead) == ("won", 6000)
            await hook.says(paid)  # the first message comes late once more
            await hook.says(part)
            assert await money(here, lead) == ("won", 6000)
            assert await hook.says(razorpay.refund(payment, 300000)) == "back"
            assert await money(here, lead) == ("won", 3000)
            second = razorpay.links[two["link_id"]]["payments"][0]["payment_id"]
            await hook.says(razorpay.refund(second, 300000))
            stage, amount = await money(here, lead)
            # Who paid once is not "New" again: the first stage a won lead may go back to.
            assert (before, stage, amount) == ("new", "interested", None)
            detail = await here.detail(lead)
            assert detail["lead"]["next_action_at"]
            async with here.setup.sessions() as db:
                kept = await db.scalar(
                    select(func.count()).where(LeadDealAmount.lead_id == UUID(lead))
                )
            assert kept == 4  # every amount stays readable

            # Money back that is heard before the payment waits for it.
            late = await here.add("Fictional Chitra", "+919811100054")
            made = await link(here, late, 1000)
            came = razorpay.pay(made["link_id"])
            back = razorpay.refund(came["payload"]["payment"]["entity"]["id"], 40000)
            assert await hook.says(back) == "waits"
            await hook.says(came)
            assert await money(here, late) == ("won", 600)
            # A payment of the company's that has nothing to do with a lead.
            razorpay.payments["pay_other"] = {"id": "pay_other", "amount": 5, "amount_refunded": 0}
            assert await hook.says(razorpay.refund("pay_other", 5)) == "waits"

    run(exercise())


def test_what_a_person_said_the_sale_is_worth_stays(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            lead = await here.add("Fictional Dev", "+919811100055")
            assert (await here.move(lead, "won", amount=80000)).status_code == 200
            due = await here.client.post(
                f"{BASE}/money",
                json={"command_id": str(uuid4()), "lead_id": lead, "amount": 30000},
                headers=WRITE,
            )
            assert due.status_code == 201, due.text
            made = await link(here, lead, 30000)
            message = razorpay.pay(made["link_id"])
            await hook.says(message)
            assert await money(here, lead) == ("won", 80000)  # a part of it came in
            owed = (await here.client.get(f"{BASE}/money/{lead}")).json()
            assert owed["person"]["left"] == 0
            payment = message["payload"]["payment"]["entity"]["id"]
            await hook.says(razorpay.refund(payment, 1000000))
            assert await money(here, lead) == ("won", 80000)  # the link had raised it by nothing
            owed = (await here.client.get(f"{BASE}/money/{lead}")).json()
            assert owed["person"]["left"] == 10000

    run(exercise())


def test_test_keys_win_nothing_but_a_test_lead(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here, "rzp_test_FICTIONAL0002")
            lead = await here.add("Fictional Esha", "+919811100056")
            tried = await here.add("Fictional Try", "+919811100057")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == UUID(tried)).values(test_data=True))
            for one, stage in ((lead, None), (tried, "won")):
                made = await link(here, one, 100)
                assert made["sales"]["links"][0]["test"] is True
                await hook.says(razorpay.pay(made["link_id"]))
                found = await here.detail(one)
                assert found["sales"]["links"][0]["state"] == "paid"
                assert (found["lead"]["stage"] == "won") is (stage == "won")

    run(exercise())


def test_links_end_and_nobody_elses_are_touched(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            hook = await connected(here)
            mine = await here.add("Fictional Mine", "+919811100058")
            theirs = await here.add("Fictional Theirs", "+919811100059")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(theirs))
                    .values(owner_person_id=here.setup.state.person_id)
                )
            body = {"command_id": str(uuid4()), "amount": 10}
            await ask(here, "POST", f"/leads/{theirs}/links", 404, **body)
            made = await link(here, mine, 700)
            await ask(here, "POST", f"/leads/{theirs}/links/{made['link_id']}/look", 404)
            ended = await ask(here, "POST", f"/leads/{mine}/links/{made['link_id']}/end")
            assert ended["links"][0]["state"] == "ended"
            # A link paid in the same moment it is taken back is paid.
            quick = await link(here, mine, 900)
            razorpay.pay(quick["link_id"])
            after = await ask(here, "POST", f"/leads/{mine}/links/{quick['link_id']}/end")
            assert after["links"][0]["state"] == "paid"
            assert await money(here, mine) == ("won", 900)

            # A message that names another lead changes only the link's own lead.
            here.as_admin()
            admins = await link(here, theirs, 400)
            message = razorpay.pay(admins["link_id"])
            message["payload"]["payment_link"]["entity"]["notes"] = {"lead": mine}
            await hook.says(message)
            assert await money(here, theirs) == ("won", 400)
            here.as_seller()
            assert await money(here, mine) == ("won", 900)

            # Razorpay away: said plainly, nothing left behind.
            razorpay.down = True
            answer = await ask(
                here, "POST", f"/leads/{mine}/links", 502, command_id=str(uuid4()), amount=5
            )
            assert "didn't answer" in answer["detail"]
            async with here.setup.sessions() as db:
                lines = await db.scalar(
                    select(func.count()).where(
                        LeadEvent.lead_id == UUID(mine),
                        LeadEvent.data["sale"]["did"].as_string() == "link",
                    )
                )
            assert lines == 2

    run(exercise())


def test_an_offer_carries_its_own_link_and_no_other(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            install_products(here, tmp_path)
            lead = await here.add("Fictional Asha", "+919811100091")
            here.as_admin()
            await connected(here)
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id)
                assert row is not None
                prices = [{"from": 1, "price": 200}]
                book = {"id": "a" * 12, "name": "Quiet Book", "first": 50, "prices": prices}
                row.config = {**(row.config or {}), "products": {"list": [book]}}
            here.as_seller()
            wrong = (await link(here, lead, 500))["link_id"]
            right = (await link(here, lead, 1000))["link_id"]
            until = (datetime.now(UTC) + timedelta(days=3)).date().isoformat()

            async def offer(**more: Any) -> httpx.Response:
                return await here.client.post(
                    f"{BASE}/products/leads/{lead}/offers",
                    json={
                        "command_id": str(uuid4()),
                        "product_id": "a" * 12,
                        "pieces": 10,
                        "buyer": "Fictional Asha",
                        "until": until,
                        **more,
                    },
                    headers=WRITE,
                )

            assert (await offer(link_id=wrong)).status_code == 409
            made = await offer(link_id=right)
            assert made.status_code == 200, made.text
            one = made.json()["sales"]["offers"][0]
            assert (one["total"], one["first"]) == (2000, 1000)
            assert one["pay_url"] == razorpay.links[right]["short_url"]

    run(exercise())


async def halves(here: World, first: int = 50) -> None:
    """A company that asks for a part first, with its Razorpay connected."""
    async with here.setup.sessions() as db, db.begin():
        row = await db.get(LeadDeskSettings, here.tenant_id)
        assert row is not None
        book = {"id": "a" * 12, "name": "Quiet Book", "prices": [{"from": 1, "price": 199}]}
        row.config = {**(row.config or {}), "products": {"list": [{**book, "first": first}]}}


async def offered(here: World, lead: str, pieces: int, part: int) -> str:
    """An offer with a link for its first part; the link's id."""
    made = await link(here, lead, part, words=f"Quiet Book × {pieces}")
    until = (datetime.now(UTC) + timedelta(days=3)).date().isoformat()
    said = {"product_id": "a" * 12, "pieces": pieces, "buyer": "Fictional Asha", "until": until}
    done = await here.client.post(
        f"{BASE}/products/leads/{lead}/offers",
        json={"command_id": str(uuid4()), "link_id": made["link_id"], **said},
        headers=WRITE,
    )
    assert done.status_code == 200, done.text
    return str(made["link_id"])


async def owes(here: World, lead: str) -> tuple[int, list[tuple[int, int]]]:
    """What is left, and each entry with what is left of it."""
    found = (await here.client.get(f"{BASE}/money/{lead}")).json()
    return found["person"]["left"], [(one["amount"], one["left"]) for one in found["dues"]]


def payment_of(message: dict[str, Any]) -> str:
    return str(message["payload"]["payment"]["entity"]["id"])


def test_the_first_part_of_an_offer_wins_the_whole_order(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            install_products(here, tmp_path)
            hook = await connected(here)
            await halves(here)
            lead = await here.add("Fictional Asha", "+919811100092")
            part = razorpay.pay(await offered(here, lead, 50, 4975))
            await hook.says(part)
            await hook.says(part)
            assert await money(here, lead) == ("won", 9950)
            assert await owes(here, lead) == (4975, [(9950, 4975)])
            month = (await here.client.get(f"{BASE}/money")).json()
            assert (month["came_in"], month["total"]) == (4975, 4975)

            # The rest by a second link: the same order, nothing twice.
            rest = razorpay.pay((await link(here, lead, 4975))["link_id"])
            await hook.says(rest)
            await hook.says(rest)
            assert await money(here, lead) == ("won", 9950)
            assert await owes(here, lead) == (0, [(9950, 0)])

            # Another offer is another order; a link by hand beside them counts what it brings.
            more = razorpay.pay(await offered(here, lead, 10, 995))
            await hook.says(more)
            assert await money(here, lead) == ("won", 9950 + 1990)
            assert (await owes(here, lead))[0] == 995
            await hook.says(razorpay.refund(payment_of(more), 99500))
            assert await money(here, lead) == ("won", 9950)
            assert (await owes(here, lead))[0] == 0

            # All of it back, the first part first: no sale, and nothing is owed.
            await hook.says(razorpay.refund(payment_of(part), 497500))
            assert await money(here, lead) == ("won", 4975)
            assert (await owes(here, lead))[0] == 0
            await hook.says(razorpay.refund(payment_of(rest), 497500))
            assert (await money(here, lead))[0] == "interested"
            assert (await owes(here, lead))[0] == 0

    run(exercise())


def test_an_order_is_written_down_once(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            install_products(here, tmp_path)
            hook = await connected(here)
            await halves(here)
            day = (datetime.now(UTC) + timedelta(days=30)).date().isoformat()

            async def typed(lead: str, amount: int) -> None:
                done = await here.client.post(
                    f"{BASE}/money",
                    json={
                        "command_id": str(uuid4()),
                        "lead_id": lead,
                        "amount": amount,
                        "due": day,
                    },
                    headers=WRITE,
                )
                assert done.status_code == 201, done.text

            # The seller took it as won, and wrote down the whole of it, or only the rest.
            for at, amount in enumerate((9950, 4975)):
                lead = await here.add(f"Fictional {at}", f"+9198111000{at + 93}")
                made = await offered(here, lead, 50, 4975)
                assert (await here.move(lead, "won", amount=9950)).status_code == 200
                await typed(lead, amount)
                await hook.says(razorpay.pay(made))
                assert await money(here, lead) == ("won", 9950)
                assert await owes(here, lead) == (4975, [(9950, 4975)])
                found = (await here.client.get(f"{BASE}/money/{lead}")).json()
                assert found["dues"][0]["due"] == day

            # A part of the first part goes back: the order is worth that much less.
            lead = await here.add("Fictional Binu", "+919811100095")
            part = razorpay.pay(await offered(here, lead, 50, 4975))
            await hook.says(part)
            await hook.says(razorpay.refund(payment_of(part), 100000))
            assert await money(here, lead) == ("won", 8950)
            assert await owes(here, lead) == (4975, [(8950, 4975)])

            # A link made by hand counts what it brings, as ever.
            lead = await here.add("Fictional Chitra", "+919811100096")
            await hook.says(razorpay.pay((await link(here, lead, 4975))["link_id"]))
            assert await money(here, lead) == ("won", 4975)
            assert (await here.client.get(f"{BASE}/money/{lead}")).json()["dues"] == []

    run(exercise())


def test_a_link_ends_with_its_offer(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            razorpay = Razorpay()
            install(here, razorpay)
            await connected(here)
            lead = await here.add("Fictional Asha", "+919811100097")
            last = (datetime.now(UTC) + timedelta(hours=5, minutes=30, days=3)).date()
            made = await link(here, lead, 500, until=last.isoformat())
            midnight = datetime(last.year, last.month, last.day, tzinfo=UTC) + timedelta(
                hours=18, minutes=30
            )
            assert razorpay.links[made["link_id"]]["expire_by"] == midnight.timestamp()
            ends = made["sales"]["links"][0]["ends_at"]
            assert datetime.fromisoformat(ends) == midnight
            gone = (last - timedelta(days=9)).isoformat()
            await ask(
                here,
                "POST",
                f"/leads/{lead}/links",
                422,
                command_id=str(uuid4()),
                amount=500,
                until=gone,
            )

    run(exercise())
