"""A confirm link and the password chosen at registration (identity/password_auth.py).
Fictional SQLite rows; the whole flow over HTTP is in
tests/integration/test_password_identity_http_postgresql.py."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from sqlalchemy import select

from ac_platform.audit.models import AuditEvent
from ac_platform.identity.models import (
    EmailChallenge,
    EmailChallengeKind,
    PasswordCredential,
    Person,
)
from ac_platform.identity.password_auth import (
    InvalidEmailChallenge,
    InvalidPasswordCredentials,
    PasswordIdentityService,
    PasswordRegistration,
    decrypt_challenge_token,
)
from tests.unit.identity import test_email_login_organisation_roles as rows

SECRET = "a-made-up-challenge-secret-that-is-long-enough"  # noqa: S105
ASHA = "asha@example.test"
FIRST, SECOND = "the first made-up password", "the second made-up password"


class _Database(rows._AsyncSessionAdapter):
    async def execute(self, statement: Any) -> Any:
        return self.session.execute(statement)

    async def delete(self, row: Any) -> None:
        self.session.delete(row)

    def get_bind(self) -> Any:
        return self.session.get_bind()


@pytest.fixture
def state() -> Any:
    for made in rows.state.__wrapped__():
        made.passwords = PasswordIdentityService(_Database(made.session), token_secret=SECRET)  # type: ignore[arg-type]
        yield made


async def _register(
    state: SimpleNamespace, password: str = FIRST, mark: str | None = None
) -> PasswordRegistration:
    return await state.passwords.register(
        email=ASHA,
        first_name="Asha",
        whatsapp_number="+12025550123",
        password=password,
        consent_version="terms-1",
        mark=mark,
    )


def _link(state: SimpleNamespace) -> str:
    """The token in the newest confirm email."""
    person = state.session.scalar(select(Person).where(Person.email == ASHA))
    challenge = state.session.scalar(
        select(EmailChallenge).where(
            EmailChallenge.person_id == person.id,
            EmailChallenge.kind == EmailChallengeKind.VERIFICATION.value,
            EmailChallenge.consumed_at.is_(None),
        )
    )
    return decrypt_challenge_token(
        SECRET,
        challenge.encrypted_token,
        kind=EmailChallengeKind.VERIFICATION,
        person_id=person.id,
    )


async def _confirm(state: SimpleNamespace, mark: str | None) -> str | None:
    person = await state.passwords.consume_verification(_link(state))
    assert person.email_verified_at is not None
    return await state.passwords.settle_registered_password(
        person, mark, audit_tenant_id=state.operations_id
    )


async def _signs_in(state: SimpleNamespace, password: str) -> bool:
    try:
        await state.passwords.authenticate(email=ASHA, password=password)
    except InvalidPasswordCredentials:
        return False
    return True


@pytest.mark.asyncio
async def test_the_browser_that_registered_keeps_its_password(state: SimpleNamespace) -> None:
    registered = await _register(state)
    assert await _confirm(state, registered.mark) is None
    assert await _signs_in(state, FIRST)
    assert state.session.scalar(select(AuditEvent)) is None


@pytest.mark.parametrize("mark", [None, "", "x" * 43, "\u0905"])
@pytest.mark.asyncio
async def test_another_browser_chooses_a_new_password(
    state: SimpleNamespace, mark: str | None
) -> None:
    await _register(state)
    link = _link(state)
    choose = await _confirm(state, mark)
    assert choose is not None
    assert not await _signs_in(state, FIRST)
    assert state.session.scalar(select(PasswordCredential)) is None
    event = state.session.scalar(select(AuditEvent))
    assert event.action == "identity.email_verification_unverified_credential_reclaimed"
    assert event.payload == {"password_credential_removed": True, "sessions_revoked": 0}
    # The link works once; the new password is the one that signs in.
    with pytest.raises(InvalidEmailChallenge):
        await state.passwords.consume_verification(link)
    await state.passwords.consume_reset(choose, SECOND)
    assert await _signs_in(state, SECOND)
    assert not await _signs_in(state, FIRST)
    with pytest.raises(InvalidEmailChallenge):
        await state.passwords.consume_reset(choose, FIRST)


@pytest.mark.asyncio
async def test_registering_twice(state: SimpleNamespace) -> None:
    first = await _register(state)
    # Another browser gets a mark that looks the same and keeps nothing.
    other = await _register(state, SECOND)
    assert not other.created
    assert other.mark != first.mark and len(other.mark) == len(first.mark)
    # The first browser asks again, for example because no email came: it keeps its mark.
    again = await _register(state, SECOND, first.mark)
    assert not again.created
    assert again.mark == first.mark
    assert await _confirm(state, again.mark) is None
    assert await _signs_in(state, FIRST)
    assert not await _signs_in(state, SECOND)
