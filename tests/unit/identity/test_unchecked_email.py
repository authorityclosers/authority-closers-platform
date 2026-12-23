"""An address known only from the Facebook sign-up that made an account waits for a sign-in
code, or another provider, to show it is theirs. Every way of signing in stays as it was.
Fictional SQLite rows."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest

from ac_platform.http.identity_provider_facebook import FACEBOOK_ISSUER
from ac_platform.identity.email_login import EmailLoginCodeService, decrypt_email_login_code
from ac_platform.identity.models import EmailLoginCode, Person, ProviderIdentity
from ac_platform.identity.person_emails import UNCHECKED_ISSUER, unchecked_main
from tests.unit.identity import test_email_login_organisation_roles as rows

state = rows.state
ASHA = "org-admin@example.test"
GOOGLE = "https://accounts.google.com"
APPLE = "https://appleid.apple.com"


def _sign_up(state: SimpleNamespace, issuer: str) -> tuple[Person, ProviderIdentity]:
    """The person as a provider's sign-up makes them: address, link and account at once."""
    person = state.session.get(Person, state.person_id)
    state.session.refresh(person)
    person.email_verified_at = person.created_at
    link = ProviderIdentity(
        person_id=person.id,
        issuer=issuer,
        subject="1001",
        email=ASHA,
        created_at=person.created_at,
    )
    state.session.add(link)
    state.session.flush()
    return person, link


@pytest.mark.parametrize(
    ("issuer", "waits"), [(FACEBOOK_ISSUER, True), (GOOGLE, False), (APPLE, False)]
)
@pytest.mark.asyncio
async def test_only_a_facebook_sign_ups_address_waits(
    state: SimpleNamespace, issuer: str, waits: bool
) -> None:
    person, _ = _sign_up(state, issuer)
    assert await unchecked_main(state.adapter, person) == (ASHA if waits else None)


@pytest.mark.asyncio
async def test_another_provider_that_names_the_address_is_enough(state: SimpleNamespace) -> None:
    person, _ = _sign_up(state, UNCHECKED_ISSUER)
    later = person.created_at + timedelta(days=3)
    # A Google account with another address says nothing about this one.
    google = ProviderIdentity(
        person_id=person.id, issuer=GOOGLE, subject="1", email="home@example.test", created_at=later
    )
    state.session.add(google)
    state.session.flush()
    assert await unchecked_main(state.adapter, person) == ASHA
    google.email = ASHA.upper()
    state.session.flush()
    assert await unchecked_main(state.adapter, person) is None


@pytest.mark.asyncio
async def test_facebook_added_to_an_account_changes_nothing(state: SimpleNamespace) -> None:
    person, link = _sign_up(state, UNCHECKED_ISSUER)
    # Connected in Settings, days after the account was made with an email code.
    link.created_at = person.created_at + timedelta(days=3)
    state.session.flush()
    assert await unchecked_main(state.adapter, person) is None


@pytest.mark.asyncio
async def test_a_sign_in_code_confirms_the_address(state: SimpleNamespace) -> None:
    person, link = _sign_up(state, UNCHECKED_ISSUER)
    later = datetime.now(UTC) + timedelta(hours=1)
    codes = EmailLoginCodeService(state.adapter, challenge_secret=rows._SECRET)
    issued = await codes.begin(
        email=ASHA,
        consent_accepted=True,
        submitted_consent_version="terms-1",
        required_consent_version="terms-1",
        age_attested=True,
        now=later,
    )
    assert issued is not None
    row = state.session.get(EmailLoginCode, issued.challenge_id)
    code = decrypt_email_login_code(rows._SECRET, row, generation_id=issued.generation_id)
    verified = await codes.verify(
        email=ASHA, code=code, required_consent_version="terms-1", now=later
    )
    assert verified.person is person
    assert not verified.account_created
    assert not verified.consent_audit_required
    assert person.email_verified_at == later
    assert await unchecked_main(state.adapter, person) is None
    # Facebook still opens the account.
    assert state.session.get(ProviderIdentity, link.id) is link
