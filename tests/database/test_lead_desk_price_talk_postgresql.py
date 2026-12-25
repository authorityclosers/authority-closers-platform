"""Did a price come up in the call? Kept with the after-call answer, corrected on the lead,
undone and merged with the story, and never counted as won. Made-up names and numbers."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.lead_desk.models import Lead, LeadDealAmount, LeadEvent
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_desk_merge_undo_postgresql import merge, undo
from tests.database.test_lead_os_acceptance_postgresql import (
    BASE,
    ROOT,
    WRITE,
    World,
    later,
    world,
)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def talked(here: World, lead_id: str, **body: Any) -> httpx.Response:
    return await here.dispose(
        lead_id, connected=True, step="interested", follow_up_at=later(days=1), **body
    )


async def price(here: World, lead_id: str, key: str | None = None, **body: Any) -> httpx.Response:
    return await here.client.post(
        f"{BASE}/leads/{lead_id}/price",
        json={"command_id": key or str(uuid4()), **body},
        headers=WRITE,
    )


async def money(here: World) -> tuple[Any, ...]:
    """What the workspace's revenue says, and how many deal amounts it holds."""
    shown = await here.client.get(f"{BASE}/revenue")
    assert shown.status_code == 200, shown.text
    body = shown.json()
    async with here.setup.sessions() as db:
        rows = await db.scalar(
            select(func.count())
            .select_from(LeadDealAmount)
            .where(LeadDealAmount.tenant_id == here.tenant_id)
        )
    return body["won"], body["deals"], body["amount_not_set"], rows


def test_a_price_after_a_call_shows_is_corrected_and_never_counts_as_won(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Asha Price", "98760 74001")
            before = await money(here)
            first = await here.detail(lead)
            assert first["price"] is None and first["takes_price"] is True

            # An answer without it is stored as before.
            plain = await talked(here, lead)
            assert plain.status_code == 200, plain.text
            assert plain.json()["price"] is None
            answers = [e for e in await here.events(lead) if e.kind == "result"]
            assert "price" not in answers[-1].data

            quoted = await talked(here, lead, price={"said": "quoted", "amount": 250000})
            assert quoted.status_code == 200, quoted.text
            shown = quoted.json()["price"]
            assert (shown["said"], shown["amount"], shown["words"]) == ("quoted", 250000, None)
            assert shown["by_person_id"] == str(here.seller.person_id)
            assert datetime.now(UTC) - datetime.fromisoformat(shown["at"]) < timedelta(minutes=5)
            line = quoted.json()["events"][0]
            assert line["kind"] == "result" and line["price"]["amount"] == 250000

            # No price in the next call: what was quoted stays.
            none = await talked(here, lead, price={"said": "none"})
            assert none.json()["price"] == shown

            # Corrected by a manager: the newest stands, with who and when; the old one stays.
            here.as_admin()
            key, revision = str(uuid4()), none.json()["lead"]["revision"]
            fixed = await price(here, lead, key, said="quoted", amount=225000)
            assert fixed.status_code == 200, fixed.text
            assert fixed.json()["price"]["amount"] == 225000
            assert fixed.json()["price"]["by_person_id"] == str(here.setup.state.person_id)
            # An answer half filled in on the seller's phone is not refused for it.
            assert fixed.json()["lead"]["revision"] == revision
            # The same request again changes nothing.
            assert (await price(here, lead, key, said="quoted", amount=225000)).status_code == 200
            here.as_seller()
            kept = [e.data["price"] for e in await here.events(lead) if "price" in e.data]
            assert [(p["said"], p.get("amount")) for p in kept] == [
                ("quoted", 250000),
                ("none", None),
                ("quoted", 225000),
            ]

            # Words that are no single amount are kept as typed.
            words = await price(here, lead, said="budget", words="2 to 3 lakh")
            assert words.json()["price"]["words"] == "2 to 3 lakh"
            assert words.json()["price"]["amount"] is None

            # A long history never hides it: the page reads only its newest lines.
            async with here.setup.sessions() as db, db.begin():
                for minute in range(110):
                    db.add(
                        LeadEvent(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            lead_id=UUID(lead),
                            kind="note",
                            actor_person_id=here.seller.person_id,
                            data={"note": f"Fictional {minute}"},
                            created_at=datetime.now(UTC),
                        )
                    )
            far = await here.detail(lead)
            assert all("price" not in event for event in far["events"])
            assert far["price"]["words"] == "2 to 3 lakh"
            assert far["price"]["by_person_id"] == str(here.seller.person_id)

            # An answer whose amount was skipped hides nothing either.
            skipped = await talked(here, lead, price={"said": "quoted"})
            assert skipped.json()["price"]["words"] == "2 to 3 lakh"

            off = await price(here, lead, said="removed")
            assert off.status_code == 200 and off.json()["price"] is None

            # None of it is revenue.
            await price(here, lead, said="quoted", amount=900000)
            assert await money(here) == before

    run(exercise())


def test_a_price_goes_with_its_answers_undo_and_with_a_merge(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Ravi Price", "98760 74002")
            await talked(here, lead, price={"said": "budget", "amount": 50000})
            saved = await talked(here, lead, price={"said": "quoted", "amount": 80000})
            offer = saved.json()["undo_result"]
            assert offer is not None and saved.json()["price"]["amount"] == 80000
            back = await here.client.post(
                f"{BASE}/leads/{lead}/results/{offer['event_id']}/undo",
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": saved.json()["lead"]["revision"],
                },
                headers=WRITE,
            )
            assert back.status_code == 200, back.text
            assert (back.json()["price"]["said"], back.json()["price"]["amount"]) == (
                "budget",
                50000,
            )

            # Correcting a price does not take away the Undo of the answer before it.
            again = await talked(here, lead, price={"said": "quoted", "amount": 70000})
            assert again.json()["undo_result"] is not None
            fixed = await price(here, lead, said="quoted", amount=75000)
            assert fixed.json()["undo_result"] == again.json()["undo_result"]

            # Nobody talked: there is no price to keep.
            missed = await here.dispose(
                lead, connected=False, reason="did_not_pick", price={"said": "quoted", "amount": 1}
            )
            assert missed.status_code == 200, missed.text
            assert missed.json()["price"]["amount"] == 75000

            other = await here.add("Fictional Ravi Price", "98760 74003")
            await price(here, other, said="quoted", amount=90000)
            merged = await merge(here, lead, other)
            assert (await here.detail(lead))["price"]["amount"] == 90000
            assert (await undo(here, merged)).status_code == 200
            assert (await here.detail(lead))["price"]["amount"] == 75000
            assert (await here.detail(other))["price"]["amount"] == 90000

    run(exercise())


def test_a_price_is_changed_only_by_whoever_may_change_the_lead(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Meera Price", "98760 74004")
            other = await here.add("Fictional Neha Price", "98760 74005")
            loose = await here.add("Fictional Kiran Price", "98760 74006")
            assert (await price(here, lead, said="quoted", amount=60000)).status_code == 200
            cookie = here.setup.settings.session_cookie_name
            for role, reads in (("member", 404), ("viewer", 200)):
                person = await seed(
                    here.setup.engine, tenant_id=here.setup.state.tenant_id, role=role
                )
                here.client.cookies.set(cookie, await _session(here.setup, person))
                assert (await here.client.get(f"{BASE}/leads/{lead}")).status_code == reads
                refused = await price(here, lead, said="quoted", amount=1)
                assert refused.status_code in (403, 404), refused.text
            here.as_seller()
            for body in (
                {"said": "quoted"},
                {"said": "none"},
                {"said": "quoted", "amount": 0},
                {"said": "removed", "amount": 5},
                {"said": "quoted", "amount": 5, "words": "5"},
            ):
                assert (await price(here, lead, **body)).status_code == 422, body
            assert (await here.detail(lead))["price"]["amount"] == 60000

            # A lead they added that is nobody's now: read, as the rest of it, not changed.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(loose))
                    .values(
                        created_by_person_id=Lead.owner_person_id,
                        owner_person_id=None,
                        assigned_at=None,
                    )
                )
            assert (await here.detail(loose))["can_edit"] is False
            assert (await price(here, loose, said="quoted", amount=1)).status_code == 403

            # One request names one lead.
            key = str(uuid4())
            assert (await price(here, lead, key, said="quoted", amount=61000)).status_code == 200
            assert (await price(here, other, key, said="quoted", amount=1)).status_code == 409

            # Test data shows its price like any lead and changes no total.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == UUID(other)).values(test_data=True))
            before = await money(here)
            tested = await price(here, other, said="quoted", amount=99000)
            assert tested.status_code == 200 and tested.json()["price"]["amount"] == 99000
            assert await money(here) == before

            # A lead in the Bin takes no change.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == UUID(lead)).values(binned_at=datetime.now(UTC))
                )
            assert (await price(here, lead, said="quoted", amount=5)).status_code == 404

    run(exercise())
