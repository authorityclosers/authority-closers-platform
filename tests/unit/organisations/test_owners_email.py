"""The mails when owners change: each person gets their own true sentence, and a job that
the change itself did not name writes to nobody."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.audit.models import AuditEvent
from ac_platform.identity.account_deletion import ACCOUNT_CLOSED_ACTION
from ac_platform.identity.models import Person
from ac_platform.organisations.owners_email import (
    CHANGES,
    OWNERS_EVENT,
    OWNERS_JOB,
    resolve_owners_message,
)
from ac_platform.providers.ports import EmailMessage, PermanentProviderError
from ac_platform.providers.resend_email import RenderedEmail, render_email
from ac_platform.telemetry.models import _KNOWN_VALUES
from ac_platform.tenancy.models import Tenant
from ac_platform.worker import OUTBOX_JOB_ROUTES, build_default_dispatcher
from tests.unit.http.test_conversation_learner_acquisition import _settings

TENANT, EVENT_ID, ASHA, RAHUL, NEHA = (uuid4() for _ in range(5))
AT = datetime(2026, 12, 26, 4, 30, tzinfo=UTC)
PEOPLE = {
    person_id: SimpleNamespace(
        id=person_id, email=f"{name.lower()}@example.test", first_name=name, display_name=name
    )
    for person_id, name in ((ASHA, "Asha"), (RAHUL, "Rahul"), (NEHA, "Neha"))
}


def _event(change: str, *, actor: UUID, subject: UUID, **over: Any) -> SimpleNamespace:
    values: dict[str, Any] = {
        "id": EVENT_ID,
        "tenant_id": TENANT,
        "action": next(action for action, name in CHANGES.items() if name == change),
        "actor_person_id": actor,
        "resource_id": str(subject),
        "reason": None,
        "occurred_at": AT,
        "payload": {"owners_told": {str(TENANT): [str(person) for person in PEOPLE]}},
    }
    values.update(over)
    return SimpleNamespace(**values)


def _resolve(
    event: Any, recipient: UUID, *, tenant: UUID = TENANT, status: str = "active"
) -> EmailMessage:
    async def get(model: Any, ident: Any) -> Any:
        if model is AuditEvent:
            return event
        if model is Person:
            return PEOPLE.get(ident)
        return SimpleNamespace(name="Fictional Homes", status=status) if model is Tenant else None

    job = SimpleNamespace(
        kind=OWNERS_JOB,
        tenant_id=tenant,
        payload={
            "audit_event_id": str(EVENT_ID),
            "organisation_id": str(tenant),
            "recipient_person_id": str(recipient),
        },
    )
    return asyncio.run(
        resolve_owners_message(
            SimpleNamespace(get=get),  # type: ignore[arg-type]
            _settings(),
            job,  # type: ignore[arg-type]
            provider_key="k",
        )
    )


def _mail(event: Any, recipient: UUID) -> RenderedEmail:
    message = _resolve(event, recipient)
    assert message.to == PEOPLE[recipient].email
    mail = render_email(message)
    assert "26 Dec 2026 at 04:30 UTC" in mail.text
    return mail


def test_the_worker_knows_and_counts_these_mails() -> None:
    assert OUTBOX_JOB_ROUTES[OWNERS_EVENT].job_kind == OWNERS_JOB
    assert OWNERS_JOB in build_default_dispatcher(_settings()).allowed_kinds
    assert OWNERS_JOB in _KNOWN_VALUES["job_kind"]
    assert CHANGES[ACCOUNT_CLOSED_ACTION] == "account_closed"


def test_a_new_owner_is_announced_to_each_person_in_their_own_words() -> None:
    event = _event("added", actor=ASHA, subject=RAHUL)
    new, did, other = (_mail(event, person) for person in (RAHUL, ASHA, NEHA))
    assert new.subject == "You are now an owner of Fictional Homes on Sales XRay"
    assert "Asha made you an owner" in new.text
    assert did.subject == other.subject == "Rahul is now an owner of Fictional Homes on Sales XRay"
    assert "You made Rahul an owner" in did.text and "You stay an owner" in did.text
    assert "Asha made Rahul an owner" in other.text


def test_stepping_down_is_told_to_the_person_and_the_others() -> None:
    event = _event("stepped_down", actor=ASHA, subject=ASHA)
    own, other = _mail(event, ASHA), _mail(event, NEHA)
    assert own.subject == "You are no longer an owner of Fictional Homes on Sales XRay"
    assert "You stepped down" in own.text and "now an admin" in own.text
    assert other.subject == "Asha is no longer an owner of Fictional Homes on Sales XRay"
    assert "Asha stepped down" in other.text


def test_our_operator_is_named_as_support() -> None:
    down = _event("stepped_down", actor=ASHA, subject=RAHUL, reason="Written reason")
    assert "Sales XRay support took you off as owner" in _mail(down, RAHUL).text
    assert "Sales XRay support took Rahul off as owner" in _mail(down, NEHA).text
    # An operator who is also an owner there still reads what support did.
    assert "Sales XRay support took Rahul off" in _mail(down, ASHA).text
    added = _event("added", actor=NEHA, subject=RAHUL, reason="Written reason")
    assert "Sales XRay support made Rahul an owner" in _mail(added, ASHA).text


def test_further_owners_hear_of_a_transfer_and_of_a_closed_account() -> None:
    moved = _mail(_event("transferred", actor=ASHA, subject=RAHUL), NEHA)
    assert "Asha moved ownership of Fictional Homes to Rahul" in moved.text
    # The closing account's audit row belongs to whichever organisation was open.
    closed = _event(
        "account_closed", actor=ASHA, subject=ASHA, tenant_id=uuid4(), reason="They asked"
    )
    mail = _mail(closed, NEHA)
    assert mail.subject == "Asha is no longer an owner of Fictional Homes on Sales XRay"
    assert "closed their Sales XRay account" in mail.text


def test_the_button_opens_what_is_left_of_a_closed_company() -> None:
    event = _event("closed", actor=ASHA, subject=RAHUL)
    for status, page in (("active", "/settings/delete"), ("suspended", "/settings/delete")):
        link = _resolve(event, NEHA, status=status).variables["action_link"]
        assert str(link).endswith(page)
    added = _event("added", actor=ASHA, subject=RAHUL)
    assert not str(_resolve(added, NEHA).variables["action_link"]).endswith("/settings/delete")
    shut = _resolve(added, NEHA, status="suspended").variables["action_link"]
    assert str(shut).endswith("/settings/delete")


@pytest.mark.parametrize(
    ("event", "tenant"),
    [
        (None, TENANT),
        (_event("added", actor=ASHA, subject=RAHUL, action="organisation.member_added"), TENANT),
        (_event("added", actor=ASHA, subject=RAHUL, tenant_id=uuid4()), TENANT),
        (_event("added", actor=ASHA, subject=RAHUL, payload={}), TENANT),
        (
            _event("added", actor=ASHA, subject=RAHUL, payload={"owners_told": {str(TENANT): []}}),
            TENANT,
        ),
        (_event("added", actor=ASHA, subject=RAHUL), uuid4()),
        (_event("added", actor=ASHA, subject=RAHUL, resource_id="nope"), TENANT),
    ],
)
def test_a_job_the_change_did_not_name_writes_to_nobody(event: Any, tenant: UUID) -> None:
    with pytest.raises(PermanentProviderError):
        _resolve(event, NEHA, tenant=tenant)
