"""Whether the person behind a key or an app connection still has an account here.

A key or connection never outlives its person's account (29 Dec 2026): it works while the
person is active and has not asked for the account to be deleted. Closing the account ends
both (organisations/member_exit.py, ``end_account_access``); this is read on every request,
every renewal and every new connection as well, so nothing depends on that alone.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import select

from ac_platform.identity.models import Person, PersonStatus
from ac_platform.organisations.owners import account_closing


def account_open(connection: Any, person_id: UUID) -> bool:
    found = connection.execute(
        select(Person.id).where(
            Person.id == person_id,
            Person.status == PersonStatus.ACTIVE.value,
            ~account_closing(Person.id),
        )
    ).first()
    return found is not None


def can_issue(connection: Any, person_id: UUID) -> bool:
    """Serialize new credentials with close_account's exclusive person lock.

    Check standing in a separate statement after taking the lock. A close that
    committed while we waited must be visible to the deletion-request query.
    """
    connection.execute(select(Person.id).where(Person.id == person_id).with_for_update(read=True))
    return account_open(connection, person_id)
