"""An API key and the organisation's own app work with their person's role right now, over
HTTP on PostgreSQL (22 Dec 2026).

An Admin makes a key and connects the organisation's own app. The person's role then changes
through the same service the team page uses, and each next request reads as that role: the
whole team's leads while they run the organisation, their own leads as a Seller, no change at
all as a Viewer. When they leave, both stop and the app cannot renew; when they are added
again, neither comes back: a new key and a new connection are made. Fictional rows only.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import update

from ac_platform.http.routes import RouteContext
from ac_platform.integrations import keys, oauth
from ac_platform.integrations.oauth_http import install_oauth_http
from ac_platform.lead_desk.models import Lead
from ac_platform.organisations.service import OrganisationService
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_integrations_platform_apps_postgresql import _install
from tests.database.test_lead_desk_postgresql import _organisation

RETURN = "https://partner.example.test/cb"
SCOPES: list[object] = ["leads:read", "leads:write"]


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def _lead(tenant_id: Any, owner_id: Any, name: str) -> Lead:
    now = datetime.now(UTC)
    return Lead(
        id=uuid4(),
        tenant_id=tenant_id,
        revision=1,
        source="manual",
        payload={"name": name},
        name=name,
        stage="new",
        owner_person_id=owner_id,
        assigned_at=now,
        attempts=0,
        calls=0,
        repeats=0,
        test_data=False,
        created_at=now,
        updated_at=now,
    )


def test_keys_and_the_companys_app_follow_their_persons_role(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            tenant, owner = setup.state.tenant_id, setup.state.person_id
            maker = await seed(setup.engine, tenant_id=tenant, role="admin")
            _install(setup, setup.settings)
            install_oauth_http(
                setup.app, RouteContext(setup.settings, setup.require_actor, setup.sessions)
            )
            now = datetime.now(UTC)
            async with setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership).where(Membership.person_id == owner).values(role="owner")
                )
                db.add_all([_lead(tenant, owner, "Theirs"), _lead(tenant, maker.person_id, "Mine")])

            def give(sync: Any) -> tuple[str, dict[str, Any], str, str]:
                connection = sync.connection()
                key, _ = keys.create(
                    connection,
                    tenant_id=tenant,
                    person_id=maker.person_id,
                    name="Fictional app",
                    scopes=SCOPES,
                    expires_days=None,
                    environment=setup.settings.environment,
                    now=now,
                )
                made, secret = oauth.register_client(
                    connection,
                    tenant_id=tenant,
                    person_id=maker.person_id,
                    name="Company CRM",
                    redirect_uris=[RETURN],
                    confidential=True,
                    now=now,
                )
                code = oauth.issue_code(
                    connection,
                    client=oauth.find_client(connection, made["client_id"]),
                    tenant_id=tenant,
                    person_id=maker.person_id,
                    scopes=[str(scope) for scope in SCOPES],
                    redirect_uri=RETURN,
                    code_challenge=oauth.challenge_for("v" * 50),
                    now=now,
                )
                tokens = oauth.exchange_code(
                    connection,
                    code=code,
                    client_id=made["client_id"],
                    client_secret=secret,
                    redirect_uri=RETURN,
                    code_verifier="v" * 50,
                    now=now,
                )
                return key, tokens, made["client_id"], cast(str, secret)

            async with setup.sessions() as db, db.begin():
                key, tokens, client_id, client_secret = await db.run_sync(give)

            async def team(change: Any) -> None:
                async with setup.sessions() as db, db.begin():
                    await change(
                        OrganisationService(
                            db,
                            operations_tenant_id=setup.settings.operations_tenant_id,
                            public_learner_tenant_id=uuid4(),
                            seat_exempt=lambda _: True,
                        )
                    )

            async def role(name: str) -> None:
                await team(
                    lambda service: service.change_member_role(
                        tenant,
                        maker.person_id,
                        name,
                        uuid4(),
                        actor_person_id=owner,
                        operator_reference="fictional role change",
                    )
                )

            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as app:
                bearers = [
                    {"Authorization": f"Bearer {key}"},
                    {"Authorization": f"Bearer {tokens['access_token']}"},
                ]

                async def names(bearer: dict[str, str]) -> set[str]:
                    answer = await app.get("/v1/api/leads", headers=bearer)
                    assert answer.status_code == 200, answer.text
                    return {lead["name"] for lead in answer.json()["leads"]}

                for bearer in bearers:
                    assert (await app.get("/v1/api/me", headers=bearer)).json()[
                        "reach"
                    ] == "organisation"
                    assert await names(bearer) == {"Theirs", "Mine"}

                # A Seller now: both show the Seller's own leads, and still take a new one in.
                await role("member")
                for index, bearer in enumerate(bearers):
                    me = (await app.get("/v1/api/me", headers=bearer)).json()
                    assert (me["reach"], me["workspace"]["role"]) == ("person", "member")
                    seen = await names(bearer)
                    assert "Mine" in seen and "Theirs" not in seen
                    added = await app.post(
                        "/v1/api/leads",
                        headers=bearer,
                        json={"name": f"New {index}", "phone": f"+91980000010{index}"},
                    )
                    assert added.status_code == 201, added.text

                # A Viewer sees the team's work and changes nothing.
                await role("viewer")
                for bearer in bearers:
                    assert {"Theirs", "Mine"} <= await names(bearer)
                    refused = await app.post(
                        "/v1/api/leads",
                        headers=bearer,
                        json={"name": "No", "phone": "+919800000199"},
                    )
                    assert refused.status_code == 403
                    assert refused.json()["error"]["code"] == "role_read_only"

                # An Admin again: the organisation's reach is back with the role.
                await role("admin")
                for bearer in bearers:
                    assert (await app.get("/v1/api/me", headers=bearer)).json()[
                        "reach"
                    ] == "organisation"

                # Gone: both end at once, and the app cannot renew.
                await team(
                    lambda service: service.remove_member(
                        tenant,
                        maker.person_id,
                        uuid4(),
                        actor_person_id=owner,
                        operator_reference="fictional removal",
                    )
                )
                renew = {
                    "grant_type": "refresh_token",
                    "refresh_token": tokens["refresh_token"],
                    "client_id": client_id,
                    "client_secret": client_secret,
                }
                for bearer in bearers:
                    assert (await app.get("/v1/api/me", headers=bearer)).status_code == 401
                assert (await app.post("/v1/oauth/token", data=renew)).status_code == 400

                # Added again, as an Admin: what ended stays ended.
                await team(
                    lambda service: service.add_member(tenant, maker.person_id, "admin", uuid4())
                )
                for bearer in bearers:
                    assert (await app.get("/v1/api/me", headers=bearer)).status_code == 401
                assert (await app.post("/v1/oauth/token", data=renew)).status_code == 400
        finally:
            await setup.engine.dispose()

    run(exercise())
