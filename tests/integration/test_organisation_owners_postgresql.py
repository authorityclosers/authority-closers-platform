"""PostgreSQL proof that an organisation can have several owners and never none: whatever two
people do in the same second (step down, close an account, make someone an owner), one owner
who can sign in is left, and nobody is told anything twice."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import verify_audit_chain_sync
from ac_platform.http.auth import install_identity_http
from ac_platform.http.organisation import install_organisation_http
from ac_platform.http.problem import register_problem_handlers
from ac_platform.http.routes import RouteContext
from ac_platform.http.routes.account_deletion import install as install_account_deletion
from ac_platform.identity.application import AsyncIdentityApplication
from ac_platform.identity.models import DeletionRequest
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.organisations.owners_email import OWNERS_EVENT
from ac_platform.outbox.models import OutboxEvent
from ac_platform.tenancy.models import Membership, Organisation, Tenant
from tests.integration.test_password_identity_http_postgresql import _Harness, _run_async
from tests.integration.test_password_identity_http_postgresql import (
    postgres_harness as _postgres_harness,
)
from tests.integration.test_sales_xray_account_deletion_postgresql import _person
from tests.integration.test_sales_xray_provider_sign_in_postgresql import SALES_ORIGIN, _settings

NAME = "Fictional Two Owners"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[_Harness]:
    yield from _postgres_harness.__wrapped__()


class World:
    """One organisation (two owners, one member) and a signed-in browser for each."""

    def __init__(self, harness: _Harness, client: httpx.AsyncClient) -> None:
        self.harness, self.client = harness, client
        self.tenant = uuid4()
        self.tokens: dict[UUID, str] = {}
        with Session(harness.engine) as db, db.begin():
            db.add(Tenant(id=self.tenant, slug=f"sx-owners-{self.tenant.hex}", name=NAME))
            db.flush()
            self.first, self.second, self.member = (_person(db, x) for x in ("a", "b", "c"))
            db.add(
                Organisation(
                    tenant_id=self.tenant,
                    created_by_person_id=self.first,
                    creation_command_id=uuid4(),
                    domain_verification_token=uuid4().hex * 2,
                )
            )
            db.flush()
            # The database itself takes two owners; no migration was needed.
            for person, role in (
                (self.first, "owner"),
                (self.second, "owner"),
                (self.member, "member"),
            ):
                db.add(Membership(tenant_id=self.tenant, person_id=person, role=role))

    async def send(self, person: UUID, path: str, body: dict[str, Any]) -> httpx.Response:
        return await self.client.post(
            path,
            json=body,
            headers={
                "cookie": f"{self.cookie}={self.tokens[person]}",
                "origin": SALES_ORIGIN,
                "Idempotency-Key": str(uuid4()),
            },
        )

    def step_down(self, person: UUID) -> Awaitable[httpx.Response]:
        return self.send(person, "/v1/organisation/owners/step-down", {"confirm_name": NAME})

    def add(self, person: UUID, target: UUID) -> Awaitable[httpx.Response]:
        return self.send(
            person,
            "/v1/organisation/owners",
            {"person_id": str(target), "confirm_name": NAME},
        )

    def close(self, person: UUID) -> Awaitable[httpx.Response]:
        return self.send(person, "/v1/me/account-deletion", {"confirm": "DELETE"})

    def transfer(self, person: UUID, target: UUID) -> Awaitable[httpx.Response]:
        return self.send(
            person,
            "/v1/organisation/owner",
            {"person_id": str(target), "confirm_name": NAME},
        )

    async def change(self, person: UUID, target: UUID, role: str | None) -> httpx.Response:
        """Another role for this member, or none: they are removed."""
        return await self.client.request(
            "DELETE" if role is None else "PATCH",
            f"/v1/organisation/members/{target}",
            json=None if role is None else {"role": role},
            headers={
                "cookie": f"{self.cookie}={self.tokens[person]}",
                "origin": SALES_ORIGIN,
                "Idempotency-Key": str(uuid4()),
            },
        )

    async def together(self, *calls: Awaitable[httpx.Response]) -> list[httpx.Response]:
        """Every call is on its way before the organisation's row is let go."""
        with Session(self.harness.engine) as held, held.begin():
            held.scalar(
                select(Organisation).where(Organisation.tenant_id == self.tenant).with_for_update()
            )
            tasks = [asyncio.ensure_future(call) for call in calls]
            await asyncio.sleep(1)
        return list(await asyncio.wait_for(asyncio.gather(*tasks), timeout=30))

    def usable(self) -> set[UUID]:
        with Session(self.harness.engine) as db:
            closing = select(DeletionRequest.person_id)
            return set(
                db.scalars(
                    select(Membership.person_id).where(
                        Membership.tenant_id == self.tenant,
                        Membership.role == "owner",
                        Membership.status == "active",
                        Membership.person_id.not_in(closing),
                    )
                )
            )

    def told(self) -> list[str]:
        with Session(self.harness.engine) as db:
            rows = db.scalars(select(OutboxEvent).where(OutboxEvent.event_type == OWNERS_EVENT))
            return sorted(
                row.payload["recipient_person_id"]
                for row in rows
                if row.payload["organisation_id"] == str(self.tenant)
            )

    def actions(self) -> list[str]:
        with Session(self.harness.engine) as db:
            assert verify_audit_chain_sync(db, self.tenant).valid
            return list(
                db.scalars(select(AuditEvent.action).where(AuditEvent.tenant_id == self.tenant))
            )


def _run(harness: _Harness, exercise: Callable[[World], Awaitable[None]]) -> None:
    async def scenario() -> None:
        engine = create_async_engine(harness.schema_url, pool_pre_ping=True)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        settings = _settings(harness, tenant_id=uuid4())
        application = FastAPI()
        register_problem_handlers(application)
        actor = install_identity_http(application, settings=settings, sessions=sessions)
        install_organisation_http(application, settings=settings, require_actor=actor)
        install_account_deletion(
            application, RouteContext(settings=settings, require_actor=actor, sessions=sessions)
        )
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=application, client=("127.0.0.1", 12345)),
                base_url=SALES_ORIGIN,
            ) as client:
                world = World(harness, client)
                world.cookie = settings.session_cookie_name
                async with sessions() as db, db.begin():
                    identity = AsyncIdentityApplication(
                        db, token_pepper=settings.session_token_pepper.get_secret_value()
                    )
                    for person in (world.first, world.second, world.member):
                        issued = await identity.issue_authenticated_session(person)
                        world.tokens[person] = issued.token
                        row = await db.get(IdentitySession, issued.metadata.id)
                        assert row is not None
                        row.selected_tenant_id = world.tenant
                        row.created_at = datetime.now(UTC) - timedelta(minutes=1)
                await exercise(world)
        finally:
            await engine.dispose()

    _run_async(scenario())


def _refusal(response: httpx.Response) -> str:
    """The code of a refusal; a busy row says "retry" and has no code of its own."""
    body = response.json()
    detail = body.get("detail")
    if isinstance(detail, dict):
        return str(detail["code"])
    return "busy" if "retry" in str(detail) else str(body.get("code"))


def test_two_owners_step_down_in_the_same_second(postgres_harness: _Harness) -> None:
    async def exercise(world: World) -> None:
        answers = await world.together(world.step_down(world.first), world.step_down(world.second))
        assert sorted(answer.status_code for answer in answers) == [200, 409]
        assert _refusal(next(a for a in answers if a.status_code == 409)) in {"last_owner", "busy"}
        assert len(world.usable()) == 1
        (left,) = world.usable()
        again = await world.step_down(left)
        assert again.status_code == 409 and _refusal(again) == "last_owner"
        assert world.actions() == ["organisation.owner_stepped_down"]
        assert world.told() == sorted([str(world.first), str(world.second)])

    _run(postgres_harness, exercise)


def test_one_steps_down_while_the_other_closes_the_account(postgres_harness: _Harness) -> None:
    async def exercise(world: World) -> None:
        down, closed = await world.together(world.step_down(world.first), world.close(world.second))
        assert sorted([down.status_code, closed.status_code]) == [200, 409], (
            down.text,
            closed.text,
        )
        assert len(world.usable()) == 1
        if closed.status_code == 409:
            assert _refusal(closed) in {"transfer_ownership_first", "busy"}
        else:
            assert _refusal(down) in {"last_owner", "busy"}

    _run(postgres_harness, exercise)


def test_both_close_their_accounts_in_the_same_second(postgres_harness: _Harness) -> None:
    async def exercise(world: World) -> None:
        answers = await world.together(world.close(world.first), world.close(world.second))
        assert sorted(answer.status_code for answer in answers) == [200, 409]
        refused = next(answer for answer in answers if answer.status_code == 409)
        assert _refusal(refused) == "transfer_ownership_first"
        # The one who stays is told, once, and is still an owner who can sign in.
        (left,) = world.usable()
        assert world.told() == [str(left)]
        assert (await world.add(left, world.member)).status_code == 200
        assert world.usable() == {left, world.member}

    _run(postgres_harness, exercise)


def test_a_closed_owner_does_not_count(postgres_harness: _Harness) -> None:
    async def exercise(world: World) -> None:
        assert (await world.close(world.second)).status_code == 200
        refused = await world.step_down(world.first)
        assert refused.status_code == 409 and _refusal(refused) == "last_owner"
        assert _refusal(await world.close(world.first)) == "transfer_ownership_first"
        assert world.usable() == {world.first}
        # Closed is closed: nobody makes that person an owner again.
        assert (await world.add(world.first, world.second)).status_code in {404, 409}

    _run(postgres_harness, exercise)


def test_someone_becomes_an_owner_while_closing_the_account(postgres_harness: _Harness) -> None:
    async def exercise(world: World) -> None:
        added, closed = await world.together(
            world.add(world.first, world.member), world.close(world.member)
        )
        assert closed.status_code in {200, 409} and added.status_code in {200, 404, 409}
        assert world.first in world.usable() and world.second in world.usable()
        if closed.status_code == 200:
            assert world.member not in world.usable()

    _run(postgres_harness, exercise)


def test_both_owners_make_the_same_person_an_owner(postgres_harness: _Harness) -> None:
    async def exercise(world: World) -> None:
        answers = await world.together(
            world.add(world.first, world.member), world.add(world.second, world.member)
        )
        assert sorted(answer.status_code for answer in answers) == [200, 409]
        refused = next(answer for answer in answers if answer.status_code == 409)
        assert _refusal(refused) in {"already_owner", "busy"}
        assert world.usable() == {world.first, world.second, world.member}
        assert world.actions() == ["organisation.owner_added"]
        # Three owners, one mail each.
        assert world.told() == sorted(map(str, (world.first, world.second, world.member)))

    _run(postgres_harness, exercise)


def test_passing_it_on_while_the_other_owner_goes(postgres_harness: _Harness) -> None:
    async def exercise(world: World) -> None:
        # One gives the ownership to the member while the other steps down or closes.
        moved, down = await world.together(
            world.transfer(world.first, world.member), world.step_down(world.second)
        )
        assert {moved.status_code, down.status_code} <= {200, 409}, (moved.text, down.text)
        assert 200 in {moved.status_code, down.status_code}
        assert world.usable()

    async def closing(world: World) -> None:
        moved, closed = await world.together(
            world.transfer(world.first, world.member), world.close(world.member)
        )
        assert moved.status_code in {200, 404, 409} and closed.status_code in {200, 409}
        assert world.second in world.usable()
        # Whoever is left, the last one cannot go.
        for person in sorted(world.usable(), key=str):
            await world.step_down(person)
        assert len(world.usable()) == 1

    _run(postgres_harness, exercise)
    _run(postgres_harness, closing)


@pytest.mark.parametrize("role", ["viewer", None])
def test_one_owner_lowers_the_person_the_other_makes_an_owner(
    postgres_harness: _Harness, role: str | None
) -> None:
    async def exercise(world: World) -> None:
        added, changed = await world.together(
            world.add(world.first, world.member), world.change(world.second, world.member, role)
        )
        assert added.status_code in {200, 404, 409}, added.text
        assert changed.status_code in {200, 204, 409}, changed.text
        assert {world.first, world.second} <= world.usable()
        # An owner once made is not lowered by the late command.
        if added.status_code == 200:
            assert world.member in world.usable()

    _run(postgres_harness, exercise)


def test_a_former_owner_has_no_owner_powers_in_the_open_tab(postgres_harness: _Harness) -> None:
    async def exercise(world: World) -> None:
        assert (await world.step_down(world.first)).status_code == 200
        for answer in (
            await world.add(world.first, world.member),
            await world.transfer(world.first, world.member),
            await world.step_down(world.first),
        ):
            assert answer.status_code == 403, answer.text
        assert (await world.change(world.first, world.second, "member")).status_code == 409
        assert (await world.change(world.first, world.second, None)).status_code == 409
        assert (await world.change(world.first, world.first, "member")).status_code == 403
        assert world.usable() == {world.second}

    _run(postgres_harness, exercise)
