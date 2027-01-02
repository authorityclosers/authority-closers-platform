"""Choose a company before continuing work (PostgreSQL)."""

from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import Engine, func, select

from ac_platform.lead_desk.models import Lead
from ac_platform.tenancy.models import Membership, MembershipStatus, Organisation, Tenant
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world

MARK = "Android SalesXrayApp/2.0.0 SalesXrayCompany/1"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


@pytest.mark.parametrize(
    ("companies_only", "agent"),
    [(True, "Browser"), (True, "Android SalesXrayApp/1.0.218"), (True, MARK), (False, MARK)],
)
def test_work_continues_in_the_selected_company(
    postgres_harness: Any, tmp_path: Path, companies_only: bool, agent: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path, companies_only=companies_only) as here:
            other, seller = uuid4(), here.seller.person_id
            async with here.setup.sessions() as db, db.begin():
                db.add(Tenant(id=other, slug=other.hex, name="Other company"))
                await db.flush()
                db.add(
                    Organisation(
                        tenant_id=other,
                        creation_command_id=uuid4(),
                        domain_verification_token=uuid4().hex * 2,
                    )
                )
                db.add(Membership(tenant_id=other, person_id=seller, role="member"))
                membership = await db.get(Membership, (here.tenant_id, seller))
                membership.status, membership.ended_at = MembershipStatus.INACTIVE.value, func.now()

            async def add() -> int:
                answer = await here.client.post(
                    f"{BASE}/leads",
                    json={"command_id": str(uuid4()), "name": "Asha", "phone": "+919800000022"},
                    headers=WRITE,
                )
                return int(answer.status_code)

            here.as_seller()
            here.client.headers["user-agent"] = agent
            assert await add() == 403
            context = await here.client.get("/v1/context")
            assert context.json()["tenant_id"] is None
            assert context.status_code == 200
            async with here.setup.sessions() as db:
                assert not await db.scalar(
                    select(func.count()).select_from(Lead).where(Lead.tenant_id == other)
                )
            # The page selects the available company in this session.
            chosen = await here.client.post(
                "/v1/context", json={"tenant_id": str(other)}, headers=WRITE
            )
            assert chosen.status_code == 200, chosen.text
            assert await add() == 201

    run(exercise())
