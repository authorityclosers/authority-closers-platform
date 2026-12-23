"""The duplicate scan on PostgreSQL (docs/product/lead-desk/duplicates.md, D2): one
organisation's leads only, never another's with the same people; an alternate number in a
lead's form matches another lead's phone; test data and merged leads are left out; "not the
same" keeps a pair out for good; a pair no longer found is removed. Made-up people only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.lead_desk import dupes, duplicate_scan
from ac_platform.lead_desk.models import Lead, LeadDuplicateDecision, LeadDuplicatePair
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import ROOT, world

NOW = datetime(2026, 10, 25, 12, 0, tzinfo=UTC)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def lead(
    tenant: UUID,
    name: str,
    phone: str | None = None,
    email: str | None = None,
    **extra: Any,
) -> Lead:
    return Lead(
        id=extra.pop("id", uuid4()),
        tenant_id=tenant,
        revision=1,
        source="manual",
        payload=extra.pop("payload", {"name": name}),
        name=name,
        phone=phone,
        email=email,
        stage="new",
        attempts=0,
        calls=0,
        repeats=0,
        test_data=extra.pop("test_data", False),
        created_at=NOW,
        updated_at=NOW,
        **extra,
    )


def test_one_organisation_at_a_time_and_what_is_left_out(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            other = (await seed(here.setup.engine)).tenant_id
            mine = here.tenant_id
            ids = {key: uuid4() for key in ("asha", "asha2", "neha", "neha2", "ravi", "ravi2")}
            async with here.setup.sessions() as db, db.begin():
                db.add_all(
                    [
                        # The same email apart from a typo, the same last ten digits, one name.
                        lead(
                            mine, "Asha Example", "+919876077001", "asha@gamil.com", id=ids["asha"]
                        ),
                        lead(
                            mine, "Asha Example", "+19876077001", "asha@gmail.com", id=ids["asha2"]
                        ),
                        # The same person in another organisation: never a pair.
                        lead(other, "Asha Example", "+919876077001", "asha@gamil.com"),
                        # An alternate number in one lead's form is the other lead's phone.
                        lead(
                            mine,
                            "Neha Demo",
                            "+919876077003",
                            id=ids["neha"],
                            payload={"Alternate Contact No": "98760 77004"},
                        ),
                        lead(mine, "Neha D", "+919876077004", id=ids["neha2"]),
                        # Test data never pairs.
                        lead(
                            mine, "Ravi Sample", "+919876077005", "ravi@example.com", id=ids["ravi"]
                        ),
                        lead(
                            mine,
                            "Ravi Sample",
                            "+919876077006",
                            "ravi@example.com",
                            id=ids["ravi2"],
                            test_data=True,
                        ),
                    ]
                )

            async def pairs() -> dict[frozenset[UUID], LeadDuplicatePair]:
                async with here.setup.sessions() as db:
                    rows = (
                        await db.scalars(
                            select(LeadDuplicatePair).where(LeadDuplicatePair.tenant_id == mine)
                        )
                    ).all()
                return {frozenset((row.first_lead_id, row.second_lead_id)): row for row in rows}

            async def scan(tenant: UUID) -> dict[str, Any]:
                async with here.setup.sessions() as db, db.begin():
                    return await duplicate_scan.scan(db, tenant, NOW)

            done = await scan(mine)
            found = await pairs()
            asha = frozenset((ids["asha"], ids["asha2"]))
            neha = frozenset((ids["neha"], ids["neha2"]))
            assert set(found) == {asha, neha}
            assert found[asha].band == "probable"
            assert "same email apart from a typo" in found[asha].reasons
            assert found[neha].band == "certain" and "same phone number" in found[neha].reasons
            assert done["pairs"] == 2
            # The other organisation has one lead: nothing, and nothing of ours.
            assert (await scan(other))["pairs"] == 0
            async with here.setup.sessions() as db:
                theirs = (
                    await db.scalars(
                        select(LeadDuplicatePair).where(LeadDuplicatePair.tenant_id == other)
                    )
                ).all()
            assert theirs == []

            # "Not the same" keeps the pair out for good; a merged lead pairs no more.
            first, second = sorted(neha)
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    LeadDuplicateDecision(
                        id=uuid4(),
                        tenant_id=mine,
                        first_lead_id=first,
                        second_lead_id=second,
                        decision="not_same",
                        decided_by_person_id=here.setup.state.person_id,
                        decided_at=NOW,
                    )
                )
                await db.execute(
                    update(Lead)
                    .where(Lead.id == ids["asha2"])
                    .values(merged_into_id=ids["asha"], merged_at=NOW)
                )
            again = await scan(mine)
            assert again["pairs"] == 0 and again["removed"] == 2
            assert again["not_same_kept_out"] == 1
            assert await pairs() == {}

    run(exercise())


def test_new_leads_get_their_own_pairs_and_the_others_stay(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """A lead that just came in is compared with the organisation's leads; only its pairs are
    written or removed, and the pairs of other leads stay as the last full scan left them."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            mine = here.tenant_id
            old, old2, new = uuid4(), uuid4(), uuid4()
            async with here.setup.sessions() as db, db.begin():
                db.add_all(
                    [
                        lead(mine, "Asha Example", "+919876078001", "asha@gamil.com", id=old),
                        lead(mine, "Asha Example", "+19876078001", "asha@gmail.com", id=old2),
                    ]
                )

            async def pairs() -> dict[frozenset[UUID], datetime]:
                async with here.setup.sessions() as db:
                    rows = (
                        await db.scalars(
                            select(LeadDuplicatePair).where(LeadDuplicatePair.tenant_id == mine)
                        )
                    ).all()
                return {
                    frozenset((row.first_lead_id, row.second_lead_id)): row.computed_at
                    for row in rows
                }

            async def scan(now: datetime, only: set[UUID] | None = None) -> dict[str, Any]:
                async with here.setup.sessions() as db, db.begin():
                    return await duplicate_scan.scan(db, mine, now, only=only)

            await scan(NOW)
            assert await pairs() == {frozenset((old, old2)): NOW}
            async with here.setup.sessions() as db, db.begin():
                db.add(lead(mine, "Asha E", "+449876078001", id=new))
            later = NOW + timedelta(minutes=5)
            assert (await scan(later, {new}))["pairs"] == 2
            assert await pairs() == {
                frozenset((old, old2)): NOW,
                frozenset((old, new)): later,
                frozenset((old2, new)): later,
            }
            # The new lead's number is corrected: its pairs go, the other one stays.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead).where(Lead.id == new).values(phone="+919876078999", name="Ravi")
                )
            assert (await scan(later, {new}))["removed"] == 2
            assert await pairs() == {frozenset((old, old2)): NOW}

    run(exercise())


def test_a_new_lead_is_compared_with_the_leads_it_could_be(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The database picks the leads with the new lead's phone or email, however they are
    written, and nobody else is read; a full scan finds the same pairs. A likeness in name
    alone shows after the full scan and stays from then on."""
    read: list[set[UUID]] = []
    find = dupes.find

    def seen(cards: Any, **options: Any) -> list[dupes.Pair]:
        read.append({card.lead_id for card in cards})
        return find(cards, **options)

    monkeypatch.setattr(dupes, "find", seen)

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            mine = here.tenant_id
            who = ("new", "number", "form", "typo", "mail", "capitals", "name", "other")
            ids = {key: uuid4() for key in who}
            async with here.setup.sessions() as db, db.begin():
                db.add_all(
                    [
                        lead(mine, "Asha E", "+19876079001", id=ids["number"]),
                        lead(
                            mine,
                            "Neha Demo",
                            "+919876079002",
                            id=ids["form"],
                            payload={"Alternate Contact No": "98760 79001"},
                        ),
                        lead(
                            mine,
                            "A Example",
                            "+919876079003",
                            "a.sha+web@gamil.com",
                            id=ids["typo"],
                        ),
                        lead(
                            mine,
                            "Ravi Sample",
                            "+919876079004",
                            id=ids["mail"],
                            payload={"Email 2": "Asha@gmail.com", "Budget": 40},
                        ),
                        lead(
                            mine,
                            "Meera Sample",
                            "+919876079006",
                            id=ids["capitals"],
                            payload={"Email 2": "ASHA@GMAIL.COM"},
                        ),
                        lead(mine, "Asha Example", id=ids["name"]),
                        lead(
                            mine,
                            "Pooja Demo",
                            "+919876079005",
                            "pooja@example.com",
                            id=ids["other"],
                        ),
                        lead(
                            mine, "Asha Example", "+919876079001", "asha@gmail.com", id=ids["new"]
                        ),
                    ]
                )
            names = {value: key for key, value in ids.items()}

            async def scan(only: set[UUID] | None = None) -> dict[str, Any]:
                async with here.setup.sessions() as db, db.begin():
                    return await duplicate_scan.scan(db, mine, NOW, only=only)

            async def pairs() -> dict[str, tuple[int, str, list[str]]]:
                """The new lead's pairs, by the other lead."""
                async with here.setup.sessions() as db:
                    rows = (
                        await db.scalars(
                            select(LeadDuplicatePair).where(LeadDuplicatePair.tenant_id == mine)
                        )
                    ).all()
                return {
                    names[({row.first_lead_id, row.second_lead_id} - {ids["new"]}).pop()]: (
                        row.score,
                        row.band,
                        row.reasons,
                    )
                    for row in rows
                    if ids["new"] in (row.first_lead_id, row.second_lead_id)
                }

            await scan({ids["new"]})
            alike = {"number", "form", "typo", "mail", "capitals"}
            assert {names[one] for one in read[-1]} == {"new", *alike}
            at_once = await pairs()
            assert set(at_once) == alike
            assert at_once["form"][1] == at_once["mail"][1] == "certain"

            await scan()
            assert len(read[-1]) == len(ids)
            after = await pairs()
            assert after == at_once | {"name": after["name"]}
            assert after["name"][1] == "possible"

            assert (await scan({ids["new"]}))["removed"] == 0
            assert {names[one] for one in read[-1]} == {"new", "name", *alike}
            assert await pairs() == after

    run(exercise())
