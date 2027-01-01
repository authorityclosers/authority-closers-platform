"""Real migrated PostgreSQL with Meta faked: a message a person wrote waits when its price, day
or promise differs from the founder's approved answer. The seller corrects it, only the owner
sends it as it is, and nothing of it hints at the lowest price. Made-up people and prices."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.email.http import install as install_email_http
from ac_platform.lead_desk.models import (
    Lead,
    LeadDeskSettings,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.razorpay.links import message as link_words
from ac_platform.lead_desk.social.http import install_social_http
from ac_platform.lead_desk.whatsapp import cloud
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_founders_brain_review_postgresql import Here, ok, own
from tests.database.test_lead_desk_chat_send_postgresql import FILE, PDF, Desk, FakeCloud
from tests.database.test_lead_desk_say_postgresql import DESK, PRICE, PRICE_SAYS, lead_of, shop
from tests.database.test_lead_desk_say_prices_postgresql import answer, ask
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE
from tests.unit.lead_desk_social.test_social_graph import ENV as SOCIAL_ENV
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import ENV

PRODUCT = "a1b2c3d4e5f6"
FLOOR = "Never sell a lamp below ₹137."


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


class Meta(FakeCloud):
    """Every message sent has an id of its own: the tests here share one database."""

    def _go(self, number: str, what: dict[str, Any]) -> str:
        super()._go(number, what)
        return f"wamid.OUT{uuid4().hex}"

    async def send_interactive(self, number: str, token: str, **what: Any) -> str:
        return self._go(number, what)


@pytest.fixture(autouse=True)
def meta(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in {**SOCIAL_ENV, **ENV}.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(cloud, "Cloud", Meta)
    FakeCloud.sent, FakeCloud.uploads, FakeCloud.marked = [], [], []
    FakeCloud.refuse = None


@asynccontextmanager
async def chats(harness: Any, tmp_path: Path, *, hold: bool = True) -> AsyncIterator[Any]:
    """A company with one number, and a lead of Rohan's who asked a price just now."""
    async with shop(harness, tmp_path) as here:
        base = here.base.setup
        settings = base.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
        ctx = RouteContext(settings, base.require_actor, base.sessions)
        install_whatsapp_http(base.app, ctx)
        install_social_http(base.app, ctx)
        install_email_http(base.app, ctx)
        await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
        await ok(own(here.owner, "How low may we go?", FLOOR, owner_only=True))
        if hold:
            await ok(here.owner.put(f"{DESK}/say", json={"hold": True}, headers=WRITE))
        desk = Desk(base, here.seller, datetime.now(UTC))
        number = await desk.number(f"2{uuid4().int % 10**12:012d}")
        lead = await lead_of(here, "Kiran Fictional", "+919000000001")
        await desk.message(UUID(lead), number, 5, body="What does it cost?")
        yield here, lead, number, desk


def send(client: Any, lead: str, text: str, *, params: Any = None, **more: Any) -> Any:
    return client.post(
        f"{DESK}/leads/{lead}/whatsapp",
        params=params,
        json={"commandId": str(uuid4()), "text": text, **more},
        headers=WRITE,
    )


async def held(answer: Any) -> str:
    response = await answer
    assert response.status_code == 409, response.text
    assert response.headers["x-message-held"] == "1"
    return str(response.json()["detail"])


async def kept(here: Here, lead: str) -> int:
    async with here.sessions() as db:
        return int(
            await db.scalar(
                select(func.count())
                .select_from(LeadWhatsAppMessage)
                .where(
                    LeadWhatsAppMessage.lead_id == UUID(lead),
                    LeadWhatsAppMessage.direction == "out",
                )
            )
            or 0
        )


def test_a_wrong_price_waits_with_the_right_one_and_only_the_owner_lets_it_go(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with chats(postgres_harness, tmp_path) as (here, lead, _, _desk):
            words = await held(send(here.seller, lead, "One lamp is ₹175."))
            assert "175" in words and "Approved" in words and "199" in words
            # Nothing of it was kept or sent, and a seller or an admin can't push it through.
            assert FakeCloud.sent == [] and await kept(here, lead) == 0
            for client in (here.seller, here.admin):
                await held(send(client, lead, "One lamp is ₹175.", params={"asItIs": "true"}))
            # Corrected, it goes; so do ordinary words with numbers in them.
            for fine in (
                "One lamp is ₹199.",
                "Call me on 90000 00001 at 4:30, order 4417.",
                "I will confirm with our founder and message you.",
            ):
                await ok(send(here.seller, lead, fine))
            assert len(FakeCloud.sent) == 3
            # The owner is told the same, and may send it as it is.
            await held(send(here.owner, lead, "One lamp is ₹175."))
            await ok(send(here.owner, lead, "One lamp is ₹175.", params={"asItIs": "true"}))
            assert FakeCloud.sent[-1]["body"] == "One lamp is ₹175."

    run(exercise())


def test_a_hold_never_hints_at_the_lowest_price(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with chats(postgres_harness, tmp_path) as (here, lead, _, _desk):
            heard = set()
            # Above the floor, on it, below it: the same words but for what they wrote.
            for each in (198, 150, 137, 136, 20):
                words = await held(send(here.seller, lead, f"One lamp is ₹{each}."))
                heard.add(words.replace(f"₹{each}", "₹…"))
                assert each == 137 or "137" not in words
                assert "low" not in words.lower() and "below" not in words.lower()
            assert len(heard) == 1

    run(exercise())


def test_the_price_the_founder_allowed_passes_for_that_lead_only(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with chats(postgres_harness, tmp_path) as (here, lead, number, desk):
            offer = "For 100 lamps it is ₹180 each."
            await held(send(here.seller, lead, offer))
            (one,) = (await ok(ask(here.seller, lead, 100, 170)))["asked"]
            await held(send(here.seller, lead, offer))
            await ok(answer(here.owner, lead, one, "other", each=180))
            await ok(send(here.seller, lead, offer))
            # Not for fewer, not at another price, not to anybody else.
            await held(send(here.seller, lead, "For 10 lamps it is ₹180 each."))
            await held(send(here.seller, lead, "For 100 lamps it is ₹170 each."))
            other = await lead_of(here, "Mina Fictional", "+919000000002")
            await desk.message(UUID(other), number, 5, wa="919000000002", body="Price?")
            await held(send(here.seller, other, offer))

    run(exercise())


async def sells(here: Here, *products: tuple[str, str, int]) -> None:
    async with here.sessions() as db, db.begin():
        row = await db.scalar(
            select(LeadDeskSettings).where(LeadDeskSettings.tenant_id == here.tenant)
        )
        assert row is not None
        shelf = [
            {"id": key, "name": name, "prices": [{"from": 1, "price": each}]}
            for key, name, each in products
        ]
        row.config = {**row.config, "products": {"list": shelf}}


def test_the_allowed_price_is_for_its_own_thing(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with chats(postgres_harness, tmp_path) as (here, lead, _, _desk):
            await sells(
                here, (PRODUCT, "Fictional Shade", 500), ("b1b2c3d4e5f6", "Brass Bowl", 300)
            )
            # It has to be said for which of them.
            response = await ask(here.seller, lead, 100, 170)
            assert response.status_code == 422
            body = {"command_id": str(uuid4()), "pieces": 100, "each": 170}
            asked = await ok(
                here.seller.post(
                    f"{DESK}/leads/{lead}/say/price",
                    json={**body, "product_id": "b1b2c3d4e5f6"},
                    headers=WRITE,
                )
            )
            await ok(answer(here.owner, lead, asked["asked"][0], "yes"))
            await ok(send(here.seller, lead, "100 brass bowls at ₹170 each."))
            for words in (
                "100 fictional shades at ₹170 each.",
                "One fictional shade is ₹170.",
                "100 lamps at ₹170 each.",
                "20 brass bowls at ₹170 each.",
            ):
                await held(send(here.seller, lead, words))
            shade = {"productId": PRODUCT, "pieces": 100, "each": 170}
            thing = f"product:{PRODUCT}"
            await held(send(here.seller, lead, "Here it is", thing=thing, offer=shade))

    run(exercise())


def test_a_template_and_the_answers_to_tap_are_read_as_the_customer_reads_them(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with chats(postgres_harness, tmp_path) as (here, lead, number, _desk):
            async with here.sessions() as db, db.begin():
                row = await db.get(LeadWhatsAppNumber, number)
                assert row is not None
                for name, words in (
                    ("lamp_now", "Hello {{1}}, one lamp is ₹150."),
                    ("lamp_blank", "Hello {{1}}, one lamp is {{2}}."),
                    ("hello_only", "Hello {{1}}, may I call you?"),
                ):
                    db.add(
                        LeadWhatsAppTemplate(
                            id=uuid4(),
                            tenant_id=here.tenant,
                            number_id=row.id,
                            waba_id=row.waba_id,
                            name=name,
                            language="en",
                            category="UTILITY",
                            status="APPROVED",
                            components=[{"type": "BODY", "text": words}],
                            synced_at=datetime.now(UTC),
                            created_at=datetime.now(UTC),
                            updated_at=datetime.now(UTC),
                        )
                    )

            def template(name: str, *values: str) -> Any:
                more = {"template": name, "language": "en", "values": list(values)}
                return send(here.seller, lead, "", **more)

            assert "150" in await held(template("lamp_now", "Kiran"))
            assert "175" in await held(template("lamp_blank", "Kiran", "₹175"))
            taps = [{"title": "Lamp ₹150"}, {"title": "Something else"}]
            assert "150" in await held(send(here.seller, lead, "Pick one", options=taps))
            assert FakeCloud.sent == [] and await kept(here, lead) == 0
            # Numbers to pick from are no price, though they just asked for it.
            for fine in (
                template("hello_only", "Kiran"),
                template("lamp_blank", "Kiran", "₹199"),
                send(here.seller, lead, "How many?", options=[{"title": "100"}, {"title": "200"}]),
            ):
                await ok(fine)
            assert len(FakeCloud.sent) == 3

    run(exercise())


def test_the_words_over_the_apps_own_payment_link_go(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with chats(postgres_harness, tmp_path) as (here, lead, _, _desk):
            url = "https://pay.example.test/l/one"
            own_words = link_words("One lamp", 50, url)
            # Nobody asked for this money here: these are words like any other.
            await held(send(here.seller, lead, own_words))
            async with here.sessions() as db, db.begin():
                row = await db.get(Lead, UUID(lead))
                assert row is not None
                one = {"id": "plink_1", "url": url, "amount": 50, "words": "One lamp"}
                row.payload = {**(row.payload or {}), "_links": [one]}
            await ok(send(here.seller, lead, own_words))
            await ok(send(here.seller, lead, f"As we said:\n{own_words}\nThank you!"))
            await held(send(here.seller, lead, f"{own_words}\nOne lamp is ₹175."))
            await held(send(here.seller, lead, link_words("One lamp", 60, url)))

    run(exercise())


def test_an_email_waits_under_whatever_id_it_comes(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with chats(postgres_harness, tmp_path) as (here, lead, _, _desk):
            noted, wrote = str(uuid4()), str(uuid4())
            note = {"command_id": noted, "note": "Called them"}
            await ok(here.seller.post(f"{DESK}/leads/{lead}/notes", json=note, headers=WRITE))
            await ok(send(here.seller, lead, "Good morning", commandId=wrote))
            mail = {
                "command_id": str(uuid4()),
                "mailbox_id": str(uuid4()),
                "subject": "Your lamp",
                "body": "<p>One lamp is ₹175.</p>",
            }
            past = {"params": {"asItIs": "true"}, "json": mail, "headers": WRITE}
            for client in (here.seller, here.admin):
                await held(client.post(f"{DESK}/email/leads/{lead}/send", **past))
            # The owner's goes on, here to a mailbox that isn't there.
            let_go = await here.owner.post(f"{DESK}/email/leads/{lead}/send", **past)
            assert let_go.status_code >= 400 and "x-message-held" not in let_go.headers
            for used in (noted, wrote):
                await held(
                    here.seller.post(
                        f"{DESK}/email/leads/{lead}/send",
                        json={
                            "command_id": used,
                            "mailbox_id": str(uuid4()),
                            "subject": "Your lamp",
                            "body": "<p>One lamp is ₹175.</p>",
                        },
                        headers=WRITE,
                    )
                )

    run(exercise())


def test_captions_offers_instagram_email_and_the_own_phone_are_read_too(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with chats(postgres_harness, tmp_path) as (here, lead, _, _desk):
            await held(
                here.seller.post(
                    f"{DESK}/leads/{lead}/whatsapp/file",
                    params={"commandId": str(uuid4()), "filename": "List.pdf"},
                    content=PDF,
                    headers={**FILE, "x-caption": "One%20lamp%20is%20%E2%82%B9175."},
                )
            )
            await sells(here, (PRODUCT, "Fictional Shade", 500))
            offer = {"productId": PRODUCT, "pieces": 2, "each": 450}
            words = await held(
                send(here.seller, lead, "Here it is", thing=f"product:{PRODUCT}", offer=offer)
            )
            assert "₹450" in words and "₹500" in words
            await held(
                here.seller.post(
                    f"{DESK}/leads/{lead}/social",
                    json={
                        "commandId": str(uuid4()),
                        "channel": "instagram",
                        "text": "One lamp is ₹175.",
                    },
                    headers=WRITE,
                )
            )
            await held(
                here.seller.post(
                    f"{DESK}/email/leads/{lead}/send",
                    json={
                        "command_id": str(uuid4()),
                        "mailbox_id": str(uuid4()),
                        "subject": "Your lamp",
                        "body": "<p>One lamp is ₹175.</p>",
                    },
                    headers=WRITE,
                )
            )
            check = f"{DESK}/leads/{lead}/say/check"
            asked = await ok(
                here.seller.post(check, json={"words": "One lamp is ₹175."}, headers=WRITE)
            )
            assert "199" in asked["held"] and asked["can_go"] is False
            fine = await ok(
                here.seller.post(check, json={"words": "One lamp is ₹199."}, headers=WRITE)
            )
            assert fine == {"held": None, "can_go": False}
            assert FakeCloud.sent == [] and FakeCloud.uploads == []

    run(exercise())


def test_without_the_owners_switch_every_message_goes_as_before(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with chats(postgres_harness, tmp_path, hold=False) as (here, lead, _, _desk):
            await ok(send(here.seller, lead, "One lamp is ₹175."))
            await ok(here.owner.put(f"{DESK}/say", json={"hold": True}, headers=WRITE))
            await held(send(here.seller, lead, "One lamp is ₹174."))
            await ok(here.owner.put(f"{DESK}/say", json={"on": False}, headers=WRITE))
            await ok(send(here.seller, lead, "One lamp is ₹173."))
            assert len(FakeCloud.sent) == 2

    run(exercise())
