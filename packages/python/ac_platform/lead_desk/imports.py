"""Import history and Undo import (competitor teardown 22, 1 Nov 2026).

A file import tags each lead it made: the lead's "captured" event carries the import's id
(its command id) and file name (store.ingest's ``batch``). Owners and admins see the last
48 hours of imports and may undo one in that time:

- **Removed:** the import's leads nobody has worked yet, through the same delete as Leads'
  Delete (deletion.py): their history goes, others' rows about them are emptied.
- **Kept:** a lead someone already worked (a call, a note, a stage they moved it to, a
  task, a meeting, an enquiry again), with why. Being given out (the import's own
  assignment, or a manager's later) and the import's own stage are not work.
- **Put back:** a lead already here that Fill blanks or Replace changed gets its old details
  back (its number and more numbers too), each only while it still reads what the import
  wrote; one someone changed since is left as it is, and counted (owner, 20 Dec 2026).
- **Audit:** one audit event names who undid which import, with ids and counts; never a
  name, a number or a word. Audit history is never deleted.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import timedelta
from typing import Any, Final
from uuid import UUID, uuid5

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk import deletion
from ac_platform.lead_desk.contracts import (
    ImportKept,
    Imports,
    ImportUndone,
    ImportView,
    UndoImport,
)
from ac_platform.lead_desk.models import Lead, LeadEvent, LeadMeeting, LeadTask
from ac_platform.lead_desk.store import DeskError, LeadDesk

UNDO_FOR: Final = timedelta(hours=48)
AUDIT_ACTION: Final = "lead_desk.import.undone"
AUDIT_RESOURCE: Final = "lead_desk.import_undo"
# The import's own doing, and being handed out: not work on the lead.
NOT_WORK: Final = frozenset({"captured", "assigned", "reassigned", "unassigned"})
# Why a lead stayed, in the seller's words, by the first kind of work found on it.
WHY: Final = {
    "call": "Called",
    "result": "Called",
    "note": "Has a note",
    "stage": "Moved to another stage",
    "repeat": "Enquired again",
    "task": "Has a task",
    "meeting": "Has a meeting",
    "edited": "Details edited",
}


def _tag() -> Any:
    return LeadEvent.data["import"].as_string()


def _edit_tag() -> Any:
    """The import whose Fill blanks or Replace wrote an "edited" line (intake._refresh)."""
    return LeadEvent.data["import_edit"].as_string()


# A lead's number and its more numbers go back together, or not at all.
NUMBERS: Final = ("phone", "phone_numbers")


class ImportBook:
    """One workspace's recent file imports, as its owners and admins see them."""

    def __init__(self, desk: LeadDesk) -> None:
        self.desk = desk
        self.db = desk.db
        self.tenant_id = desk.tenant_id

    def _require(self) -> None:
        if not self.desk.viewer.can_delete:
            raise DeskError(403, "Only owners and admins undo an import.")

    async def recent(self) -> Imports:
        """Imports of the last 48 hours, newest first; nothing for anyone else."""
        if not self.desk.viewer.can_delete:
            return Imports(imports=())
        tag = _tag()
        rows = (
            await self.db.execute(
                select(
                    tag,
                    func.max(LeadEvent.data["import_file"].as_string()),
                    func.min(LeadEvent.created_at),
                    func.count(),
                    LeadEvent.actor_person_id,
                )
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.kind == "captured",
                    tag.is_not(None),
                    LeadEvent.created_at >= self.desk.now - UNDO_FOR,
                )
                .group_by(tag, LeadEvent.actor_person_id)
                .order_by(func.min(LeadEvent.created_at).desc())
                .limit(20)
            )
        ).all()
        undone = await self._undone([UUID(row[0]) for row in rows])
        views = []
        for import_id, file_name, at, leads, actor in rows:
            ended = at + UNDO_FOR
            views.append(
                ImportView(
                    import_id=UUID(import_id),
                    file_name=file_name or "File",
                    at=at,
                    by_name=await self.desk._name(actor),
                    leads=int(leads),
                    undone=UUID(import_id) in undone,
                    undo_until=ended if ended > self.desk.now else None,
                )
            )
        return Imports(imports=tuple(views))

    async def _undone(self, import_ids: list[UUID]) -> set[UUID]:
        if not import_ids:
            return set()
        found = await self.db.scalars(
            select(AuditEvent.payload["import_id"].as_string()).where(
                AuditEvent.tenant_id == self.tenant_id,
                AuditEvent.resource_type == AUDIT_RESOURCE,
                AuditEvent.payload["import_id"]
                .as_string()
                .in_([str(import_id) for import_id in import_ids]),
            )
        )
        return {UUID(value) for value in found if value}

    async def undo(self, import_id: UUID, command: UndoImport) -> ImportUndone:
        """Remove the import's untouched leads; keep the worked ones and say why."""
        self._require()
        before = await self._done_before(command.command_id)
        if before is not None:
            return await self._answer(before)
        tag = _tag()
        made = (
            await self.db.execute(
                select(LeadEvent.lead_id, LeadEvent.created_at).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.kind == "captured",
                    tag == str(import_id),
                )
            )
        ).all()
        # The lines its Fill blanks or Replace wrote on leads already here, newest first.
        edits = (
            await self.db.scalars(
                select(LeadEvent)
                .where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.kind == "edited",
                    _edit_tag() == str(import_id),
                )
                .order_by(LeadEvent.created_at.desc(), LeadEvent.id.desc())
            )
        ).all()
        if not made and not edits:
            raise DeskError(404, "That import isn't here, or its leads are gone.")
        first = min([at for _, at in made] + [event.created_at for event in edits])
        if first + UNDO_FOR <= self.desk.now:
            raise DeskError(409, "An import can be undone for 48 hours. This one is older.")
        made_ids = {lead_id for lead_id, _ in made}
        found = await deletion.lock(
            self.db, self.tenant_id, [*made_ids, *(event.lead_id for event in edits)]
        )
        # A twin request (a second tap, a retry) may have finished while this one waited.
        before = await self._done_before(command.command_id)
        if before is not None:
            return await self._answer(before)
        mine = [lead_id for lead_id in found if lead_id in made_ids]
        worked = await self._worked(mine, import_id)
        kept = await self._kept([lead_id for lead_id in mine if lead_id in worked], worked)
        gone = [lead_id for lead_id in mine if lead_id not in worked]
        restored, left = await self._put_back(
            [event for event in edits if event.lead_id in found and event.lead_id not in gone],
            command.command_id,
        )
        removal = (
            await deletion.remove(self.db, self.tenant_id, gone, self.desk.now) if gone else None
        )
        # Ids and counts only: never a lead's name, number or words.
        await AuditRepository(self.db).append(
            tenant_id=self.tenant_id,
            actor_person_id=self.desk.viewer.person_id,
            session_id=self.desk.viewer.session_id,
            action=AUDIT_ACTION,
            resource_type=AUDIT_RESOURCE,
            resource_id=str(command.command_id),
            payload={
                "import_id": str(import_id),
                "deleted": len(gone),
                "lead_ids": [str(lead_id) for lead_id in gone],
                "kept": len(kept),
                "kept_ids": [str(item.lead_id) for item in kept],
                "restored": len(restored),
                "restored_ids": [str(lead_id) for lead_id in restored],
                "left": len(left),
                "left_ids": [str(lead_id) for lead_id in left],
                "removed": removal.removed if removal else {},
                "emptied": removal.emptied if removal else {},
                "retired": removal.retired if removal else {},
            },
            reason="Import undone in Leads after a confirm",
            now=self.desk.now,
        )
        return ImportUndone(removed=len(gone), kept=kept, restored=len(restored), left=len(left))

    async def _answer(self, before: AuditEvent) -> ImportUndone:
        """A retry's answer: the same counts, the kept leads read again by their ids."""
        ids = [UUID(value) for value in before.payload.get("kept_ids", ())]
        import_id = UUID(str(before.payload["import_id"]))
        return ImportUndone(
            removed=int(before.payload.get("deleted", 0)),
            kept=await self._kept(ids, await self._worked(ids, import_id)),
            restored=int(before.payload.get("restored", 0)),
            left=int(before.payload.get("left", 0)),
        )

    async def _put_back(
        self, edits: Sequence[LeadEvent], command_id: UUID
    ) -> tuple[list[UUID], list[UUID]]:
        """What the import's Fill blanks or Replace wrote, put back, newest line first: each
        detail only while the lead still has what the import wrote (the number and the more
        numbers as one), so someone's later change is never undone. A line in the lead's
        history says what came back. The leads that got anything back, and the leads with
        something left as it is."""
        restored: dict[UUID, None] = {}
        left: dict[UUID, None] = {}
        for event in edits:
            data = event.data if isinstance(event.data, dict) else {}
            wrote, was = data.get("after"), data.get("before")
            if not isinstance(wrote, dict) or not isinstance(was, dict):
                continue
            lead = await self.db.scalar(
                select(Lead)
                .where(Lead.tenant_id == self.tenant_id, Lead.id == event.lead_id)
                .execution_options(populate_existing=True)
            )
            if lead is None:
                continue
            back: dict[str, Any] = {}
            now: dict[str, Any] = {}
            numbers = {name: was.get(name) for name in NUMBERS if name in wrote}
            if numbers:
                current = {"phone": lead.phone, "phone_numbers": lead.payload.get("phone_numbers")}
                if all(current[name] == wrote[name] for name in numbers) and await self._renumber(
                    lead, numbers
                ):
                    now.update({name: wrote[name] for name in numbers})
                    back.update(numbers)
                else:
                    left[lead.id] = None
            for name, value in wrote.items():
                if name in NUMBERS:
                    continue
                if getattr(lead, name) != value:
                    left[lead.id] = None
                    continue
                now[name], back[name] = value, was.get(name)
                setattr(lead, name, was.get(name))
            if not back:
                continue
            restored[lead.id] = None
            lead.revision += 1
            lead.updated_at = self.desk.now
            self.desk._event(
                lead,
                "edited",
                {
                    "changed": list(back),
                    "source": "import_undo",
                    "import_file": data.get("import_file"),
                    "before": now,
                    "after": back,
                },
                actor=self.desk.viewer.person_id,
                command_id=uuid5(command_id, f"undo-edit:{event.id}"),
            )
        return list(restored), list(left)

    async def _renumber(self, lead: Lead, numbers: dict[str, Any]) -> bool:
        """The lead's old number (and more numbers) back. False when another lead took
        that number since (the unique index): it is left as it is."""
        await self.db.flush()
        try:
            async with self.db.begin_nested():
                if "phone" in numbers:
                    lead.phone = numbers["phone"]
                if "phone_numbers" in numbers:
                    payload = dict(lead.payload)
                    if numbers["phone_numbers"] is None:
                        payload.pop("phone_numbers", None)
                    else:
                        payload["phone_numbers"] = numbers["phone_numbers"]
                    lead.payload = payload
                await self.db.flush()
        except IntegrityError:
            await self.db.refresh(lead)
            return False
        return True

    async def _kept(self, lead_ids: list[UUID], worked: dict[UUID, str]) -> tuple[ImportKept, ...]:
        """The kept leads with their names, in the order given."""
        if not lead_ids:
            return ()
        rows = await self.db.execute(
            select(Lead.id, Lead.name).where(
                Lead.tenant_id == self.tenant_id, Lead.id.in_(lead_ids)
            )
        )
        names = {lead_id: name for lead_id, name in rows.tuples()}
        return tuple(
            ImportKept(lead_id=lead_id, name=names[lead_id], why=worked.get(lead_id, "Worked on"))
            for lead_id in lead_ids
            if lead_id in names
        )

    async def _done_before(self, command_id: UUID) -> AuditEvent | None:
        event: AuditEvent | None = await self.db.scalar(
            select(AuditEvent).where(
                AuditEvent.tenant_id == self.tenant_id,
                AuditEvent.resource_type == AUDIT_RESOURCE,
                AuditEvent.resource_id == str(command_id),
            )
        )
        return event

    async def _worked(self, lead_ids: list[UUID], import_id: UUID) -> dict[UUID, str]:
        """The leads someone already worked, each with why."""
        if not lead_ids:
            return {}
        why: dict[UUID, str] = {}
        events = await self.db.execute(
            select(
                LeadEvent.lead_id, LeadEvent.kind, LeadEvent.data["source"].as_string(), _edit_tag()
            )
            .where(
                LeadEvent.tenant_id == self.tenant_id,
                LeadEvent.lead_id.in_(lead_ids),
                LeadEvent.kind.not_in(NOT_WORK),
            )
            .order_by(LeadEvent.created_at, LeadEvent.id)
        )
        for lead_id, kind, source, edit in events.tuples():
            if kind == "stage" and source == "import":
                continue  # the file said where it stands: the import's own move
            if kind == "edited" and edit == str(import_id):
                continue  # a later part of the same API import found it again
            why.setdefault(lead_id, WHY.get(kind, "Worked on"))
        for model, words in ((LeadTask, "Has a task"), (LeadMeeting, "Has a meeting")):
            for lead_id in await self.db.scalars(
                select(model.lead_id).where(
                    model.tenant_id == self.tenant_id, model.lead_id.in_(lead_ids)
                )
            ):
                if lead_id is not None:
                    why.setdefault(lead_id, words)
        for lead_id in await self.db.scalars(
            select(Lead.id).where(
                Lead.tenant_id == self.tenant_id,
                Lead.id.in_(lead_ids),
                (Lead.attempts > 0) | (Lead.calls > 0),
            )
        ):
            why.setdefault(lead_id, "Called")
        return why
