"""Moving people between a company's lists, many at once, with Undo for 48 hours.

A company keeps everyone it deals with in Sales XRay: buyers in Sales, creators in Partners,
printers in Suppliers (``purposes.py``). A manager picks people by hand or by the list's own
filter, sees what will change (``preview``), says where each stage goes, and moves them
(``move``). Everything of theirs goes along: owner, notes, tasks, tags, calls, amounts.

- One history line per person: where they stood before and after, who moved them and when.
  It is bookkeeping (``transitions.BOOKKEEPING``): nobody's progress, and nobody's sale.
- A won lead that leaves Sales takes its amount out of revenue, so the caller repeats that
  amount; its deal row stays, and Undo brings the revenue back. Nobody is moved into Won:
  a person marks a sale.
- The move is one job in the bulk changes' own record (``bulk_jobs.py``), so Recent changes
  shows it and its Undo is the same request, open for ``UNDO_HOURS``. A person whose stage or
  list was changed since stays where they are; a note or a call since does not hold them back.

Changing what a list is for (``purposes_write.py``) moves its people to the new stages by the
same code, inside the same list.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal, Protocol
from uuid import UUID, uuid4, uuid5

from pydantic import Field
from sqlalchemy import select

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk import bulk_jobs, interest, purposes, purposes_write, refunds
from ac_platform.lead_desk.contracts import (
    BulkJob,
    BulkJobCommand,
    BulkUndone,
    Command,
    LeadFilter,
    Model,
)
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.facets import rupees
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import pipelines, transitions
from ac_platform.lead_desk.journey.model import CLOSED_KINDS, Journey, JourneyError, Stage
from ac_platform.lead_desk.models import (
    Lead,
    LeadDealAmount,
    LeadEvent,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.older_leads import META_TEST_LEAD
from ac_platform.lead_desk.purposes_write import OwnerWithout, StageChoice, StageRow

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

UNDO_HOURS: Final = 48
MOVE: Final = "list_move"
PURPOSE: Final = "list_purpose"
ACTIONS: Final = frozenset({MOVE, PURPOSE})
AFTER: Final = "bulk_after"
_TEST_NAME: Final = META_TEST_LEAD.rstrip("%")
# Where somebody won, or already working with you, stands in a list that is not sales.
_WORKING: Final = ("live", "chosen", "done", "agreed")


# ----- shapes ----------------------------------------------------------------------------


class MoveSelection(Command):
    """Who moves and where to. ``places``: a stage row's ``key`` (or just its ``from_step``)
    -> a stage of the new list; a row left out goes where the preview said."""

    lead_ids: tuple[UUID, ...] | None = Field(default=None, min_length=1, max_length=2000)
    filter: LeadFilter | None = None
    to: str = Field(min_length=1, max_length=40)
    places: dict[str, str] = Field(default_factory=dict, max_length=640)
    # Bring the archived ones back to work in the new list.
    unarchive: bool = False


class MoveLists(MoveSelection):
    """Move them. ``expected_total``: how many the screen showed. ``confirm_amount``: the won
    rupees that leave revenue, repeated (0 when no won deal has an amount); needed only when
    won deals leave Sales. ``let_owners_open``: whoever owns them may open the new list."""

    command_id: UUID
    expected_total: int | None = Field(default=None, ge=1)
    confirm_amount: int | None = Field(default=None, ge=0)
    let_owners_open: bool = False


class MovePreview(Model):
    to: str
    to_name: str
    total: int
    move: int
    already: int
    # How many leave, or join, the sales numbers (test leads are in no number).
    leaving: int
    joining: int
    won: int
    amount: int
    archived: int
    test: int
    owners_without_access: tuple[OwnerWithout, ...]
    stages: tuple[StageRow, ...]
    targets: tuple[StageChoice, ...]


# ----- where each stage goes -------------------------------------------------------------


def _live(journey: Journey, *kinds: str) -> list[Stage]:
    return [stage for stage in journey.board() if stage.kind in kinds]


def choices(stage: Stage, target: Journey, *, from_sales: bool) -> tuple[str, ...]:
    """The new list's stages people of ``stage`` may go to. Nobody is moved into Won; between
    two sales lists an open lead stays open and a closed one keeps its kind."""
    board = target.board()
    if not target.sells:
        return tuple(item.key for item in board)
    if not from_sales:
        return tuple(item.key for item in board if item.kind not in ("won", "junk"))
    if stage.kind not in CLOSED_KINDS:
        return tuple(item.key for item in board if item.kind not in CLOSED_KINDS)
    same = tuple(item.key for item in board if item.kind == stage.kind)
    return same or tuple(item.key for item in board if item.kind == "lost")


def suggest(stage: Stage, target: Journey, *, from_sales: bool, no_reply: bool = False) -> str:
    """The best guess for one of today's stages in the new list."""
    allowed = choices(stage, target, from_sales=from_sales)
    if from_sales == target.sells:
        # The same kind of list: the same stage, when it has one.
        for item in target.board():
            if item.key in allowed and (
                item.label.casefold() == stage.label.casefold()
                or (item.key, item.kind) == (stage.key, stage.kind)
            ):
                return item.key
    talking = _live(target, "follow_up")
    found: list[Stage]
    if stage.kind == "new":
        found = _live(target, "new")
    elif stage.kind == "not_connected":
        found = _live(target, "not_connected")
    elif stage.kind == "follow_up" or (stage.kind == "interested" and no_reply):
        found = talking[:1]
    elif stage.kind == "interested":
        found = _live(target, "interested")[:1] or talking[1:2] or talking[:1]
    elif stage.kind == "won":
        found = _live(target, "won") or next(
            ([s] for key in _WORKING for s in talking if s.key == key), talking[-1:]
        )
    elif stage.kind == "junk":
        found = _live(target, "junk") or _live(target, "lost")[-1:]
    else:
        found = _live(target, "lost")[-1:]
    return next((item.key for item in found if item.key in allowed), allowed[0])


# ----- reading who moves -----------------------------------------------------------------


class _Who(Protocol):
    id: Any
    stage: Any
    step: Any
    pipeline_key: Any
    owner_person_id: Any
    archived_at: Any
    test_data: Any
    name: Any


_COLUMNS: Final = (
    Lead.id,
    Lead.stage,
    Lead.step,
    Lead.pipeline_key,
    Lead.owner_person_id,
    Lead.archived_at,
    Lead.test_data,
    Lead.name,
)


def _list_of(lead: _Who) -> str:
    return str(lead.pipeline_key or journeys.MAIN_PIPELINE)


@dataclass(slots=True)
class Plan:
    """What a move would do, person by person."""

    target: pipelines.Pipeline
    journey: Journey
    going: dict[UUID, str] = field(default_factory=dict)  # lead -> its row's key
    rows: dict[str, StageRow] = field(default_factory=dict)
    already: int = 0
    leaving: int = 0
    joining: int = 0
    won: tuple[UUID, ...] = ()
    amount: int = 0
    archived: int = 0
    test: int = 0
    owners: dict[UUID, int] = field(default_factory=dict)

    def stage_of(self, lead_id: UUID) -> Stage:
        found = self.journey.stage_for(self.rows[self.going[lead_id]].to)
        assert found is not None  # checked when the row was made
        return found


def batches(ids: Sequence[UUID], size: int = 5000) -> Iterable[list[UUID]]:
    """These ids in parts one query can name."""
    for start in range(0, len(ids), size):
        yield list(ids[start : start + size])


async def amounts(desk: LeadDesk, lead_ids: Sequence[UUID]) -> int:
    """What these won leads are worth together: each lead's newest amount."""
    total = 0
    for some in batches(lead_ids):
        newest = (
            select(LeadDealAmount.lead_id, LeadDealAmount.amount)
            .where(
                LeadDealAmount.tenant_id == desk.tenant_id,
                LeadDealAmount.lead_id.in_(some),
                refunds.kept(),
            )
            .distinct(LeadDealAmount.lead_id)
            .order_by(LeadDealAmount.lead_id, LeadDealAmount.created_at.desc(), LeadDealAmount.id)
        )
        total += sum(int(amount) for _, amount in (await desk.db.execute(newest)).tuples())
    return total


async def practice(desk: LeadDesk) -> bool:
    """Whether test leads count here (a sandbox holds nothing else)."""
    return bool(desk.sandbox or await desk._sandbox_organisation())


def is_test(lead: _Who) -> bool:
    return bool(lead.test_data) or str(lead.name).startswith(_TEST_NAME)


async def plan(
    desk: LeadDesk,
    leads: Iterable[_Who],
    target: pipelines.Pipeline,
    places: Mapping[str, str],
    *,
    journey: Journey | None = None,
    inside: Journey | None = None,
) -> Plan:
    """Where each of these people goes. ``inside``: they stay in this list, which had these
    stages, and its new ones are ``journey`` (what a list is for changed)."""
    leads = list(leads)
    config = (await desk.settings())[1]
    out = Plan(target, journey or await desk._labels(target.key))
    tests_count = await practice(desk)
    moving = [lead for lead in leads if inside is not None or _list_of(lead) != target.key]
    out.already = len(leads) - len(moving)
    letters: set[UUID] = set()
    if moving and any(lead.stage == "interested" for lead in moving):
        asked = [lead.id for lead in moving if lead.stage == "interested"]
        sent_only = (await interest.rule(desk)).sent_only
        for some in batches(asked):
            letters.update(
                await desk.db.scalars(
                    select(Lead.id).where(desk._visible(), Lead.id.in_(some), sent_only)
                )
            )
    sells_to = purposes.purpose_of(config, target.key) == purposes.SALES
    known: dict[str, Journey] = {}
    counts: dict[str, int] = {}
    facts: dict[str, tuple[str, Stage, bool, bool]] = {}
    won: list[UUID] = []
    for lead in moving:
        origin = _list_of(lead)
        if origin not in known:
            known[origin] = inside or await desk._labels(origin)
        column = known[origin].column(lead.stage, lead.step)
        quiet = lead.id in letters
        key = f"{origin}:{column.key}{':no_reply' if quiet else ''}"
        facts.setdefault(key, (origin, column, quiet, known[origin].sells))
        counts[key] = counts.get(key, 0) + 1
        out.going[lead.id] = key
        out.archived += lead.archived_at is not None
        if lead.owner_person_id is not None:
            out.owners[lead.owner_person_id] = out.owners.get(lead.owner_person_id, 0) + 1
        if is_test(lead) and not tests_count:
            out.test += 1
            continue
        if inside is not None:
            continue  # The caller counts what a list's purpose changes.
        from_sales = purposes.purpose_of(config, origin) == purposes.SALES
        out.leaving += from_sales and not sells_to
        out.joining += sells_to and not from_sales
        if lead.stage == "won" and from_sales and not sells_to:
            won.append(lead.id)
    steps = {column.key for _, column, _, _ in facts.values()}
    # A row that emptied since the preview is no mistake; a stage nobody has ever named is.
    if any(":" not in key and key not in steps for key in places):
        raise DeskError(422, "Pick where people go for one of today's stages.")
    for key, (origin, column, quiet, from_sales) in facts.items():
        allowed = choices(column, out.journey, from_sales=from_sales)
        to = (
            places.get(key)
            or places.get(column.key)
            or suggest(column, out.journey, from_sales=from_sales, no_reply=quiet)
        )
        if to not in allowed:
            picked = out.journey.by_key.get(to)
            raise DeskError(
                422,
                "Mark it won yourself: nobody is moved into Won."
                if picked is not None and picked.kind == "won"
                else f"“{column.label}” can't go to that stage. Pick another.",
            )
        out.rows[key] = StageRow(
            key=key,
            from_pipeline=origin,
            from_step=column.key,
            label=column.label,
            count=counts[key],
            to=to,
            choices=allowed,
            no_reply=quiet,
        )
    out.won = tuple(won)
    out.amount = await amounts(desk, won)
    return out


async def _target(desk: LeadDesk, key: str) -> pipelines.Pipeline:
    try:
        return pipelines.find(await desk._pipeline_list(), key)
    except JourneyError:
        raise DeskError(422, "That list isn't there any more.") from None


async def _wanted(desk: LeadDesk, command: MoveSelection, expected: int | None) -> list[UUID]:
    wanted = await bulk_jobs._selection(
        desk,
        BulkJobCommand.model_construct(
            command_id=uuid4(),
            lead_ids=command.lead_ids,
            filter=command.filter,
            expected_total=expected,
            action="pipeline",
        ),
    )
    if expected is not None and len(wanted) != expected:
        raise DeskError(
            409, f"The list changed: {len(wanted):,} leads match now. Check and try again."
        )
    return wanted


def _allowed(desk: LeadDesk) -> None:
    if not desk.viewer.can_manage:
        raise DeskError(403, "Only owners, admins and managers move people between lists.")


async def preview(desk: LeadDesk, command: MoveSelection) -> MovePreview:
    """What the move would do. Nothing is changed."""
    _allowed(desk)
    target = await _target(desk, command.to)
    wanted = await _wanted(desk, command, None)
    found = (
        await desk.db.execute(
            select(*_COLUMNS).where(desk._visible(), Lead.id.in_(wanted), Lead.binned_at.is_(None))
        )
    ).all()
    made = await plan(desk, found, target, command.places)
    return MovePreview(
        to=target.key,
        to_name=target.name,
        total=len(wanted),
        move=len(made.going),
        already=made.already,
        leaving=made.leaving,
        joining=made.joining,
        won=len(made.won),
        amount=made.amount,
        archived=made.archived,
        test=made.test,
        owners_without_access=await purposes_write.owners_without(desk, target.key, made.owners),
        stages=tuple(made.rows.values()),
        targets=targets(made.journey),
    )


def targets(journey: Journey) -> tuple[StageChoice, ...]:
    return tuple(StageChoice(key=s.key, label=s.label, kind=s.kind) for s in journey.board())


# ----- moving ----------------------------------------------------------------------------


def _line(
    desk: LeadDesk, lead: Lead, kind: str, data: dict[str, Any], command_id: UUID
) -> LeadEvent:
    """One history line. Not ``desk._event``: a move between lists is no work on an old lead
    kept as history, so it stays history."""
    event = LeadEvent(
        id=uuid4(),
        tenant_id=desk.tenant_id,
        lead_id=lead.id,
        kind=kind,
        actor_person_id=desk.viewer.person_id,
        command_id=command_id,
        data=data,
        created_at=desk.now + timedelta(microseconds=desk._sequence),
    )
    desk._sequence += 1
    desk.db.add(event)
    return event


def _stamp(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


async def put(
    desk: LeadDesk,
    job_id: UUID,
    leads: Iterable[Lead],
    made: Plan,
    *,
    unarchive: bool = False,
    app: str | None = None,
) -> list[Lead]:
    """Put the planned people into their new stages (their row locks are held), each with one
    history line that keeps what they were, for Undo."""
    moved: list[Lead] = []
    names = {item.key: item.name for item in await desk._pipeline_list()}
    for lead in leads:
        if lead.id not in made.going:
            continue
        stage, row = made.stage_of(lead.id), made.rows[made.going[lead.id]]
        before = bulk_jobs._snapshot(lead)
        kind = lead.stage
        origin = _list_of(lead)
        lead.pipeline_key = made.target.key
        lead.stage = stage.kind
        lead.step = None if stage is journeys.JUNK else stage.key
        lead.stage_at = desk.now
        if stage.kind not in ("lost", "junk"):
            lead.outcome_reason = None
        if stage.kind in CLOSED_KINDS:
            lead.next_action_at = lead.next_action_note = None
        if unarchive:
            lead.archived_at = lead.archived_by_person_id = None
        lead.revision += 1
        lead.updated_at = desk.now
        _line(
            desk,
            lead,
            "stage",
            {
                "v": 2,
                "source": transitions.LIST_MOVE,
                "action": "move",
                "via": "bulk",
                "stage": lead.stage,
                "from_stage": kind,
                "step": stage.key,
                "from_step": row.from_step,
                "step_label": f"{made.target.name} · {stage.label}",
                "from_kind": kind,
                "from_key": row.from_step,
                "from_label": f"{names.get(origin, origin)} · {row.label}",
                "to_kind": stage.kind,
                "to_key": stage.key,
                "to_label": stage.label,
                "outcome_reason": lead.outcome_reason,
                "next_action_at": _stamp(lead.next_action_at),
                "pipeline": made.target.key,
                "from_pipeline": origin,
                # The app that asked. No change id: Undo is the whole move's, never one line's.
                **({"by_app": {"label": app}} if app else {}),
                bulk_jobs.JOB: str(job_id),
                bulk_jobs.BEFORE: before,
                AFTER: {
                    "stage": lead.stage,
                    "step": lead.step,
                    "next_action_at": _stamp(lead.next_action_at),
                    "archived": lead.archived_at is not None,
                },
            },
            bulk_jobs._one(job_id, lead.id),
        )
        moved.append(lead)
    await desk.db.flush()
    return moved


async def record(
    desk: LeadDesk, job_id: UUID, action: Literal["list_move", "list_purpose"], **payload: Any
) -> AuditEvent:
    """The job, in the bulk changes' record: ids and counts, never a name of a person."""
    event = await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        session_id=desk.viewer.session_id,
        action=bulk_jobs.APPLIED,
        resource_type=bulk_jobs.RESOURCE,
        resource_id=str(job_id),
        payload={
            "action": action,
            "failed": {},
            "undo_until": (desk.now + timedelta(hours=UNDO_HOURS)).isoformat(),
            **payload,
        },
        reason="Moved between lists in Leads",
        now=desk.now,
    )
    await desk.db.flush()
    return event


async def move(
    desk: LeadDesk, command: MoveLists, *, door: Mapping[str, str] | None = None
) -> BulkJob:
    """Move them, in the request's one transaction. One command id is one move: a retry
    returns it. ``door``: the app or API key that asked (ai_writes.py), kept with the job."""
    _allowed(desk)
    job_id = command.command_id
    done = await bulk_jobs.done_before(desk, job_id)
    if done is not None:
        return done
    # One list change at a time in a company: a list's purpose can't change under a move.
    await desk.settings_for_edit()
    target = await _target(desk, command.to)
    wanted = await _wanted(desk, command, command.expected_total)
    leads = list(
        await desk.db.scalars(
            select(Lead)
            .where(desk._visible(), Lead.id.in_(wanted), Lead.binned_at.is_(None))
            .order_by(Lead.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )
    # A twin request (a second tap) may have finished while this one waited.
    done = await bulk_jobs.done_before(desk, job_id)
    if done is not None:
        return done
    made = await plan(desk, leads, target, command.places)
    check_won(len(made.won), made.amount, command.confirm_amount)
    opened: tuple[UUID, ...] = ()
    if command.let_owners_open:
        without = await purposes_write.owners_without(desk, target.key, made.owners)
        opened = tuple(item.person_id for item in without)
        if opened:
            await purposes_write.let_in(desk, target.key, opened)
    moved = await put(
        desk,
        job_id,
        leads,
        made,
        unarchive=command.unarchive,
        app=door["label"] if door else None,
    )
    order = {lead_id: index for index, lead_id in enumerate(wanted)}
    moved.sort(key=lambda lead: order.get(lead.id, 0))
    event = await record(
        desk,
        job_id,
        "list_move",
        selection=(
            {"kind": "filter", "filter": bulk_jobs._filter_record(command.filter)}
            if command.filter is not None
            else {"kind": "ids"}
        ),
        selected=len(wanted),
        changed=len(moved),
        unchanged=made.already,
        not_found=len(wanted) - len(leads),
        leads=[[str(lead.id), lead.revision] for lead in moved],
        pipeline=target.key,
        pipeline_label=target.name,
        won=len(made.won),
        amount=made.amount,
        opened=[str(person) for person in opened],
        **({"door": dict(door)} if door else {}),
    )
    return await bulk_jobs._view(desk, event, None)


def leaving_words(won: int, amount: int) -> str:
    deals = f"{won:,} won deal{'' if won == 1 else 's'}"
    return f"{deals}, {rupees(amount)}, will leave your revenue."


def check_won(won: int, amount: int, confirmed: int | None) -> None:
    """Won deals leave Sales only when the caller repeated the amount."""
    if won and confirmed != amount:
        raise DeskError(409, f"{leaving_words(won, amount)} Confirm it to go on.")


# ----- undo ------------------------------------------------------------------------------


async def undo(desk: LeadDesk, job: AuditEvent) -> BulkUndone:
    """Everyone back in their list, stage and stage date, and archived again if they were.
    Whoever was moved since stays. Owners and tasks were never touched."""
    _allowed(desk)
    job_id = UUID(job.resource_id or "")
    resource = f"undo:{job_id}"

    async def earlier() -> BulkUndone | None:
        done = await bulk_jobs._audit(desk, resource, bulk_jobs.UNDONE)
        if done is None:
            return None
        return BulkUndone(
            job_id=job_id, restored=done.payload["restored"], skipped=done.payload["skipped"]
        )

    if (done := await earlier()) is not None:
        return done
    if desk.now >= datetime.fromisoformat(job.payload["undo_until"]):
        raise DeskError(409, f"Undo was open for {UNDO_HOURS} hours; it has closed.")
    await desk.settings_for_edit()
    if (done := await earlier()) is not None:
        return done
    key = str(job.payload["pipeline"])
    if job.payload["action"] == PURPOSE:
        await purposes_write.back(desk, job.payload)
        among: Any = journeys.lead_in(key)
    else:
        among = Lead.id.in_([UUID(lead_id) for lead_id, _ in job.payload.get("leads", ())])
    leads = list(
        await desk.db.scalars(
            select(Lead)
            .where(desk._visible(), among)
            .order_by(Lead.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )
    marks: dict[UUID, LeadEvent] = {}
    for some in batches([bulk_jobs._one(job_id, lead.id) for lead in leads]):
        for event in await desk.db.scalars(
            select(LeadEvent).where(
                LeadEvent.tenant_id == desk.tenant_id, LeadEvent.command_id.in_(some)
            )
        ):
            marks[event.lead_id] = event
    config = (await desk.settings())[1]
    restored: list[Lead] = []
    lines: list[UUID] = []
    for lead in leads:
        mark = marks.get(lead.id)
        if mark is None or not _back(desk, lead, mark, key, config):
            continue
        restored.append(lead)
        lines.append(mark.id)
    await bulk_jobs._drop_sends(desk, lines)
    await desk.db.flush()
    opened = [UUID(value) for value in job.payload.get("opened", ())]
    if opened:
        await purposes_write.let_out(desk, key, opened)
    result = {
        "restored": len(restored),
        "skipped": int(job.payload.get("changed", 0)) - len(restored),
    }
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        session_id=desk.viewer.session_id,
        action=bulk_jobs.UNDONE,
        resource_type=bulk_jobs.RESOURCE,
        resource_id=resource,
        payload={**result, "job_id": str(job_id), "lead_ids": [str(lead.id) for lead in restored]},
        reason="Move between lists undone in Leads",
        now=desk.now,
    )
    await desk.db.flush()
    return BulkUndone(job_id=job_id, **result)


def _back(desk: LeadDesk, lead: Lead, mark: LeadEvent, key: str, config: Mapping[str, Any]) -> bool:
    """Put one person back, unless their stage or list was changed since."""
    was, after = mark.data.get(bulk_jobs.BEFORE), mark.data.get(AFTER)
    if not isinstance(was, dict) or not isinstance(after, dict):
        return False
    if (_list_of(lead), lead.stage, lead.step) != (key, after["stage"], after["step"]):
        return False
    home = was.get("pipeline_key") or journeys.MAIN_PIPELINE
    if (
        was["stage"] not in journeys.LIST_KINDS
        and purposes.purpose_of(config, home) != purposes.SALES
    ):
        return False  # The list they came from is not sales any more: no sales stage there.
    moved_from, stood = lead.stage, lead.step
    names = ["pipeline_key", "stage", "step", "stage_at", "outcome_reason"]
    if _stamp(lead.next_action_at) == after["next_action_at"]:
        names += ["next_action_at", "next_action_note"]
    if not after["archived"] and lead.archived_at is None:
        names += ["archived_at", "archived_by_person_id"]
    for name in names:
        setattr(lead, name, bulk_jobs._value(name, was.get(name)))
    if lead.stage in CLOSED_KINDS:
        lead.next_action_at = lead.next_action_note = None
    lead.revision += 1
    lead.updated_at = desk.now
    _line(
        desk,
        lead,
        "edited",
        {
            "changed": ["stage"],
            "undo_of": str(mark.id),
            transitions.UNDONE_RESULT: str(mark.id),
            bulk_jobs.JOB: mark.data.get(bulk_jobs.JOB),
            "reason_text": f"Move undone by {desk.viewer.name}",
            "stage": lead.stage,
            "from_stage": moved_from,
            "step": lead.step,
            "from_step": stood,
            "pipeline": _list_of(lead),
            "from_pipeline": key,
            "follow_up_at": _stamp(lead.next_action_at),
        },
        uuid5(UUID(str(mark.data[bulk_jobs.JOB])), f"undo:{lead.id}"),
    )
    return True


# ----- somebody who isn't a buyer asks to buy --------------------------------------------


class AsksToBuy(Model):
    """Whether somebody in a list that is not sales asks to buy, and what they did."""

    asks_to_buy: bool
    why: str | None = None


ASK_DAYS: Final = 30
_WANTS: Final = re.compile(
    r"\b(want|like|wish|need|ready)( to| ka| ko)? (buy|order|purchase)\b"
    r"|\b(buy|order|purchase|kharid\w*|khareed\w*|vikat)\b.{0,24}\b(\d+|copy|copies|one|it|hai|"
    r"chahiye|karna|karaych\w*|ghyaych\w*)\b"
    r"|(खरीद|ख़रीद|विकत घ|ऑर्डर)"
)


_QUOTED: Final = re.compile(r"(?m)^\s*(?:>|On .{4,200}wrote:|From: |-{2,} ?Original)")


async def asks_to_buy(desk: LeadDesk, lead_id: UUID) -> AsksToBuy:
    """Read from the last thing they wrote to us, in the last ``ASK_DAYS`` days."""
    from ac_platform.lead_desk.ai_replies import intent
    from ac_platform.lead_desk.email.models import EmailMessage

    lead = await desk._lead(lead_id)
    if purposes.purpose_of((await desk.settings())[1], _list_of(lead)) == purposes.SALES:
        return AsksToBuy(asks_to_buy=False)
    since = desk.now - timedelta(days=ASK_DAYS)
    last: tuple[datetime, str] | None = None
    for model, words, heard in (
        (LeadWhatsAppMessage, LeadWhatsAppMessage.body, "in"),
        (LeadSocialMessage, LeadSocialMessage.body, "in"),
        (EmailMessage, EmailMessage.text_body, "inbound"),
    ):
        row = (
            await desk.db.execute(
                select(model.created_at, words)
                .where(
                    model.tenant_id == desk.tenant_id,
                    model.lead_id == lead.id,
                    model.direction == heard,
                    model.created_at > since,
                )
                .order_by(model.created_at.desc())
                .limit(1)
            )
        ).first()
        if row is not None and row[1] and (last is None or row[0] > last[0]):
            # A mail's own words: our letter quoted under them names a price too.
            last = (row[0], _QUOTED.split(str(row[1]), maxsplit=1)[0][:2000])
    if last is None:
        return AsksToBuy(asks_to_buy=False)
    if _WANTS.search(last[1].casefold()):
        return AsksToBuy(asks_to_buy=True, why="They asked to buy.")
    if intent.asks_price(last[1]):
        return AsksToBuy(asks_to_buy=True, why="They asked the price.")
    return AsksToBuy(asks_to_buy=False)
