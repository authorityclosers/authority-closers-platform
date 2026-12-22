"""Ask Dipak's questions have a limit per person and per company (http/question_limits.py)."""

from __future__ import annotations

from collections.abc import AsyncIterator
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


class World:
    """The chat's routes over a signed-in person who changes from request to request."""

    def __init__(self, *, shared: UUID | None = None) -> None:
        self.now = 0.0
        self.closed = 0
        self.tenant, self.person = uuid4(), uuid4()
        limits = QuestionLimits(
            shared=shared, limiter=InMemoryTokenBucketLimiter(clock=lambda: self.now)
        )

        async def require_actor(request: Request) -> AsyncIterator[Any]:
            try:
                actor = SimpleNamespace(tenant_id=self.tenant, person_id=self.person)
                yield SimpleNamespace(resolved=SimpleNamespace(actor=actor))
            finally:
                self.closed += 1

        write = Depends(limited(require_actor, limits), scope="function")
        app = FastAPI()

        @app.post(CHATS + "/{thread}/messages")
        async def send(thread: UUID, auth: Any = write) -> dict[str, bool]:
            return {"ok": True}

        @app.delete(CHATS + "/{thread}")
        async def delete(thread: UUID, auth: Any = write) -> dict[str, bool]:
            return {"ok": True}

        self.client = TestClient(app)

    def ask(self) -> Any:
        return self.client.post(f"{CHATS}/{uuid4()}/messages")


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
