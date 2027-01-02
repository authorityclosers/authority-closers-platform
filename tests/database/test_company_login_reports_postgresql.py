"""Report lists for company and account sign-in (PostgreSQL)."""

from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import Engine

from ac_platform.bug_reports.http import install_bug_reports_http
from ac_platform.http.organisation import install_organisation_http
from ac_platform.http.routes import RouteContext
from ac_platform.tenancy.models import Membership, Organisation, Tenant
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE, world

MARK = "Android SalesXrayApp/2.0.0 SalesXrayCompany/1"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_company_login_lists_its_company_reports(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            setup, seller, other = here.setup, here.seller.person_id, uuid4()
            install_organisation_http(
                setup.app, settings=setup.settings, require_actor=setup.require_actor
            )
            install_bug_reports_http(
                setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
            )
            async with setup.sessions() as db, db.begin():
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
            for tenant, words in ((other, "Seen in the other"), (here.tenant_id, "Seen here")):
                chosen = await here.client.post(
                    "/v1/context", json={"tenant_id": str(tenant)}, headers=WRITE
                )
                assert chosen.status_code == 200, chosen.text
                made = await here.client.post(
                    "/v1/bug-reports",
                    json={"command_id": str(uuid4()), "words": words, "route": "/leads"},
                    headers=WRITE,
                )
                assert made.status_code == 201, made.text
            here.as_admin()
            given = await here.client.post(
                "/v1/organisation/company-logins",
                json={"action": "create", "person_id": str(seller)},
                headers={**WRITE, "Idempotency-Key": str(uuid4())},
            )
            assert given.status_code == 200, given.text
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app),
                base_url=ORIGIN,
                headers={"Origin": ORIGIN, "User-Agent": MARK},
            ) as phone:
                entered = await phone.post(
                    "/v1/auth/password/login",
                    json={
                        "email": given.json()["login"],
                        "password": given.json()["start_password"],
                        "new_password": "one-of-my-own-2027",
                    },
                )
                assert entered.status_code == 200, entered.text
                shown = (await phone.get("/v1/bug-reports/mine")).json()["items"]
            assert [item["words"] for item in shown] == ["Seen here"]
            here.as_seller()
            own = (await here.client.get("/v1/bug-reports/mine")).json()["items"]
            assert {item["words"] for item in own} == {"Seen here", "Seen in the other"}

    run(exercise())
