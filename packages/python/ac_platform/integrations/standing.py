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
