"""A change of workspace never waits for what the person still reads (on disposable PostgreSQL).

"Couldn't switch" had one cause: the change locks the person and the session, and every
reading request of theirs held both for as long as it ran, a long report for up to a minute.
While such a report runs:
- the change of workspace and the person's next request go on at once;
- the report keeps the workspace it began in;
- signing out still waits for it, and so does taking the person out of the workspace.
"""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.conversation_intelligence.application import ConversationApplication
from ac_platform.identity.application import AsyncIdentityApplication
from ac_platform.identity.models import Person, utc_now
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.tenancy.models import Membership, Tenant
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run

PEPPER = b"a-made-up-pepper-that-is-long-enough"


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def test_a_running_report_does_not_hold_up_a_change_of_workspace(postgres_harness: Any) -> None:
    async def exercise() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)

        @asynccontextmanager
        async def request(wait: str = "10s") -> AsyncIterator[AsyncIdentityApplication]:
            async with sessions() as database, database.begin():
                await database.execute(text(f"SET LOCAL lock_timeout = '{wait}'"))
                yield AsyncIdentityApplication(database, token_pepper=PEPPER)

        person, first, second = uuid4(), uuid4(), uuid4()

        async def chosen() -> UUID | None:
            async with sessions() as database:
                return await database.scalar(
                    select(IdentitySession.selected_tenant_id).where(
                        IdentitySession.person_id == person
                    )
                )

        try:
            async with sessions() as database, database.begin():
                database.add(
                    Person(id=person, email="asha@example.test", email_verified_at=utc_now())
                )
                for tenant, name in ((first, "Brightline"), (second, "Northwind")):
                    database.add(Tenant(id=tenant, slug=f"switch-{tenant.hex[:12]}", name=name))
                await database.flush()
                for tenant in (first, second):
                    database.add(Membership(tenant_id=tenant, person_id=person, role="owner"))
            async with request() as identity:
                token = (await identity.issue_authenticated_session(person)).token
            async with request() as identity:
                await identity.select_tenant(token, first)

            async with request() as report:
                reading = await report.resolve_actor_read_only(
                    token, require_tenant=True, allow_workspace_change=True
                )
                started = time.monotonic()
                async with request("1s") as identity:
                    # As the route does it: signed in, then the change.
                    await identity.resolve_actor(token)
                    moved = await identity.select_tenant(token, second)
                assert moved.actor.tenant_id == second
                async with request("1s") as identity:
                    after = await identity.resolve_actor(token, require_tenant=True)
                assert after.actor.tenant_id == second
                assert time.monotonic() - started < 1
                assert reading.actor.tenant_id == first
                # What must wait for a running read still does.
                with pytest.raises(DBAPIError, match="lock"):
                    async with request("300ms") as identity:
                        await identity.revoke_self(token, after.actor.session_id)
                with pytest.raises(DBAPIError, match="lock"):
                    async with sessions() as database, database.begin():
                        await database.execute(text("SET LOCAL lock_timeout = '300ms'"))
                        await database.execute(
                            update(Membership)
                            .where(Membership.tenant_id == first, Membership.person_id == person)
                            .values(role="viewer")
                        )
            assert await chosen() == second

            # Playback must acquire SHARE before a second request can take
            # NO KEY UPDATE and then wait for the playback's KEY SHARE.
            async with sessions() as playback, playback.begin():
                viewer = await AsyncIdentityApplication(
                    playback, token_pepper=PEPPER
                ).resolve_actor_read_only(token, require_tenant=True)
                with pytest.raises(DBAPIError, match="lock"):
                    async with request("300ms") as writer:
                        await writer.resolve_actor(token)
                async with request("1s") as another:
                    simultaneous = await another.resolve_actor_read_only(token, require_tenant=True)
                    assert simultaneous.actor == viewer.actor
                    await ConversationApplication(playback).admit(
                        viewer.actor, shared_identity_locks=True
                    )

            # Two changes of one person still go one after the other.
            async with request() as identity:
                await identity.resolve_actor(token)
                with pytest.raises(DBAPIError, match="lock"):
                    async with request("300ms") as other:
                        await other.select_tenant(token, first)
            assert await chosen() == second
        finally:
            await engine.dispose()

    run(exercise())
