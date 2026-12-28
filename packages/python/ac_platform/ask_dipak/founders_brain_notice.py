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

What the team asks the founder (founders_brain_asks) is told here too, at once in the bell and
on the phone in work hours. The owner and admins get one line and one push a day at most,
however many ask; whoever asked gets one line an answer, and one push for what came together.
The bell line shows its reader their own question; no push holds a question or an answer.

The day after an answer's last day the owner gets one line, however many ended, and it names
the question only where the whole team could read it.

It runs in the lead alerts' pass (``lead_desk.push.tick``), under that pass's lock.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID, uuid4

from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak.founders_brain import BY_ID, FLAG, Kept, Own, kept, own
from ac_platform.identity.models import Person
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import LeadDeskSettings, LeadDevice
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import roles_with

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "founders_brain_notice"
KIND: Final = "founders_brain"
STORED_KIND: Final = "invite_received"
DEDUPE: Final = "founders-brain:"
HREF: Final = "/ask-dipak?view=brain"
TITLE: Final = "Founders Brain updated"
ASKS_HREF: Final = "/ask-dipak?view=brain&ask=asks"
YES_HREF: Final = "/ask-dipak?view=brain&ask=yes"
QUIET: Final = timedelta(minutes=10)
LONGEST: Final = timedelta(hours=1)
# The earliest last day whose end the owner hasn't heard of; written by founders_brain_review.
ENDS: Final = "founders_brain_ends"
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


async def _sitting(
    db: AsyncSession, row: LeadDeskSettings, state: dict[str, Any], now: datetime
) -> list[BrainAlert] | None:
    """The notice of the sitting that waits, when it is over; None while it goes on."""
    from ac_platform.lead_desk.store import person_name

    pending = state["pending"]
    since, last = _when(pending.get("since")), _when(pending.get("last"))
    on = bool(row.config.get(FLAG))
    if on and since and last and now - last < QUIET and now - since < LONGEST:
        return None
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
    told = await _told(db, row.tenant_id, set(writers)) if on and questions and writers else []
    state.pop("pending")
    if not told:
        return []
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
    state["recent"] = [
        *state["recent"],
        {"people": [str(person) for person in told], "body": body, "at": now.isoformat()},
    ]
    return list((await _phones(db, row.tenant_id, told)).values())


async def collect(db: AsyncSession, now: datetime) -> list[BrainAlert]:
    """The sittings that are over, their bell lines written, and the questions and answers
    that wait for a push; the pushes are returned (the caller commits, then sends)."""
    from ac_platform.lead_desk.task_given import _daytime

    out: list[BrainAlert] = []
    config = LeadDeskSettings.config
    rows = await db.scalars(
        select(LeadDeskSettings)
        .where(
            or_(
                config[(KEY, "pending", "last")].as_string().is_not(None),
                config[(KEY, "calls", "asked")].as_string().is_not(None),
                config[(KEY, "calls", "answered")].as_string().is_not(None),
                config[ENDS].as_string() < now.astimezone(IST).date().isoformat(),
            )
        )
        .order_by(LeadDeskSettings.tenant_id)
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    for row in rows.all():
        before = _state(row.config)
        state = {**before, "recent": _fresh(before, now)}
        if isinstance(state.get("pending"), Mapping):
            out.extend(await _sitting(db, row, state, now) or [])
        if isinstance(state.get("calls"), Mapping):
            if not row.config.get(FLAG):
                state.pop("calls")
            elif _daytime(row.config, now):
                out.extend(await _call(db, row.tenant_id, state, now))
        await _ended(db, row, now)
        if any(state.get(part) != before.get(part) for part in ("pending", "calls")):
            row.config = {**row.config, KEY: state}
    await db.flush()
    return out


async def _ended(db: AsyncSession, row: LeadDeskSettings, now: datetime) -> None:
    """One line to the owner the day after a last day; then the next one is waited for."""
    today = now.astimezone(IST).date()
    told = row.config.get(ENDS)
    if not isinstance(told, str) or told >= today.isoformat():
        return
    known: list[tuple[Kept | Own, str]] = [
        *(
            (one, BY_ID[key].text)
            for key, one in (await kept(db, row.tenant_id, private=True, ended=True)).items()
            if key in BY_ID
        ),
        *((one, one.question) for one in await own(db, row.tenant_id, private=True, ended=True)),
    ]
    # An owner-only one is counted, never named.
    days = [
        (one.last_day, "" if one.owner_only else words)
        for one, words in known
        if one.last_day is not None
    ]
    over = [words for day, words in days if told <= day.isoformat() < today.isoformat()]
    ahead = [day.isoformat() for day, _ in days if day >= today]
    row.config = {
        **{key: value for key, value in row.config.items() if key != ENDS},
        **({ENDS: min(ahead)} if ahead else {}),
    }
    if not over or not row.config.get(FLAG):
        return
    if len(over) == 1:
        title = "An answer had its last day"
        body = f"{over[0]}\nUpdate it or remove it." if over[0] else "Update it or remove it."
    else:
        title, body = f"{len(over)} answers had their last day", "Update them or remove them."
    for person in await owners(db, row.tenant_id):
        await tell(
            db,
            row.tenant_id,
            person,
            f"ended:{row.tenant_id}:{today.isoformat()}",
            title,
            body,
            YES_HREF,
            now,
        )


async def members(db: AsyncSession, tenant: UUID) -> dict[UUID, str]:
    """Everyone active in the workspace, with their role."""
    rows = await db.execute(
        select(Membership.person_id, Membership.role).where(
            Membership.tenant_id == tenant,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    return {person: str(role) for person, role in rows.tuples()}


async def owners(db: AsyncSession, tenant: UUID) -> list[UUID]:
    return [person for person, role in (await members(db, tenant)).items() if role == "owner"]


async def tell(
    db: AsyncSession,
    tenant: UUID,
    person: UUID,
    key: str,
    title: str,
    body: str,
    href: str,
    now: datetime,
) -> None:
    """One bell line for one person, once for its key."""
    await db.execute(
        insert(Notification)
        .values(
            id=uuid4(),
            person_id=person,
            tenant_id=tenant,
            kind=STORED_KIND,
            dedupe_key=f"{DEDUPE}{key}",
            title=title[:200],
            body=body[:1000],
            href=href,
            urgent=False,
            created_at=now,
        )
        .on_conflict_do_nothing(index_elements=["person_id", "dedupe_key"])
    )


def _fresh(state: Mapping[str, Any], now: datetime) -> list[Any]:
    """The notices of the last few minutes, whose words the phones may still read."""
    before = state.get("recent")
    return [
        entry
        for entry in (before if isinstance(before, list) else [])
        if isinstance(entry, Mapping)
        and (at := _when(entry.get("at"))) is not None
        and now - at <= WORDS_NOW
    ]


async def _phones(db: AsyncSession, tenant: UUID, people: Sequence[UUID]) -> dict[UUID, BrainAlert]:
    phones: dict[UUID, BrainAlert] = {}
    for person, token in (
        await db.execute(
            select(LeadDevice.person_id, LeadDevice.token).where(
                LeadDevice.tenant_id == tenant, LeadDevice.person_id.in_(people)
            )
        )
    ).tuples():
        phones.setdefault(person, BrainAlert(tenant, person)).tokens.append(token)
    return phones


async def _calls(db: AsyncSession, tenant: UUID) -> tuple[LeadDeskSettings, dict[str, Any]] | None:
    row = await db.get(LeadDeskSettings, tenant, with_for_update=True, populate_existing=True)
    if row is None or not row.config.get(FLAG):
        return None
    raw = _state(row.config).get("calls")
    return row, dict(raw) if isinstance(raw, Mapping) else {}


async def _teachers(db: AsyncSession, tenant: UUID) -> list[UUID]:
    people = await db.scalars(
        select(Membership.person_id)
        .where(
            Membership.tenant_id == tenant,
            Membership.status == "active",
            Membership.ended_at.is_(None),
            Membership.role.in_(roles_with("org.manage")),
        )
        .distinct()
    )
    return list(people)


async def asked(db: AsyncSession, tenant: UUID, now: datetime) -> None:
    """The team asked something: the owner and admins hear of it, the first time in a day."""
    found = await _calls(db, tenant)
    people = await _teachers(db, tenant)
    day = now.astimezone(IST).date().isoformat()
    if found is None or not people or found[1].get("asked_day") == day:
        return
    row, calls = found
    await db.execute(
        insert(Notification)
        .values(
            [
                {
                    "id": uuid4(),
                    "person_id": person,
                    "tenant_id": tenant,
                    "kind": STORED_KIND,
                    "dedupe_key": f"{DEDUPE}asked:{tenant}:{day}",
                    "title": "Your team asked you something",
                    "body": "Answer once. Everyone who asked gets it.",
                    "href": ASKS_HREF,
                    "urgent": False,
                    "created_at": now,
                }
                for person in people
            ]
        )
        .on_conflict_do_nothing(index_elements=["person_id", "dedupe_key"])
    )
    calls |= {"asked_day": day, "asked": True}
    row.config = {**row.config, KEY: {**_state(row.config), "calls": calls}}
    await db.flush()


async def answered(
    db: AsyncSession, tenant: UUID, by: str, asked_by: Mapping[UUID, str], now: datetime
) -> None:
    """The founder answered: whoever asked, with their own question, hears of it."""
    found = await _calls(db, tenant)
    here = set(await _told(db, tenant, set()))
    asked_by = {person: question for person, question in asked_by.items() if person in here}
    if found is None or not asked_by:
        return
    row, calls = found
    for person, question in asked_by.items():
        db.add(
            Notification(
                id=uuid4(),
                person_id=person,
                tenant_id=tenant,
                kind=STORED_KIND,
                dedupe_key=f"{DEDUPE}answer:{uuid4()}",
                title=f"{by} answered you"[:200],
                body=question[:1000],
                href=HREF,
                urgent=False,
                created_at=now,
            )
        )
    raw = calls.get("answered")
    waiting = {key: _texts(value) for key, value in raw.items()} if isinstance(raw, dict) else {}
    for person in asked_by:
        waiting[str(person)] = [*waiting.get(str(person), []), by][-20:]
    row.config = {
        **row.config,
        KEY: {**_state(row.config), "calls": {**calls, "answered": waiting}},
    }
    await db.flush()


async def _call(
    db: AsyncSession, tenant: UUID, state: dict[str, Any], now: datetime
) -> list[BrainAlert]:
    """The pushes for questions and answers that wait, their words kept for the phones."""
    from ac_platform.ask_dipak import founders_brain_asks

    calls = dict(state["calls"])
    said: dict[UUID, tuple[str, str, str]] = {}
    if calls.pop("asked", None):
        waiting = sum(1 for one in await founders_brain_asks.kept(db, tenant) if one.open)
        if waiting:
            body = "1 question waits for you." if waiting == 1 else f"{waiting} questions wait."
            for person in await _teachers(db, tenant):
                said[person] = ("Your team asked you something", body, ASKS_HREF)
    raw = calls.pop("answered", None)
    here = {str(person) for person in await _told(db, tenant, set())}
    for key, by in raw.items() if isinstance(raw, Mapping) else ():
        people = _texts(by)
        if key not in here or not people:
            continue
        name = people[0] if len(set(people)) == 1 else "Your founder"
        count = len(people)
        said[UUID(key)] = (
            f"{name} answered you",
            "Your answer is here." if count == 1 else f"{count} answers are here.",
            HREF,
        )
    state["calls"] = calls
    state["recent"] = [
        *state["recent"],
        *(
            {
                "people": [str(person)],
                "title": title,
                "body": body,
                "url": url,
                "at": now.isoformat(),
            }
            for person, (title, body, url) in said.items()
        ),
    ]
    return list((await _phones(db, tenant, list(said))).values()) if said else []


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
            title, url = entry.get("title"), entry.get("url")
            return AlertText(
                title=title if isinstance(title, str) else TITLE,
                body=body[:240],
                lead_id=None,
                url=ASKS_HREF if url == ASKS_HREF else HREF,
            ), at
    return None
