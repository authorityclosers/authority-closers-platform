"""PostgreSQL proof: API keys and connected apps end when their person's account closes, in
every workspace, and one that was never ended stops with the account all the same. Another
person's in the same workspace go on. Fictional rows only."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ac_platform.identity.models import DeletionRequest, Person
from ac_platform.integrations import keys, oauth
from ac_platform.integrations.errors import IntegrationError
from ac_platform.integrations.models import IntegrationApiKey, IntegrationOAuthGrant
from tests.integration.test_password_identity_http_postgresql import _Harness, _run_async
from tests.integration.test_password_identity_http_postgresql import (
    postgres_harness as _postgres_harness,
)
from tests.integration.test_sales_xray_account_deletion_postgresql import (
    _call,
    _organisation,
    _seed,
    _state,
)


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[_Harness]:
    yield from _postgres_harness.__wrapped__()


RETURN = "https://partner.example.test/cb"
VERIFIER = "v" * 50


def _access(
    harness: _Harness, workspace_id: UUID, person_id: UUID
) -> tuple[str, dict[str, Any], str, str]:
    """An API key, a connected app's tokens and its client id, and a code not yet swapped."""
    now = datetime.now(UTC)
    with Session(harness.engine) as database, database.begin():
        connection = database.connection()
        key, _ = keys.create(
            connection,
            tenant_id=workspace_id,
            person_id=person_id,
            name="Fictional key",
            scopes=["leads:read"],
            expires_days=None,
            environment="test",
            now=now,
        )
        made, _ = oauth.register_client(
            connection,
            tenant_id=None,
            person_id=None,
            name="Fictional Host",
            redirect_uris=[RETURN],
            confidential=False,
            now=now,
        )

        def code() -> str:
            return oauth.issue_code(
                connection,
                client=oauth.find_client(connection, made["client_id"]),
                tenant_id=workspace_id,
                person_id=person_id,
                scopes=["leads:read"],
                redirect_uri=RETURN,
                code_challenge=oauth.challenge_for(VERIFIER),
                now=now,
            )

        tokens = _swap(connection, code(), made["client_id"])
        return key, tokens, made["client_id"], code()


def _swap(connection: Any, code: str, client_id: str) -> dict[str, Any]:
    return oauth.exchange_code(
        connection,
        code=code,
        client_id=client_id,
        client_secret=None,
        redirect_uri=RETURN,
        code_verifier=VERIFIER,
        now=datetime.now(UTC),
    )


def _works(harness: _Harness, access: tuple[str, dict[str, Any], str, str]) -> dict[str, bool]:
    key, tokens, client_id, code = access
    now = datetime.now(UTC)
    found: dict[str, bool] = {}
    with Session(harness.engine) as database:
        connection = database.connection()
        found["key"] = keys.authenticate(connection, key, environment="test", now=now) is not None
        found["app"] = oauth.authenticate(connection, tokens["access_token"], now=now) is not None
        for name, ask in (
            (
                "renewal",
                lambda: oauth.refresh(
                    connection,
                    refresh_token=tokens["refresh_token"],
                    client_id=client_id,
                    client_secret=None,
                    now=now,
                ),
            ),
            ("new connection", lambda: _swap(connection, code, client_id)),
        ):
            try:
                ask()
                found[name] = True
            except IntegrationError as error:
                assert error.code == "invalid_grant"
                found[name] = False
        database.rollback()
    return found


def test_keys_and_connected_apps_end_with_the_account(postgres_harness: _Harness) -> None:
    personal, person_id = _seed(postgres_harness)
    _, teammate_id = _seed(postgres_harness)
    solo = _organisation(postgres_harness, person_id, "Solo Desk", members=0)
    mine = [_access(postgres_harness, place, person_id) for place in (personal, solo)]
    theirs = _access(postgres_harness, personal, teammate_id)
    assert all(all(_works(postgres_harness, access).values()) for access in (*mine, theirs))

    response = _run_async(
        _call(
            postgres_harness,
            tenant_id=personal,
            person_id=person_id,
            method="POST",
            body={"confirm": "DELETE"},
        )
    )
    assert response.status_code == 200, response.text
    for access in mine:
        assert not any(_works(postgres_harness, access).values())
    # Another person's, in the same workspace, go on.
    assert all(_works(postgres_harness, theirs).values())
    with Session(postgres_harness.engine) as database:
        for model, by in (
            (IntegrationApiKey, IntegrationApiKey.created_by_person_id),
            (IntegrationOAuthGrant, IntegrationOAuthGrant.person_id),
        ):
            rows = list(database.scalars(select(model).where(by == person_id)))
            assert len(rows) == 2 and all(row.revoked_at is not None for row in rows)
    [event] = _state(postgres_harness, person_id)["events"]
    assert len(event.payload["api_keys_revoked"]) == 2
    assert len(event.payload["app_connections_ended"]) == 2


@pytest.mark.parametrize("closed", ["suspended", "deleted", "requested", "processing"])
def test_a_closed_accounts_key_or_app_stops_even_when_it_was_never_ended(
    postgres_harness: _Harness, closed: str
) -> None:
    personal, person_id = _seed(postgres_harness)
    access = _access(postgres_harness, personal, person_id)
    with Session(postgres_harness.engine) as database, database.begin():
        if closed in {"suspended", "deleted"}:
            database.execute(update(Person).where(Person.id == person_id).values(status=closed))
        else:
            database.add(
                DeletionRequest(
                    id=uuid4(),
                    person_id=person_id,
                    status=closed,
                    requested_at=datetime.now(UTC),
                )
            )
    assert not any(_works(postgres_harness, access).values())


def test_a_closing_account_cannot_issue_new_credentials(postgres_harness: _Harness) -> None:
    personal, person_id = _seed(postgres_harness)
    _, _, client_id, _ = _access(postgres_harness, personal, person_id)
    now = datetime.now(UTC)
    with Session(postgres_harness.engine) as database, database.begin():
        database.add(
            DeletionRequest(id=uuid4(), person_id=person_id, status="requested", requested_at=now)
        )
        database.flush()
        connection = database.connection()
        with pytest.raises(IntegrationError, match="account_closed"):
            keys.create(
                connection,
                tenant_id=personal,
                person_id=person_id,
                name="Fictional key",
                scopes=["leads:read"],
                expires_days=None,
                environment="test",
                now=now,
            )
        with pytest.raises(IntegrationError, match="invalid_grant"):
            oauth.issue_code(
                connection,
                client=oauth.find_client(connection, client_id),
                tenant_id=personal,
                person_id=person_id,
                scopes=["leads:read"],
                redirect_uri=RETURN,
                code_challenge=oauth.challenge_for(VERIFIER),
                now=now,
            )
