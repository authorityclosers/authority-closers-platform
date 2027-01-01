"""Offers and names on a picture, on PostgreSQL: set up by the owner, made by a seller on his own
lead, sent, kept as they were, and gone with the lead. Made-up shops, people and prices."""

from __future__ import annotations

import base64
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, update

from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.models import Lead, LeadWhatsAppMedia
from ac_platform.lead_desk.whatsapp.media import MediaStore
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_merge_undo_postgresql import merge
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_products_postgresql import (
    PRODUCTS,
    add,
    ask,
    install,
    picture,
    postgres_harness,  # noqa: F401
)

PLACE = {"box": [1000, 7800, 8000, 800], "colour": "#f0d080", "label": "Hindi"}


def day(more: int = 0) -> str:
    return (datetime.now(UTC).astimezone(IST).date() + timedelta(days=more)).isoformat()


async def covered(here: World, product: str, **more: Any) -> dict[str, Any]:
    """A picture for a buyer's name, put on the product by who runs the shop."""
    sent = await here.client.post(
        f"{PRODUCTS}/{product}/covers/picture", content=picture(), headers=WRITE
    )
    assert sent.status_code == 201, sent.text
    page = await ask(
        here,
        "PUT",
        f"/{product}/covers/{uuid4().hex[:12]}",
        picture=sent.json()["picture"],
        **{**PLACE, **more},
    )
    one = next(one for one in page["products"] if one["product_id"] == product)
    found: dict[str, Any] = one["covers"][-1]
    return found


def offer(product: str, pieces: int, **more: Any) -> dict[str, Any]:
    return {
        "command_id": str(uuid4()),
        "product_id": product,
        "pieces": pieces,
        "buyer": "Fictional Asha",
        "until": day(5),
        **more,
    }


def test_an_offer_from_the_price_list_alone(postgres_harness: Any, tmp_path: Path) -> None:  # noqa: F811
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here, tmp_path)
            lead = await here.add("Fictional Asha", "+919811100051")
            here.as_admin()
            lamp = await add(here, "Garden Lamp", (1, 700), (10, 600))
            assert (await here.detail(lead))["sales"]["can_offer"] is False
            await ask(
                here,
                "PATCH",
                f"/{lamp['product_id']}",
                least=5,
                first=50,
                last_order=day(10),
                delivery=day(20),
                languages=["Hindi", " hindi ", "Marathi"],
                includes="A lamp\nand its bulb",
            )
            lamp = next(iter((await ask(here, "GET"))["products"]))
            assert lamp["languages"] == ["hindi", "Marathi"] and lamp["first"] == 50

            here.as_seller()
            path = f"/leads/{lead}/offers"
            few = await ask(here, "POST", path, 422, **offer(lamp["product_id"], 4))
            assert few["detail"] == "The smallest order is 5."
            await ask(here, "POST", path, 422, **offer(lamp["product_id"], 10, until=day(11)))
            await ask(here, "POST", path, 422, **offer(lamp["product_id"], 10, until=day(-1)))
            await ask(here, "POST", path, 422, **offer(lamp["product_id"], 10, each=1))
            await ask(
                here, "POST", path, 409, **offer(lamp["product_id"], 10, link_id="plink_none")
            )
            body = offer(lamp["product_id"], 11, language="Marathi")
            made = await ask(here, "POST", path, **body)
            assert (await ask(here, "POST", path, **body))["offer_id"] == made["offer_id"]
            [one] = made["sales"]["offers"]
            assert (one["each"], one["total"], one["first"]) == (600, 6600, 3300)
            assert (one["language"], one["ended"], one["sent_at"]) == ("Marathi", False, None)
            assert "link_id" not in one and "by" not in one

            # Another price later: the offer stays what it was, also when it goes out.
            here.as_admin()
            await ask(here, "PATCH", f"/{lamp['product_id']}", prices=[{"from": 1, "price": 9000}])
            here.as_seller()
            command = str(uuid4())
            sent = await ask(here, "POST", f"{path}/{made['offer_id']}/sent", command_id=command)
            assert sent["stage"] is None  # this company has no stage for it, and gets none
            [one] = sent["sales"]["offers"]
            assert one["total"] == 6600 and one["sent_at"]
            assert (sent["sales"]["wants"][0]["each"], sent["sales"]["total"]) == (600, 6600)
            again = await ask(
                here, "POST", f"{path}/{made['offer_id']}/sent", command_id=str(uuid4())
            )
            assert again["sales"]["offers"] == sent["sales"]["offers"]
            detail = await here.detail(lead)
            lines = [each["sale"] for each in detail["events"] if each.get("sale")]
            assert lines == [{"did": "offered", "words": "Garden Lamp × 11", "amount": 6600}]
            assert detail["price"]["amount"] == 6600

            # Past its last day it says so and is sent no more.
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(Lead, UUID(lead))
                assert row is not None
                kept = [{**row.payload["_offers"][0], "until": day(-1)}]
                del kept[0]["sent_at"]
                row.payload = {**row.payload, "_offers": kept}
            assert (await here.detail(lead))["sales"]["offers"][0]["ended"] is True
            late = await ask(
                here, "POST", f"{path}/{made['offer_id']}/sent", 409, command_id=str(uuid4())
            )
            assert "ended on" in late["detail"]
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(owner_person_id=here.setup.state.person_id)
                )
            await ask(here, "POST", path, 404, **offer(lamp["product_id"], 11))

    run(exercise())


def test_a_sent_offer_takes_the_companys_own_stage(postgres_harness: Any, tmp_path: Path) -> None:  # noqa: F811
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here, tmp_path)
            leads = [await here.add(f"Fictional {at}", f"+9198111000{at}") for at in (61, 62)]
            here.as_admin()
            picked = await here.client.post(
                f"{BASE}/journey/template",
                json={"expectedVersion": 1, "template": "b2b_services"},
                headers=WRITE,
            )
            assert picked.status_code == 200, picked.text
            mug = await add(here, "Blue Mug", (1, 90), least=1)
            assert (await here.move(leads[1], "negotiation")).status_code == 200
            here.as_seller()
            stages = []
            for lead in leads:
                path = f"/leads/{lead}/offers"
                made = await ask(here, "POST", path, **offer(mug["product_id"], 3))
                sent = await ask(
                    here, "POST", f"{path}/{made['offer_id']}/sent", command_id=str(uuid4())
                )
                stages.append((sent["stage"], (await here.detail(lead))["lead"]["step"]))
            # Who is further already stays there.
            assert stages == [("Proposal sent", "proposal_sent"), (None, "negotiation")]

    run(exercise())


def test_a_name_on_a_picture_stands_on_its_lead_and_goes_with_it(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here, tmp_path)
            store = MediaStore(tmp_path / "files")
            monkeypatch.setattr(MediaStore, "default", classmethod(lambda _: store))
            lead = await here.add("Fictional Asha", "+919811100071")
            here.as_admin()
            book = await add(here, "Quiet Book", (1, 200))
            on = await covered(here, book["product_id"])
            off = await covered(here, book["product_id"], label="Marathi", on=False)
            await ask(
                here,
                "PUT",
                f"/{book['product_id']}/covers/{on['cover_id']}",
                422,
                **{**PLACE, "picture": on["picture"], "safe": [0, 0, 5000, 5000]},
            )
            here.as_seller()
            [seen] = (await ask(here, "GET"))["products"][0]["covers"]
            assert seen == on
            shown = [
                (await here.client.get(f"{PRODUCTS}/pictures/{one['picture']}")).status_code
                for one in (on, off)
            ]
            assert shown == [200, 404]
            await ask(here, "PUT", f"/{book['product_id']}/covers/{'d' * 12}", 403, **seen_as(seen))

            drawn = base64.b64encode(picture("navy")).decode()
            path = f"/leads/{lead}/names"
            body = {
                "command_id": str(uuid4()),
                "product_id": book["product_id"],
                "cover_id": on["cover_id"],
                "text": "श्री कल्पित मित्र मंडळ",
                "picture": drawn,
            }
            await ask(here, "POST", path, 409, **{**body, "cover_id": off["cover_id"]})
            logo = {key: one for key, one in body.items() if key != "text"}
            logo["command_id"] = str(uuid4())
            no = await ask(here, "POST", path, 422, **logo)
            assert "Ask the buyer" in no["detail"]
            await ask(here, "POST", path, **body)
            await ask(here, "POST", path, **body)
            sales = await ask(here, "POST", path, **{**logo, "buyer_agreed": True})
            assert [one["text"] for one in sales["names"]] == [None, body["text"]]
            by_logo, by_name = sales["names"]
            pic = await here.client.get(f"{PRODUCTS}{path}/{by_name['name_id']}/picture")
            assert pic.status_code == 200 and pic.headers["content-type"] == "image/jpeg"

            made = await ask(
                here,
                "POST",
                f"/leads/{lead}/offers",
                **offer(book["product_id"], 3, name_id=by_name["name_id"]),
            )
            assert made["sales"]["offers"][0]["name_id"] == by_name["name_id"]
            await ask(here, "DELETE", f"{path}/{by_name['name_id']}", 409)
            left = await ask(here, "DELETE", f"{path}/{by_logo['name_id']}")
            assert [one["name_id"] for one in left["names"]] == [by_name["name_id"]]

            # The lead goes for good: its picture too, the company's own stay.
            here.as_admin()
            gone = await here.client.post(
                f"{BASE}/leads/delete",
                json={"command_id": str(uuid4()), "lead_ids": [lead]},
                headers=WRITE,
            )
            assert gone.status_code == 200, gone.text
            async with here.setup.sessions() as db:
                rows = await db.scalar(
                    select(func.count()).where(LeadWhatsAppMedia.tenant_id == here.tenant_id)
                )
            assert rows == 2
            kept = [one for one in (tmp_path / "files" / "whatsapp-media").iterdir()]
            assert len(kept) == 2

    run(exercise())


def test_what_a_merged_lead_got_is_used_and_taken_away(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here, tmp_path)
            store = MediaStore(tmp_path / "files")
            monkeypatch.setattr(MediaStore, "default", classmethod(lambda _: store))
            keep = await here.add("Fictional Keep", "+919811100081")
            gone = await here.add("Fictional Gone", "+919811100082")
            here.as_admin()
            book = await add(here, "Quiet Book", (1, 200), first=50)
            on = await covered(here, book["product_id"])
            here.as_seller()
            ids = []
            for text in ("Fictional Gone", "Fictional Two"):
                command = str(uuid4())
                await ask(
                    here,
                    "POST",
                    f"/leads/{gone}/names",
                    command_id=command,
                    product_id=book["product_id"],
                    cover_id=on["cover_id"],
                    text=text,
                    picture=base64.b64encode(picture("navy")).decode(),
                )
                # Whoever saved it knows its id without looking for it.
                ids.append(command.replace("-", "")[:12])
            await merge(here, keep, gone)
            here.as_admin()
            path = f"/leads/{keep}"
            long = "Fictional " * 19 + "Asha"
            body = offer(book["product_id"], 3, name_id=ids[0], buyer=long)
            asked = await ask(here, "POST", f"{path}/offers/check", **body)
            assert asked == {"each": 200, "total": 600, "first": 300}
            assert (await here.detail(keep))["sales"]["offers"] == []
            made = await ask(here, "POST", f"{path}/offers", **body)
            [one] = made["sales"]["offers"]
            assert (one["name_id"], one["buyer"]) == (ids[0], long)
            assert one["version_id"] is None
            await ask(here, "DELETE", f"{path}/names/{ids[0]}", 409)
            left = await ask(here, "DELETE", f"{path}/names/{ids[1]}")
            assert [each["name_id"] for each in left["names"]] == [ids[0]]
            files = list((tmp_path / "files" / "whatsapp-media").iterdir())
            assert len(files) == 2  # the company's own, and the one on the offer

    run(exercise())


def seen_as(cover: dict[str, Any]) -> dict[str, Any]:
    return {key: one for key, one in cover.items() if key != "cover_id"}
