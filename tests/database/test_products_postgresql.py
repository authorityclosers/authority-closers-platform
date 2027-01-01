"""A company's products on PostgreSQL: put in by hand, from a file and from a website, changed by
two people, wanted by a lead, sent in a chat, told by the AI, and who may do what. Made-up shops,
people and prices."""

from __future__ import annotations

import asyncio
import io
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadWhatsAppMedia
from ac_platform.lead_desk.products.book import Shelf
from ac_platform.lead_desk.products.http import install_products_http
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world

PRODUCTS = f"{BASE}/products"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def picture(colour: str = "teal") -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", (1600, 1200), colour).save(out, format="PNG")
    return out.getvalue()


def shop(request: httpx.Request) -> httpx.Response:
    """A made-up shop: one page that says what it sells, and a picture elsewhere."""
    said = {
        "@type": "ItemList",
        "itemListElement": [
            {
                "@type": "Product",
                "name": name,
                "image": "https://pictures.example/cover.png",
                "offers": {"price": price, "priceCurrency": "INR"},
            }
            for name, price in (("Garden Lamp", 700), ("Desk Lamp", 900))
        ],
    }
    body = (
        picture()
        if request.url.path.endswith(".png")
        else f"<script type='application/ld+json'>{json.dumps(said)}</script>".encode()
    )
    return httpx.Response(200, stream=httpx.ByteStream(body))


async def public(host: str, port: int) -> list[str]:
    return ["93.184.216.34"]


def install(here: World, tmp_path: Path) -> None:
    root = tmp_path / "files"
    root.mkdir(exist_ok=True)
    settings = here.setup.settings.model_copy(
        update={"public_learner_tenant_id": uuid4(), "sales_xray_storage_root": str(root)}
    )
    install_products_http(
        here.setup.app,
        RouteContext(settings, here.setup.require_actor, here.setup.sessions),
        client=httpx.AsyncClient(transport=httpx.MockTransport(shop)),
        resolve=public,
    )


async def ask(here: World, method: str, path: str = "", status: int = 200, **body: Any) -> Any:
    answer = await here.client.request(
        method, f"{PRODUCTS}{path}", json=body or None, headers=WRITE
    )
    assert answer.status_code == status, answer.text
    return answer.json()


async def add(here: World, name: str, *prices: tuple[int, int], **more: Any) -> Any:
    page = await ask(
        here,
        "POST",
        "",
        201,
        command_id=str(uuid4()),
        name=name,
        prices=[{"from": start, "price": price} for start, price in prices],
        **more,
    )
    return next(one for one in page["products"] if one["name"] == name)


async def config(here: World) -> dict[str, Any]:
    async with here.setup.sessions() as db:
        row = await db.get(LeadDeskSettings, here.tenant_id)
        return dict(row.config) if row is not None else {}


def test_products_by_hand_rest_go_out_and_come_back(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here, tmp_path)
            here.as_admin()
            empty = await ask(here, "GET")
            assert empty["products"] == [] and empty["can_change"] is True
            # The first one with prices by pieces begins the company's price list.
            command = str(uuid4())
            body = {
                "command_id": command,
                "name": "  The Quiet   Habit ",
                "prices": [{"from": 100, "price": 150}, {"from": 1, "price": 200}],
                "versions": [{"name": "Hardcover", "price": 320, "stock": 12}],
            }
            await ask(here, "POST", "", 201, **body)
            page = await ask(here, "POST", "", 201, **body)
            [book] = page["products"]
            assert book["name"] == "The Quiet Habit" and book["usual"] and book["left"] == 12
            assert book["prices"] == [{"from": 1, "price": 200}, {"from": 100, "price": 150}]
            assert (await config(here))["revenue"]["prices"] == book["prices"]
            mug = await add(here, "Blue Mug", (1, 90), stock=0)
            assert not mug["usual"] and mug["left"] == 0

            await ask(here, "POST", "", 409, command_id=str(uuid4()), name="blue-mug")
            twice = [{"from": 5, "price": 1}, {"from": 5, "price": 2}]
            await ask(here, "PATCH", f"/{mug['product_id']}", 422, prices=twice)

            # A price changed on the product is the company's list, and nothing else moves.
            changed = await ask(
                here,
                "PATCH",
                f"/{book['product_id']}",
                mark=book["mark"],
                prices=[{"from": 1, "price": 210}],
            )
            assert (await config(here))["revenue"]["prices"] == [{"from": 1, "price": 210}]
            same = next(
                one for one in changed["products"] if one["product_id"] == mug["product_id"]
            )
            assert same["mark"] == mug["mark"]
            old = await ask(
                here, "PATCH", f"/{book['product_id']}", 409, mark=book["mark"], resting=True
            )
            assert "just now" in old["detail"]

            # Out of sight and back; its name is not free meanwhile.
            await ask(here, "PATCH", f"/{mug['product_id']}", out=True)
            again = await ask(here, "POST", "", 409, command_id=str(uuid4()), name="Blue Mug")
            assert "Bring it back" in again["detail"]
            here.as_seller()
            seen = await ask(here, "GET")
            assert [one["name"] for one in seen["products"]] == ["The Quiet Habit"]
            here.as_admin()
            back = await ask(here, "PATCH", f"/{mug['product_id']}", out=False)
            assert not next(o for o in back["products"] if o["name"] == "Blue Mug")["out"]

            # Two people at once on two products: neither undoes the other.
            await asyncio.gather(
                ask(here, "PATCH", f"/{mug['product_id']}", resting=True),
                ask(here, "PATCH", f"/{book['product_id']}", words="A small book."),
            )
            both = {one["name"]: one for one in (await ask(here, "GET"))["products"]}
            assert both["Blue Mug"]["resting"] and both["The Quiet Habit"]["words"]

    run(exercise())


def test_a_file_and_a_website_are_looked_at_first(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here, tmp_path)
            here.as_admin()
            await add(here, "Garden Lamp", (1, 650), words="Ours.")
            data = "Item,Rate,10+\nGarden Lamp,700,600\nWall Lamp,1200,\nNo Price Lamp,call,\n"
            answer = await here.client.post(
                f"{PRODUCTS}/list/check",
                params={"file": "lamps.csv"},
                content=data.encode(),
                headers=WRITE,
            )
            assert answer.status_code == 200, answer.text
            found = answer.json()
            assert [(one["name"], one["fate"], one["was"]) for one in found["rows"]] == [
                ("Garden Lamp", "changed", 650),
                ("Wall Lamp", "new", None),
            ]
            assert found["left"][0]["fault"] == "price" and found["pieces"] == [10]
            assert len((await ask(here, "GET"))["products"]) == 1  # looked at, nothing saved

            rows = [{key: one[key] for key in ("name", "prices", "code")} for one in found["rows"]]
            command = str(uuid4())
            taken = await ask(here, "POST", "/take", command_id=command, rows=rows)
            assert (taken["added"], taken["changed"]) == (1, 1)
            once = await ask(here, "POST", "/take", command_id=command, rows=rows)
            assert once["added"] == 1 and len(once["page"]["products"]) == 2
            garden = next(o for o in once["page"]["products"] if o["name"] == "Garden Lamp")
            assert garden["prices"][-1] == {"from": 10, "price": 600}
            assert garden["words"] == "Ours."

            site = await ask(here, "POST", "/site/check", address="fictionalshop.in")
            assert [(one["name"], one["fate"]) for one in site["rows"]] == [
                ("Garden Lamp", "same"),
                ("Desk Lamp", "new"),
            ]
            more = await ask(
                here,
                "POST",
                "/take",
                command_id=str(uuid4()),
                rows=[
                    {key: one[key] for key in ("name", "prices", "picture")} for one in site["rows"]
                ],
            )
            assert len(more["pictures"]) == 2
            for one in more["pictures"]:
                await ask(here, "POST", f"/{one['product_id']}/picture/from", url=one["url"])
            page = await ask(here, "GET")
            desk_lamp = next(o for o in page["products"] if o["name"] == "Desk Lamp")
            shown = await here.client.get(f"{PRODUCTS}/pictures/{desk_lamp['picture']}")
            assert shown.status_code == 200 and shown.headers["content-type"] == "image/jpeg"

            # The list's own products go out of sight again; the ones it changed stay.
            undone = await ask(here, "POST", f"/lists/{more['batch']}/undo")
            out = {one["name"] for one in undone["products"] if one["out"]}
            assert out == {"Desk Lamp"}

            here.as_seller()
            await ask(here, "POST", "/take", 403, command_id=str(uuid4()), rows=rows)
            await ask(here, "POST", "/site/check", 403, address="fictionalshop.in")

    run(exercise())


def test_a_picture_is_the_companys_own(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here, tmp_path)
            here.as_admin()
            lamp = await add(here, "Lamp", (1, 700))
            path = f"{PRODUCTS}/{lamp['product_id']}/picture"
            bad = await here.client.put(path, content=b"<svg/>", headers=WRITE)
            assert bad.status_code == 422
            hung = await here.client.put(path, content=picture(), headers=WRITE)
            assert hung.status_code == 200, hung.text
            media = hung.json()["products"][0]["picture"]
            async with here.setup.sessions() as db:
                row = await db.get(LeadWhatsAppMedia, UUID(media))
                assert row is not None and row.archived_at is not None  # in no list of files
                other = Viewer(person_id=uuid4(), tenant_id=uuid4(), role="owner", name="Other")
                with pytest.raises(Exception, match="isn't here"):
                    await Shelf(LeadDesk(db, other)).picture(UUID(media))
            here.as_seller()
            assert (await here.client.get(f"{PRODUCTS}/pictures/{media}")).status_code == 200
            assert (
                await here.client.put(path, content=picture(), headers=WRITE)
            ).status_code == 403
            assert (await here.client.get(f"{PRODUCTS}/pictures/{uuid4()}")).status_code == 404

    run(exercise())


def test_a_lead_wants_products_and_they_count(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here, tmp_path)
            lead = await here.add("Fictional Asha", "+919811100041")
            form = await here.add("Fictional Form", "+919811100042")
            assert "sales" not in await here.detail(lead)  # nothing new where nothing is sold
            here.as_admin()
            lamp = await add(here, "Garden Lamp", (1, 700), (10, 600))
            mug = await add(here, "Blue Mug", (1, 90))
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == UUID(form)).values(interest="blue-mug with a lid")
                )
            here.as_seller()
            command = str(uuid4())
            wanted = [
                {"product_id": lamp["product_id"], "pieces": 20},
                {"product_id": mug["product_id"], "pieces": 5, "each": 80},
            ]
            said = await ask(here, "PUT", f"/leads/{lead}", command_id=command, wants=wanted)
            assert (said["total"], said["products"], said["pay"]) == (12400, True, False)
            again = await ask(here, "PUT", f"/leads/{lead}", command_id=command, wants=wanted)
            assert again == said
            detail = await here.detail(lead)
            assert detail["sales"] == said and detail["lead"]["interest"] == "Garden Lamp"
            lines = [one["sale"] for one in detail["events"] if one.get("sale")]
            assert lines == [
                {"did": "wants", "words": "Garden Lamp × 20, Blue Mug × 5", "amount": 12400}
            ]
            assert not any("want" in one["label"].lower() for one in detail["source_fields"])

            won = await here.move(lead, "won", amount=12000)
            assert won.status_code == 200, won.text
            page = {one["name"]: one for one in (await ask(here, "GET"))["products"]}
            assert (page["Garden Lamp"]["asked"], page["Garden Lamp"]["won"]) == (1, 1)
            assert page["Blue Mug"]["asked"] == 2  # one of them by its form's own words
            assert page["Garden Lamp"]["money"] + page["Blue Mug"]["money"] == 12000

            # Taken off; a lead that isn't his, and a product that isn't theirs, are refused.
            none = await ask(here, "PUT", f"/leads/{form}", command_id=str(uuid4()), wants=[])
            assert none["wants"] == []
            await ask(
                here,
                "PUT",
                f"/leads/{form}",
                404,
                command_id=str(uuid4()),
                wants=[{"product_id": "0" * 12}],
            )
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(form))
                    .values(owner_person_id=here.setup.state.person_id)
                )
            await ask(here, "PUT", f"/leads/{form}", 404, command_id=str(uuid4()), wants=wanted)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == here.seller.person_id)
                    .values(role="viewer")
                )
            await ask(here, "PUT", f"/leads/{lead}", 403, command_id=str(uuid4()), wants=wanted)

    run(exercise())


def test_a_price_list_from_before_waits_for_its_product(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here, tmp_path)
            here.as_admin()
            before = [{"from": 1, "price": 249}, {"from": 50, "price": 199}]
            async with here.setup.sessions() as db, db.begin():
                viewer = Viewer(
                    person_id=here.setup.state.person_id,
                    tenant_id=here.tenant_id,
                    role="owner",
                    name="Fictional Owner",
                )
                row = await LeadDesk(db, viewer).settings_for_edit()
                row.config = {**(row.config or {}), "revenue": {"prices": before, "sale": 9}}
            assert (await ask(here, "GET"))["price_list"] == before
            page = await ask(here, "POST", "", 201, command_id=str(uuid4()), name="Our Book")
            [book] = page["products"]
            assert book["usual"] and book["prices"] == before and page["price_list"] == []
            assert (await config(here))["revenue"] == {"prices": before, "sale": 9}

    run(exercise())
