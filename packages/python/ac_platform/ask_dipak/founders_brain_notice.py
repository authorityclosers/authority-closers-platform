"""The team hears that the Founders Brain has new answers (Dipak's ask, 18 Dec 2026).

When a founder saves or edits answers, everyone else in the workspace gets one bell line and
one phone alert: "Founders Brain updated", who answered how many questions, and which parts
of the guide they belong to. One sitting is one notice: it goes once the founder has been
quiet for ``QUIET``, or after ``LONGEST`` in a long sitting (what comes later is the next
sitting's). Saving the same words again is no change and counts for nothing. An owner-only
answer is never news: it isn't noted, and one made owner-only while its sitting waits is left
out when the notice is written.

It follows the brain's own switch: with the brain off nothing is noted, and a sitting still
waiting when it is turned off is dropped. What waits, and the last few minutes' notices, live
in the workspace's Lead Desk settings JSON under ``founders_brain_notice``, merged under the
row lock with the settings' revision unchanged, like revenue milestones. Question ids and
people only: never an answer's words, there or in the push.

The bell line is stored as ``STORED_KIND`` and known by its dedupe key, the way the capture
reminder is; the bell reads it out as ``KIND`` (product_updates.reading). It shows only in
its own workspace.

It runs in the lead alerts' pass (``lead_desk.push.tick``), under that pass's lock.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak.founders_brain import BY_ID, FLAG, kept, own
from ac_platform.identity.models import Person
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.models import LeadDeskSettings, LeadDevice
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "founders_brain_notice"
KIND: Final = "founders_brain"
STORED_KIND: Final = "invite_received"
DEDUPE: Final = "founders-brain:"
HREF: Final = "/ask-dipak?view=brain"
TITLE: Final = "Founders Brain updated"
QUIET: Final = timedelta(minutes=10)
LONGEST: Final = timedelta(hours=1)
# The app reads the words as the push arrives; they answer this long.
WORDS_NOW: Final = timedelta(minutes=3)


@dataclass(slots=True)
class BrainAlert:
    """One push to one person: that there is news, never whose or what."""

    tenant_id: UUID
    person_id: UUID
    tokens: list[str] = field(default_factory=list)

    def data(self) -> dict[str, str]:
        return {
            "type": "lead_desk",
            "kind": "brain",
            "tenant": str(self.tenant_id),
            "count": "1",
        }


def _when(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _texts(value: Any) -> list[str]:
    return [item for item in value if isinstance(item, str)] if isinstance(value, list) else []


def _state(config: Mapping[str, Any]) -> dict[str, Any]:
    raw = config.get(KEY)
    return dict(raw) if isinstance(raw, Mapping) else {}


async def note(
    db: AsyncSession, tenant: UUID, question_id: str, person: UUID, now: datetime
) -> None:
    """Adds one changed answer to the sitting that waits to be told."""
    row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
    if row is None or not row.config.get(FLAG):
        return
    state = _state(row.config)
    waiting = state.get("pending")
    pending = dict(waiting) if isinstance(waiting, Mapping) else {}
    questions, people = _texts(pending.get("questions")), _texts(pending.get("people"))
    raw = pending.get("by")
    by = dict(raw) if isinstance(raw, Mapping) else {}
    by[question_id] = list(dict.fromkeys([*_texts(by.get(question_id)), str(person)]))
    state["pending"] = {
        "questions": questions if question_id in questions else [*questions, question_id],
        "people": people if str(person) in people else [*people, str(person)],
        "by": by,
        "since": pending.get("since") or now.isoformat(),
        "last": now.isoformat(),
    }
    row.config = {**row.config, KEY: state}
    await db.flush()


async def _open_topics(db: AsyncSession, tenant: UUID) -> dict[str, str]:
    """Every answer the whole team may read, by the id it is noted under, with its topic."""
    topics = {item: BY_ID[item].part for item in await kept(db, tenant) if item in BY_ID}
    return topics | {f"own:{entry.id}": entry.topic for entry in await own(db, tenant)}


def summary(
    names: Sequence[str], questions: Sequence[str], topics: Mapping[str, str] | None = None
) -> str:
    """Two lines: who answered how many, and the parts of the guide or topics they are from."""
    count = len(questions)
    who = names[0] if len(names) == 1 else f"{names[0]} and {len(names) - 1} more"
    named = {item: BY_ID[item].part for item in questions if item in BY_ID} | dict(topics or {})
    parts = [part for part in dict.fromkeys(named.get(item, "") for item in questions) if part]
    shown = " · ".join(parts[:2])
    more = f" · {len(parts) - 2} more" if len(parts) > 2 else ""
    first = f"{who} answered {count} question{'' if count == 1 else 's'}"
    return f"{first}\n{shown}{more}" if shown else first


async def _told(db: AsyncSession, tenant: UUID, writers: set[str]) -> list[UUID]:
    """Everyone active in the workspace but those who wrote the answers."""
    people = await db.scalars(
        select(Membership.person_id)
        .where(
            Membership.tenant_id == tenant,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
        .distinct()
    )
    return [person for person in people if str(person) not in writers]


async def collect(db: AsyncSession, now: datetime) -> list[BrainAlert]:
    """The sittings that are over: their bell lines written, their pushes returned (the
    caller commits, then sends)."""
    from ac_platform.lead_desk.store import person_name

    out: list[BrainAlert] = []
    rows = await db.scalars(
        select(LeadDeskSettings)
        .where(LeadDeskSettings.config[(KEY, "pending", "last")].as_string().is_not(None))
        .order_by(LeadDeskSettings.tenant_id)
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    for row in rows.all():
        state = _state(row.config)
        pending = state["pending"]
        since, last = _when(pending.get("since")), _when(pending.get("last"))
        on = bool(row.config.get(FLAG))
        if on and since and last and now - last < QUIET and now - since < LONGEST:
            continue
        topics = await _open_topics(db, row.tenant_id) if on else {}
        questions = [item for item in _texts(pending.get("questions")) if item in topics]
        # Only who wrote what the team may still read is named: not the writer of an answer
        # made owner-only since. A sitting noted before ``by`` was kept names them all.
        by = pending.get("by")
        wrote = (
            {person for item in questions for person in _texts(by.get(item))}
            if isinstance(by, Mapping) and all(item in by for item in questions)
            else None
        )
        writers = [
            person for person in _texts(pending.get("people")) if wrote is None or person in wrote
        ]
        before = state.get("recent")
        recent = [
            entry
            for entry in (before if isinstance(before, list) else [])
            if isinstance(entry, Mapping)
            and (at := _when(entry.get("at"))) is not None
            and now - at <= WORDS_NOW
        ]
        told = await _told(db, row.tenant_id, set(writers)) if on and questions and writers else []
        if told:
            names = [person_name(await db.get(Person, UUID(writer))) for writer in writers]
            body = summary(names, questions, topics)
            for person in told:
                db.add(
                    Notification(
                        id=uuid4(),
                        person_id=person,
                        tenant_id=row.tenant_id,
                        kind=STORED_KIND,
                        dedupe_key=f"{DEDUPE}{uuid4()}",
                        title=TITLE,
                        body=body[:1000],
                        href=HREF,
                        urgent=False,
                        created_at=now,
                    )
                )
            recent.append(
                {"people": [str(person) for person in told], "body": body, "at": now.isoformat()}
            )
            phones: dict[UUID, BrainAlert] = {}
            for person, token in (
                await db.execute(
                    select(LeadDevice.person_id, LeadDevice.token).where(
                        LeadDevice.tenant_id == row.tenant_id, LeadDevice.person_id.in_(told)
                    )
                )
            ).tuples():
                phones.setdefault(person, BrainAlert(row.tenant_id, person)).tokens.append(token)
            out.extend(phones.values())
        state.pop("pending")
        row.config = {**row.config, KEY: {**state, "recent": recent}}
    await db.flush()
    return out


async def words(desk: LeadDesk) -> tuple[AlertText, datetime] | None:
    """The words of the notice just sent to this person, and when it went. None when none
    is that fresh, so the usual words answer."""
    _, config = await desk.settings()
    me = str(desk.viewer.person_id)
    recent = _state(config).get("recent")
    for entry in reversed(recent if isinstance(recent, list) else []):
        if not isinstance(entry, Mapping) or me not in _texts(entry.get("people")):
            continue
        at, body = _when(entry.get("at")), entry.get("body")
        if at is not None and desk.now - at <= WORDS_NOW and isinstance(body, str):
            return AlertText(title=TITLE, body=body[:240], lead_id=None, url=HREF), at
    return None
