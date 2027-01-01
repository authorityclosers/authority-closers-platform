"""Test leads on purpose: made in one tap, seen in one place, cleared and brought back.

A test lead is a lead with ``test_data``: no number, report or target counts it (store). This
is where a person makes a few to try things out, says of any lead that it is a test (or is
none after all), and clears them all away. Clearing is the archive (``shelf``), so every one
of them comes back as it was; nothing here deletes a lead.

One tap clears the made-up ones only. Any other test lead may be a person after all: how many
there are and where they came from is said first, and they go only with that number in the
command.

A made lead has no phone number and no email, so no call, message or automatic reply can
reach anybody.
"""

from __future__ import annotations

from collections.abc import Collection
from datetime import datetime
from typing import Any, Final
from uuid import UUID, uuid5

from pydantic import Field
from sqlalchemy import and_, func, not_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.audit.models import AuditEvent
from ac_platform.lead_desk import shelf
from ac_platform.lead_desk.contracts import Command, Model
from ac_platform.lead_desk.history import on_desk
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.store import META_TEST_LEAD, DeskError, LeadDesk
from ac_platform.lead_desk.vocabulary import SOURCE_LABELS

VIA: Final = "tests"
SHOWN: Final = 50
# Clears looked at for the way back, the newest first.
CLEARS: Final = 20
MADE: Final[tuple[tuple[str, str, str], ...]] = (
    ("Asha Rao", "Pune", "Asked for a price"),
    ("Kabir Shah", "Nashik", "Wants a visit this week"),
    ("Meera Joshi", "Mumbai", "Comparing two options"),
)


class TestLeadView(Model):
    __test__ = False  # a view, not a test case

    id: UUID
    name: str
    stage: str
    created_at: datetime


class TestLeadKind(Model):
    """Test leads that nobody made up here, by the way they came."""

    __test__ = False

    source: str
    label: str
    count: int


class TestsView(Model):
    __test__ = False

    # The whole company is a test: every lead in it is one.
    company_is_test: bool
    total: int
    # The ones that may be people: a clear names their number, or leaves them.
    others: int
    kinds: tuple[TestLeadKind, ...]
    leads: tuple[TestLeadView, ...]
    # Cleared test leads that can come back.
    cleared: int


class CommandOnly(Command):
    command_id: UUID


class ClearCommand(Command):
    command_id: UUID
    # The ``others`` this person was shown. Left out: the made-up ones go, the others stay.
    others: int | None = Field(default=None, ge=0)


class TestMarkCommand(Command):
    __test__ = False

    command_id: UUID
    test: bool


def is_test_lead() -> Any:
    """SQL: a test lead. Meta's own tool names its samples, as the Test data filter knows."""
    return or_(Lead.test_data.is_(True), Lead.name.like(META_TEST_LEAD))


def made_up() -> Any:
    """SQL: a test lead that is surely nobody: one of the three made here and not changed into
    somebody since, or a sample of Meta's own tool."""
    return or_(
        Lead.name.like(META_TEST_LEAD),
        and_(
            Lead.test_data.is_(True),
            Lead.phone.is_(None),
            Lead.email.is_(None),
            or_(
                Lead.source == "synthetic",
                and_(Lead.source == "manual", Lead.name.in_([name for name, _, _ in MADE])),
            ),
        ),
    )


def maybe_people() -> Any:
    """SQL: a test lead that may be a real person."""
    return and_(Lead.test_data.is_(True), not_(made_up()))


async def people_in(db: AsyncSession, tenant_ids: Collection[UUID]) -> dict[UUID, int]:
    """How many test leads of each company may be real people, the Bin aside."""
    rows = await db.execute(
        select(Lead.tenant_id, func.count())
        .where(Lead.tenant_id.in_(tenant_ids), maybe_people(), Lead.binned_at.is_(None))
        .group_by(Lead.tenant_id)
    )
    return {tenant: int(count) for tenant, count in rows}


async def make_real(desk: LeadDesk) -> int:
    """The people of a company that is no test any more are real, all at once: archived and
    binned ones too, where they are. The made-up leads stay tests."""
    leads = (
        await desk.db.scalars(
            select(Lead)
            .where(Lead.tenant_id == desk.tenant_id, maybe_people())
            .order_by(Lead.id)
            .with_for_update()
        )
    ).all()
    for lead in leads:
        _set(desk, lead, False)
    await desk.db.flush()
    return len(leads)


def _set(desk: LeadDesk, lead: Lead, test: bool, command_id: UUID | None = None) -> None:
    lead.test_data = test
    lead.revision += 1
    lead.updated_at = desk.now
    desk._event(
        lead,
        "edited",
        {"changes": {}, "test_data": test},
        actor=desk.viewer.person_id,
        command_id=command_id,
    )


def _here(desk: LeadDesk) -> Any:
    return and_(Lead.tenant_id == desk.tenant_id, on_desk(), is_test_lead())


def _manages(desk: LeadDesk) -> None:
    if not desk.viewer.can_manage:
        raise DeskError(403, "Owners, admins and sales managers look after test leads.")


async def _cleared(desk: LeadDesk) -> list[UUID]:
    """Leads a clear put away that are still there to bring back, also one that was found to
    be a real person since."""
    events = (
        await desk.db.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.tenant_id == desk.tenant_id,
                AuditEvent.resource_type == shelf.AUDIT_RESOURCE,
                AuditEvent.action == shelf.AUDIT_ACTIONS["archive"],
                AuditEvent.payload[("via",)].as_string() == VIA,
            )
            .order_by(AuditEvent.occurred_at.desc())
            .limit(CLEARS)
        )
    ).all()
    named = {
        UUID(str(one))
        for event in events
        for one in (event.payload or {}).get("lead_ids", ())
        if isinstance(one, str)
    }
    if not named:
        return []
    return list(
        await desk.db.scalars(
            select(Lead.id)
            .where(
                Lead.tenant_id == desk.tenant_id,
                Lead.id.in_(named),
                Lead.archived_at.is_not(None),
                Lead.binned_at.is_(None),
            )
            .order_by(Lead.id)
        )
    )


async def _kinds(desk: LeadDesk) -> tuple[TestLeadKind, ...]:
    rows = await desk.db.execute(
        select(Lead.source, func.count())
        .where(_here(desk), maybe_people())
        .group_by(Lead.source)
        .order_by(func.count().desc(), Lead.source)
    )
    return tuple(
        TestLeadKind(source=source, label=SOURCE_LABELS.get(source, "Other"), count=int(count))
        for source, count in rows
    )


async def view(desk: LeadDesk) -> TestsView:
    _manages(desk)
    rows = (
        await desk.db.scalars(
            select(Lead).where(_here(desk)).order_by(Lead.created_at.desc(), Lead.id).limit(SHOWN)
        )
    ).all()
    kinds = await _kinds(desk)
    return TestsView(
        others=sum(kind.count for kind in kinds),
        kinds=kinds,
        company_is_test=await desk.test_company(),
        total=int(
            await desk.db.scalar(select(func.count()).select_from(Lead).where(_here(desk))) or 0
        ),
        leads=tuple(
            TestLeadView(id=lead.id, name=lead.name, stage=lead.stage, created_at=lead.created_at)
            for lead in rows
        ),
        cleared=len(await _cleared(desk)),
    )


async def make(desk: LeadDesk, command: CommandOnly) -> TestsView:
    """Three made-up leads, the viewer's own. The same request again makes no more."""
    _manages(desk)
    if await desk._command_seen(command.command_id) is None:
        for index, (name, city, note) in enumerate(MADE):
            await desk.ingest(
                {"name": name, "city": city, "note": note},
                source="manual",
                assign="me",
                actor=desk.viewer.person_id,
                test_data=True,
                command_id=command.command_id
                if index == 0
                else uuid5(command.command_id, str(index)),
            )
        await desk.db.flush()
    return await view(desk)


async def mark(desk: LeadDesk, lead_id: UUID, command: TestMarkCommand) -> bool:
    """Say of one lead that it is a test, or that it is a real one after all."""
    _manages(desk)
    lead = await desk._lead(lead_id, lock=True)
    if not command.test and await desk.test_company():
        raise DeskError(409, "This is a test organisation: every lead in it is a test.")
    if await desk._command_seen(command.command_id) is None and lead.test_data != command.test:
        _set(desk, lead, command.test, command.command_id)
        await desk.db.flush()
    return bool(lead.test_data)


async def clear(desk: LeadDesk, command: ClearCommand) -> TestsView:
    """The test leads of this organisation into the archive, in one go: the made-up ones, and
    the others too when the command says how many of them the person was shown."""
    _manages(desk)
    if await shelf.done_before(desk.db, desk.tenant_id, command.command_id) is not None:
        return await view(desk)

    async def ids(which: Any) -> list[UUID]:
        return list(
            await desk.db.scalars(select(Lead.id).where(_here(desk), which).order_by(Lead.id))
        )

    wanted = await ids(made_up())
    if command.others is not None:
        others = await ids(maybe_people())
        if len(others) != command.others:
            raise DeskError(409, "The list changed. Look at it again, then clear it.")
        wanted += others
    if wanted:
        await shelf.move(desk, "archive", command.command_id, wanted[: shelf.MAX_LEADS], via=VIA)
    return await view(desk)


async def bring_back(desk: LeadDesk, command: CommandOnly) -> TestsView:
    _manages(desk)
    wanted = await _cleared(desk)
    if wanted:
        await shelf.move(
            desk, "restore_archive", command.command_id, wanted[: shelf.MAX_LEADS], via=VIA
        )
    return await view(desk)


__all__ = [
    "VIA",
    "CommandOnly",
    "ClearCommand",
    "TestMarkCommand",
    "TestsView",
    "bring_back",
    "clear",
    "is_test_lead",
    "made_up",
    "make",
    "make_real",
    "mark",
    "maybe_people",
    "people_in",
    "view",
]
