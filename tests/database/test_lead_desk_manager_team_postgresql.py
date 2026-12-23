"""What a sales manager does for the team, on PostgreSQL through the HTTP API: the team's
targets in one read, the same target for several sellers at once, and a task given to a
seller. Each is asked by every role: owner, admin and manager may, nobody else. Fictional
people only."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, event, func, select, update

from ac_platform.lead_desk.models import LeadTarget, LeadTask
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import (
    BASE,
    ROOT,
    WRITE,
    World,
    later,
    world,
)

MAY = ("owner", "admin", "manager")
MAY_NOT = ("member", "viewer", "finance")


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def person(here: World, role: str) -> tuple[UUID, str]:
    state = await seed(here.setup.engine, tenant_id=here.tenant_id, role=role)
    return state.person_id, await _session(here.setup, state)


def sign_in(here: World, token: str) -> None:
    here.client.cookies.set(here.setup.settings.session_cookie_name, token)


async def set_all(here: World, people: list[UUID], calls: int, command: str = "") -> Any:
    return await here.client.put(
        f"{BASE}/targets/team",
        json={
            "command_id": command or str(uuid4()),
            "person_ids": [str(who) for who in people],
            "targets": [{"metric": "calls", "period": "day", "value": calls}],
        },
        headers=WRITE,
    )


async def give(here: World, owner: UUID | None, **extra: Any) -> Any:
    return await here.client.post(
        f"{BASE}/tasks",
        json={
            "command_id": str(uuid4()),
            "kind": "other",
            "title": "Listen to your best call",
            "starts_at": later(hours=1),
            **({"owner_person_id": str(owner)} if owner else {}),
            **extra,
        },
        headers=WRITE,
    )


def test_each_role_asks_for_the_team_targets_and_gives_a_task(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            seller = here.seller.person_id
            for role in (*MAY, *MAY_NOT):
                me, token = await person(here, role)
                sign_in(here, token)
                answers = {
                    "read": (await here.client.get(f"{BASE}/targets/team")).status_code,
                    "set": (await set_all(here, [seller], 40)).status_code,
                    "give": (await give(here, seller)).status_code,
                }
                allowed = role in MAY
                assert answers == dict.fromkeys(answers, 200 if allowed else 403), (role, answers)
                # Their own task stays their own, as before.
                if role in (*MAY, "member"):
                    mine = await give(here, None)
                    assert mine.status_code == 200, (role, mine.text)
                    assert mine.json()["owner_person_id"] == str(me)
                    assert mine.json()["created_by_name"] is None

    run(exercise())


def test_one_target_for_several_sellers_and_the_whole_team_in_one_read(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Team One", "98760 65002")
            here.as_seller()
            dialled = await here.client.post(
                f"{BASE}/leads/{lead_id}/calls/phone",
                json={"command_id": str(uuid4()), "duration_seconds": 45},
                headers=WRITE,
            )
            assert dialled.status_code == 200, dialled.text
            _, manager = await person(here, "manager")
            others = [(await person(here, "member"))[0] for _ in range(3)]
            everyone = [here.seller.person_id, *others]
            sign_in(here, manager)

            statements: list[str] = []

            def count(*args: Any) -> None:
                statements.append(args[2])

            async def reads() -> int:
                statements.clear()
                event.listen(here.setup.engine.sync_engine, "before_cursor_execute", count)
                try:
                    found = await here.client.get(f"{BASE}/targets/team")
                finally:
                    event.remove(here.setup.engine.sync_engine, "before_cursor_execute", count)
                assert found.status_code == 200, found.text
                return len(statements)

            command = str(uuid4())
            assert (await set_all(here, everyone[:1], 30)).status_code == 200
            one = await reads()
            first = await set_all(here, everyone, 40, command)
            assert first.status_code == 200, first.text
            again = await set_all(here, everyone, 40, command)
            assert again.status_code == 200
            # A read for one seller costs what a read for four does.
            assert await reads() == one
            async with here.setup.sessions() as db:
                rows = await db.scalar(
                    select(func.count()).where(LeadTarget.tenant_id == here.tenant_id)
                )
            assert rows == 1 + len(everyone)  # the retry added none

            team = {seller["person_id"]: seller for seller in again.json()["sellers"]}
            assert set(team) == {str(who) for who in everyone}
            assert all(seller["targets"][0]["value"] == 40 for seller in team.values())
            # The same progress the seller reads for themselves.
            mine = await here.client.get(
                f"{BASE}/targets", params={"person": str(here.seller.person_id)}
            )
            assert team[str(here.seller.person_id)]["progress"][0]["done"] == 1
            assert mine.json()["progress"][0]["done"] == 1
            effort = (await here.client.get(f"{BASE}/performance/sellers")).json()
            home = next(
                row for row in effort["sellers"] if row["person_id"] == str(here.seller.person_id)
            )
            assert home["inbound"]["attempted"] + home["cold"]["attempted"] == 1

            # Somebody who left has no targets, and none can be set for them.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == others[0])
                    .values(status="inactive", ended_at=func.now())
                )
            left = (await here.client.get(f"{BASE}/targets/team")).json()["sellers"]
            assert str(others[0]) not in {seller["person_id"] for seller in left}
            assert (await set_all(here, everyone, 50)).status_code == 422

            # A value of 0 takes the target away.
            none = await set_all(here, [here.seller.person_id, *others[1:]], 0)
            assert none.status_code == 200 and none.json()["sellers"] == []

    run(exercise())


def test_a_given_task_is_the_sellers_and_says_who_gave_it(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            _, token = await person(here, "manager")
            sign_in(here, token)
            given = await give(here, here.seller.person_id, note="Then tell me what worked")
            assert given.status_code == 200, given.text
            task = given.json()
            assert task["owner_person_id"] == str(here.seller.person_id)
            assert task["created_by_name"]

            here.as_seller()
            listed = [
                row
                for view in ("today", "upcoming")
                for row in (await here.client.get(f"{BASE}/tasks", params={"view": view})).json()[
                    "tasks"
                ]
            ]
            mine = next(row for row in listed if row["task_id"] == task["task_id"])
            assert mine["created_by_name"] == task["created_by_name"]
            done = await here.client.post(
                f"{BASE}/tasks/{task['task_id']}/done",
                json={"command_id": str(uuid4()), "expected_revision": task["revision"]},
                headers=WRITE,
            )
            assert done.status_code == 200, done.text

            # Not to somebody outside the team, and never on a lead's own task.
            sign_in(here, token)
            stranger = await give(here, uuid4())
            assert stranger.status_code == 422, stranger.text
            lead_id = await here.add("Fictional Team Two", "98760 65003")
            sign_in(here, token)
            on_lead = await here.client.post(
                f"{BASE}/leads/{lead_id}/tasks",
                json={
                    "command_id": str(uuid4()),
                    "kind": "other",
                    "starts_at": later(hours=1),
                    "owner_person_id": str(here.seller.person_id),
                },
                headers=WRITE,
            )
            assert on_lead.status_code == 422
            async with here.setup.sessions() as db:
                stored = await db.get(LeadTask, UUID(task["task_id"]))
                assert stored is not None and stored.status == "done"

    run(exercise())
