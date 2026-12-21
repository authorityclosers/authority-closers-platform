"""Sample leads and call-history calls for Google Play's reviewer (SX-PLAY-REVIEW-A, 21 Dec 2026).

Google Play rejected Sales XRay twice (7 and 21 Dec 2026) for the call-log declaration: "Unable to
verify core functionality". The reviewer's workspace ("QA Sandbox persona tests") held four demo
leads whose only call-history rows were 0-second "Not confirmed" dials. This puts fictional leads
with calls from the phone's call history into that one workspace, so the reviewer sees what the
app does with the call log as soon as they open Leads.

Only the app's own services write, as the reviewer's own phone would:

- ``LeadDesk.add`` (Leads > Add lead), assigned to the reviewer;
- ``LeadDesk.log_phone_calls`` (POST /v1/lead-desk/phone-log, what the phone's call-history sync
  sends): calls on the work SIM whose number is a lead's, ``confirmation="call_log"``;
- ``LeadDesk.dispose`` (the after-call answer) for three answered calls.

The phone sync also marks the seller's phone as just seen (Team's "last checked"). No phone of the
reviewer's did that, so the reviewer's two phone entries in the workspace settings are put back
exactly as they were, in the same transaction.

Everything is fictional: names, companies, cities and numbers (+91 98000 000 11-18, the range the
brief set aside). No recording, no audio, no AI. The four 13 Dec demo leads and their reports stay
as they are.

Locked to one workspace: tenant d7f46df7-41d2-48bc-b213-4a81f0289c9a, its name, and the reviewer
(person b9c164dc-…) an active admin there. Anything else is refused before a write.

    docker exec -i <api container> python - '<input JSON>' < play-review-seed.py

input: {"mode": "dry-run" | "apply" | "undo"}   (default dry-run)

- dry-run: reads the workspace, prints exactly what apply would write, writes nothing (one
  transaction, rolled back).
- apply: writes it in one transaction; prints a receipt (lead ids, call event ids). Running it
  again changes nothing (every write has a fixed command id).
- undo: deletes the seeded leads with the app's own lead delete (``LeadDesk.delete_leads``,
  audited as the reviewer, as Leads > Delete does): the leads, their calls and answers go. Finds
  them by their fixed command ids, so no receipt is needed; prints what it removed.

Prints ids, counts, the sample names and times only; never a password, token or secret.
"""

from __future__ import annotations

import asyncio
import json
import sys
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from uuid import UUID, uuid5

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from ac_platform.identity.models import Person
from ac_platform.lead_desk.contracts import (
    DeleteLeads,
    Disposition,
    NewLead,
    PhoneLog,
    PhoneLogCall,
)
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.store import LeadDesk, Viewer, person_name
from ac_platform.tenancy.models import Membership, Organisation, Tenant

SEED = UUID(
    "6c7f2b1e-21de-4c0a-9a55-504c4159a2b1"
)  # this seed's namespace: every id below is fixed
TENANT = UUID("d7f46df7-41d2-48bc-b213-4a81f0289c9a")
TENANT_NAME = "QA Sandbox persona tests"
REVIEWER = UUID("b9c164dc-d89c-4cd7-be7c-dd3eeff42f84")
MANAGERS = ("owner", "admin")
NOTE = "Sample data for the app review: a fictional business, not a real person."
IST = timedelta(hours=5, minutes=30)


@dataclass(frozen=True)
class SampleLead:
    key: str
    name: str
    phone: str
    company: str
    city: str
    interest: str


@dataclass(frozen=True)
class SampleCall:
    key: str
    lead: str
    minutes_ago: int
    direction: Literal["outgoing", "incoming", "missed"]
    seconds: int
    # The Android call-log type the phone reads: 1 incoming, 2 outgoing, 3 missed.
    raw_type: int
    ring_seconds: int | None = None


@dataclass(frozen=True)
class SampleAnswer:
    lead: str
    stage: Literal["follow_up", "interested"]
    follow_up_days: int
    follow_up_hour_ist: int
    remark: str


LEADS: tuple[SampleLead, ...] = (
    SampleLead(
        "rohan",
        "Rohan Deshpande",
        "+919800000011",
        "Deshpande Interiors",
        "Pune",
        "Office fit-out quote",
    ),
    SampleLead(
        "priya",
        "Priya Menon",
        "+919800000012",
        "Menon Diagnostics",
        "Kochi",
        "Clinic billing software",
    ),
    SampleLead(
        "arjun",
        "Arjun Bhatt",
        "+919800000013",
        "Bhatt Logistics",
        "Ahmedabad",
        "Fleet tracking plan",
    ),
    SampleLead(
        "kavya",
        "Kavya Raman",
        "+919800000014",
        "Raman & Co. Chartered Accountants",
        "Chennai",
        "Annual plan, 5 seats",
    ),
    SampleLead(
        "sameer",
        "Sameer Patwardhan",
        "+919800000015",
        "Patwardhan Builders",
        "Nashik",
        "2BHK site visit",
    ),
    SampleLead(
        "neha",
        "Neha Kulshreshtha",
        "+919800000016",
        "Bright Path Coaching",
        "Nagpur",
        "Demo class for new batch",
    ),
    SampleLead(
        "imran",
        "Imran Qureshi",
        "+919800000017",
        "Qureshi Auto Parts",
        "Hyderabad",
        "Bulk order pricing",
    ),
    SampleLead(
        "ananya",
        "Ananya Hegde",
        "+919800000018",
        "Hegde Dental Care",
        "Bengaluru",
        "Brochure follow-up",
    ),
)

# Minutes before the run. The leads are added 55 minutes before it, so each call comes after
# its lead (the phone log takes calls up to an hour before a lead, LeadDesk.log_phone_calls).
LEADS_ADDED_MINUTES_AGO = 55
CALLS: tuple[SampleCall, ...] = (
    SampleCall("rohan-1", "rohan", 48, "outgoing", 272, 2, ring_seconds=9),
    SampleCall("priya-1", "priya", 41, "outgoing", 125, 2, ring_seconds=12),
    SampleCall("arjun-1", "arjun", 37, "outgoing", 0, 2, ring_seconds=31),
    SampleCall("kavya-1", "kavya", 33, "incoming", 107, 1),
    SampleCall("sameer-1", "sameer", 29, "missed", 0, 3),
    SampleCall("arjun-2", "arjun", 22, "incoming", 198, 1),
    SampleCall("neha-1", "neha", 18, "outgoing", 372, 2, ring_seconds=7),
)
ANSWERS: tuple[SampleAnswer, ...] = (
    SampleAnswer(
        "rohan", "interested", 1, 11, "Wants the fit-out quote for 2,400 sq ft. Send by tomorrow."
    ),
    SampleAnswer("neha", "interested", 2, 17, "Demo class booked for the new batch."),
    SampleAnswer("kavya", "follow_up", 3, 12, "Asked to call back after the month-end close."),
)


def fixed(*parts: str) -> UUID:
    return uuid5(SEED, ":".join(parts))


DEVICE = fixed("device")  # the sample phone that "sent" the call history


def add_id(lead: SampleLead) -> UUID:
    return fixed("lead", lead.key)


def answer_id(answer: SampleAnswer) -> UUID:
    return fixed("answer", answer.lead)


def delete_id(lead_ids: Sequence[UUID]) -> UUID:
    return fixed("undo", *sorted(str(lead_id) for lead_id in lead_ids))


@dataclass(frozen=True)
class Target:
    """The one workspace and person this seed may write as."""

    tenant_id: UUID = TENANT
    tenant_name: str = TENANT_NAME
    person_id: UUID = REVIEWER


class Refused(Exception):
    """The database isn't the expected one: nothing was written."""


@dataclass
class Report:
    mode: str
    at: str
    tenant_id: str
    person_id: str
    leads: list[dict[str, Any]] = field(default_factory=list)
    calls: list[dict[str, Any]] = field(default_factory=list)
    answers: list[dict[str, Any]] = field(default_factory=list)
    removed: dict[str, Any] = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)


def lock(raw: dict[str, Any]) -> str:
    """The input's mode; refuses any attempt to name another workspace or person."""
    extra = set(raw) - {"mode"}
    if extra:
        raise Refused(
            f"Unknown input {sorted(extra)}: this seed takes only mode (locked to one workspace)."
        )
    mode = raw.get("mode", "dry-run")
    if mode not in {"dry-run", "apply", "undo"}:
        raise Refused("mode is dry-run, apply or undo.")
    return str(mode)


async def viewer(db: AsyncSession, target: Target) -> Viewer:
    """The reviewer as their own desk sees them, after checking this is the right workspace."""
    tenant = await db.get(Tenant, target.tenant_id)
    if tenant is None or tenant.name != target.tenant_name or tenant.status != "active":
        raise Refused("This database has no active workspace with the expected id and name.")
    if (
        await db.scalar(
            select(Organisation.tenant_id).where(Organisation.tenant_id == target.tenant_id)
        )
        is None
    ):
        raise Refused("The workspace is not an organisation: leads and call logging need one.")
    row = (
        await db.execute(
            select(Membership.role, Person)
            .join(Person, Person.id == Membership.person_id)
            .where(
                Membership.tenant_id == target.tenant_id,
                Membership.person_id == target.person_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
    ).first()
    if row is None or row[0] not in MANAGERS:
        raise Refused("The reviewer is not an active owner or admin of this workspace.")
    return Viewer(
        person_id=target.person_id,
        tenant_id=target.tenant_id,
        role=row[0],
        name=person_name(row[1]),
    )


def ist(at: datetime) -> str:
    return (at + IST).strftime("%d %b %H:%M IST")


def follow_up_at(now: datetime, answer: SampleAnswer) -> datetime:
    """That many days ahead, at that hour in India."""
    day = (now + IST).date() + timedelta(days=answer.follow_up_days)
    return datetime(day.year, day.month, day.day, answer.follow_up_hour_ist, tzinfo=UTC) - IST


async def _seeded(db: AsyncSession, tenant_id: UUID) -> dict[str, UUID]:
    """Sample key -> lead id, for the leads this seed added (by their fixed command ids)."""
    wanted = {add_id(lead): lead.key for lead in LEADS}
    rows = await db.execute(
        select(LeadEvent.command_id, LeadEvent.lead_id).where(
            LeadEvent.tenant_id == tenant_id, LeadEvent.command_id.in_(list(wanted))
        )
    )
    found: dict[str, UUID] = {}
    for command_id, lead_id in rows.all():
        if await db.get(Lead, lead_id) is not None:
            found[wanted[command_id]] = lead_id
    return found


async def _clashes(db: AsyncSession, tenant_id: UUID, skip: set[UUID]) -> list[str]:
    """Sample numbers already on another lead here (the seed would join them, so it stops)."""
    numbers = {lead.phone for lead in LEADS}
    rows = await db.execute(
        select(Lead.id, Lead.phone).where(Lead.tenant_id == tenant_id, Lead.phone.in_(numbers))
    )
    return sorted(phone for lead_id, phone in rows.all() if lead_id not in skip)


def _phone_entries(row: LeadDeskSettings | None, person: str) -> dict[str, Any]:
    config = row.config if row is not None and isinstance(row.config, dict) else {}
    return {
        key: (config.get(key) or {}).get(person, _ABSENT)
        if isinstance(config.get(key), dict)
        else _ABSENT
        for key in ("phones", "phone_devices")
    }


_ABSENT: Any = object()


def _put_back(row: LeadDeskSettings | None, person: str, before: dict[str, Any]) -> bool:
    """The person's phone entries as they were before the sync marked the sample phone seen."""
    if row is None:
        return False
    config = dict(row.config or {})
    changed = False
    for key, value in before.items():
        current = dict(config.get(key) or {})
        if value is _ABSENT:
            if person in current:
                current.pop(person)
                changed = True
        elif current.get(person) != value:
            current[person] = value
            changed = True
        config[key] = current
    if changed:
        row.config = config  # a new dict, so the JSON column is saved
    return changed


async def _drop_if_ours(db: AsyncSession, row: LeadDeskSettings | None) -> bool:
    """A settings row the phone bookkeeping made just now, holding nothing else: gone again.
    (Production's QA Sandbox has its row already; a fresh workspace has none.)"""
    if row is None or any(value for value in (row.config or {}).values()):
        return False
    await db.delete(row)
    return True


async def seed(db: AsyncSession, target: Target, now: datetime, report: Report) -> None:
    """Adds the leads, logs the calls and records the answers (inside the caller's transaction)."""
    me = await viewer(db, target)
    existing = await _seeded(db, target.tenant_id)
    if existing and len(existing) != len(LEADS):
        raise Refused(
            f"Only {len(existing)} of the {len(LEADS)} sample leads are here: run undo first."
        )
    clashes = await _clashes(db, target.tenant_id, set(existing.values()))
    if clashes:
        raise Refused(f"Sample numbers already on other leads here: {clashes}. Nothing written.")
    if existing:
        # Already seeded: replay at the first run's clock, so every call's id (its start time is
        # part of it) and every answer is the same one again and nothing new is written.
        first = await db.scalar(
            select(func.min(Lead.created_at)).where(Lead.id.in_(list(existing.values())))
        )
        assert first is not None
        now = first + timedelta(minutes=LEADS_ADDED_MINUTES_AGO)
        report.at = now.isoformat()
        report.notes.append("already seeded: replayed at the first run's time, nothing new")
    before_row = await db.get(LeadDeskSettings, target.tenant_id)
    before = _phone_entries(before_row, str(target.person_id))
    before = {
        key: json.loads(json.dumps(value)) if value is not _ABSENT else _ABSENT
        for key, value in before.items()
    }

    added_at = now - timedelta(minutes=LEADS_ADDED_MINUTES_AGO)
    ids: dict[str, UUID] = {}
    for lead in LEADS:
        detail = await LeadDesk(db, me, call_mode="phone", now=added_at).add(
            NewLead(
                command_id=add_id(lead),
                name=lead.name,
                phone=lead.phone,
                company=lead.company,
                city=lead.city,
                interest=lead.interest,
                note=NOTE,
                assign="me",
            )
        )
        ids[lead.key] = detail.lead.lead_id
        report.leads.append(
            {
                "lead_id": str(detail.lead.lead_id),
                "name": lead.name,
                "phone": lead.phone,
                "company": lead.company,
                "city": lead.city,
                "added": ist(added_at),
                "already": lead.key in existing,
            }
        )

    by_key = {lead.key: lead for lead in LEADS}
    command = PhoneLog(
        device_id=DEVICE,
        calls=tuple(
            PhoneLogCall(
                log_id=f"playreview-{call.key}",
                number=by_key[call.lead].phone,
                started_at=now - timedelta(minutes=call.minutes_ago),
                duration_seconds=call.seconds,
                direction=call.direction,
                confirmation="call_log",
                raw_type=call.raw_type,
                ring_seconds=call.ring_seconds,
            )
            for call in CALLS
        ),
    )
    logged = await LeadDesk(db, me, call_mode="phone", now=now).log_phone_calls(command)
    events = {ref.log_id: ref for ref in logged.calls}
    for call in CALLS:
        ref = events.get(f"playreview-{call.key}")
        report.calls.append(
            {
                "lead": by_key[call.lead].name,
                "started": ist(now - timedelta(minutes=call.minutes_ago)),
                "direction": call.direction,
                "seconds": call.seconds,
                "event_id": str(ref.event_id) if ref else None,
                "connected": ref.connected if ref else None,
            }
        )
    report.notes.append(
        f"phone-log answer: logged {logged.logged}, already {logged.already}, "
        f"skipped {logged.skipped}"
    )
    if logged.skipped:
        raise Refused(f"The phone log skipped {logged.skipped} sample call(s); nothing written.")

    for answer in ANSWERS:
        lead_id = ids[answer.lead]
        desk = LeadDesk(db, me, call_mode="phone", now=now)
        stored = await db.get(Lead, lead_id)
        assert stored is not None
        when = follow_up_at(now, answer)
        await desk.dispose(
            lead_id,
            Disposition(
                command_id=answer_id(answer),
                expected_revision=stored.revision,
                connected=True,
                stage=answer.stage,
                follow_up_at=when,
                remark=answer.remark,
            ),
        )
        report.answers.append(
            {"lead": by_key[answer.lead].name, "stage": answer.stage, "follow_up": ist(when)}
        )

    row = await db.get(LeadDeskSettings, target.tenant_id)
    if _put_back(row, str(target.person_id), before):
        report.notes.append("reviewer's phone entries in workspace settings put back as they were")
    if before_row is None and await _drop_if_ours(db, row):
        report.notes.append("the empty settings row the phone bookkeeping made was removed again")
    await db.flush()


async def unseed(db: AsyncSession, target: Target, now: datetime, report: Report) -> None:
    """Deletes the seeded leads with the app's own audited lead delete."""
    me = await viewer(db, target)
    found = await _seeded(db, target.tenant_id)
    if not found:
        report.removed = {"deleted": 0, "note": "No seeded leads here: nothing to undo."}
        return
    lead_ids = sorted(found.values(), key=str)
    result = await LeadDesk(db, me, call_mode="phone", now=now).delete_leads(
        DeleteLeads(command_id=delete_id(lead_ids), lead_ids=tuple(lead_ids))
    )
    report.removed = {
        "deleted": result.deleted,
        "not_found": result.not_found,
        "lead_ids": [str(lead_id) for lead_id in result.lead_ids],
        "names": sorted(lead.name for lead in LEADS if lead.key in found),
    }


async def run_mode(
    sessions: async_sessionmaker[AsyncSession], mode: str, target: Target, now: datetime
) -> Report:
    report = Report(
        mode=mode,
        at=now.isoformat(),
        tenant_id=str(target.tenant_id),
        person_id=str(target.person_id),
    )
    async with sessions() as db:
        transaction = await db.begin()
        try:
            if mode == "undo":
                await unseed(db, target, now, report)
            else:
                await seed(db, target, now, report)
            if mode == "dry-run":
                report.notes.append("DRY RUN: rolled back, nothing written")
                await transaction.rollback()
            else:
                await transaction.commit()
        except BaseException:
            await transaction.rollback()
            raise
    return report


async def main(raw: str) -> int:
    from ac_platform.application.settings import get_settings

    try:
        mode = lock(json.loads(raw or "{}"))
    except (Refused, ValueError) as error:
        print(json.dumps({"refused": str(error)}))
        return 2
    engine = create_async_engine(get_settings().database_url)
    try:
        report = await run_mode(
            async_sessionmaker(engine, expire_on_commit=False), mode, Target(), datetime.now(UTC)
        )
    except Refused as error:
        print(json.dumps({"refused": str(error)}))
        return 2
    finally:
        await engine.dispose()
    print(json.dumps(report.__dict__, indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    args = [value for value in sys.argv[1:] if value != "-"]
    raise SystemExit(asyncio.run(main(args[0] if args else "{}")))
