"""Ask Dipak's questions have a limit per person and per company (http/question_limits.py)."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient

from ac_platform.http.question_limits import (
    COMPANY_DAY,
    PERSON_DAY,
    PERSON_MINUTE,
    QuestionLimits,
    limited,
    words,
)
from ac_platform.http.rate_limits import InMemoryTokenBucketLimiter

CHATS = "/v1/sales-xray/ask-dipak/conversations"
MENTOR = "/v1/sales-xray/ask-dipak/mentor"


class Chats:
    """The questions the chats hold, as ``kept_questions`` reads them for every process."""

    def __init__(self) -> None:
        self.rows: list[tuple[UUID, UUID, datetime]] = []

    async def __call__(
        self, _database: Any, *, tenant_id: UUID, person_id: UUID | None, since: datetime
    ) -> list[tuple[UUID, datetime]]:
        return [
            (person, when)
            for tenant, person, when in self.rows
            if tenant == tenant_id and person_id in (None, person) and when >= since
        ]


class World:
    """The chat's routes over a signed-in person who changes from request to request."""

    def __init__(
        self, *, shared: UUID | None = None, chats: Chats | None = None, processes: int = 1
    ) -> None:
        self.now = 0.0
        self.closed = 0
        self.tenant, self.person = uuid4(), uuid4()
        limits = QuestionLimits(
            shared=shared,
            limiter=InMemoryTokenBucketLimiter(clock=lambda: self.now),
            kept=chats,
            processes=processes,
        )

        async def scalar(_statement: Any) -> None:
            return None

        async def require_actor(request: Request) -> AsyncIterator[Any]:
            try:
                actor = SimpleNamespace(tenant_id=self.tenant, person_id=self.person)
                yield SimpleNamespace(
                    resolved=SimpleNamespace(actor=actor), database=SimpleNamespace(scalar=scalar)
                )
            finally:
                self.closed += 1

        counted = limited(require_actor, limits)
        write = Depends(counted, scope="function")
        app = FastAPI()

        @app.post(CHATS + "/{thread}/messages")
        async def send(
            thread: UUID, request: Request, slow: bool = False, auth: Any = write
        ) -> dict[str, bool]:
            if chats is not None:
                chats.rows.append((self.tenant, self.person, datetime.now(UTC)))
            if slow:
                # The chat signs in again once a slow answer is there.
                async with asynccontextmanager(counted)(request):
                    pass
            return {"ok": True}

        @app.post(MENTOR)
        async def mentor(auth: Any = write) -> dict[str, bool]:
            return {"ok": True}

        @app.delete(CHATS + "/{thread}")
        async def delete(thread: UUID, auth: Any = write) -> dict[str, bool]:
            return {"ok": True}

        self.client = TestClient(app)

    def ask(self, *, slow: bool = False) -> Any:
        return self.client.post(f"{CHATS}/{uuid4()}/messages", params={"slow": slow})


def test_one_person_waits_and_the_others_go_on() -> None:
    world = World()
    asked = [world.ask().status_code for _ in range(PERSON_MINUTE.capacity)]
    assert asked == [200] * PERSON_MINUTE.capacity
    refused = world.ask()
    assert refused.status_code == 429
    assert refused.json()["detail"] == words(1)
    assert int(refused.headers["retry-after"]) >= 1
    # The sign-in's own transaction is closed each time, a refusal too.
    assert world.closed == PERSON_MINUTE.capacity + 1
    # Only questions count: anything else in the chat still works.
    assert world.client.delete(f"{CHATS}/{uuid4()}").status_code == 200
    # Another person of the same company asks as before, and so does this one a minute later.
    first, world.person = world.person, uuid4()
    assert world.ask().status_code == 200
    world.person, world.now = first, 61
    assert world.ask().status_code == 200


def test_a_company_has_a_days_limit_and_personal_is_not_a_company() -> None:
    def day(world: World) -> list[int]:
        answers = []
        for n in range(COMPANY_DAY.capacity + 1):
            if n % PERSON_MINUTE.capacity == 0:
                world.person = uuid4()
            answers.append(world.ask().status_code)
        return answers

    world = World()
    assert day(world) == [200] * COMPANY_DAY.capacity + [429]
    refused = world.ask()
    assert refused.json()["detail"].startswith("Your team has asked many questions today.")
    # Another company is not held up.
    world.tenant = uuid4()
    assert world.ask().status_code == 200

    shared = uuid4()
    personal = World(shared=shared)
    personal.tenant = shared
    assert set(day(personal)) == {200}


def test_a_persons_day_has_a_limit_too() -> None:
    world = World()
    answers = []
    for _ in range(PERSON_DAY.capacity + 5):
        answers.append(world.ask().status_code)
        world.now += 8
    assert answers[: PERSON_DAY.capacity] == [200] * PERSON_DAY.capacity
    assert 429 in answers[PERSON_DAY.capacity :]


def test_server_processes_share_one_count() -> None:
    chats = Chats()
    one, two = World(chats=chats), World(chats=chats)
    two.tenant, two.person = one.tenant, one.person
    asked = [
        (one if n % 2 else two).ask(slow=True).status_code for n in range(PERSON_MINUTE.capacity)
    ]
    assert asked == [200] * PERSON_MINUTE.capacity
    for process in (one, two):
        refused = process.ask()
        assert refused.status_code == 429
        assert refused.json()["detail"] == words(1)
        assert 1 <= int(refused.headers["retry-after"]) <= 60
    # A minute later the same person goes on.
    chats.rows = [(tenant, person, at - timedelta(minutes=1)) for tenant, person, at in chats.rows]
    assert one.ask().status_code == 200


def test_a_slow_answer_is_still_one_question() -> None:
    world = World()
    asked = [world.ask(slow=True).status_code for _ in range(PERSON_MINUTE.capacity)]
    assert asked == [200] * PERSON_MINUTE.capacity
    assert world.ask().status_code == 429


def test_one_company_at_its_days_limit_does_not_hold_up_another() -> None:
    chats = Chats()
    busy, other = World(chats=chats), World(chats=chats)
    asked = datetime.now(UTC) - timedelta(hours=3)
    chats.rows = [(busy.tenant, uuid4(), asked) for _ in range(COMPANY_DAY.capacity)]
    refused = busy.ask()
    assert refused.status_code == 429
    assert refused.json()["detail"].startswith("Your team has asked many questions today.")
    assert 20 * 3600 < int(refused.headers["retry-after"]) <= 21 * 3600
    assert other.ask().status_code == 200
    # The Personal workspace is not a company: only a person's own questions count there.
    personal = World(shared=busy.tenant, chats=chats)
    personal.tenant = busy.tenant
    assert personal.ask().status_code == 200


def test_the_coaching_door_counts_the_same_questions() -> None:
    world = World()
    asked = [world.client.post(MENTOR).status_code for _ in range(PERSON_MINUTE.capacity)]
    assert asked == [200] * PERSON_MINUTE.capacity
    assert world.client.post(MENTOR).status_code == 429
    assert world.ask().status_code == 429

    chats = Chats()
    world = World(chats=chats)
    asked_at = datetime.now(UTC) - timedelta(hours=2)
    chats.rows = [(world.tenant, world.person, asked_at)] * PERSON_DAY.capacity
    refused = world.client.post(MENTOR)
    assert refused.status_code == 429
    assert refused.json()["detail"].startswith("You have asked many questions today.")


def test_the_coaching_door_has_one_limit_over_all_server_processes() -> None:
    first = World(processes=3)
    processes = [first, World(processes=3), World(processes=3)]
    answered = 0
    for world in processes:
        world.tenant, world.person = first.tenant, first.person
        for _ in range(PERSON_MINUTE.capacity):
            answered += world.client.post(MENTOR).status_code == 200
    assert 0 < answered <= PERSON_MINUTE.capacity
    # A question in the chat counts once: the chats themselves are shared.
    chat = World(processes=3)
    asked = [chat.ask().status_code for _ in range(PERSON_MINUTE.capacity)]
    assert asked == [200] * PERSON_MINUTE.capacity
