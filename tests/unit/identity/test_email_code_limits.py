"""An address's sign-in codes: how wrong codes and sends are counted, and that every address
gets the same answer. Fictional SQLite rows."""

from __future__ import annotations

from datetime import datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest

from ac_platform.http.rate_limits import CodeTries
from ac_platform.identity.email_login import (
    EMAIL_LOGIN_ATTEMPT_LIMIT,
    EMAIL_LOGIN_RESEND_AFTER,
    EMAIL_LOGIN_SEND_LIMIT,
    EMAIL_LOGIN_SEND_WINDOW,
    EmailLoginCodeService,
    decrypt_email_login_code,
)
from ac_platform.identity.models import EmailLoginCode, Person, PersonStatus
from ac_platform.tenancy.models import Membership, MembershipRole
from tests.unit.identity import test_email_login_organisation_roles as rows

state = rows.state
_NOW, _SECRET = rows._NOW, rows._SECRET
ASHA = "org-admin@example.test"


async def _begin(
    state: SimpleNamespace, at: datetime, email: str = ASHA, *, consent: bool = True
) -> tuple[str | None, bool]:
    """What the request finds used up, and whether an email goes out."""
    codes = EmailLoginCodeService(state.adapter, challenge_secret=_SECRET)
    sent = await codes.begin(
        email=email,
        consent_accepted=consent,
        submitted_consent_version="terms-1" if consent else None,
        required_consent_version="terms-1",
        age_attested=consent,
        now=at,
    )
    return codes.used_up, sent is not None


def _row(state: SimpleNamespace, email: str = ASHA) -> EmailLoginCode:
    return state.session.query(EmailLoginCode).filter_by(normalized_email=email).one()


def _code(state: SimpleNamespace, email: str = ASHA) -> str:
    row = _row(state, email)
    return decrypt_email_login_code(_SECRET, row, generation_id=row.generation_id)


async def _type(
    state: SimpleNamespace,
    tries: CodeTries,
    sender: str,
    code: str,
    at: datetime = _NOW,
    email: str = ASHA,
) -> str:
    """What the sign-in route does with a typed code: this sender's tries, then the code."""
    if tries.begin(sender):
        return "used up"
    verified = await EmailLoginCodeService(
        state.adapter,
        challenge_secret=_SECRET,
        first_wrong=lambda window: tries.first(sender, window),
    ).verify(email=email, code=code, required_consent_version="terms-1", now=at)
    if verified.person is None:
        return "wrong"
    tries.right(sender)
    return "in"


def _tries() -> CodeTries:
    return CodeTries(
        most=EMAIL_LOGIN_ATTEMPT_LIMIT, seconds=EMAIL_LOGIN_SEND_WINDOW.total_seconds()
    )


@pytest.mark.asyncio
async def test_one_sender_has_their_own_tries_and_another_still_signs_in(
    state: SimpleNamespace,
) -> None:
    await _begin(state, _NOW)
    right = _code(state)
    wrong = "111111" if right != "111111" else "222222"
    # Three server processes keep their own count; the code counts each of them once.
    processes = [_tries() for _ in range(3)]
    for tries in processes:
        answers = [await _type(state, tries, "sender one", wrong) for _ in range(6)]
        assert answers == ["wrong"] * EMAIL_LOGIN_ATTEMPT_LIMIT + ["used up"]
    assert _row(state).failed_attempts == 3
    assert _row(state).consumed_at is None
    assert await _type(state, processes[0], "sender two", wrong) == "wrong"
    assert await _type(state, processes[0], "sender two", right) == "in"


@pytest.mark.asyncio
async def test_a_code_ends_after_wrong_tries_from_enough_senders(state: SimpleNamespace) -> None:
    await _begin(state, _NOW)
    right = _code(state)
    wrong = "111111" if right != "111111" else "222222"
    tries = _tries()
    for number in range(EMAIL_LOGIN_ATTEMPT_LIMIT):
        assert await _type(state, tries, f"sender {number}", wrong) == "wrong"
    assert _row(state).consumed_at is not None
    assert await _type(state, tries, "sender with the code", right) == "wrong"
    # No new email in this hour, and the request says so; the next hour starts afresh.
    assert await _begin(state, _NOW + EMAIL_LOGIN_RESEND_AFTER) == ("tries", False)
    assert await _begin(state, _NOW + EMAIL_LOGIN_SEND_WINDOW) == (None, True)


@pytest.mark.asyncio
async def test_the_newest_code_stays_good_once_the_hours_emails_are_sent(
    state: SimpleNamespace,
) -> None:
    at = _NOW
    for _ in range(EMAIL_LOGIN_SEND_LIMIT):
        assert await _begin(state, at) == (None, True)
        at += EMAIL_LOGIN_RESEND_AFTER
    newest = _code(state)
    later = _NOW + timedelta(minutes=40)
    assert await _begin(state, later) == ("sent", False)
    assert _code(state) == newest
    assert await _type(state, _tries(), "sender", newest, later + timedelta(minutes=5)) == "in"


KINDS = ["unknown", "signs in", "not confirmed", "closed", "staff"]


def _somebody(state: SimpleNamespace, kind: str) -> str:
    """An address of this kind."""
    email = f"{kind.replace(' ', '-')}@example.test"
    if kind != "unknown":
        person_id = uuid4()
        state.session.add(
            Person(
                id=person_id,
                email=email,
                email_verified_at=None if kind == "not confirmed" else _NOW,
                status=(PersonStatus.SUSPENDED if kind == "closed" else PersonStatus.ACTIVE).value,
            )
        )
        state.session.flush()
        if kind == "staff":
            state.session.add(
                Membership(
                    tenant_id=state.operations_id,
                    person_id=person_id,
                    role=MembershipRole.ADMIN.value,
                )
            )
            state.session.flush()
    return email


@pytest.mark.parametrize("consent", [True, False])
@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.asyncio
async def test_every_address_gets_the_same_answers(
    state: SimpleNamespace, kind: str, consent: bool
) -> None:
    email = _somebody(state, kind)
    answers, mailed, at = [], [], _NOW
    for _ in range(EMAIL_LOGIN_SEND_LIMIT + 1):
        used_up, sent = await _begin(state, at, email, consent=consent)
        answers.append(used_up)
        mailed.append(sent)
        at += EMAIL_LOGIN_RESEND_AFTER
    assert answers == [None] * EMAIL_LOGIN_SEND_LIMIT + ["sent"]
    may = kind == "signs in" or (consent and kind in {"unknown", "not confirmed"})
    assert mailed == [may] * EMAIL_LOGIN_SEND_LIMIT + [False]
    # A code that was not mailed signs nobody in, whoever types it.
    typed = await _type(state, _tries(), "sender", _code(state, email), at, email)
    assert typed == ("in" if may else "wrong")


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.asyncio
async def test_wrong_codes_are_answered_the_same_for_every_address(
    state: SimpleNamespace, kind: str
) -> None:
    email = _somebody(state, kind)
    await _begin(state, _NOW, email)
    wrong = "111111" if _code(state, email) != "111111" else "222222"
    tries = _tries()
    for number in range(EMAIL_LOGIN_ATTEMPT_LIMIT):
        assert await _type(state, tries, f"sender {number}", wrong, email=email) == "wrong"
    later = _NOW + EMAIL_LOGIN_RESEND_AFTER
    assert await _begin(state, later, email) == ("tries", False)


@pytest.mark.asyncio
async def test_a_request_without_the_consent_leaves_the_mailed_code_alone(
    state: SimpleNamespace,
) -> None:
    email = _somebody(state, "unknown")
    assert await _begin(state, _NOW, email) == (None, True)
    mailed = _code(state, email)
    later = _NOW + EMAIL_LOGIN_RESEND_AFTER
    assert await _begin(state, later, email, consent=False) == (None, False)
    assert await _type(state, _tries(), "sender", mailed, later, email) == "in"


@pytest.mark.asyncio
async def test_a_new_person_gets_a_first_email_however_many_requests_had_no_consent(
    state: SimpleNamespace,
) -> None:
    email, at = _somebody(state, "unknown"), _NOW
    for _ in range(EMAIL_LOGIN_SEND_LIMIT):
        assert await _begin(state, at, email, consent=False) == (None, False)
        at += EMAIL_LOGIN_RESEND_AFTER
    # At once, without the wait between two emails.
    at -= EMAIL_LOGIN_RESEND_AFTER
    assert await _begin(state, at, email) == ("sent", True)
    mailed = _code(state, email)
    # That one email is the hour's last.
    at += EMAIL_LOGIN_RESEND_AFTER
    assert await _begin(state, at, email) == ("sent", False)
    assert await _type(state, _tries(), "sender", mailed, at, email) == "in"
