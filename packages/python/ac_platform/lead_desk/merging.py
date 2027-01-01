"""Merging two leads that are one person, and undoing it (owner, 25 Oct 2026; design:
docs/product/lead-desk/duplicates.md, sections 3 and 4). The rules are pure, in ``dupes``;
this applies them in one transaction.

A merge:
- keeps the lead with the most human work (then the earliest received), unless the
  manager says which;
- moves the other lead's history, meetings, tasks, messages, AI drafts and calls to it,
  each keeping its own actor and time. Where both leads have an open meeting, the other
  lead's is cancelled first, so one stays open. Open tasks written twice become one;
- fills the kept lead's empty contact fields from the other (its phone too, when the kept
  lead has none), and puts the other lead's tags on it too, up to 10 (tags.py);
- puts the other lead's numbers among the kept lead's more numbers, as far as there is room
  (store.MORE_NUMBERS): a call with any of them is the kept lead's (store.number_leads);
- keeps the furthest stage, and closes the other lead as Junk, "Merged into another lead":
  the bookkeeping moves (source "merge") are never progress, a conversion, a partner
  event or a seller's work;
- gives the lead to the seller who worked on either in the last 14 days; with two, the
  manager's choice or the most recent; with none, the earliest assignee. Others who worked
  on it get a "worked before" line;
- marks the other lead "merged into" the kept one: it is kept, and opening it leads there;
- leaves the person where they were worked: the kept lead is on the desk when either lead
  was, on Inbound when either open lead was, with the sooner next call and its note, and with
  every open task in its owner's list;
- counts a sale once: a Won lead's amount goes with its stage. Two Won leads that each have
  an amount are two sales and stay two leads; so do a Won lead and an enquiry that came in
  after it was Won, until that enquiry is closed;
- records every moved row and every field it changed, so an unmerge within 30 days puts them
  all back.

An unmerge gives each lead back what it had before, where nobody has changed it since. A call
made in between with a number the merged lead brought notes that lead in its own data
(``MERGED_LEAD``), so it goes back too, with its recording and what was noted about it. Merges
into one lead are taken back the last one first.
Nothing is sent to a lead, an ad platform or a partner. Audit events throughout.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Mapping, Sequence
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID, uuid5

from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ac_platform.audit.service import append_audit_event
from ac_platform.call_data.models import CallObject, CallObjectDecision
from ac_platform.lead_desk import call_evidence, call_marks, dupes, permission
from ac_platform.lead_desk import meetings as meeting_rows
from ac_platform.lead_desk import tags as lead_tags
from ac_platform.lead_desk import tasks as task_book
from ac_platform.lead_desk.contracts import MergeLeads, MergeList, MergeView, UndoMerge
from ac_platform.lead_desk.email.models import EmailMessage
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.history import HISTORY
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.list_tools import contact_numbers
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDealAmount,
    LeadDuplicateDecision,
    LeadDuplicatePair,
    LeadEvent,
    LeadMeeting,
    LeadMerge,
    LeadSocialMessage,
    LeadTask,
    LeadTouch,
    LeadTouchReply,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.vocabulary import (
    CLOSED_STAGES,
    IMPORTED_LOST,
    MERGED_DUPLICATE,
)

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

UNDO_FOR: Final = timedelta(days=30)
# The merges that can still be taken back, at most this many in one answer.
RECENT: Final = 50
# The rows that are the lead's story, moved with it. Ad conversions, partner events, SLA
# records and read marks stay with the lead they were made for: a merge sends nothing.
MOVED: Final[tuple[tuple[str, Any], ...]] = (
    ("events", LeadEvent),
    ("meetings", LeadMeeting),
    ("tasks", LeadTask),
    ("whatsapp", LeadWhatsAppMessage),
    ("social", LeadSocialMessage),
    # A reply joins the lead of the e-mail it answers, so it goes on where those are.
    ("emails", EmailMessage),
    ("ai_replies", LeadAiReply),
    ("calls", CallObject),
    ("call_decisions", CallObjectDecision),
    # The outreach log (migration 0166): the counter never resets on a merge.
    ("touches", LeadTouch),
    ("touch_replies", LeadTouchReply),
)
# A person's own work on a lead.
HUMAN: Final = ("call", "result", "note", "message", "email", "task", "stage", "meeting")
FILLED: Final = ("email", "company", "city", "language", "interest")
# In a call's (or its marker's) own data: the merged lead whose number it was made with.
MERGED_LEAD: Final = "merged_lead"
# How a history line names the call it is about.
CALL_MARKERS: Final = (
    call_evidence.EVIDENCE,
    call_evidence.MANUAL,
    call_evidence.OUTCOME,
    "timed_call",
    call_marks.PRIVATE_CALL,
)
# A lead's own marks a merge may change: noted before and after, for the unmerge.
NOTED: Final = (
    "archived_at",
    "archived_by_person_id",
    "pipeline",
    "stage_at",
    "assigned_at",
    "first_contact_at",
    "last_contact_at",
    "last_submission_id",
)

# Those that say whether a lead is among today's work.
SHELVES: Final = ("archived_at", "archived_by_person_id", "pipeline")


async def _side(desk: LeadDesk, lead: Lead) -> dupes.Side:
    work = (
        await desk.db.execute(
            select(LeadEvent.actor_person_id, func.count(), func.max(LeadEvent.created_at))
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.actor_person_id.is_not(None),
                LeadEvent.kind.in_(HUMAN),
                # Bookkeeping is nobody's work: a merge's own moves, a task handed over.
                func.coalesce(LeadEvent.data["source"].as_string(), "") != "merge",
                func.coalesce(LeadEvent.data["action"].as_string(), "") != "reassigned",
            )
            .group_by(LeadEvent.actor_person_id)
        )
    ).all()
    # A lead goes only to someone who still sells here.
    people = {person for person, _, _ in work} | {lead.owner_person_id}
    here = {person for person in people if person and await desk._on_team(person)}
    journey = await desk._labels(journeys.pipeline_of(lead))
    stage = journey.resolve(lead.stage, lead.step)
    return dupes.Side(
        lead_id=lead.id,
        human_activity=sum(int(count) for _, count, _ in work),
        received_at=lead.created_at,
        owner=lead.owner_person_id if lead.owner_person_id in here else None,
        assigned_at=lead.assigned_at,
        milestone=stage.milestone if stage is not None else "lead",
        touched=tuple((person, at) for person, _, at in work if person in here),
    )


def _place(journey: journeys.Journey, other: journeys.Journey, lead: Lead) -> journeys.Stage | None:
    """In ``journey``, the stage that says what ``lead``'s stage in ``other`` says."""
    theirs = other.resolve(lead.stage, lead.step)
    if theirs is None:
        return None
    if journey.pipeline == other.pipeline:
        return theirs
    live = [stage for stage in journey.stages if not stage.archived]
    return next(
        (stage for stage in live if stage.milestone == theirs.milestone),
        next((stage for stage in live if stage.kind == theirs.kind), None),
    )


def _owner_words(why: str, name: str | None, by: str, others: list[str]) -> str:
    also = f"; {', '.join(others)} also worked on it" if others else ""
    if why == "active":
        return f"Kept with {name}: worked on it in the last 14 days"
    if why == "asked":
        return f"Kept with {name}, who worked on it last{also}"
    if why == "chosen":
        return f"Given to {name} by {by} on merging{also}"
    if why == "first":
        return f"Kept with {name}: the first to have it"
    return "Nobody worked on these leads lately; it stays as it was"


async def _views(desk: LeadDesk, rows: Sequence[LeadMerge]) -> tuple[MergeView, ...]:
    """These merges in words: their leads' and people's names are read once for all of them."""
    if not rows:
        return ()
    wanted = {lead for row in rows for lead in (row.survivor_lead_id, row.merged_lead_id)}
    leads = {
        lead_id: name
        for lead_id, name in (
            await desk.db.execute(
                select(Lead.id, Lead.name).where(
                    Lead.tenant_id == desk.tenant_id, Lead.id.in_(wanted)
                )
            )
        ).tuples()
    }
    others = {row.id: [UUID(item) for item in row.moved.get("also_worked", [])] for row in rows}
    names = await desk._names(
        [*(row.owner_person_id for row in rows), *(one for ids in others.values() for one in ids)]
    )
    kinds = {name for name, _ in MOVED}
    return tuple(
        MergeView(
            merge_id=row.id,
            kept_lead_id=row.survivor_lead_id,
            kept_name=leads.get(row.survivor_lead_id, ""),
            merged_lead_id=row.merged_lead_id,
            merged_name=leads.get(row.merged_lead_id, ""),
            owner_person_id=row.owner_person_id,
            owner_name=names.get(row.owner_person_id) if row.owner_person_id else None,
            owner_reason=row.owner_reason,
            owner_why=str(row.moved.get("owner_why", "")),
            also_worked=tuple(names[person] for person in others[row.id] if person in names),
            moved={
                key: len(value)
                for key, value in row.moved.items()
                if isinstance(value, list) and key in kinds
            },
            created_at=row.created_at,
            undo_until=row.created_at + UNDO_FOR,
            undone_at=row.undone_at,
        )
        for row in rows
    )


async def _view(desk: LeadDesk, row: LeadMerge) -> MergeView:
    return (await _views(desk, (row,)))[0]


async def recent(desk: LeadDesk) -> MergeList:
    """The merges an owner or manager can still take back, the newest first (``RECENT`` at
    most). One whose kept lead was itself merged later comes back after that one does, and a
    lead in the Bin is restored first, so neither is listed until then."""
    desk._require_manager()
    kept, gone = aliased(Lead), aliased(Lead)
    rows = (
        await desk.db.scalars(
            select(LeadMerge)
            .join(kept, kept.id == LeadMerge.survivor_lead_id)
            .join(gone, gone.id == LeadMerge.merged_lead_id)
            .where(
                LeadMerge.tenant_id == desk.tenant_id,
                LeadMerge.undone_at.is_(None),
                LeadMerge.created_at >= desk.now - UNDO_FOR,
                kept.merged_into_id.is_(None),
                kept.binned_at.is_(None),
                gone.binned_at.is_(None),
            )
            .order_by(LeadMerge.created_at.desc(), LeadMerge.id)
            .limit(RECENT)
        )
    ).all()
    return MergeList(merges=await _views(desk, rows))


async def _numbers(desk: LeadDesk, lead: Lead) -> tuple[str, ...]:
    _, config = await desk.settings()
    return contact_numbers(lead.phone, lead.payload, default_country=str(config["default_country"]))


async def _carry_numbers(
    desk: LeadDesk, kept: Lead, theirs: tuple[str, ...]
) -> tuple[dict[str, Any], int]:
    """The other lead's numbers on the kept lead, after its own more numbers. What an unmerge
    takes off again (the numbers added, and the list before and after), and how many of them
    had no room."""
    from ac_platform.lead_desk.store import MORE_NUMBERS

    ours = await _numbers(desk, kept)
    more = [number for number in ours if number != kept.phone]
    missing = [number for number in theirs if number not in ours]
    added = missing[: max(0, MORE_NUMBERS - len(more))]
    if not added:
        return {}, len(missing)
    before = kept.payload.get("phone_numbers")
    after = [*more, *added]
    kept.payload = {**kept.payload, "phone_numbers": after}
    return {"added": added, "before": before, "after": after}, len(missing) - len(added)


async def _return_numbers(desk: LeadDesk, kept: Lead, gone: Lead, moved: dict[str, Any]) -> None:
    """Each lead its own numbers again: off the kept lead those the merge put there, and the
    other lead's main number back to it, also when it became the kept lead's main one since
    (store.number_from_merged). What someone changed since stays."""
    numbers = dict(moved.get("numbers", {}))
    filled = dict(moved.get("filled", {})).get("phone")
    main = filled or numbers.get("gone_phone")
    stored = kept.payload.get("phone_numbers")
    if numbers.get("added") and stored == numbers["after"]:
        more = numbers["before"]
    elif isinstance(stored, list):
        theirs = {*numbers.get("added", ()), *([filled] if filled else ())}
        more = [number for number in stored if number not in theirs]
    else:
        more = stored

    async def free(number: str) -> bool:
        return (
            await desk.db.scalar(
                select(Lead.id).where(Lead.tenant_id == desk.tenant_id, Lead.phone == number)
            )
            is None
        )

    if main and gone.phone is None and kept.phone == main:
        kept.phone = None
        await desk.db.flush()
        was = numbers.get("kept_phone")
        if was and isinstance(more, list) and was in more and await free(was):
            kept.phone = was
            more = [number for number in more if number != was]
    if more != stored:
        payload = {key: value for key, value in kept.payload.items() if key != "phone_numbers"}
        kept.payload = payload if more is None else {**payload, "phone_numbers": more}
    if main and gone.phone is None and await free(main):
        gone.phone = main
    await desk.db.flush()


def _noted(lead: Lead) -> dict[str, str | None]:
    """A lead's own marks (``NOTED``) as JSON keeps them."""
    values = {name: getattr(lead, name) for name in NOTED}
    return {
        name: value.isoformat()
        if isinstance(value, datetime)
        else str(value)
        if value is not None
        else None
        for name, value in values.items()
    }


def _read(name: str, value: str | None) -> Any:
    if value is None:
        return None
    if name.endswith("_at"):
        return datetime.fromisoformat(value)
    return UUID(value) if name.endswith("_id") else value


def _touched(lead: Lead) -> datetime:
    """The last thing that happened with a lead, as the work lists read it (older_leads)."""
    moments = (lead.last_contact_at, lead.stage_at, lead.assigned_at)
    came_in = lead.received_at or lead.created_at
    return max([came_in, *(at for at in moments if at is not None)])


async def _asked_at(desk: LeadDesk, lead: Lead) -> datetime | None:
    """When this person last sent an enquiry on this lead; a file or a lead typed in is none."""
    from ac_platform.lead_desk.store import NOT_ENQUIRIES

    again: datetime | None = await desk.db.scalar(
        select(func.max(LeadEvent.created_at)).where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.lead_id == lead.id,
            LeadEvent.kind == "repeat",
            LeadEvent.data["source"].as_string().not_in(NOT_ENQUIRIES),
        )
    )
    came = None if lead.source in NOT_ENQUIRIES else lead.received_at or lead.created_at
    return max((at for at in (again, came) if at is not None), default=None)


async def _call_back(desk: LeadDesk, lead: Lead) -> LeadTask | None:
    """The lead's earliest open call-back: the task that holds its next call, if any."""
    found: LeadTask | None = await desk.db.scalar(
        select(LeadTask)
        .where(
            LeadTask.tenant_id == desk.tenant_id,
            LeadTask.lead_id == lead.id,
            LeadTask.status == "open",
            LeadTask.kind.in_(task_book.CALLING_KINDS),
        )
        .order_by(LeadTask.starts_at, LeadTask.id)
        .limit(1)
    )
    return found


async def _next_call(desk: LeadDesk, lead: Lead) -> dict[str, Any]:
    """The lead's next call and its note, and whether one of its call-backs holds it."""
    task = await _call_back(desk, lead)
    at = lead.next_action_at
    return {
        "at": at.isoformat() if at else None,
        "note": lead.next_action_note,
        "task": task is not None and task.starts_at == at,
    }


async def _give_next_call(desk: LeadDesk, lead: Lead, was: Mapping[str, Any]) -> None:
    """A lead's next call as it was. Where a call-back held it, what its call-backs say now:
    one done or moved since counts."""
    if not was["task"]:
        lead.next_action_at = _read("next_action_at", was["at"])
        lead.next_action_note = was["note"]
        return
    task = await _call_back(desk, lead)
    lead.next_action_at = task.starts_at if task else None
    lead.next_action_note = task.title[:500] if task else None


async def _amounts(desk: LeadDesk, lead: Lead) -> list[LeadDealAmount]:
    """What a lead was sold for, its corrections too."""
    return list(
        (
            await desk.db.scalars(
                select(LeadDealAmount).where(
                    LeadDealAmount.tenant_id == desk.tenant_id, LeadDealAmount.lead_id == lead.id
                )
            )
        ).all()
    )


async def _two_deals(desk: LeadDesk, kept: Lead, gone: Lead) -> None:
    """Refuses, before anything changes, a merge that would count two sales as one or take a
    new enquiry out of the work lists."""
    if kept.stage == gone.stage == "won":
        if await _amounts(desk, kept) and await _amounts(desk, gone):
            raise DeskError(
                422,
                "Both are Won, each with its own amount, so they count as two sales."
                " If it was one sale, move one of them out of Won first.",
            )
        return
    for won, other in ((kept, gone), (gone, kept)):
        if won.stage != "won" or other.stage in CLOSED_STAGES or won.stage_at is None:
            continue
        asked = await _asked_at(desk, other)
        if asked is not None and asked > won.stage_at:
            raise DeskError(
                422,
                f"{won.name} is Won, and {other.name} asked again after that."
                " Work the new enquiry first; merge them once it is closed.",
            )


async def _merges_into(desk: LeadDesk, leads: Collection[UUID]) -> dict[UUID, list[LeadMerge]]:
    """The merges that stand into these leads, and into those merged into them, by the lead
    each kept, the newest first."""
    found: dict[UUID, list[LeadMerge]] = {}
    ask = set(leads)
    while ask:
        rows = (
            await desk.db.scalars(
                select(LeadMerge)
                .where(
                    LeadMerge.tenant_id == desk.tenant_id,
                    LeadMerge.survivor_lead_id.in_(ask),
                    LeadMerge.undone_at.is_(None),
                )
                .order_by(LeadMerge.created_at.desc(), LeadMerge.id)
            )
        ).all()
        for row in rows:
            found.setdefault(row.survivor_lead_id, []).append(row)
        ask = {row.merged_lead_id for row in rows} - found.keys()
    return found


async def came_with(desk: LeadDesk, named: Mapping[str, Lead]) -> dict[str, UUID]:
    """For each of these numbers that its lead has from a merge: the merged lead it came with
    (the first one, where merges followed each other). A call with such a number notes that
    lead (``MERGED_LEAD``), so an unmerge puts the call on it."""
    merges = await _merges_into(desk, {lead.id for lead in named.values()})
    if not merges:
        return {}
    _, config = await desk.settings()
    country = str(config["default_country"])
    away = {row.merged_lead_id for rows in merges.values() for row in rows}
    has = {
        lead_id: contact_numbers(phone, payload, default_country=country)
        for lead_id, phone, payload in (
            await desk.db.execute(
                select(Lead.id, Lead.phone, Lead.payload).where(
                    Lead.tenant_id == desk.tenant_id, Lead.id.in_(away)
                )
            )
        ).all()
    }

    def origin(lead_id: UUID, number: str, own: Sequence[str]) -> UUID | None:
        for row in merges.get(lead_id, ()):
            brought = {
                *dict(row.moved.get("numbers", {})).get("added", ()),
                dict(row.moved.get("filled", {})).get("phone"),
            }
            theirs = has.get(row.merged_lead_id, ())
            if number in brought or (number not in own and number in theirs):
                return origin(row.merged_lead_id, number, theirs) or row.merged_lead_id
        return None

    found = {
        number: origin(
            lead.id, number, contact_numbers(lead.phone, lead.payload, default_country=country)
        )
        for number, lead in named.items()
    }
    return {number: lead_id for number, lead_id in found.items() if lead_id is not None}


async def sale_from(desk: LeadDesk, kept: Lead) -> UUID:
    """The lead whose sale this lead's Won is: its own, or that of a lead merged into it, which
    has it back after an unmerge."""
    merges = await _merges_into(desk, {kept.id})
    found, at = kept.id, kept.stage_at
    while row := next(
        (
            one
            for one in merges.get(found, ())
            if one.moved["gone_stage"][0] == "won"
            and one.moved["kept_stage"][0] != "won"
            and (at is None or at <= one.created_at)  # else moved there itself since
        ),
        None,
    ):
        found = row.merged_lead_id
    return found


async def live(db: AsyncSession, lead: Lead) -> Lead:
    """Where a message from this person goes: the lead itself, or the one it was merged into."""
    seen = {lead.id}
    while lead.merged_into_id is not None and lead.merged_into_id not in seen:
        kept = await db.scalar(
            select(Lead).where(Lead.tenant_id == lead.tenant_id, Lead.id == lead.merged_into_id)
        )
        if kept is None:
            break
        seen.add(kept.id)
        lead = kept
    return lead


async def spoken_on(db: AsyncSession, lead_id: UUID) -> tuple[UUID, ...]:
    """The leads whose lines hold what this person said (a STOP, a yes): the lead itself and,
    once it is merged, the one it went into."""
    lead = await db.get(Lead, lead_id)
    if lead is None or lead.merged_into_id is None:
        return (lead_id,)
    return lead_id, (await live(db, lead)).id


def mark(lead_id: UUID | None) -> dict[str, str]:
    """What a call keeps of the merged lead its number came with (``came_with``)."""
    return {MERGED_LEAD: str(lead_id)} if lead_id is not None else {}


async def merge(desk: LeadDesk, command: MergeLeads) -> MergeView:
    """Merge two leads that are one person; see the module's notes."""
    desk._require_manager()
    done = await desk.db.scalar(
        select(LeadMerge).where(
            LeadMerge.tenant_id == desk.tenant_id, LeadMerge.command_id == command.command_id
        )
    )
    if done is not None:
        return await _view(desk, done)
    first_id, second_id = sorted(set(command.lead_ids))
    if first_id == second_id:
        raise DeskError(422, "Choose two different leads.")
    if command.keep is not None and command.keep not in (first_id, second_id):
        raise DeskError(422, "Keep one of the two leads.")
    # Locked in one order, so two merges never wait on each other.
    leads = {lead_id: await desk._lead(lead_id, lock=True) for lead_id in (first_id, second_id)}
    if any(lead.merged_into_id is not None for lead in leads.values()):
        raise DeskError(409, "One of these leads was merged already. Open the lead it went into.")
    sides = {lead_id: await _side(desk, lead) for lead_id, lead in leads.items()}
    kept_side, gone_side = dupes.survivor(sides[first_id], sides[second_id])
    if command.keep is not None and command.keep != kept_side.lead_id:
        kept_side, gone_side = gone_side, kept_side
    if command.owner_person_id is not None:
        await desk._require_seller(command.owner_person_id)
        await desk.require_opens(command.owner_person_id, leads.values())
    choice = dupes.owner_after(kept_side, gone_side, desk.now, chosen=command.owner_person_id)
    if command.owner_person_id is not None and choice.why != "chosen":
        choice = dupes.OwnerChoice(command.owner_person_id, "chosen", choice.others)
    kept, gone = leads[kept_side.lead_id], leads[gone_side.lead_id]
    await _two_deals(desk, kept, gone)
    permits = await permission.before_merge(desk, kept, gone)
    merge_id = uuid5(command.command_id, "merge")
    moved: dict[str, Any] = {"owner_why": choice.why}
    # What each lead had, for the unmerge; the merges this lead already took come off after it.
    kept_was, gone_was = _noted(kept), _noted(gone)
    kept_next, gone_next = await _next_call(desk, kept), await _next_call(desk, gone)
    earlier = (await _merges_into(desk, {kept.id})).get(kept.id, [])
    if earlier:
        moved["earlier"] = [str(row.id) for row in earlier]
    gone_open_was = gone.stage not in CLOSED_STAGES
    kept_touched, gone_touched = _touched(kept), _touched(gone)
    # Someone nobody has called yet waits in To Call; one who asked since waits there now.
    waiting = [lead for lead in (kept, gone) if lead.stage == "new" and not lead.next_action_at]
    asked = False
    for lead in waiting:
        at = await _asked_at(desk, lead)
        asked = asked or (at is not None and at > (gone_touched if lead is kept else kept_touched))

    # One open meeting per lead: the other lead's is cancelled, and moves as history.
    kept_open = await meeting_rows.open_meeting(desk.db, desk.tenant_id, kept.id, lock=True)
    gone_open = await meeting_rows.open_meeting(desk.db, desk.tenant_id, gone.id, lock=True)
    if kept_open is not None and gone_open is not None:
        meeting_rows.close(
            desk,
            gone,
            gone_open,
            "cancelled",
            note=f"Merged into {kept.name}, whose meeting stays",
            command_id=uuid5(command.command_id, "meeting"),
        )
        moved["meetings_cancelled"] = [str(gone_open.id)]
        await desk.db.flush()
    for key, model in MOVED:
        ids = list(
            (
                await desk.db.scalars(
                    select(model.id).where(
                        model.tenant_id == desk.tenant_id, model.lead_id == gone.id
                    )
                )
            ).all()
        )
        if ids:
            await desk.db.execute(update(model).where(model.id.in_(ids)).values(lead_id=kept.id))
            moved[key] = [str(item) for item in ids]
    await desk.db.flush()

    # Open tasks written twice become one: the kept lead's own stays.
    from_gone = set(moved.get("tasks", []))
    open_tasks = (
        await desk.db.scalars(
            select(LeadTask).where(
                LeadTask.tenant_id == desk.tenant_id,
                LeadTask.lead_id == kept.id,
                LeadTask.status == "open",
            )
        )
    ).all()
    seen: set[tuple[str, str]] = set()
    cancelled: list[str] = []
    for task in sorted(open_tasks, key=lambda t: (str(t.id) in from_gone, t.starts_at, str(t.id))):
        same = dupes.task_key(task.title, task.starts_at)
        if same in seen:
            task.status = "cancelled"
            cancelled.append(str(task.id))
        else:
            seen.add(same)
    if cancelled:
        moved["tasks_cancelled"] = cancelled

    # The kept lead's empty contact fields, from the other.
    filled: dict[str, str] = {}
    for name in FILLED:
        value = getattr(gone, name)
        if value and not getattr(kept, name):
            setattr(kept, name, value)
            filled[name] = value
    theirs = await _numbers(desk, gone)
    if gone.phone and not kept.phone:
        phone, gone.phone = gone.phone, None
        await desk.db.flush()
        kept.phone = phone
        filled["phone"] = phone
    numbers, no_room = await _carry_numbers(desk, kept, theirs)
    if gone.phone:
        numbers |= {"gone_phone": gone.phone, "kept_phone": kept.phone}
    if numbers:
        moved["numbers"] = numbers
    if filled:
        moved["filled"] = filled
    # The other lead's tags go on the kept lead too (it keeps its own); an unmerge takes off
    # exactly these.
    carried = await lead_tags.carry(desk, gone, kept, command_id=uuid5(command.command_id, "tags"))
    if carried:
        moved["tags_added"] = [str(tag_id) for tag_id in carried]

    # The furthest stage is kept; the other lead closes as merged.
    kept_journey = await desk._labels(journeys.pipeline_of(kept))
    gone_journey = await desk._labels(journeys.pipeline_of(gone))
    moved["kept_stage"] = [kept.stage, kept.step, kept.outcome_reason]
    moved["gone_stage"] = [gone.stage, gone.step, gone.outcome_reason]
    next_calls = [
        (lead.next_action_at, lead.next_action_note)
        for lead in (kept, gone)
        if lead.stage not in CLOSED_STAGES and lead.next_action_at is not None
    ]
    if dupes.furthest(kept_side, gone_side) is gone_side:
        target = _place(kept_journey, gone_journey, gone)
        now_at = kept_journey.resolve(kept.stage, kept.step)
        if target is not None and (now_at is None or now_at.key != target.key):
            desk.to_stage(
                kept,
                kept_journey,
                target,
                note=f"Merged with {gone.name}: its stage was further",
                command_id=uuid5(command.command_id, "kept-stage"),
                source="merge",
                via="api",
                outcome_reason=gone.outcome_reason if target.kind in ("lost", "junk") else None,
            )
            # In this stage since the other lead entered it: a sale keeps its day.
            kept.stage_at = gone.stage_at or gone.received_at or gone.created_at
    # A sale's amount goes with its Won, and only one Won counts (``_two_deals``). An amount
    # the kept lead has from an earlier Won steps aside.
    if gone.stage == "won":
        theirs_amounts, own_amounts = await _amounts(desk, gone), await _amounts(desk, kept)
        if moved["kept_stage"][0] != "won" and own_amounts:
            for amount in own_amounts:
                amount.lead_id = gone.id
            moved["deal_amounts_aside"] = [str(amount.id) for amount in own_amounts]
        if theirs_amounts:
            for amount in theirs_amounts:
                amount.lead_id = kept.id
            moved["deal_amounts"] = [str(amount.id) for amount in theirs_amounts]
    junk = gone_journey.resolve("junk", None)
    current = gone_journey.resolve(gone.stage, gone.step)
    if junk is not None and (current is None or current.key != junk.key):
        desk.to_stage(
            gone,
            gone_journey,
            junk,
            note=f"Merged into {kept.name}",
            command_id=uuid5(command.command_id, "gone-stage"),
            source="merge",
            via="api",
            outcome_reason=MERGED_DUPLICATE,
        )
    elif junk is None:
        gone.stage, gone.step, gone.outcome_reason = "junk", None, MERGED_DUPLICATE
        gone.stage_at = desk.now

    # Who has it now, and why, in one line.
    people = [choice.person_id, *choice.others] if choice.person_id else list(choice.others)
    names = await desk._names(people)
    others = [names[person] for person in choice.others if person in names]
    reason = _owner_words(
        choice.why,
        names.get(choice.person_id) if choice.person_id else None,
        desk.viewer.name,
        others,
    )
    moved["also_worked"] = [str(person) for person in choice.others]
    if choice.person_id is not None and choice.person_id != kept.owner_person_id:
        moved["kept_owner"] = str(kept.owner_person_id) if kept.owner_person_id else None
        await desk._set_owner(
            kept,
            choice.person_id,
            reason,
            "merge",
            actor=desk.viewer.person_id,
            kind="reassigned",
            command_id=uuid5(command.command_id, "owner"),
        )
    if kept.owner_person_id is not None:
        # The other lead's open tasks are in the list of whoever has the lead now.
        await task_book.follow_owner(desk, kept, kept.owner_person_id)

    gone.merged_into_id, gone.merged_at = kept.id, desk.now
    await permission.after_merge(desk, kept, gone, permits, merge_id)
    for lead in (kept, gone):
        lead.revision += 1
        lead.updated_at = desk.now
    desk._event(
        kept,
        "edited",
        {
            "merged_from": str(gone.id),
            "merged_name": gone.name,
            "merge": str(merge_id),
            "owner_reason": reason,
            "worked_before": moved["also_worked"],
            "reason_text": f"Merged with {gone.name}"
            + (
                f". No room for {no_room} more {'number' if no_room == 1 else 'numbers'}"
                if no_room
                else ""
            ),
        },
        actor=desk.viewer.person_id,
        command_id=uuid5(command.command_id, "kept"),
    )
    desk._event(
        gone,
        "edited",
        {
            "merged_into": str(kept.id),
            "merged_name": kept.name,
            "merge": str(merge_id),
            "reason_text": f"Merged into {kept.name}",
        },
        actor=desk.viewer.person_id,
        command_id=uuid5(command.command_id, "gone"),
    )
    # The person stays where they were worked. On the desk and on Inbound when either was
    # (an old lead kept as history joins the other's side), set after the lines above: a line
    # by a person takes an old lead out of history (``_event``).
    if gone.archived_at is None:
        kept.archived_at = kept.archived_by_person_id = None
    kept.pipeline, gone.pipeline = kept_was["pipeline"], gone_was["pipeline"]
    if gone.pipeline != HISTORY and (
        kept.pipeline == HISTORY
        or (kept.pipeline == "cold" and gone.pipeline != "cold" and gone_open_was)
    ):
        kept.pipeline = gone.pipeline or "live"
    if gone.last_contact_at is not None:
        kept.last_contact_at = max(
            kept.last_contact_at or gone.last_contact_at, gone.last_contact_at
        )
    # One person's tries and calls, counted together.
    moved["counts"] = {name: getattr(gone, name) for name in ("attempts", "calls")}
    for name, count in moved["counts"].items():
        setattr(kept, name, getattr(kept, name) + count)
    if kept.stage not in CLOSED_STAGES:
        at, note = min(next_calls, key=lambda one: one[0], default=(None, None))
        if waiting and (kept.stage != "new" if at is None else asked and at > desk.now):
            at = desk.now
        kept.next_action_at = at
        kept.next_action_note = note or next((words for _, words in next_calls if words), None)
        # What came in after everything on the kept lead keeps it among today's work, never
        # with the older leads (older_leads).
        if gone_open_was and gone_touched > max(kept_touched, kept.stage_at or kept_touched):
            kept.stage_at = gone_touched
    kept_left, gone_left = _noted(kept), _noted(gone)
    moved["kept_was"] = {name: [kept_was[name], kept_left[name]] for name in NOTED}
    moved["gone_was"] = {name: [gone_was[name], gone_left[name]] for name in NOTED}
    left_at = kept.next_action_at.isoformat() if kept.next_action_at else None
    moved["next"] = {
        "kept": kept_next,
        "gone": gone_next,
        "left": [left_at, kept.next_action_note],
    }
    # The pair is decided; the lead merged away pairs with nobody now.
    await desk.db.execute(
        delete(LeadDuplicatePair).where(
            LeadDuplicatePair.tenant_id == desk.tenant_id,
            or_(
                LeadDuplicatePair.first_lead_id == gone.id,
                LeadDuplicatePair.second_lead_id == gone.id,
            ),
        )
    )
    row = LeadMerge(
        id=merge_id,
        tenant_id=desk.tenant_id,
        survivor_lead_id=kept.id,
        merged_lead_id=gone.id,
        owner_person_id=choice.person_id,
        owner_reason=reason[:300],
        moved=moved,
        decided_by_person_id=desk.viewer.person_id,
        command_id=command.command_id,
        created_at=desk.now,
    )
    desk.db.add(row)
    desk.db.add(
        LeadDuplicateDecision(
            id=uuid5(command.command_id, "decision"),
            tenant_id=desk.tenant_id,
            first_lead_id=first_id,
            second_lead_id=second_id,
            decision="merged",
            merge_id=merge_id,
            decided_by_person_id=desk.viewer.person_id,
            decided_at=desk.now,
        )
    )
    await desk.db.flush()
    await append_audit_event(
        desk.db,
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        actor_type="person",
        action="lead_desk.leads_merged",
        resource_type="lead",
        resource_id=kept.id,
        request_id=str(command.command_id),
        reason="Two leads were one person",
        payload={
            "merge_id": str(merge_id),
            "kept": str(kept.id),
            "merged": str(gone.id),
            "owner_why": choice.why,
            "moved": {key: len(value) for key, value in moved.items() if isinstance(value, list)},
        },
    )
    return await _view(desk, row)


async def _last_first(desk: LeadDesk, row: LeadMerge, kept: Lead, gone: Lead) -> None:
    """Merges into one lead are taken back the last one first: each was made on what the one
    before it left. Says which to take back before this one."""
    if gone.merged_into_id != kept.id:
        raise DeskError(409, f"{gone.name} isn't merged into {kept.name} any more.")
    first: tuple[Lead | None, Lead | None]
    if kept.merged_into_id is not None:
        first = kept, await desk.db.get(Lead, kept.merged_into_id)
    else:
        later = [
            other
            for other in (await _merges_into(desk, {kept.id})).get(kept.id, [])
            if str(row.id) in other.moved.get("earlier", ()) or other.created_at > row.created_at
        ]
        if not later:
            return
        first = await desk.db.get(Lead, later[0].merged_lead_id), kept
    words = " into ".join(lead.name for lead in first if lead is not None)
    binned = next((lead.name for lead in first if lead is not None and lead.binned_at), None)
    raise DeskError(
        409,
        f"Take back the later merge first: {words}."
        + (f" {binned} is in the Bin: restore it before that." if binned else ""),
    )


async def _since(desk: LeadDesk, kept: Lead, gone: Lead, moved: Mapping[str, Any]) -> None:
    """What was done since the merge on the merged lead's own things goes back with them: the
    calls made with a number it brought (``MERGED_LEAD``), the recordings and marks of its
    calls, and the lines of its tasks and meetings. The rest is the kept lead's work."""
    from ac_platform.lead_desk.store import counted_phone_call

    line = LeadEvent
    on_kept = (line.tenant_id == desk.tenant_id, line.lead_id == kept.id)
    family = {gone.id}
    for rows in (await _merges_into(desk, {gone.id})).values():
        family |= {row.merged_lead_id for row in rows}

    async def lines(*where: Any) -> list[LeadEvent]:
        return list((await desk.db.scalars(select(line).where(*on_kept, *where))).all())

    noted = await lines(line.data[MERGED_LEAD].as_string().in_([str(one) for one in family]))
    # A Call-button dial has no number of its own: what the phone said of it names it.
    dials = {
        str(event.data[key])
        for event in noted
        for key in (call_evidence.EVIDENCE, "timed_call")
        if event.kind == "edited" and event.data.get(key)
    }
    going = {event.id: event for event in noted}
    if dials:
        found = await lines(line.kind == "call", line.id.in_([UUID(one) for one in dials]))
        going |= {event.id: event for event in found}
    calls = [event for event in going.values() if event.kind == "call"]
    names = [*moved.get("events", ()), *(str(event.id) for event in calls)]
    tasks, meetings = moved.get("tasks", ()), moved.get("meetings", ())
    about = [
        and_(line.kind == "call", line.data["for_call"].as_string().in_(names)),
        and_(line.kind == "task", line.data["task_id"].as_string().in_(tasks)),
        and_(line.kind == "meeting", line.data["meeting_id"].as_string().in_(meetings)),
    ]
    going |= {event.id: event for event in await lines(or_(*about))}
    names = [*moved.get("events", ()), *(str(e.id) for e in going.values() if e.kind == "call")]
    marks = or_(*(line.data[key].as_string().in_(names) for key in CALL_MARKERS))
    going |= {event.id: event for event in await lines(line.kind == "edited", marks)}
    # Their WhatsApp messages since: those of the number the merge brought.
    numbers = dict(moved.get("numbers", {}))
    brought = {
        *numbers.get("added", ()),
        numbers.get("gone_phone") or gone.phone,
        dict(moved.get("filled", {})).get("phone"),
    } - {None}
    if brought:
        await desk.db.execute(
            update(LeadWhatsAppMessage)
            .where(
                LeadWhatsAppMessage.tenant_id == desk.tenant_id,
                LeadWhatsAppMessage.lead_id == kept.id,
                LeadWhatsAppMessage.wa_id.in_([number.lstrip("+") for number in brought]),
            )
            .values(lead_id=gone.id)
        )
    # Their e-mail replies since, where the address is the merged lead's alone.
    if gone.email and (gone.email != kept.email or "email" in dict(moved.get("filled", {}))):
        replies = [
            str(one)
            for one in await desk.db.scalars(
                update(EmailMessage)
                .where(
                    EmailMessage.tenant_id == desk.tenant_id,
                    EmailMessage.lead_id == kept.id,
                    EmailMessage.direction == "inbound",
                    func.lower(EmailMessage.sender) == gone.email.lower(),
                )
                .values(lead_id=gone.id)
                .returning(EmailMessage.id)
            )
        ]
        mail = line.data["email_id"].as_string().in_(replies)
        going |= {event.id: event for event in await lines(line.kind == "email", mail)}
    if not going:
        return
    for event in going.values():
        event.lead_id = gone.id
    await desk.db.flush()
    await desk.db.execute(
        update(LeadTouch)
        .where(
            LeadTouch.tenant_id == desk.tenant_id,
            LeadTouch.lead_id == kept.id,
            LeadTouch.event_id.in_(list(going)),
        )
        .values(lead_id=gone.id)
    )
    audio = {
        UUID(str(event.data["submission_id"]))
        for event in going.values()
        if event.kind == "call" and event.data.get("submission_id")
    }
    if audio:
        objects = select(CallObject.id).where(
            CallObject.tenant_id == desk.tenant_id, CallObject.submission_id.in_(audio)
        )
        found_in: tuple[tuple[Any, Any], ...] = (
            (CallObjectDecision, CallObjectDecision.object_id),
            (CallObject, CallObject.id),
        )
        for model, this in found_in:
            await desk.db.execute(
                update(model)
                .where(
                    model.tenant_id == desk.tenant_id,
                    model.lead_id == kept.id,
                    this.in_(objects),
                )
                .values(lead_id=gone.id)
                .execution_options(synchronize_session=False)
            )
        if kept.last_submission_id in audio:
            gone.last_submission_id = kept.last_submission_id
            kept.last_submission_id = _read(
                "last_submission_id", moved.get("kept_was", {}).get("last_submission_id", [None])[0]
            )

    def counts(event: LeadEvent) -> bool:
        """Whether this call was added to its lead's calls when it was made."""
        if event.kind != "call" or event.data.get("recording"):
            return False
        return event.data.get("via") not in {"phone", "dialler_recording"} or counted_phone_call(
            event.data
        )

    made = sorted(event.created_at for event in calls if counts(event))
    if not made:
        return
    # One its seller marked since (private, not placed, by mistake) gave its count back already.
    marked = await call_marks.read(desk.db, desk.tenant_id, lead_ids=(kept.id, gone.id))
    given = sum(counts(event) and str(event.id) not in marked for event in calls)
    gone.calls += given
    kept.calls = max(0, kept.calls - given)
    gone.first_contact_at = min(gone.first_contact_at or made[0], made[0])
    gone.last_contact_at = max(gone.last_contact_at or made[-1], made[-1])
    # The kept lead's first and last contact without those calls: what it had, and its own since.
    own = [
        event.created_at
        for event in await lines(line.kind.in_(("call", "result")))
        if event.kind == "result" or counts(event)
    ]
    was = moved.get("kept_was", {})
    first, last = (
        _read("_at", was.get(f"{name}_contact_at", [None])[0]) for name in ("first", "last")
    )
    near = timedelta(seconds=2)
    if kept.first_contact_at is not None and kept.first_contact_at >= made[0] - near:
        kept.first_contact_at = first or min(own, default=None)
    if kept.last_contact_at is not None and kept.last_contact_at <= made[-1] + near:
        kept.last_contact_at = max((at for at in (last, *own) if at is not None), default=None)


async def _marked_since(desk: LeadDesk, kept: Lead, gone: Lead, row: LeadMerge) -> None:
    """A call the merged lead brought that its seller marked since the merge (private, not
    placed, by mistake), or shows again: the kept lead gave or took its count, and that count
    is the merged lead's."""
    from ac_platform.lead_desk.store import counted_phone_call, is_dial

    now = await call_marks.read(desk.db, desk.tenant_id, lead_ids=(gone.id,))
    then = await call_marks.read(desk.db, desk.tenant_id, lead_ids=(gone.id,), until=row.created_at)
    changed = (now.keys() ^ then.keys()) & set(row.moved.get("events", ()))
    if not changed:
        return
    line = LeadEvent
    rows = await desk.db.scalars(
        select(line).where(
            line.tenant_id == desk.tenant_id,
            line.kind == "call",
            line.id.in_([UUID(one) for one in changed]),
        )
    )
    off = sum(
        1 if str(event.id) in now else -1
        for event in rows
        if counted_phone_call(event.data) or is_dial(event.data)
    )
    kept.calls += off
    gone.calls = max(0, gone.calls - off)


async def _chats_since(desk: LeadDesk, kept: Lead, gone: Lead, row: LeadMerge) -> None:
    """What was written since the merge in the merged lead's Instagram and Messenger chats."""
    one = LeadSocialMessage
    ids = [UUID(item) for item in row.moved.get("social", ())]
    chats = (
        await desk.db.execute(
            select(one.account_id, one.channel, one.user_id)
            .where(one.tenant_id == desk.tenant_id, one.id.in_(ids))
            .distinct()
        )
    ).all()
    for account_id, channel, user_id in chats:
        await desk.db.execute(
            update(one)
            .where(
                one.tenant_id == desk.tenant_id,
                one.lead_id == kept.id,
                one.account_id == account_id,
                one.channel == channel,
                one.user_id == user_id,
                one.created_at >= row.created_at,
            )
            .values(lead_id=gone.id)
        )


async def _won_on(desk: LeadDesk, moved: Mapping[str, Any]) -> set[datetime]:
    """The days the merged lead's sale was Won, as its amounts name them."""
    rows = await desk.db.scalars(
        select(LeadDealAmount.won_at).where(
            LeadDealAmount.tenant_id == desk.tenant_id,
            LeadDealAmount.id.in_([UUID(one) for one in moved.get("deal_amounts", ())]),
        )
    )
    return set(rows.all())


async def _next_calls_back(
    desk: LeadDesk, kept: Lead, gone: Lead, moved: Mapping[str, Any], *, stands: bool
) -> None:
    """Each lead its own next call again. ``stands``: the kept lead's is still the one the
    merge left; one set since stays, unless a call-back that went back held it."""
    none = {"at": dict(moved.get("filled", {})).get("next_action_at"), "note": None, "task": False}
    was = moved.get("next") or {"kept": {**none, "at": None}, "gone": none}
    if gone.stage not in CLOSED_STAGES:
        await _give_next_call(desk, gone, was["gone"])
        if gone.next_action_at is None and (task := await _call_back(desk, gone)) is not None:
            gone.next_action_at, gone.next_action_note = task.starts_at, task.title[:500]
    if kept.stage in CLOSED_STAGES:
        return
    if stands:
        if "next" in moved or none["at"] is not None:
            await _give_next_call(desk, kept, was["kept"])
        return
    held = await desk.db.scalar(
        select(LeadTask.id)
        .where(
            LeadTask.tenant_id == desk.tenant_id,
            LeadTask.id.in_([UUID(one) for one in moved.get("tasks", ())]),
            LeadTask.kind.in_(task_book.CALLING_KINDS),
            LeadTask.starts_at == kept.next_action_at,
            LeadTask.lead_id == gone.id,
        )
        .limit(1)
    )
    if held is not None:
        await _give_next_call(desk, kept, {"at": None, "note": None, "task": True})


async def _money_parts(desk: LeadDesk, leads: Sequence[Lead], command_id: UUID) -> None:
    """Each lead's day to pay goes on as its own (money/book.py)."""
    from ac_platform.lead_desk.money.book import Book

    was = desk.revives, desk.made_too
    await Book(desk).parted(leads, command_id)
    desk.revives, desk.made_too = was


async def unmerge(desk: LeadDesk, merge_id: UUID, command: UndoMerge) -> MergeView:
    """Put a merge back within 30 days: every moved row returns, with the calls made since with
    the merged lead's number, and what the merge changed on the kept lead is undone where
    nobody has changed it since."""
    desk._require_manager()
    row = await desk.db.scalar(
        select(LeadMerge)
        .where(LeadMerge.tenant_id == desk.tenant_id, LeadMerge.id == merge_id)
        .with_for_update()
    )
    if row is None:
        raise DeskError(404, "This merge isn't here.")
    if row.undone_at is not None:
        return await _view(desk, row)
    if desk.now - row.created_at > UNDO_FOR:
        raise DeskError(409, "A merge can be undone for 30 days, and this one is older.")
    # Locked as a call with the merged lead's number locks them (``number_leads``): from the
    # merged lead to the one it went into, so neither waits on the other.
    gone = await desk._lead(row.merged_lead_id, lock=True)
    kept = await desk._lead(row.survivor_lead_id, lock=True)
    await _last_first(desk, row, kept, gone)
    moved = dict(row.moved)
    sides = kept.pipeline, gone.pipeline
    # What nobody has changed since the merge goes back to what it was, last of all.
    returns = [
        (lead, name, _read(name, before))
        for lead, key in ((kept, "kept_was"), (gone, "gone_was"))
        for name, (before, after) in dict(moved.get(key, {})).items()
        if before != after and getattr(lead, name) == _read(name, after)
    ]
    next_calls = moved.get("next")
    left = (
        next_calls["left"] if next_calls else [dict(moved.get("filled", {})).get("next_action_at")]
    )
    next_stands = kept.next_action_at == _read("next_action_at", left[0]) and (
        next_calls is None or kept.next_action_note == left[1]
    )
    for key, model in MOVED:
        ids = [UUID(item) for item in moved.get(key, [])]
        if ids:
            await desk.db.execute(
                update(model)
                .where(
                    model.tenant_id == desk.tenant_id, model.id.in_(ids), model.lead_id == kept.id
                )
                .values(lead_id=gone.id)
            )
    await desk.db.flush()
    await _since(desk, kept, gone, moved)
    await _marked_since(desk, kept, gone, row)
    await _chats_since(desk, kept, gone, row)
    await permission.after_unmerge(desk, row.id, kept, gone, row.created_at)
    for name, count in dict(moved.get("counts", {})).items():
        setattr(kept, name, max(0, getattr(kept, name) - int(count)))
    for task_id in moved.get("tasks_cancelled", []):
        task = await desk.db.get(LeadTask, UUID(task_id))
        if task is not None and task.status == "cancelled":
            task.status = "open"
    for meeting_id in moved.get("meetings_cancelled", []):
        meeting = await desk.db.get(LeadMeeting, UUID(meeting_id))
        if meeting is not None and meeting.status == "cancelled":
            meeting.status, meeting.closed_at = "scheduled", None
            meeting.revision += 1
            meeting.updated_at = desk.now
    filled = dict(moved.get("filled", {}))
    for name in FILLED:
        if name in filled and getattr(kept, name) == filled[name]:
            setattr(kept, name, None)
    await _return_numbers(desk, kept, gone, moved)
    if moved.get("tags_added"):
        await lead_tags.uncarry(
            desk,
            kept,
            [UUID(tag_id) for tag_id in moved["tags_added"]],
            command_id=uuid5(command.command_id, "tags"),
        )

    async def back(lead: Lead, was: list[Any], label: str) -> None:
        journey = await desk._labels(journeys.pipeline_of(lead))
        stage, step, reason = was
        target = journey.resolve(stage, step)
        current = journey.resolve(lead.stage, lead.step)
        if target is not None and (current is None or current.key != target.key):
            closes = target.kind in ("lost", "junk")
            for words in (reason, IMPORTED_LOST) if closes and reason else (IMPORTED_LOST,):
                try:
                    desk.to_stage(
                        lead,
                        journey,
                        target,
                        note="The merge was undone",
                        command_id=uuid5(command.command_id, label),
                        source="merge",
                        via="api",
                        outcome_reason=words if closes else None,
                    )
                    break
                except DeskError:
                    # A reason its list no longer has: the lead goes back all the same.
                    if words == IMPORTED_LOST:
                        raise
            lead.step, lead.outcome_reason = step, reason if closes else None

    await back(gone, moved["gone_stage"], "gone-stage")
    # The kept lead goes back only if the merge moved it and nobody moved it since.
    merge_moves = await desk.db.scalar(
        select(func.count()).where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.lead_id == kept.id,
            LeadEvent.command_id == uuid5(row.command_id, "kept-stage"),
        )
    )
    # A result that kept the stage, and another merge put back since, moved nothing.
    later_moves = await desk.db.scalar(
        select(func.count()).where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.lead_id == kept.id,
            LeadEvent.kind.in_(("stage", "result", "repeat")),
            LeadEvent.data["v"].as_integer() == 2,
            LeadEvent.data["source"].as_string() != "merge",
            LeadEvent.created_at > row.created_at + timedelta(seconds=1),
        )
    )
    goes_back = bool(merge_moves) and not later_moves
    # Each sale's amount goes back to its lead, with a correction made since; so does the
    # amount set since on a Won the kept lead had only from the merge.
    for amount in await _amounts(desk, kept):
        since = amount.created_at > row.created_at
        if str(amount.id) in moved.get("deal_amounts", ()) or (
            since
            and moved["gone_stage"][0] == "won"
            and (goes_back or amount.won_at in await _won_on(desk, moved))
        ):
            amount.lead_id = gone.id
    for amount in await _amounts(desk, gone):
        if str(amount.id) in moved.get("deal_amounts_aside", ()):
            amount.lead_id = kept.id
    if goes_back:
        await back(kept, moved["kept_stage"], "kept-stage")
    if "kept_owner" in moved and kept.owner_person_id == row.owner_person_id:
        before = UUID(moved["kept_owner"]) if moved["kept_owner"] else None
        if before is None or await desk._on_team(before):
            await desk._set_owner(
                kept,
                before,
                "Back to who had it before the merge",
                "merge",
                actor=desk.viewer.person_id,
                kind="reassigned",
                command_id=uuid5(command.command_id, "owner"),
            )
    await task_book.follow_owner(desk, gone, gone.owner_person_id)
    gone.merged_into_id, gone.merged_at = None, None
    for lead, words in ((kept, f"Unmerged from {gone.name}"), (gone, f"Unmerged from {kept.name}")):
        lead.revision += 1
        lead.updated_at = desk.now
        desk._event(
            lead,
            "edited",
            {"unmerged": str(row.id), "reason_text": words},
            actor=desk.viewer.person_id,
            command_id=uuid5(command.command_id, f"event:{lead.id}"),
        )
    # Last, after every line above: a line by a person takes an old lead out of history. A kept
    # lead someone moved or planned a call for since stays on the desk, where they work it.
    kept.pipeline, gone.pipeline = sides
    worked = bool(later_moves) or not next_stands
    for lead, name, value in returns:
        if not (lead is kept and worked and name in SHELVES):
            setattr(lead, name, value)
    await _next_calls_back(desk, kept, gone, moved, stands=next_stands)
    row.undone_at, row.undone_by_person_id = desk.now, desk.viewer.person_id
    first_id, second_id = sorted((kept.id, gone.id))
    desk.db.add(
        LeadDuplicateDecision(
            id=uuid5(command.command_id, "decision"),
            tenant_id=desk.tenant_id,
            first_lead_id=first_id,
            second_lead_id=second_id,
            decision="unmerged",
            merge_id=row.id,
            decided_by_person_id=desk.viewer.person_id,
            decided_at=desk.now,
        )
    )
    await desk.db.flush()
    if any("_money" in lead.payload for lead in (kept, gone)):
        await _money_parts(desk, (kept, gone), command.command_id)
    await append_audit_event(
        desk.db,
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        actor_type="person",
        action="lead_desk.leads_unmerged",
        resource_type="lead",
        resource_id=kept.id,
        request_id=str(command.command_id),
        reason="A merge was undone",
        payload={"merge_id": str(row.id), "kept": str(kept.id), "merged": str(gone.id)},
    )
    return await _view(desk, row)


def moved_counts(rows: list[LeadMerge]) -> dict[str, int]:
    """How many rows the merges moved, by kind (Admin metric)."""
    total: dict[str, int] = defaultdict(int)
    for row in rows:
        for key, value in row.moved.items():
            if isinstance(value, list):
                total[key] += len(value)
    return dict(total)
