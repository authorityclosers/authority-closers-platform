"""One save that arrives twice at once: the copy that waited for the lead comes back as saved."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer

ME, LEAD, COMMAND = uuid4(), uuid4(), uuid4()


def waited(saved_by: UUID | None, lead_id: UUID = LEAD) -> Any:
    """What a save gets when the lead moved on from revision 3 while it waited, and
    ``saved_by`` is the request that moved it."""
    viewer = Viewer(person_id=ME, tenant_id=uuid4(), role="member", name="Seller")
    desk = LeadDesk(SimpleNamespace(), viewer, now=datetime(2026, 12, 22, tzinfo=UTC))  # type: ignore[arg-type]
    looks: list[UUID] = []

    async def command_seen(command_id: UUID) -> Any:
        looks.append(command_id)
        done = len(looks) > 1 and command_id == saved_by
        return SimpleNamespace(lead_id=lead_id) if done else None

    async def lead(_: UUID, *, lock: bool = False) -> Any:
        return SimpleNamespace(owner_person_id=ME, revision=4)

    desk._command_seen = command_seen  # type: ignore[method-assign]
    desk._lead = lead  # type: ignore[method-assign, assignment]
    return asyncio.run(desk._writable(LEAD, COMMAND, 3))


def test_the_second_copy_of_a_save_is_already_done() -> None:
    assert waited(COMMAND) is None


@pytest.mark.parametrize(("saved_by", "lead_id"), [(uuid4(), LEAD), (COMMAND, uuid4())])
def test_a_lead_someone_else_changed_is_still_looked_at_first(
    saved_by: UUID, lead_id: UUID
) -> None:
    with pytest.raises(DeskError) as refused:
        waited(saved_by, lead_id)
    assert refused.value.status == 409
