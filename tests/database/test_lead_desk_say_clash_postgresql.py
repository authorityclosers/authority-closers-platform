"""Real migrated PostgreSQL: two answers that name different prices for the same thing. Whoever
may say yes sees both, the newer one waits, and the owner's own-only price is never beside
another. Made-up people and prices only."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import Engine

from ac_platform.ask_dipak.seller_path import facts
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_founders_brain_review_postgresql import BRAIN, ok, own, refused, yes
from tests.database.test_lead_desk_say_postgresql import DESK, PRICE, PRICE_SAYS, shop
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE

AGAIN = "How much is a lamp?"
AGAIN_SAYS = "One lamp is ₹179."


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def items(client: Any) -> list[dict[str, Any]]:
    return list((await ok(client.get(f"{BRAIN}/review")))["items"])


async def live(here: Any) -> set[str]:
    async with here.sessions() as db:
        return {fact.answer for fact in (await facts(db, here.tenant)).values()}


def test_the_newer_price_waits_beside_the_older_until_somebody_looks_at_both(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
            # The owner's own words wait too; other prices for other things don't.
            saved = await ok(own(here.owner, AGAIN, AGAIN_SAYS, topic="Price"))
            assert saved["draft"] is True
            await ok(own(here.owner, "What does shipping cost?", "Shipping is ₹60."))
            await ok(own(here.owner, "How low may we go?", "A lamp for ₹137.", owner_only=True))
            assert await live(here) == {PRICE_SAYS, "Shipping is ₹60."}

            (card,) = await items(here.owner)
            assert card["answer"] == AGAIN_SAYS
            (beside,) = card["beside"]
            assert (beside["question"], beside["answer"]) == (PRICE, PRICE_SAYS)
            assert "₹137" not in json.dumps(card, ensure_ascii=False)
            assert "different price" in await refused(yes(here.owner, card), 409)
            assert AGAIN_SAYS not in await live(here)

            # Both are right: it goes out, and the pair doesn't come up again.
            assert (await ok(yes(here.owner, card, both=True)))["items"] == []
            assert AGAIN_SAYS in await live(here)
            assert await items(here.owner) == []

    run(exercise())


def test_the_older_one_put_away_or_the_newer_changed_ends_it(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path) as here:
            await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
            await ok(own(here.admin, AGAIN, AGAIN_SAYS, topic="Price"))
            (card,) = await items(here.owner)
            other = card["beside"][0]
            left = await ok(
                here.owner.post(
                    f"{BRAIN}/review/leave",
                    json={"key": other["key"], "seen": other["seen"]},
                    headers=WRITE,
                )
            )
            (card,) = left["items"]
            assert "beside" not in card
            await ok(yes(here.owner, card))
            assert await live(here) == {AGAIN_SAYS}

            # Changed to the same price on the way: nothing is left to look at.
            await ok(own(here.owner, "Price of a lamp?", "A lamp costs ₹150."))
            (card,) = await items(here.owner)
            await ok(yes(here.owner, card, change={"answer": "A lamp costs ₹179."}))
            assert await items(here.owner) == []
            assert await live(here) == {AGAIN_SAYS, "A lamp costs ₹179."}

    run(exercise())


def test_two_that_stood_already_come_up_once_it_is_on_and_not_before(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with shop(postgres_harness, tmp_path, on=False) as here:
            await ok(own(here.owner, PRICE, PRICE_SAYS, topic="Price"))
            saved = await ok(own(here.owner, AGAIN, AGAIN_SAYS, topic="Price"))
            assert "draft" not in saved
            assert await items(here.owner) == []
            await ok(here.owner.put(f"{DESK}/say", json={"on": True}, headers=WRITE))
            (card,) = await items(here.owner)
            assert card["answer"] == AGAIN_SAYS and card["live"] is True
            assert card["beside"][0]["answer"] == PRICE_SAYS
            await ok(yes(here.owner, card, both=True))
            assert await items(here.owner) == []

    run(exercise())
