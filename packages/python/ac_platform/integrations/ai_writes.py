"""Changes AI apps, API keys and the CLI make to leads, behind one set of guardrails
(owner order, 25 Oct 2026; design: docs/product/ai-writes.md; first slice: notes and tasks).

Every change goes through the lead desk's own commands (same permission checks, same
history, same idempotency) after ``write_policy.decide`` allows it, and leaves three marks
in the same transaction: the lead's history says which app sent it ("via ChatGPT"), a row
in ``integration_writes`` (the ledger the caps and the 7-day undo read), and an event in
the workspace's hash-chained audit log (ids and field names, never the text).

An undo never deletes: it is a marker event in the lead's history, a cancel for a task,
and its own ledger row pointing at the change. A person's later change wins: a task
someone has touched since is not undone.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID, uuid4, uuid5

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import AuditRepository
from ac_platform.integrations import write_policy as policy
from ac_platform.integrations.models import IntegrationWrite
from ac_platform.lead_desk import (
    bulk_jobs,
    interest,
    list_moves,
    paid_push,
    purposes,
    purposes_write,
    refunds,
    worths,
)
from ac_platform.lead_desk.contracts import (
    BulkJob,
    DistributeLeads,
    LeadEdit,
    NoteCommand,
    Reassign,
    RefundCommand,
    SaleRest,
    StageMove,
    TaskAction,
    TaskChange,
    TaskCommand,
    TaskKind,
    TaskSnooze,
    TaskSnoozeChoice,
    WorthCommand,
)
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.history import worked
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent, LeadTask
from ac_platform.lead_desk.razorpay.twice import CameBack
from ac_platform.lead_desk.store import UNDO_OF, LeadDesk
from ac_platform.lead_desk.tasks import TaskBook
from ac_platform.lead_desk.team import distribute_leads
from ac_platform.lead_desk.vocabulary import OPEN_STAGES

# Command ids for app changes: the same request from the same connection is the same
# command, so a retry does nothing twice.
_NAMESPACE = UUID("6f0c8a52-3d1e-4b8e-9a7c-2d5b1e0f4a91")
Via = Literal["connection", "key", "app"]
ShareRule = Literal["one_person", "even", "balanced", "by_source", "by_city"]


# A lead's history lines that are someone working it, not only whose it is.
WORK_KINDS: Final = (
    "call",
    "result",
    "message",
    "stage",
    "meeting",
    "email",
    "note",
    "scheduled",
    "task",
    "edited",
)


class AiWritesSettings(BaseModel):
    """The owner's switch (Organisation -> AI apps): pause everything, or one action. An
    action left out keeps what is saved (a page that doesn't show it yet can't turn it off)."""

    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(ge=0)
    paused: bool
    note: bool
    task: bool
    outcome: bool
    update: bool = False
    stage: bool = False


class AiWriteError(DeskError):
    """A refusal with a code an app can act on (``cap_reached``, ``writes_paused``…)."""

    more: Mapping[str, Any] | None = None  # what the app needs beside the words

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(status, message)
        self.code = code


class CameBackError(AiWriteError):
    """Razorpay may have told of that money already. The app asks its person, and sends the ids
    in ``another_than`` when it is another refund, or for what is beyond them."""

    def __init__(self, asked: CameBack) -> None:
        super().__init__(
            409,
            "already_came_back",
            f"{asked} If it is, send another_than with these refund ids. If one of them is a part "
            "of this amount, send only the rest, with these ids.",
        )
        self.more = {"came_back": [one.said() for one in asked.found]}


class RestOpenError(AiWriteError):
    """All that came in goes back while a part of the sale is still to pay. The app asks its
    person, and sends the answer in ``rest``."""

    def __init__(self, asked: refunds.RestOpen) -> None:
        super().__init__(
            409,
            "rest_open",
            f"{asked} Send rest: off (the sale is off) or still_due (they still pay the rest).",
        )
        self.more = {"rest_open": asked.said()}


@dataclass(frozen=True, slots=True)
class Door:
    """How a change came in: a Connect connection (ChatGPT, Claude), an API key (scripts,
    the CLI), or the app itself (an undo made in Sales XRay)."""

    via: Via
    door_id: UUID | None  # the connection (grant) or the key
    label: str  # what the lead's history shows: "ChatGPT", "API key sxk_live_ab12"
    scopes: frozenset[str] = frozenset()
    # An organisation's API key held by an owner or admin, checked live (ai-writes.md,
    # "Amended 15 Nov"): it acts as the owner, may assign and change leads in bulk.
    manager_key: bool = False
    # The actions an owner or admin allowed this connection on its Allow screen, while they
    # are still one ("Amended 19 Dec"): update, stage, assign.
    consented: frozenset[str] = frozenset()

    def manages(self, action: str) -> bool:
        """Whether it does this as the owner or admin it acts for: in bulk too, and a stage
        move may close a lead."""
        return self.manager_key or action in self.consented

    @property
    def is_app(self) -> bool:
        return self.via == "app"


IN_APP = Door(via="app", door_id=None, label="Sales XRay")

# A change to a task on a lead is a ``task`` write in the ledger (ai-writes.md: leads:tasks
# adds a task and marks one done); what it changed tells them apart, since adding one
# always names its kind.
TASK_DONE: tuple[str, ...] = ("status",)
TASK_SNOOZED: tuple[str, ...] = ("starts_at",)
# Said of a lead, each by a line of its history that a newer one corrects: no Undo.
WORTH_SAID: tuple[str, ...] = (worths.WORTH,)
REFUND_SAID: tuple[str, ...] = (refunds.REFUND,)


def task_change(row: IntegrationWrite) -> Literal["added", "done", "snoozed"]:
    """Which change a ``task`` ledger row records."""
    fields = tuple(row.fields or ())
    if fields == TASK_DONE:
        return "done"
    if fields == TASK_SNOOZED:
        return "snoozed"
    return "added"


def _refuse(decision: policy.Decision) -> None:
    if not decision.allowed:
        raise AiWriteError(decision.status, decision.code, decision.message)


class AiWrites:
    def __init__(self, desk: LeadDesk, door: Door) -> None:
        self.desk, self.door = desk, door
        self.db, self.tenant_id, self.now = desk.db, desk.tenant_id, desk.now
        self.person_id = desk.viewer.person_id
        # While a manager's bulk change runs, its leads preview instead of counting.
        self._in_bulk = False

    # ----- the guardrails ---------------------------------------------------------

    def _command(self, request_id: str) -> UUID:
        return uuid5(_NAMESPACE, f"{self.door.via}:{self.door.door_id}:{request_id}")

    async def used(self, request_id: str) -> bool:
        """Whether a lead change here already has this request_id."""
        return await self._replay(self._command(request_id)) is not None

    def _request(self, request_id: object) -> str:
        if not policy.request_ok(request_id):
            raise AiWriteError(
                422,
                "request_id",
                "Send a request_id: 8 to 80 letters, digits or symbols, new for each change.",
            )
        return str(request_id)

    def _mine(self) -> Any:
        """This door's own ledger rows."""
        if self.door.via == "connection":
            return IntegrationWrite.grant_id == self.door.door_id
        if self.door.via == "key":
            return IntegrationWrite.key_id == self.door.door_id
        return IntegrationWrite.person_id == self.person_id

    async def _counts(self, action: str, lead_id: UUID) -> policy.Counts:
        day, minute = self.now - timedelta(hours=24), self.now - timedelta(minutes=1)
        base = (IntegrationWrite.tenant_id == self.tenant_id, IntegrationWrite.action != "undo")
        by_action = {
            str(name): int(count)
            for name, count in (
                await self.db.execute(
                    select(IntegrationWrite.action, func.count())
                    .where(*base, self._mine(), IntegrationWrite.created_at >= day)
                    .group_by(IntegrationWrite.action)
                )
            ).all()
        }

        async def count(*where: Any, requests: bool = False) -> int:
            what = func.count(func.distinct(IntegrationWrite.created_at)) if requests else None
            return int(
                await self.db.scalar(
                    select(func.count() if what is None else what)
                    .select_from(IntegrationWrite)
                    .where(*where)
                )
                or 0
            )

        today = (*base, IntegrationWrite.created_at >= day)
        connected = IntegrationWrite.via == "connection"
        if action in self.door.consented:
            workspace = await count(*today)
        else:
            # One request of an owner's connected app may change hundreds of leads, all at
            # its own moment. It is one change here, so it can't use up the day for the
            # team's other apps and keys. Everything else counts lead by lead, as always.
            workspace = await count(*today, ~connected)
            workspace += await count(*today, connected, requests=True)
        return policy.Counts(
            connection=by_action,
            lead=await count(
                *base,
                IntegrationWrite.lead_id == lead_id,
                IntegrationWrite.action == action,
                IntegrationWrite.created_at >= day,
            ),
            workspace=workspace,
            minute=await count(
                *base,
                self._mine(),
                IntegrationWrite.created_at >= minute,
                requests=bool(self.door.consented),
            ),
        )

    async def settings(self) -> tuple[int, dict[str, bool]]:
        revision, config = await self.desk.settings()
        return revision, policy.switch(config.get("ai_writes"))

    async def _check(self, action: str, lead_id: UUID) -> None:
        _, switch = await self.settings()
        # One lead of a manager's bulk change previews instead of counting (write_policy).
        bulk = self._in_bulk and self.door.manages(action)
        _refuse(
            policy.decide(
                action,
                scopes=self.door.scopes,
                settings=switch,
                counts=None if bulk else await self._counts(action, lead_id),
                manager_key=self.door.manager_key,
                consented=action in self.door.consented,
            )
        )

    async def _replay(self, command_id: UUID) -> IntegrationWrite | None:
        found: IntegrationWrite | None = await self.db.scalar(
            select(IntegrationWrite).where(
                IntegrationWrite.tenant_id == self.tenant_id,
                IntegrationWrite.command_id == command_id,
            )
        )
        return found

    def _row(
        self,
        change_id: UUID,
        *,
        action: str,
        lead_id: UUID,
        request_id: str | None,
        command_id: UUID,
        event_id: UUID | None,
        fields: list[str],
        task_id: UUID | None = None,
        undoes: IntegrationWrite | None = None,
    ) -> IntegrationWrite:
        return IntegrationWrite(
            id=change_id,
            tenant_id=self.tenant_id,
            person_id=self.person_id,
            via=self.door.via,
            grant_id=self.door.door_id if self.door.via == "connection" else None,
            key_id=self.door.door_id if self.door.via == "key" else None,
            app_label=self.door.label[:80],
            action=action,
            lead_id=lead_id,
            request_sha256=(
                hashlib.sha256(request_id.encode()).hexdigest() if request_id is not None else None
            ),
            command_id=command_id,
            event_id=event_id,
            task_id=task_id,
            fields=fields,
            undoes_id=undoes.id if undoes is not None else None,
            created_at=self.now,
        )

    async def _record(
        self,
        change_id: UUID,
        *,
        action: str,
        lead_id: UUID,
        request_id: str | None,
        command_id: UUID,
        event_id: UUID | None,
        task_id: UUID | None,
        fields: list[str],
        undoes: IntegrationWrite | None = None,
    ) -> IntegrationWrite:
        row = self._row(
            change_id,
            action=action,
            lead_id=lead_id,
            request_id=request_id,
            command_id=command_id,
            event_id=event_id,
            task_id=task_id,
            fields=fields,
            undoes=undoes,
        )
        self.db.add(row)
        await self.db.flush()
        await AuditRepository(self.db).append(
            tenant_id=self.tenant_id,
            actor_person_id=self.person_id,
            actor_type={"connection": "ai_app", "key": "api_key", "app": "person"}[self.door.via],
            action=f"ai_write.{action}",
            resource_type="lead",
            resource_id=lead_id,
            payload={
                "change_id": str(change_id),
                "via": self.door.via,
                "app": self.door.label[:80],
                "fields": fields,
                **({"undoes": str(undoes.id)} if undoes is not None else {}),
            },
            now=self.now,
        )
        return row

    async def _event_for(self, command_id: UUID) -> UUID | None:
        found: UUID | None = await self.db.scalar(
            select(LeadEvent.id).where(
                LeadEvent.tenant_id == self.tenant_id, LeadEvent.command_id == command_id
            )
        )
        return found

    def _by_app(self, change_id: UUID) -> dict[str, str]:
        return {"label": self.door.label[:80], "change": str(change_id)}

    async def _answer(self, row: IntegrationWrite, *, replayed: bool = False) -> dict[str, Any]:
        lead = await self.desk._lead(row.lead_id)
        undone = await self.db.scalar(
            select(IntegrationWrite.id).where(IntegrationWrite.undoes_id == row.id)
        )
        return {
            "change_id": str(row.id),
            "action": row.action,
            "lead_id": str(row.lead_id),
            "lead_name": lead.name,
            "via": row.app_label,
            "at": row.created_at.isoformat(),
            "undo_until": (row.created_at + policy.UNDO_WINDOW).isoformat(),
            "status": "undone" if undone is not None else "applied",
            **({"task_change": task_change(row)} if row.action == "task" else {}),
            "replayed": replayed,
            **({"task_id": str(row.task_id)} if row.task_id else {}),
        }

    # ----- the changes ------------------------------------------------------------

    async def note(
        self, lead_id: UUID, note: str, *, request_id: object, preview: bool = False
    ) -> dict[str, Any]:
        """Add a note to a lead, as the person this connection acts for."""
        request = self._request(request_id)
        text = policy.clean_text(note)
        if not 0 < len(text) <= policy.NOTE_LIMIT:
            raise AiWriteError(422, "note", f"A note is 1 to {policy.NOTE_LIMIT} characters.")
        command_id = self._command(request)
        seen = await self._replay(command_id)
        if seen is not None:
            if seen.lead_id != lead_id or seen.action != "note":
                raise AiWriteError(
                    409, "request_reused", "That request_id was used for another change."
                )
            return await self._answer(seen, replayed=True)
        await self._check("note", lead_id)
        if preview:
            lead = await self.desk._lead(lead_id)
            return {
                "preview": True,
                "action": "note",
                "lead_id": str(lead_id),
                "lead_name": lead.name,
                "would_add": {"note": text},
                "via": self.door.label,
            }
        change_id = uuid4()
        await self.desk.note(
            lead_id, NoteCommand(command_id=command_id, note=text), by_app=self._by_app(change_id)
        )
        row = await self._record(
            change_id,
            action="note",
            lead_id=lead_id,
            request_id=request,
            command_id=command_id,
            event_id=await self._event_for(command_id),
            task_id=None,
            fields=["note"],
        )
        return await self._answer(row)

    async def task(
        self,
        lead_id: UUID,
        *,
        kind: TaskKind,
        starts_at: datetime,
        request_id: object,
        title: str | None = None,
        note: str | None = None,
        ends_at: datetime | None = None,
        remind_before_minutes: int | None = None,
        preview: bool = False,
    ) -> dict[str, Any]:
        """Add a task or reminder to a lead; it is the lead owner's, like any other."""
        request = self._request(request_id)
        title = policy.clean_text(title)[:200] if title else None
        note = policy.clean_text(note)[: policy.NOTE_LIMIT] if note else None
        command_id = self._command(request)
        seen = await self._replay(command_id)
        if seen is not None:
            if seen.lead_id != lead_id or seen.action != "task":
                raise AiWriteError(
                    409, "request_reused", "That request_id was used for another change."
                )
            return await self._answer(seen, replayed=True)
        await self._check("task", lead_id)
        command = TaskCommand(
            command_id=command_id,
            kind=kind,
            starts_at=starts_at,
            ends_at=ends_at,
            title=title or None,
            note=note or None,
            remind_before_minutes=remind_before_minutes,
            source="assistant",
        )
        fields = [
            name
            for name, value in (
                ("kind", kind),
                ("starts_at", starts_at),
                ("ends_at", ends_at),
                ("title", title),
                ("note", note),
                ("remind_before_minutes", remind_before_minutes),
            )
            if value is not None
        ]
        if preview:
            lead = await self.desk._lead(lead_id)
            return {
                "preview": True,
                "action": "task",
                "lead_id": str(lead_id),
                "lead_name": lead.name,
                "would_add": command.model_dump(
                    mode="json", include=set(fields), exclude_none=True
                ),
                "via": self.door.label,
            }
        change_id = uuid4()
        made = await TaskBook(self.desk).create(lead_id, command, by_app=self._by_app(change_id))
        row = await self._record(
            change_id,
            action="task",
            lead_id=lead_id,
            request_id=request,
            command_id=command_id,
            event_id=await self._event_for(command_id),
            task_id=made.task_id,
            fields=fields,
        )
        return await self._answer(row)

    async def update(
        self,
        lead_id: UUID,
        fields: dict[str, Any],
        *,
        request_id: object,
        expected_revision: int | None = None,
        preview: bool = False,
    ) -> dict[str, Any]:
        """Change a lead's allowed details (name, company, city, interest, language).

        Phone and email are refused with ``needs_review``: they decide duplicates and
        who a call matches, so they wait for the review queue (ai-writes.md, section 8).
        Undo restores what was there, unless a person changed those fields since."""
        request = self._request(request_id)
        unknown = sorted(set(fields) - set(policy.UPDATE_FIELDS) - set(policy.REVIEW_FIELDS))
        if unknown:
            raise AiWriteError(422, "field_not_allowed", f"Apps can't change {', '.join(unknown)}.")
        if set(fields) & set(policy.REVIEW_FIELDS):
            raise AiWriteError(
                422,
                "needs_review",
                "Phone and email changes from apps need a person's review, which isn't open"
                " yet. Add a note with the new details instead.",
            )
        if not fields:
            raise AiWriteError(422, "fields", "Send at least one field to change.")
        cleaned: dict[str, str | None] = {}
        for name, value in fields.items():
            if value is not None and not isinstance(value, str):
                raise AiWriteError(422, "field_value", f"{name} must be text.")
            text = policy.clean_text(value)[:200] if value else ""
            if name == "name" and not text:
                raise AiWriteError(422, "field_value", "A lead needs a name.")
            cleaned[name] = text
        command_id = self._command(request)
        seen = await self._replay(command_id)
        if seen is not None:
            if seen.lead_id != lead_id or seen.action != "update":
                raise AiWriteError(
                    409, "request_reused", "That request_id was used for another change."
                )
            return await self._answer(seen, replayed=True)
        await self._check("update", lead_id)
        lead = await self.desk._lead(lead_id)
        revision = lead.revision if expected_revision is None else expected_revision
        if revision != lead.revision:
            raise AiWriteError(409, "changed_since", "This lead changed. Read it and try again.")
        changing = {
            name: value
            for name, value in cleaned.items()
            if (getattr(lead, name) or "") != (value or "")
        }
        if preview:
            return {
                "preview": True,
                "action": "update",
                "lead_id": str(lead_id),
                "lead_name": lead.name,
                "would_change": changing,
                "via": self.door.label,
            }
        if not changing:
            raise AiWriteError(409, "no_change", "The lead already has those details.")
        change_id = uuid4()
        await self.desk.edit(
            lead_id,
            LeadEdit(command_id=command_id, expected_revision=revision, **changing),
            by_app=self._by_app(change_id),
        )
        row = await self._record(
            change_id,
            action="update",
            lead_id=lead_id,
            request_id=request,
            command_id=command_id,
            event_id=await self._event_for(command_id),
            task_id=None,
            fields=sorted(changing),
        )
        return await self._answer(row)

    async def worth(
        self,
        lead_id: UUID,
        *,
        amount: int | None,
        pieces: int | None,
        request_id: object,
        preview: bool = False,
    ) -> dict[str, Any]:
        """Say what an open lead may bring, or how many it wants (lead_desk/worth.py); with
        neither, take off what was said. An estimate, never revenue. A lead's detail like the
        others, so the same scope and switch decide; the next one said takes its place."""
        request = self._request(request_id)
        command_id = self._command(request)
        if (seen := await self._same(command_id, lead_id, WORTH_SAID)) is not None:
            return seen
        await self._check("update", lead_id)
        lead = await self.desk._lead(lead_id)
        if preview:
            return {
                "preview": True,
                "action": "update",
                "lead_id": str(lead_id),
                "lead_name": lead.name,
                "would_change": {"may_bring": amount, "pieces": pieces},
                "via": self.door.label,
            }
        await worths.put(
            self.desk,
            lead_id,
            WorthCommand(command_id=command_id, amount=amount, pieces=pieces),
            by_app={"label": self.door.label[:80]},
        )
        return await self._said(WORTH_SAID, lead_id, request, command_id)

    async def refund(
        self,
        lead_id: UUID,
        *,
        amount: int | None,
        reason: object,
        step: str | None,
        request_id: object,
        another_than: tuple[str, ...] = (),
        rest: SaleRest | None = None,
        preview: bool = False,
    ) -> dict[str, Any]:
        """Money given back on a Won lead: a part of it, or, with no amount, the whole sale,
        which puts the lead back in an open stage (lead_desk/refunds.py). It changes what the
        company sold, so only who may close a lead from here may say it. The request_id is the
        refund's own: the same one sent again counts once. An amount that Razorpay told of
        already is refused until ``another_than`` names those refunds; all that came in, while
        a part is still to pay, until ``rest`` says whether the sale is off."""
        request = self._request(request_id)
        why = policy.clean_text(reason)[: policy.REASON_LIMIT] if isinstance(reason, str) else ""
        command_id = self._command(request)
        if (seen := await self._same(command_id, lead_id, REFUND_SAID)) is not None:
            return seen
        await self._check("stage", lead_id)
        if not self.door.manages("stage"):
            raise AiWriteError(
                422,
                "needs_review",
                f"A refund from this connection waits for a person. {policy.RECONNECT}",
            )
        lead = await self.desk._lead(lead_id)
        if lead.stage != "won":
            raise AiWriteError(409, "not_won", "Only a Won lead has money to give back.")
        if preview:
            sale = await refunds.sale_of(self.desk, lead)
            brought = sale.amount if sale is not None else None
            try:
                found = await refunds.check(self.desk, lead, amount, brought, another_than, rest)
            except CameBack as asked:
                raise CameBackError(asked) from None
            except refunds.RestOpen as asked_rest:
                raise RestOpenError(asked_rest) from None
            return {
                "preview": True,
                "action": "update",
                "lead_id": str(lead_id),
                "lead_name": lead.name,
                "would_refund": {"amount": amount, "all": found.whole},
                "via": self.door.label,
            }
        said = RefundCommand(
            command_id=command_id,
            amount=amount,
            note=why or None,
            step=step,
            another_than=another_than,
            rest=rest,
        )
        try:
            await refunds.refund(self.desk, lead_id, said, by_app={"label": self.door.label[:80]})
        except CameBack as asked:
            raise CameBackError(asked) from None
        except refunds.RestOpen as asked_rest:
            raise RestOpenError(asked_rest) from None
        return await self._said(REFUND_SAID, lead_id, request, command_id)

    async def _same(
        self, command_id: UUID, lead_id: UUID, fields: tuple[str, ...]
    ) -> dict[str, Any] | None:
        """The answer this request had before, when it came already."""
        seen = await self._replay(command_id)
        if seen is None:
            return None
        if seen.lead_id != lead_id or tuple(seen.fields or ()) != fields:
            message = "That request_id was used for another change."
            raise AiWriteError(409, "request_reused", message)
        return await self._answer(seen, replayed=True)

    async def _said(
        self, fields: tuple[str, ...], lead_id: UUID, request: str, command_id: UUID
    ) -> dict[str, Any]:
        row = await self._record(
            uuid4(),
            action="update",
            lead_id=lead_id,
            request_id=request,
            command_id=command_id,
            event_id=await self._event_for(command_id),
            task_id=None,
            fields=list(fields),
        )
        return await self._answer(row)

    async def stage(
        self,
        lead_id: UUID,
        step: str,
        *,
        reason: object,
        request_id: object,
        reason_code: str | None = None,
        next_action_at: datetime | None = None,
        expected_revision: int | None = None,
        preview: bool = False,
        amount: int | None = None,
    ) -> dict[str, Any]:
        """Move a lead to one of its pipeline's stages, with the reason (ai-writes.md,
        "stage"). Won, Lost and Junk wait for a person (``needs_review``), except from an
        owner's or admin's organisation key ("Amended 15 Nov"), which closes with the
        reason (and Won's amount); the stage list's own rules still decide what a move
        needs (a reason code, a next action). Undo puts the lead back where it was, unless
        it moved again since."""
        request = self._request(request_id)
        why = policy.clean_text(reason)[: policy.REASON_LIMIT] if isinstance(reason, str) else ""
        if not why:
            raise AiWriteError(
                422, "reason", f"Say why the lead moves (1 to {policy.REASON_LIMIT} characters)."
            )
        command_id = self._command(request)
        seen = await self._replay(command_id)
        if seen is not None:
            if seen.lead_id != lead_id or seen.action != "stage":
                raise AiWriteError(
                    409, "request_reused", "That request_id was used for another change."
                )
            return await self._answer(seen, replayed=True)
        await self._check("stage", lead_id)
        lead = await self.desk._lead(lead_id)
        journey = await self.desk._labels(journeys.pipeline_of(lead))
        target = journey.stage_for(step)
        if target is None:
            keys = ", ".join(stage.key for stage in journey.board())
            raise AiWriteError(422, "stage_unknown", f"step is one of {keys}.")
        if target.kind in policy.REVIEW_STAGES and not self.door.manages("stage"):
            raise AiWriteError(
                422,
                "needs_review",
                "Moves to Won, Lost or Junk from this connection wait for a person."
                f" Add a note or a task instead. {policy.RECONNECT}",
            )
        revision = lead.revision if expected_revision is None else expected_revision
        if revision != lead.revision:
            raise AiWriteError(409, "changed_since", "This lead changed. Read it and try again.")
        current = journey.resolve(lead.stage, lead.step)
        if current is not None and current.key == target.key:
            raise AiWriteError(409, "no_change", "The lead is already at that stage.")
        if preview:
            return {
                "preview": True,
                "action": "stage",
                "lead_id": str(lead_id),
                "lead_name": lead.name,
                "would_move": {
                    "from": current.label if current is not None else lead.stage,
                    "to": target.label,
                    "reason": why,
                },
                "via": self.door.label,
            }
        change_id = uuid4()
        await self.desk.move(
            lead_id,
            StageMove(
                command_id=command_id,
                expected_revision=revision,
                step=target.key,
                note=why,
                outcome_reason=reason_code,
                next_action_at=next_action_at,
                via="api",
                amount=amount,
            ),
            by_app=self._by_app(change_id),
        )
        fields = ["reason", "step"]
        if reason_code is not None:
            fields.append("reason_code")
        if next_action_at is not None:
            fields.append("next_action_at")
        row = await self._record(
            change_id,
            action="stage",
            lead_id=lead_id,
            request_id=request,
            command_id=command_id,
            event_id=await self._event_for(command_id),
            task_id=None,
            fields=sorted(fields),
        )
        answer = await self._answer(row)
        if self._in_bulk:
            return answer
        return {**answer, "counts_as": await self._counts_as(lead)}

    async def _counts_as(self, lead: Lead) -> str:
        """What the numbers take this lead for now: its stage's own kind, except that one in
        an "offer sent" stage because of our letter alone is only contacted
        (``interest.py``), and somebody in a list that is not sales is in no sales number."""
        _, config = await self.desk.settings()
        if purposes.purpose_of(config, lead.pipeline_key) != purposes.SALES:
            return "not_sales"
        if lead.stage == "interested" and await self.db.scalar(
            select(Lead.id).where(
                self.desk._seen(),
                Lead.id == lead.id,
                (await interest.rule(self.desk)).sent_only,
            )
        ):
            return "contacted_no_reply"
        return str(lead.stage)

    # ----- moving people between lists -------------------------------------------------

    def _door_record(self) -> dict[str, str]:
        return {"via": self.door.via, "id": str(self.door.door_id), "label": self.door.label[:80]}

    async def _moves(self, since: datetime) -> list[AuditEvent]:
        """The moves between lists this door made since then, newest first."""
        rows = (
            await self.db.scalars(
                select(AuditEvent)
                .where(
                    AuditEvent.tenant_id == self.tenant_id,
                    AuditEvent.resource_type == bulk_jobs.RESOURCE,
                    AuditEvent.action == bulk_jobs.APPLIED,
                    AuditEvent.occurred_at >= since,
                )
                .order_by(AuditEvent.sequence_no.desc())
            )
        ).all()
        return [row for row in rows if self._made(row)]

    def _made(self, job: AuditEvent) -> bool:
        door = job.payload.get("door")
        return (
            job.payload.get("action") == list_moves.MOVE
            and isinstance(door, dict)
            and (door.get("via"), door.get("id")) == (self.door.via, str(self.door.door_id))
        )

    async def move_to_list(
        self,
        lead_ids: list[UUID],
        to: str,
        *,
        request_id: object,
        places: dict[str, str] | None = None,
        unarchive: bool = False,
        let_owners_open: bool = False,
        confirm_amount: int | None = None,
        preview: bool = False,
        preview_sha: str | None = None,
    ) -> dict[str, Any]:
        """Move people to another of the company's lists, one or up to 1,000, as its owner or
        admin: their organisation's API key, or an app they let change any lead. The preview
        says who leaves the sales numbers, the won money that goes with them and where each
        stage goes; above 5 people it comes first. The whole move is one change, undone for
        48 hours (``undo`` with its change_id, or ``undo_request``)."""
        request = self._request(request_id)
        if not self.door.manages("stage"):
            raise AiWriteError(
                403,
                "managers_only",
                "Moving people between lists comes with an owner's or admin's OK: their "
                f"organisation's API key, or an app they let do it. {policy.RECONNECT}",
            )
        command_id = self._command(request)
        if not preview:
            seen = await bulk_jobs.done_before(self.desk, command_id)
            if seen is not None:
                return {**self._moved(seen), "replayed": True}
        ids = list(dict.fromkeys(lead_ids))
        if not 1 <= len(ids) <= policy.BULK_MAX:
            raise AiWriteError(422, "lead_count", f"Send 1 to {policy.BULK_MAX:,} leads.")
        await self._bulk_allowed("stage", len(ids), preview=preview)
        chosen = {"to": to, "places": places or {}, "unarchive": unarchive}
        sha = self.bulk_sha(ids, {"list": chosen})
        if preview:
            seen_now = await list_moves.preview(
                self.desk,
                list_moves.MoveSelection.model_construct(
                    lead_ids=tuple(ids),
                    filter=None,
                    to=to,
                    places=places or {},
                    unarchive=unarchive,
                ),
            )
            return {
                "preview": True,
                "action": list_moves.MOVE,
                **seen_now.model_dump(mode="json"),
                **(
                    {"confirm": list_moves.leaving_words(seen_now.won, seen_now.amount)}
                    if seen_now.won
                    else {}
                ),
                "preview_sha": sha,
                "via": self.door.label,
            }
        if len(ids) > policy.PREVIEW_ABOVE and preview_sha != sha:
            raise AiWriteError(
                409,
                "preview_first",
                f"Above {policy.PREVIEW_ABOVE} people, preview first and send its preview_sha.",
            )
        job = await list_moves.move(
            self.desk,
            list_moves.MoveLists.model_construct(
                command_id=command_id,
                lead_ids=tuple(ids),
                filter=None,
                to=to,
                places=places or {},
                unarchive=unarchive,
                expected_total=None,
                confirm_amount=confirm_amount,
                let_owners_open=let_owners_open,
            ),
            door=self._door_record(),
        )
        return {**self._moved(job), "request_id": request}

    async def moved_before(self, request_id: str) -> bool:
        """Whether this request already made its move."""
        return await bulk_jobs.done_before(self.desk, self._command(request_id)) is not None

    def _moved(self, job: BulkJob) -> dict[str, Any]:
        return {
            "change_id": str(job.job_id),
            "action": job.action,
            "words": job.words,
            "moved": job.changed,
            "already_there": job.unchanged,
            "not_found": job.not_found,
            "at": job.at.isoformat(),
            "undo_until": job.undo_until.isoformat(),
            "status": "undone" if job.undone_at is not None else "applied",
            "via": self.door.label,
        }

    async def _undo_move(self, change_id: UUID) -> dict[str, Any] | None:
        """Undo a move between lists this door made; None: no such move."""
        job = await bulk_jobs._audit(self.desk, str(change_id), bulk_jobs.APPLIED)
        if job is None or not self._made(job):
            return None
        back = await list_moves.undo(self.desk, job)
        return {
            "change_id": str(change_id),
            "action": list_moves.MOVE,
            "status": "undone",
            "restored": back.restored,
            "stayed": back.skipped,
            "via": self.door.label,
        }

    # ----- a sign from them ------------------------------------------------------------

    async def signal(
        self, lead_id: UUID, kind: str, *, at: datetime | None = None, ref: str | None = None
    ) -> dict[str, Any]:
        """They did something the company's own system saw, such as a click to pay. One line
        in the lead's history, and it counts as interest from them. The same ``ref`` for a
        lead again is the same sign. A fact, not a change to the lead: it has no undo and no
        daily cap, and the owner's pause still stops it."""
        _, switch = await self.settings()
        _refuse(
            policy.decide(
                "note",
                scopes=self.door.scopes,
                settings=switch,
                counts=policy.Counts(connection={}, lead=0, workspace=0, minute=0),
                consented="note" in self.door.consented,
            )
        )
        if at is not None and at > self.now + timedelta(minutes=5):
            raise AiWriteError(422, "at", "That time is still ahead.")
        lead = await self.desk._lead(lead_id, lock=True)
        same = ref or (at.isoformat() if at is not None else str(uuid4()))
        command_id = uuid5(_NAMESPACE, f"signal:{self.tenant_id}:{lead_id}:{kind}:{same}")
        event_id = await self._event_for(command_id)
        replayed = event_id is not None
        if event_id is None:
            event = self.desk._event(
                lead,
                "edited",
                {
                    interest.SIGNAL: kind,
                    "at": (at or self.now).isoformat(),
                    **({"ref": ref} if ref else {}),
                    "by_app": {"label": self.door.label[:80]},
                },
                actor=self.person_id,
                command_id=command_id,
            )
            await self.db.flush()
            event_id = event.id
        return {
            "id": str(event_id),
            "lead_id": str(lead_id),
            "kind": kind,
            "counts_as": await self._counts_as(lead),
            "replayed": replayed,
        }

    async def assign(
        self,
        lead_id: UUID,
        person_id: UUID | None,
        *,
        request_id: object,
        expected_revision: int | None = None,
        preview: bool = False,
    ) -> dict[str, Any]:
        """Give a lead to a teammate, or (``person_id`` None) to whom the lead rules pick,
        from an owner's or admin's organisation key only ("Amended 15 Nov"). The lead's
        open tasks go with it. Undo gives it back, unless it moved to someone else since."""
        request = self._request(request_id)
        command_id = self._command(request)
        seen = await self._replay(command_id)
        if seen is not None:
            if seen.lead_id != lead_id or seen.action != "assign":
                raise AiWriteError(
                    409, "request_reused", "That request_id was used for another change."
                )
            return await self._answer(seen, replayed=True)
        await self._check("assign", lead_id)
        lead = await self.desk._lead(lead_id)
        revision = lead.revision if expected_revision is None else expected_revision
        if revision != lead.revision:
            raise AiWriteError(409, "changed_since", "This lead changed. Read it and try again.")
        if person_id is not None and person_id == lead.owner_person_id:
            raise AiWriteError(409, "no_change", "The lead is already theirs.")
        if preview:
            return {
                "preview": True,
                "action": "assign",
                "lead_id": str(lead_id),
                "lead_name": lead.name,
                "would_change": {
                    "owner": str(person_id) if person_id is not None else "the lead rules"
                },
                "via": self.door.label,
            }
        change_id = uuid4()
        await self.desk.reassign(
            lead_id,
            Reassign(command_id=command_id, expected_revision=revision, person_id=person_id),
        )
        await self._mark_by_app(command_id, change_id)
        row = await self._record(
            change_id,
            action="assign",
            lead_id=lead_id,
            request_id=request,
            command_id=command_id,
            event_id=await self._event_for(command_id),
            task_id=None,
            fields=["owner"],
        )
        return await self._answer(row)

    async def _undo_assign(self, row: IntegrationWrite, command_id: UUID) -> None:
        """Give the lead back to whom it had, if it is still where the assign put it."""
        event = await self.db.get(LeadEvent, row.event_id) if row.event_id else None
        data = event.data if event is not None and isinstance(event.data, dict) else {}
        lead = await self.desk._lead(row.lead_id)
        given, before = data.get("to"), data.get("from")
        if event is None or not isinstance(given, str) or str(lead.owner_person_id) != given:
            raise AiWriteError(
                409,
                "changed_since",
                "Someone gave this lead to someone else since. Change it in Sales XRay instead.",
            )
        if not isinstance(before, str) or row.via == "connection":
            # Whoever has it may have worked it since: then it is theirs (19 Dec 2026).
            if lead.stage not in OPEN_STAGES or await self._worked_since(event):
                raise AiWriteError(
                    409,
                    "changed_since",
                    "The person who got this lead has worked on it since, so it stays with them.",
                )
            back = UUID(before) if isinstance(before, str) else None
            if back is not None:
                try:
                    await self.desk._require_seller(back)
                except DeskError as error:
                    raise AiWriteError(error.status, "cannot_undo", str(error)) from None
            # Nobody had it: it waits for an owner again.
            lead = await self.desk._lead(row.lead_id, lock=True)
            if str(lead.owner_person_id) != given:
                raise AiWriteError(409, "changed_since", "This lead moved just now. Look again.")
            await self.desk._set_owner(
                lead,
                back,
                f"Taken back: undone from {self.door.label}"[:300],
                "manual",
                actor=self.person_id,
                kind="reassigned",
                command_id=uuid5(command_id, "give-back"),
            )
            await self.db.flush()
            return
        try:
            await self.desk.reassign(
                row.lead_id,
                Reassign(
                    command_id=uuid5(command_id, "give-back"),
                    expected_revision=lead.revision,
                    person_id=UUID(before),
                ),
            )
        except AiWriteError:
            raise
        except DeskError as error:
            raise AiWriteError(error.status, "cannot_undo", str(error)) from None

    async def _worked_since(self, given: LeadEvent) -> bool:
        """Whether someone did something with the lead after this hand-over: not its tasks
        moving with it, an undo, or what the app did for whoever gave it."""
        rows = (
            await self.db.execute(
                select(LeadEvent.kind, LeadEvent.actor_person_id, LeadEvent.data).where(
                    LeadEvent.tenant_id == self.tenant_id,
                    LeadEvent.lead_id == given.lead_id,
                    LeadEvent.created_at > given.created_at,
                    LeadEvent.kind.in_(WORK_KINDS),
                    LeadEvent.actor_person_id.is_not(None),
                )
            )
        ).all()
        return any(
            not (kind == "task" and data.get("action") == "reassigned")
            and UNDO_OF not in data
            and ("by_app" not in data or str(actor) == given.data.get("to"))
            for kind, actor, data in rows
        )

    async def _mark_by_app(self, command_id: UUID, change_id: UUID) -> None:
        """The hand-over's history line says which app made it, and offers its undo."""
        event = await self.db.scalar(
            select(LeadEvent).where(
                LeadEvent.tenant_id == self.tenant_id, LeadEvent.command_id == command_id
            )
        )
        if event is not None:
            event.data = {**event.data, "by_app": self._by_app(change_id)}

    # ----- many leads at once (an owner's or admin's organisation key, or their app) ----

    async def _bulk_allowed(self, kind: str, leads: int, *, preview: bool) -> None:
        """The owner's pause and switches, and for a connection its day's caps, over a
        change to this many leads."""
        _, switch = await self.settings()
        _refuse(
            policy.decide(
                kind,
                scopes=self.door.scopes,
                settings=switch,
                counts=None,
                manager_key=self.door.manager_key,
                consented=kind in self.door.consented,
            )
        )
        if preview or kind not in self.door.consented:
            return
        day = self.now - timedelta(hours=24)
        base = (
            IntegrationWrite.tenant_id == self.tenant_id,
            IntegrationWrite.action != "undo",
            IntegrationWrite.created_at >= day,
        )
        mine, everyone = (
            await self.db.execute(
                select(
                    func.count().filter(self._mine(), IntegrationWrite.action == kind),
                    func.count(),
                ).where(*base)
            )
        ).one()
        moved = sum(int(job.payload.get("changed", 0)) for job in await self._moves(day))
        mine, everyone = mine + moved, everyone + moved
        if (
            mine + leads > policy.CONSENTED_PER_CONNECTION
            or everyone + leads > policy.CONSENTED_PER_WORKSPACE
        ):
            raise AiWriteError(
                429,
                "cap_reached",
                f"That would pass the day's limit of {policy.CONSENTED_PER_CONNECTION:,} "
                "changes from one app. Do the rest tomorrow, or in Sales XRay.",
            )

    @staticmethod
    def _each(request: str, lead_id: UUID) -> str:
        """One lead's own request id within a bulk request: retried, it is the same change."""
        return "bulk-" + hashlib.sha256(f"{request}|{lead_id}".encode()).hexdigest()[:60]

    @staticmethod
    def bulk_sha(lead_ids: list[UUID], change: dict[str, Any]) -> str:
        """What a preview showed, so the change applies to exactly those leads."""
        body = json.dumps(
            {"leads": sorted(str(item) for item in lead_ids), "change": change},
            sort_keys=True,
            default=str,
        )
        return hashlib.sha256(body.encode()).hexdigest()

    async def bulk(
        self,
        lead_ids: list[UUID],
        change: dict[str, Any],
        *,
        request_id: object,
        preview: bool = False,
        preview_sha: str | None = None,
    ) -> dict[str, Any]:
        """One change to many leads (up to 1,000) from an owner's or admin's organisation
        key ("Amended 15 Nov"): a stage move with its reason, or an assign. Above 5 leads
        the change previews first and applies only with that preview's ``preview_sha``.
        Each lead is its own change in the ledger (undone one by one, or all of this
        request together), and a lead that can't change is said, never hidden."""
        request = self._request(request_id)
        kind = next(iter(change)) if len(change) == 1 else ""
        if not (self.door.manager_key or self.door.manages(kind)):
            raise AiWriteError(
                403,
                "managers_only",
                "Many leads at once come with an owner's or admin's OK: their organisation's "
                f"API key, or an app they let do it. {policy.RECONNECT}",
            )
        ids = list(dict.fromkeys(lead_ids))
        if not 1 <= len(ids) <= policy.BULK_MAX:
            raise AiWriteError(
                422, "lead_count", f"Send 1 to {policy.BULK_MAX} leads (or a stage filter)."
            )
        if kind not in ("stage", "assign"):
            raise AiWriteError(422, "change", "The change is one stage move or one assign.")
        await self._bulk_allowed(kind, len(ids), preview=preview)
        sha = self.bulk_sha(ids, change)
        if preview:
            found = (
                await self.db.execute(
                    select(Lead.id, Lead.name).where(
                        Lead.tenant_id == self.tenant_id, Lead.id.in_(ids)
                    )
                )
            ).all()
            return {
                "preview": True,
                "action": kind,
                "leads": len(ids),
                "found": len(found),
                "first": [{"lead_id": str(item), "name": name} for item, name in found[:20]],
                "would_change": change,
                "preview_sha": sha,
                "via": self.door.label,
            }
        if len(ids) > policy.PREVIEW_ABOVE and preview_sha != sha:
            raise AiWriteError(
                409,
                "preview_first",
                f"Above {policy.PREVIEW_ABOVE} leads, preview first and send its preview_sha.",
            )
        spec = change[kind]
        await self.desk.hold(ids)
        applied, unchanged = 0, 0
        failed: list[dict[str, str]] = []
        changes: list[str] = []
        self._in_bulk = True
        # The ones that are sales are told together, in one line.
        sold: list[tuple[Lead, LeadEvent]] = []
        self.desk.sales = sold
        try:
            for lead_id in ids:
                each = self._each(request, lead_id)
                counted = len(sold)
                try:
                    async with self.db.begin_nested():
                        if kind == "stage":
                            answer = await self.stage(
                                lead_id,
                                str(spec.get("step") or ""),
                                reason=spec.get("reason"),
                                request_id=each,
                                reason_code=spec.get("reason_code"),
                                next_action_at=spec.get("next_action_at"),
                                amount=spec.get("amount"),
                            )
                        else:
                            owner = spec.get("person_id")
                            answer = await self.assign(
                                lead_id,
                                UUID(str(owner)) if owner else None,
                                request_id=each,
                            )
                except AiWriteError as error:
                    del sold[counted:]
                    if error.code == "no_change":
                        unchanged += 1
                        continue
                    failed.append(
                        {"lead_id": str(lead_id), "code": error.code, "message": str(error)}
                    )
                    continue
                except DeskError as error:
                    del sold[counted:]
                    failed.append(
                        {"lead_id": str(lead_id), "code": "lead_desk", "message": str(error)}
                    )
                    continue
                applied += 1
                changes.append(str(answer["change_id"]))
        finally:
            self._in_bulk = False
            self.desk.sales = None
        await paid_push.many(self.desk, sold, batch=self._command(request), app=self.door.label)
        return {
            "action": kind,
            "request_id": request,
            "leads": len(ids),
            "applied": applied,
            "unchanged": unchanged,
            "failed": failed[:200],
            "failed_count": len(failed),
            "changes": changes,
            "undo_until": (self.now + policy.UNDO_WINDOW).isoformat(),
            "via": self.door.label,
        }

    async def share_out(
        self,
        lead_ids: list[UUID],
        *,
        rule: ShareRule,
        people: list[UUID],
        groups: dict[str, list[UUID]],
        spread_all: bool,
        request_id: object,
        asked: dict[str, Any] | None = None,
        preview: bool = False,
        preview_sha: str | None = None,
    ) -> dict[str, Any]:
        """Give many leads out in one go ("Amended 19 Dec"): all to one person, or shared by
        the app's own Give out leads rules (team.distribute_leads: evenly, to whoever has the
        fewest, by source or by city). Only open leads move. The preview says how many each
        person gets; above 5 leads it applies only with that preview's ``preview_sha``. Each
        lead is its own change, undone one by one or all of the request together."""
        request = self._request(request_id)
        if not self.door.manages("assign"):
            raise AiWriteError(
                403,
                "managers_only",
                f"Only an owner or admin gives leads to people. {policy.RECONNECT}",
            )
        ids = list(dict.fromkeys(lead_ids))
        if rule == "one_person" and len(people) != 1:
            raise AiWriteError(422, "people", "Name the one person who gets them.")
        command = self._command(request)
        choice = {
            "give": rule,
            "people": [str(item) for item in people],
            "groups": {key: [str(p) for p in value] for key, value in sorted(groups.items())},
            "spread_all": spread_all,
        }
        # What was asked for, in the caller's own words: a filter takes other leads each time.
        intent = self.bulk_sha([], {**choice, "leads": asked or sorted(map(str, ids))})
        seen = await self._replay(command)
        if seen is not None:
            return await self._given_before(seen, command, intent, request)
        if not ids:
            raise AiWriteError(404, "no_leads", "No leads match that.")
        sent = len(ids)
        here = set(
            await self.db.scalars(
                select(Lead.id).where(Lead.tenant_id == self.tenant_id, Lead.id.in_(ids), worked())
            )
        )
        # Old leads kept as history, archived ones and the bin are never handed out.
        ids = [item for item in ids if item in here]
        if not ids:
            raise AiWriteError(404, "no_leads", "No open leads match that.")
        if len(ids) > policy.BULK_MAX:
            raise AiWriteError(422, "lead_count", f"Give out 1 to {policy.BULK_MAX} leads at once.")
        await self._bulk_allowed("assign", len(ids), preview=preview)
        sha = self.bulk_sha(ids, choice)
        if not preview and len(ids) > policy.PREVIEW_ABOVE and preview_sha != sha:
            raise AiWriteError(
                409,
                "preview_first",
                f"Above {policy.PREVIEW_ABOVE} leads, preview first and send its preview_sha. "
                "If you did, the leads or the choice changed: preview again.",
            )
        if rule == "one_person":
            done, events = await self._give_one(ids, people[0], command, preview=preview)
        else:
            shared = await distribute_leads(
                self.desk,
                DistributeLeads(
                    command_id=command,
                    lead_ids=tuple(ids),
                    rule=rule,
                    sellers=tuple(people),
                    groups={key: tuple(value) for key, value in groups.items()},
                    spread_all=spread_all,
                    preview=preview,
                ),
            )
            done = {
                "given": shared.moved,
                "people": [
                    {
                        "person_id": str(item.person_id),
                        "name": item.name,
                        "leads": item.leads,
                        "open_after": item.open_after,
                    }
                    for item in shared.given
                ],
                "left": shared.left,
            }
            wanted = [command, *(uuid5(command, str(item)) for item in ids)]
            events = (
                []
                if preview
                else list(
                    await self.db.scalars(
                        select(LeadEvent).where(
                            LeadEvent.tenant_id == self.tenant_id,
                            LeadEvent.command_id.in_(wanted),
                        )
                    )
                )
            )
        if sent > len(ids):
            left = dict(done["left"])
            done["left"] = {**left, "not_found": left.get("not_found", 0) + sent - len(ids)}
        answer = {"action": "give", "leads": sent, **done, "via": self.door.label}
        if preview:
            return {"preview": True, **answer, "preview_sha": sha}
        for event in events:
            change_id = uuid4()
            event.data = {**event.data, "by_app": self._by_app(change_id)}
            # Its own id, so a stage move with the same request_id can't be mistaken for it.
            each = self._each(f"give|{request}", event.lead_id)
            self.db.add(
                self._row(
                    change_id,
                    action="assign",
                    lead_id=event.lead_id,
                    request_id=each,
                    # The first line carries the request's own command, so a retry finds it.
                    command_id=command if event.command_id == command else self._command(each),
                    event_id=event.id,
                    fields=["owner"],
                )
            )
        await self.db.flush()
        if events:
            # One audit event for the request; each lead has its own history line.
            await AuditRepository(self.db).append(
                tenant_id=self.tenant_id,
                actor_person_id=self.person_id,
                actor_type={"connection": "ai_app", "key": "api_key", "app": "person"}[
                    self.door.via
                ],
                action="integrations.leads_given",
                resource_type="integration_write",
                resource_id=str(command),
                payload={
                    "via": self.door.via,
                    "door_id": str(self.door.door_id) if self.door.door_id else None,
                    "rule": rule,
                    "intent": intent,
                    "leads": [str(event.lead_id) for event in events],
                    "people": [str(item["person_id"]) for item in done["people"]],
                },
                now=self.now,
            )
        return {
            **answer,
            "request_id": request,
            "undo_until": (self.now + policy.UNDO_WINDOW).isoformat(),
        }

    async def _given_before(
        self, seen: IntegrationWrite, command: UUID, intent: str, request: str
    ) -> dict[str, Any]:
        """The answer to a hand-out sent again: what it did, and whether it was undone."""
        kept = await self.db.scalar(
            select(AuditEvent)
            .where(
                AuditEvent.tenant_id == self.tenant_id,
                AuditEvent.action == "integrations.leads_given",
                AuditEvent.resource_id == str(command),
            )
            .limit(1)
        )
        if kept is None or kept.payload.get("intent") != intent:
            raise AiWriteError(
                409, "request_reused", "That request_id was used for another change."
            )
        rows = select(IntegrationWrite.id).where(
            IntegrationWrite.tenant_id == self.tenant_id,
            self._mine(),
            IntegrationWrite.action == "assign",
            IntegrationWrite.created_at == seen.created_at,
        )
        undone = await self.db.scalar(
            select(func.count())
            .select_from(IntegrationWrite)
            .where(
                IntegrationWrite.tenant_id == self.tenant_id, IntegrationWrite.undoes_id.in_(rows)
            )
        )
        return {
            "action": "give",
            "request_id": request,
            "given": len(kept.payload["leads"]),
            "replayed": True,
            **(
                {"undone": undone, "next": "It was taken back. Use a new request_id to give again."}
                if undone
                else {}
            ),
            "undo_until": (seen.created_at + policy.UNDO_WINDOW).isoformat(),
            "via": seen.app_label,
        }

    async def _give_one(
        self, ids: list[UUID], person_id: UUID, command: UUID, *, preview: bool
    ) -> tuple[dict[str, Any], list[LeadEvent]]:
        """Every open lead of these to one person, past their open-lead limit if need be (a
        manager may, and it is said): what happened, and each hand-over's history line."""
        await self.desk._require_seller(person_id)
        query = select(Lead).where(Lead.tenant_id == self.tenant_id, Lead.id.in_(ids), worked())
        if not preview:
            query = query.order_by(Lead.id).with_for_update()
        leads = list(await self.db.scalars(query))
        opens = await purposes_write.opens(self.desk, person_id)
        moving = [
            lead
            for lead in leads
            if lead.stage in OPEN_STAGES and lead.owner_person_id != person_id and opens(lead)
        ]
        left = {
            "closed": sum(lead.stage not in OPEN_STAGES for lead in leads),
            "already_theirs": sum(
                lead.stage in OPEN_STAGES and lead.owner_person_id == person_id for lead in leads
            ),
            "not_found": len(ids) - len(leads),
            # In a list they may not open: give them access first.
            "no_access": sum(
                lead.stage in OPEN_STAGES and lead.owner_person_id != person_id and not opens(lead)
                for lead in leads
            ),
        }
        events = []
        if not preview:
            for index, lead in enumerate(moving):
                events.append(
                    await self.desk._set_owner(
                        lead,
                        person_id,
                        f"Moved by {self.door.label}",
                        "manual",
                        actor=self.person_id,
                        kind="reassigned",
                        command_id=command if index == 0 else uuid5(command, str(lead.id)),
                    )
                )
            await self.db.flush()
        names = await self.desk._names([person_id])
        done: dict[str, Any] = {
            "given": len(moving),
            "people": [
                {
                    "person_id": str(person_id),
                    "name": names.get(person_id, "A teammate"),
                    "leads": len(moving),
                }
            ],
            "left": {reason: count for reason, count in left.items() if count},
        }
        beyond = [] if preview else await self.desk.over_limit([person_id])
        return {**done, **({"over_limit": beyond} if beyond else {})}, events

    async def undo_request(self, request_id: object) -> dict[str, Any]:
        """Undo every change one bulk request made, each as its own undo; a lead someone
        changed since stays as it is and is said."""
        request = self._request(request_id)
        back = await self._undo_move(self._command(request))
        if back is not None:
            return {
                "request_id": request,
                "changes": back["restored"] + back["stayed"],
                "undone": back["restored"],
                "kept": [],
                "stayed": back["stayed"],
            }
        rows = (
            await self.db.scalars(
                select(IntegrationWrite)
                .where(
                    IntegrationWrite.tenant_id == self.tenant_id,
                    self._mine(),
                    IntegrationWrite.action.in_(("stage", "assign")),
                    IntegrationWrite.created_at >= self.now - policy.UNDO_WINDOW,
                )
                .order_by(IntegrationWrite.created_at.desc(), IntegrationWrite.id)
            )
        ).all()
        # This request's own rows first (each lead's change carries the request's per-lead
        # id), then one per lead: another change to the same lead from this key (another
        # request) must never stand in for it (Codex P2 on release PR 619).
        mine: list[IntegrationWrite] = []
        seen: set[tuple[UUID, str]] = set()
        for row in rows:
            wanted = {
                hashlib.sha256(self._each(words, row.lead_id).encode()).hexdigest()
                for words in (request, *((f"give|{request}",) if row.action == "assign" else ()))
            }
            if row.request_sha256 in wanted and (row.lead_id, row.action) not in seen:
                seen.add((row.lead_id, row.action))
                mine.append(row)
        if not mine:
            raise AiWriteError(404, "change_missing", "No changes from that request to undo.")
        await self.desk.hold(row.lead_id for row in mine)
        undone, kept = 0, []
        for row in mine:
            try:
                async with self.db.begin_nested():
                    await self.undo(row.id)
            except AiWriteError as error:
                kept.append(
                    {"lead_id": str(row.lead_id), "code": error.code, "message": str(error)}
                )
                continue
            except DeskError as error:
                kept.append(
                    {"lead_id": str(row.lead_id), "code": "lead_desk", "message": str(error)}
                )
                continue
            undone += 1
        return {"request_id": request, "changes": len(mine), "undone": undone, "kept": kept[:200]}

    async def _lead_task(self, task_id: UUID) -> LeadTask:
        """A task on a lead this workspace holds; a task of your own stays in Sales XRay."""
        task: LeadTask | None = await self.db.get(LeadTask, task_id)
        if task is None or task.tenant_id != self.tenant_id:
            raise AiWriteError(404, "task_missing", "No such task.")
        if task.lead_id is None:
            raise AiWriteError(
                422, "own_task", "Apps change tasks on leads; a task of your own stays in the app."
            )
        return task

    async def _task_write(
        self,
        change: Literal["done", "snoozed"],
        task_id: UUID,
        *,
        request_id: object,
        expected_revision: int | None,
        preview: bool,
        choice: TaskSnoozeChoice | None = None,
    ) -> dict[str, Any]:
        """Mark a task on a lead done, or snooze it (ai-writes.md: leads:tasks also marks
        a task done), as the person this connection acts for: a ``task`` write, under the
        owner's task switch and the task caps. Undo reopens it, or puts its due back,
        unless someone changed it since."""
        request = self._request(request_id)
        command_id = self._command(request)
        seen = await self._replay(command_id)
        if seen is not None:
            if seen.task_id != task_id or seen.action != "task" or task_change(seen) != change:
                raise AiWriteError(
                    409, "request_reused", "That request_id was used for another change."
                )
            return await self._answer(seen, replayed=True)
        task = await self._lead_task(task_id)
        assert task.lead_id is not None
        await self._check("task", task.lead_id)
        if task.status != "open":
            raise AiWriteError(409, "not_open", "This task isn't open any more.")
        revision = task.revision if expected_revision is None else expected_revision
        if revision != task.revision:
            raise AiWriteError(409, "changed_since", "This task changed. Read it and try again.")
        if preview:
            lead = await self.desk._lead(task.lead_id)
            would = {"status": "done"} if change == "done" else {"snooze": choice}
            return {
                "preview": True,
                "action": "task",
                "task_change": change,
                "lead_id": str(task.lead_id),
                "lead_name": lead.name,
                "task_id": str(task.id),
                "would_change": would,
                "via": self.door.label,
            }
        change_id = uuid4()
        book = TaskBook(self.desk)
        if change == "done":
            await book.done(task.id, TaskAction(command_id=command_id, expected_revision=revision))
            fields = list(TASK_DONE)
        else:
            assert choice is not None
            await book.snooze(
                task.id,
                TaskSnooze(command_id=command_id, expected_revision=revision, choice=choice),
            )
            fields = list(TASK_SNOOZED)
        row = await self._record(
            change_id,
            action="task",
            lead_id=task.lead_id,
            request_id=request,
            command_id=command_id,
            event_id=await self._event_for(command_id),
            task_id=task.id,
            fields=fields,
        )
        return await self._answer(row)

    async def task_done(
        self,
        task_id: UUID,
        *,
        request_id: object,
        expected_revision: int | None = None,
        preview: bool = False,
    ) -> dict[str, Any]:
        return await self._task_write(
            "done",
            task_id,
            request_id=request_id,
            expected_revision=expected_revision,
            preview=preview,
        )

    async def task_snooze(
        self,
        task_id: UUID,
        choice: TaskSnoozeChoice,
        *,
        request_id: object,
        expected_revision: int | None = None,
        preview: bool = False,
    ) -> dict[str, Any]:
        return await self._task_write(
            "snoozed",
            task_id,
            request_id=request_id,
            expected_revision=expected_revision,
            preview=preview,
            choice=choice,
        )

    async def _undo_task_change(self, row: IntegrationWrite, command_id: UUID) -> None:
        """Reopen a task an app marked done, or put back the due an app's snooze moved,
        if nobody changed the task since (it was last touched by that change)."""
        task: LeadTask | None = (
            await self.db.get(LeadTask, row.task_id, with_for_update=True)
            if row.task_id is not None
            else None
        )
        event = await self.db.get(LeadEvent, row.event_id) if row.event_id else None
        data = event.data if event is not None and isinstance(event.data, dict) else {}
        unchanged = task is not None and event is not None and task.updated_at <= event.created_at
        if task_change(row) == "done":
            if not unchanged or task is None or task.status != "done":
                raise AiWriteError(
                    409,
                    "changed_since",
                    "Someone changed this task since. Change it in Sales XRay instead.",
                )
            await TaskBook(self.desk).undo(
                task.id,
                TaskAction(command_id=uuid5(command_id, "reopen"), expected_revision=task.revision),
            )
            return
        before = data.get("from_due_at")
        if not unchanged or task is None or task.status != "open" or not isinstance(before, str):
            raise AiWriteError(
                409,
                "changed_since",
                "Someone changed this task since. Change it in Sales XRay instead.",
            )
        try:
            await TaskBook(self.desk).change(
                task.id,
                TaskChange(
                    command_id=uuid5(command_id, "unsnooze"),
                    expected_revision=task.revision,
                    starts_at=datetime.fromisoformat(before),
                ),
            )
        except AiWriteError:
            raise
        except DeskError as error:
            raise AiWriteError(error.status, "cannot_undo", str(error)) from None

    async def _undo_update(self, row: IntegrationWrite, command_id: UUID) -> None:
        """Put back what an app's update replaced, if nobody changed those fields since."""
        event = await self.db.get(LeadEvent, row.event_id) if row.event_id else None
        data = event.data if event is not None and isinstance(event.data, dict) else {}
        before, after = data.get("before"), data.get("after")
        if not isinstance(before, dict) or not isinstance(after, dict) or not before:
            raise AiWriteError(409, "cannot_undo", "This change can't be undone here.")
        lead = await self.desk._lead(row.lead_id)
        if any(getattr(lead, name) != value for name, value in after.items()):
            raise AiWriteError(
                409,
                "changed_since",
                "Someone changed this lead since. Change it in Sales XRay instead.",
            )
        restore = {name: value if value is not None else "" for name, value in before.items()}
        if not restore.get("name", "x"):
            restore.pop("name")
        await self.desk.edit(
            row.lead_id,
            LeadEdit(
                command_id=uuid5(command_id, "restore"),
                expected_revision=lead.revision,
                **restore,
            ),
        )

    # ----- what was changed, and undo ---------------------------------------------

    async def changes(self, *, lead_id: UUID | None = None, limit: int = 50) -> dict[str, Any]:
        """Recent changes from apps: a connection's or key's own; in the app, a person's
        own, or every one for a manager."""
        where: list[Any] = [
            IntegrationWrite.tenant_id == self.tenant_id,
            IntegrationWrite.action != "undo",
            IntegrationWrite.created_at >= self.now - timedelta(days=30),
        ]
        if not (self.door.is_app and self.desk.viewer.can_manage):
            where.append(self._mine())
        if lead_id is not None:
            where.append(IntegrationWrite.lead_id == lead_id)
        rows = (
            await self.db.scalars(
                select(IntegrationWrite)
                .where(*where)
                .order_by(IntegrationWrite.created_at.desc(), IntegrationWrite.id)
                .limit(max(1, min(100, limit)))
            )
        ).all()
        undone = {
            row_id
            for row_id in (
                await self.db.scalars(
                    select(IntegrationWrite.undoes_id).where(
                        IntegrationWrite.undoes_id.in_([row.id for row in rows])
                    )
                )
            ).all()
        }
        # A lead deleted since keeps its changes here, without a name.
        leads = {
            lead_id: (name, owner)
            for lead_id, name, owner in (
                await self.db.execute(
                    select(Lead.id, Lead.name, Lead.owner_person_id).where(
                        Lead.tenant_id == self.tenant_id,
                        Lead.id.in_({row.lead_id for row in rows}),
                    )
                )
            ).all()
        }
        items = []
        for row in rows:
            name, owner = leads.get(row.lead_id, (None, None))
            done = row.id in undone
            items.append(
                {
                    "change_id": str(row.id),
                    "action": row.action,
                    "lead_id": str(row.lead_id),
                    "lead_name": name,
                    "via": row.app_label,
                    "at": row.created_at.isoformat(),
                    "status": "undone" if done else "applied",
                    **({"task_change": task_change(row)} if row.action == "task" else {}),
                    "can_undo": not done
                    and tuple(row.fields or ()) not in (WORTH_SAID, REFUND_SAID)
                    and row.lead_id in leads
                    and policy.may_undo(
                        person_id=self.person_id,
                        manages=self.desk.viewer.can_manage,
                        made_by=row.person_id,
                        lead_owner=owner,
                        made_at=row.created_at,
                        now=self.now,
                    ).allowed,
                }
            )
        moves = []
        if lead_id is None and not self.door.is_app:
            for job in (await self._moves(self.now - timedelta(days=30)))[:limit]:
                seen = await bulk_jobs.done_before(self.desk, UUID(str(job.resource_id)))
                if seen is not None:
                    moves.append({**self._moved(seen), "can_undo": seen.undoable})
        return {"changes": items, **({"list_moves": moves} if moves else {})}

    async def undo(self, change_id: UUID, *, request_id: object = None) -> dict[str, Any]:
        """Undo one change an app made: a note stops showing, an open task is cancelled.
        Both stay in the lead's history; a person's later change to the task wins."""
        row: IntegrationWrite | None = await self.db.scalar(
            select(IntegrationWrite)
            .where(
                IntegrationWrite.tenant_id == self.tenant_id,
                IntegrationWrite.id == change_id,
                IntegrationWrite.action != "undo",
            )
            .with_for_update()
        )
        if row is None and (back := await self._undo_move(change_id)) is not None:
            return back
        if row is None or (not self.door.is_app and self._door_of(row) != self.door.door_id):
            raise AiWriteError(404, "change_missing", "No such change from this connection.")
        request = self._request(request_id) if request_id is not None else f"undo:{row.id}"
        done: IntegrationWrite | None = await self.db.scalar(
            select(IntegrationWrite).where(IntegrationWrite.undoes_id == row.id)
        )
        if done is not None:
            return {**await self._answer(row, replayed=True), "undo_change_id": str(done.id)}
        lead = await self.desk._lead(row.lead_id)
        _refuse(
            policy.may_undo(
                person_id=self.person_id,
                manages=self.desk.viewer.can_manage,
                made_by=row.person_id,
                lead_owner=lead.owner_person_id,
                made_at=row.created_at,
                now=self.now,
            )
        )
        command_id = self._command(request)
        if row.action == "update":
            await self._undo_update(row, command_id)
        if row.action == "assign":
            await self._undo_assign(row, command_id)
        if row.action == "task" and task_change(row) != "added":
            await self._undo_task_change(row, command_id)
        elif row.action == "task" and row.task_id is not None:
            task: LeadTask | None = await self.db.get(LeadTask, row.task_id, with_for_update=True)
            if task is None or task.status != "open" or task.revision != 1:
                raise AiWriteError(
                    409,
                    "changed_since",
                    "Someone changed this task since. Change it in Sales XRay instead.",
                )
            await TaskBook(self.desk).cancel(
                task.id,
                TaskAction(command_id=uuid5(command_id, "cancel"), expected_revision=task.revision),
            )
        marker = None
        if row.action == "stage" and row.event_id is not None:
            # The move's own undo puts the lead back and marks the move in one line.
            try:
                marker = await self.desk.undo_app_move(
                    row.lead_id, row.event_id, command_id, change_id=row.id
                )
            except AiWriteError:
                raise
            except DeskError as error:
                raise AiWriteError(error.status, "cannot_undo", str(error)) from None
        elif row.event_id is not None:
            marker = await self.desk.undo_app_change(
                row.lead_id, row.event_id, command_id, change_id=row.id
            )
        undo = await self._record(
            uuid4(),
            action="undo",
            lead_id=row.lead_id,
            request_id=None if self.door.is_app else request,
            command_id=command_id,
            event_id=marker.id if marker is not None else None,
            task_id=row.task_id,
            fields=[],
            undoes=row,
        )
        return {**await self._answer(row), "undo_change_id": str(undo.id)}

    def _door_of(self, row: IntegrationWrite) -> UUID | None:
        return row.grant_id if self.door.via == "connection" else row.key_id

    # ----- the owner's switch -----------------------------------------------------

    async def save_settings(
        self, expected_revision: int, values: dict[str, bool]
    ) -> dict[str, Any]:
        """An owner or admin pauses changes from apps, or turns actions on or off. An action
        not in ``values`` keeps what is saved."""
        if not self.desk.viewer.can_manage:
            raise AiWriteError(403, "not_manager", "Only owners and admins change this.")
        row: LeadDeskSettings | None = await self.db.get(
            LeadDeskSettings, self.tenant_id, with_for_update=True
        )
        current = row.revision if row else 0
        if current != expected_revision:
            raise AiWriteError(
                409, "stale", "Someone changed these settings. Reload and try again."
            )
        saved = policy.switch((row.config or {}).get("ai_writes") if row else None)
        chosen = policy.switch({**saved, **values})
        if row is None:
            row = LeadDeskSettings(tenant_id=self.tenant_id, revision=0, config={})
            self.db.add(row)
        row.revision = current + 1
        row.config = {**(row.config or {}), "ai_writes": chosen}
        row.updated_by_person_id = self.person_id
        row.updated_at = self.now
        await self.db.flush()
        await AuditRepository(self.db).append(
            tenant_id=self.tenant_id,
            actor_person_id=self.person_id,
            action="ai_write.settings",
            resource_type="lead_desk_settings",
            resource_id=self.tenant_id,
            payload=chosen,
            now=self.now,
        )
        return {"revision": row.revision, **chosen}

    async def describe(self) -> dict[str, Any]:
        revision, chosen = await self.settings()
        return {
            "revision": revision,
            **chosen,
            "can_change": self.desk.viewer.can_manage,
            "caps": {
                "per_connection_per_day": dict(policy.PER_CONNECTION),
                "per_lead_per_day": dict(policy.PER_LEAD),
                "per_workspace_per_day": policy.PER_WORKSPACE,
                "per_minute": policy.PER_MINUTE,
            },
            "undo_days": policy.UNDO_WINDOW.days,
        }
