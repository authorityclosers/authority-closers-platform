"""Real migrated PostgreSQL: a special price for one lead. A seller asks, only the founder
answers, and nothing of it reaches another lead, another seller or the founder's answers.
Made-up people and prices only."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.models import Lead
from ac_platform.product_updates.models import Notification
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_founders_brain_review_postgresql import BRAIN, ok, own, refused, signed_in
from tests.database.test_lead_desk_say_postgresql import (
    DESK,
    PRICE,
    PRICE_SAYS,
    lead_of,
    shop,
)
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE
from tests.database.test_lists_no_buyers_postgresql import stands_in

FLOOR = "Fictional floor of ₹137"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def prices(client: Any, lead: str) -> Any:
    return client.get(f"{DESK}/leads/{lead}/say/price")


def ask(client: Any, lead: str, pieces: int, each: int, command: str | None = None) -> Any:
    body = {"command_id": command or str(uuid4()), "pieces": pieces, "each": each}
    return client.post(f"{DESK}/leads/{lead}/say/price", json=body, headers=WRITE)


def answer(client: Any, lead: str, price: dict[str, Any], said: str, **more: Any) -> Any:
    body = {"command_id": str(uuid4()), "answer": said, **more}
    path = f"{DESK}/leads/{lead}/say/price/{price['id']}/answer"
    return client.post(path, json=body, headers=WRITE)


def test_a_special_price_is_asked_answered_and_stays_with_its_lead(
    postgres_harness: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
            lead = await lead_of(here, "Kiran Fictional", "+919876500041")
            other = await lead_of(here, "Mina Fictional", "+919876500042")
            brain_before = await ok(here.owner.get(BRAIN))

            command = str(uuid4())
            asked = await ok(ask(here.seller, lead, 100, 170, command))
            (one,) = asked["asked"]
            assert (one["state"], one["pieces"], one["asked"], one["mine"]) == (
                "waits",
                100,
                170,
                True,
            )
            # The same tap twice is one question; a second price waits for the first.
            assert len((await ok(ask(here.seller, lead, 100, 170, command)))["asked"]) == 1
            await refused(ask(here.seller, lead, 100, 160), 409)

            # The owner has one line in the bell and one in his list; nobody else has the list.
            async with here.sessions() as db:
                (bell,) = (
                    await db.scalars(
                        select(Notification).where(
                            Notification.person_id == here.who["owner"],
                            Notification.title.contains("special price"),
                        )
                    )
                ).all()
            assert "100 × ₹170 = ₹17,000" in (bell.body or "")
            (waits,) = (await ok(here.owner.get(f"{DESK}/say/prices")))["waiting"]
            assert waits["lead_name"] == "Kiran Fictional" and waits["price"]["id"] == one["id"]
            for client in (here.seller, here.admin):
                await refused(client.get(f"{DESK}/say/prices"), 403)
                await refused(answer(client, lead, one, "yes"), 403)

            # Another price, with a last day.
            await refused(answer(here.owner, lead, one, "other"), 422)
            far = datetime.now(IST).date() + timedelta(days=200)
            await refused(answer(here.owner, lead, one, "yes", until=far.isoformat()), 422)
            await ok(answer(here.owner, lead, one, "other", each=180))
            await refused(answer(here.owner, lead, one, "no"), 409)
            (given,) = (await ok(prices(here.seller, lead)))["asked"]
            assert (given["state"], given["each"]) == ("other", 180)
            last = date.fromisoformat(given["until"])
            assert last == datetime.now(IST).date() + timedelta(days=7)
            detail = await ok(here.seller.get(f"{DESK}/leads/{lead}"))
            assert detail["say"]["price"]["each"] == 180
            said = [event["special"] for event in detail["events"] if event.get("special")]
            assert sorted(line["did"] for line in said) == ["asked", "other"]

            # It is no answer of the founder's and no other lead knows it.
            assert await ok(here.owner.get(BRAIN)) == brain_before
            assert "special" not in json.dumps(await ok(here.seller.get(f"{DESK}/leads/{other}")))
            assert (await ok(prices(here.seller, other)))["asked"] == []
            found = await ok(
                here.seller.post(
                    f"{DESK}/leads/{lead}/say/find", json={"words": "lamp price"}, headers=WRITE
                )
            )
            assert [line["answer"] for line in found["answers"]] == [PRICE_SAYS]

            # After its last day it is over.
            from ac_platform.lead_desk import store

            later = datetime.now(UTC) + timedelta(days=9)
            monkeypatch.setattr(store, "utcnow", lambda: later)
            (over,) = (await ok(prices(here.seller, lead)))["asked"]
            assert over["state"] == "ended" and over["each"] is None
            assert "price" not in (await ok(here.seller.get(f"{DESK}/leads/{lead}")))["say"]

    run(exercise())


def test_a_no_reads_the_same_whatever_was_asked_and_hints_at_nothing(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
            await ok(own(here.owner, "How low may we go?", FLOOR, owner_only=True))
            heard = []
            # One above the floor, one on it, one below it.
            for at, each in enumerate((150, 137, 90)):
                lead = await lead_of(here, "Kiran Fictional", f"+91987650005{at}")
                asked = await ok(ask(here.seller, lead, 50, each))
                await ok(answer(here.owner, lead, asked["asked"][0], "no"))
                after = await ok(prices(here.seller, lead))
                detail = (await ok(here.seller.get(f"{DESK}/leads/{lead}")))["say"]
                words = json.dumps([asked, after, detail])
                assert "floor" not in words and (each == 137 or "137" not in words)
                (line,) = after["asked"]
                assert line["each"] is None and line["until"] is None
                heard.append(
                    {
                        key: value
                        for key, value in line.items()
                        if key not in ("id", "asked", "asked_at")
                    }
                )
            assert heard[0] == heard[1] == heard[2]
            # A reason can't be sent along: there is no place for one.
            lead = await lead_of(here, "Kiran Fictional", "+919876500059")
            (one,) = (await ok(ask(here.seller, lead, 50, 150)))["asked"]
            await refused(answer(here.owner, lead, one, "no", reason="Never below 137"), 422)

    run(exercise())


async def told(here: Any, person: UUID) -> list[str]:
    async with here.sessions() as db:
        rows = await db.scalars(
            select(Notification.title).where(
                Notification.person_id == person, Notification.title.contains("a special price")
            )
        )
        return [title for title in rows if "asks" not in title]


def test_the_request_goes_with_the_lead_to_whoever_has_it_now(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            state = await seed(here.base.setup.engine, tenant_id=here.tenant, role="member")
            second = await signed_in(here.base, state, "Sana Made-up")

            async def moved(name: str, phone: str) -> tuple[str, dict[str, Any]]:
                lead = await lead_of(here, name, phone)
                (one,) = (await ok(ask(here.seller, lead, 10, 150)))["asked"]
                async with here.sessions() as db, db.begin():
                    await db.execute(
                        update(Lead)
                        .where(Lead.id == UUID(lead))
                        .values(owner_person_id=state.person_id)
                    )
                return lead, one

            # The one who has the lead now hears the answer; the one before hears no more of it.
            lead, one = await moved("Kiran Fictional", "+919876500063")
            assert (await ok(prices(second, lead)))["asked"][0]["state"] == "waits"
            await ok(answer(here.owner, lead, one, "yes"))
            assert len(await told(here, state.person_id)) == 1
            assert await told(here, here.who["seller"]) == []

            # Or takes it back and asks for another.
            lead, one = await moved("Mina Fictional", "+919876500064")
            path = f"{DESK}/leads/{lead}/say/price/{one['id']}/back"
            body = {"command_id": str(uuid4())}
            await refused(here.seller.post(path, json=body, headers=WRITE), 404)
            assert (await ok(second.post(path, json=body, headers=WRITE)))["asked"] == []
            assert len((await ok(ask(second, lead, 10, 160)))["asked"]) == 1
            await second.aclose()

    run(exercise())


def test_the_owner_may_change_the_answer(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            lead = await lead_of(here, "Kiran Fictional", "+919876500065")
            (one,) = (await ok(ask(here.seller, lead, 10, 150)))["asked"]
            await ok(answer(here.owner, lead, one, "yes"))
            # Another tap that hasn't seen the answer changes nothing.
            await refused(answer(here.owner, lead, one, "no"), 409)
            await refused(answer(here.admin, lead, one, "no", instead=True), 403)
            await ok(answer(here.owner, lead, one, "other", each=170, instead=True))
            (now,) = (await ok(prices(here.seller, lead)))["asked"]
            assert (now["state"], now["each"]) == ("other", 170)
            await ok(answer(here.owner, lead, one, "no", instead=True))
            (now,) = (await ok(prices(here.seller, lead)))["asked"]
            assert (now["state"], now["each"], now["until"]) == ("no", None, None)
            assert len(await told(here, here.who["seller"])) == 3

    run(exercise())


def test_who_may_ask_and_take_back(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            state = await seed(here.base.setup.engine, tenant_id=here.tenant, role="member")
            second = await signed_in(here.base, state, "Sana Made-up")
            lead = await lead_of(here, "Kiran Fictional", "+919876500061")
            await refused(ask(second, lead, 10, 150), 404)
            await refused(prices(second, lead), 404)
            await refused(ask(here.owner, lead, 10, 150), 403)
            (one,) = (await ok(ask(here.seller, lead, 10, 150)))["asked"]
            path = f"{DESK}/leads/{lead}/say/price/{one['id']}/back"
            body = {"command_id": str(uuid4())}
            await refused(here.owner.post(path, json=body, headers=WRITE), 403)
            assert (await ok(here.seller.post(path, json=body, headers=WRITE)))["asked"] == []
            assert (await ok(here.owner.get(f"{DESK}/say/prices")))["waiting"] == []
            await refused(answer(here.owner, lead, one, "yes"), 404)
            # A price the owner ends is over at once.
            (two,) = (await ok(ask(here.seller, lead, 10, 150)))["asked"]
            await ok(answer(here.owner, lead, two, "yes"))
            await ok(answer(here.owner, lead, two, "ended"))
            assert (await ok(prices(here.seller, lead)))["asked"][0]["state"] == "ended"
            await second.aclose()
            # Off: nothing of it answers.
            await ok(here.owner.put(f"{DESK}/say", json={"on": False}, headers=WRITE))
            await refused(prices(here.seller, lead), 404)
            await refused(ask(here.seller, lead, 10, 150), 404)
            await refused(here.owner.get(f"{DESK}/say/prices"), 404)
            assert UUID(lead)

    run(exercise())


def test_only_somebody_in_sales_gets_a_special_price(
    postgres_harness: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
            lead = await lead_of(here, "Tara Fictional", "+919876500049")
            async with here.sessions() as db:
                tenant = await db.scalar(select(Lead.tenant_id).where(Lead.id == UUID(lead)))
            assert tenant is not None

            async def waiting() -> list[str]:
                rows = (await ok(here.owner.get(f"{DESK}/say/prices")))["waiting"]
                return [row["lead_name"] for row in rows]

            await stands_in(here, tenant, lead, "partners")
            await refused(ask(here.seller, lead, 100, 170), 404)  # not theirs to open
            await refused(ask(here.admin, lead, 100, 170), 409)
            assert not (await ok(prices(here.admin, lead)))["can_ask"]
            await stands_in(here, tenant, lead, None)
            await ok(ask(here.seller, lead, 100, 170))
            assert "Tara Fictional" in await waiting()
            await stands_in(here, tenant, lead, "partners")
            assert "Tara Fictional" not in await waiting()

    run(exercise())
