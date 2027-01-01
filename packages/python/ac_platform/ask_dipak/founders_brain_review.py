"""The yes to an answer (a customer's founder, 26 Dec 2026; owner's order, 27 Dec 2026).

A company that trains its sellers from the brain switches this on (its owner does, under
``seller_path`` in the Lead Desk settings). From then on an answer reaches the team, practice
and the AI only after a yes: the owner's, or that of an admin the owner picked. What they save
themselves is approved by that. What anybody else writes, and whatever comes from a file, is a
draft first. A live answer stays as it is until its change has its yes. Without the switch
everything here is as it was: an answer is live when it is saved.

A draft is kept in the brain's store under ``DRAFT_PREFIX``, always behind the entry nobody
holds, so no reader of answers and no search ever meets it. A yes is given to the words
somebody saw (``seen``): when they changed meanwhile, it is not taken.

An answer that was live before the switch stays live; it has no yes yet and waits here with the
drafts, and the training path leaves it out until it has one.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import founders_brain as brain
from ac_platform.ask_dipak import founders_brain_asks as asks
from ac_platform.ask_dipak.founders_brain_match import in_parts
from ac_platform.ask_dipak.founders_brain_notice import ENDS
from ac_platform.knowledge.models import (
    KnowledgeChunk,
    KnowledgeSource,
    KnowledgeSourceVersion,
)
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.say import clash
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import can, roles_with

KEY: Final = "seller_path"
DRAFT_PREFIX: Final = "founders-brain-draft:"
DRAFT_KIND: Final = "founder_draft"
MOST_AT_ONCE: Final = 100


class Stale(RuntimeError):
    """The words changed since they were looked at."""


class Over(ValueError):
    """The last day lies behind us."""


# ----- the switch, and who may say yes ---------------------------------------------------------


async def config(db: AsyncSession, tenant: UUID) -> dict[str, Any]:
    row = await db.get(LeadDeskSettings, tenant)
    found = (row.config if row else {}).get(KEY)
    return dict(found) if isinstance(found, Mapping) else {}


async def change(db: AsyncSession, tenant: UUID, part: Mapping[str, Any]) -> dict[str, Any]:
    """Keeps a part of what the owner chose here, merged under the row's lock."""
    row = await db.get(LeadDeskSettings, tenant, with_for_update=True, populate_existing=True)
    if row is None:
        row = LeadDeskSettings(tenant_id=tenant, revision=0, config={})
        db.add(row)
    found = (row.config or {}).get(KEY)
    after = {**(found if isinstance(found, Mapping) else {}), **part}
    row.config = {**(row.config or {}), KEY: after}
    await db.flush()
    return after


async def is_on(db: AsyncSession, tenant: UUID) -> bool:
    return await brain.enabled(db, tenant) and (await config(db, tenant)).get("on") is True


async def role_of(db: AsyncSession, tenant: UUID, person: UUID) -> str | None:
    role: str | None = await db.scalar(
        select(Membership.role).where(
            Membership.tenant_id == tenant,
            Membership.person_id == person,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    return role


def _picked(chosen: Mapping[str, Any]) -> set[str]:
    found = chosen.get("approvers")
    return {str(one) for one in found} if isinstance(found, list) else set()


@dataclass(frozen=True, slots=True)
class Gate:
    """What becomes of what this person saves: live at once (``on`` False), live with their
    yes (``approval``), or a draft."""

    on: bool = False
    person: UUID | None = None
    approval: brain.Approval | None = None

    @property
    def drafts(self) -> bool:
        return self.on and self.approval is None


OPEN_GATE: Final = Gate()


async def gate(db: AsyncSession, tenant: UUID, person: UUID, now: datetime) -> Gate:
    """The owner always approves; an admin only where the owner picked them, for as long as
    they are an admin here."""
    if not await is_on(db, tenant):
        return OPEN_GATE
    role = await role_of(db, tenant, person)
    yes = role == "owner" or (
        can(role, "org.manage") and str(person) in _picked(await config(db, tenant))
    )
    return Gate(True, person, brain.Approval(person, now) if yes else None)


async def approvers(db: AsyncSession, tenant: UUID) -> list[dict[str, Any]]:
    """The admins of the company, and which of them may say yes."""
    rows = (
        await db.execute(
            select(Membership.person_id, Membership.role).where(
                Membership.tenant_id == tenant,
                Membership.status == "active",
                Membership.ended_at.is_(None),
                Membership.role.in_(roles_with("org.manage")),
                Membership.role != "owner",
            )
        )
    ).tuples()
    people = [person for person, _ in rows]
    who = await asks.names(db, set(people))
    picked = _picked(await config(db, tenant))
    return sorted(
        (
            {"id": str(person), "name": who.get(person, "A teammate"), "on": str(person) in picked}
            for person in people
        ),
        key=lambda one: str(one["name"]).lower(),
    )


async def pick(db: AsyncSession, tenant: UUID, people: Iterable[UUID]) -> None:
    """The owner chooses which admins may say yes in his place."""
    known = {one["id"] for one in await approvers(db, tenant)}
    wanted = [str(person) for person in dict.fromkeys(people)]
    if not known.issuperset(wanted):
        raise KeyError("approver")
    await change(db, tenant, {"approvers": wanted})


# ----- drafts -----------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Draft:
    """Words that wait for a yes. ``key`` is the interview's question, or ``own:<id>``."""

    key: str
    question: str
    topic: str
    answer: str
    owner_only: bool
    last_day: date | None = None
    by: UUID | None = None
    at: datetime = datetime.min.replace(tzinfo=UTC)
    # Whether it came from a file, and which one it names.
    imported: bool = False
    language: str = ""
    source: str = ""
    seen: str = ""

    @property
    def kind(self) -> str:
        return "own" if self.key.startswith("own:") else "asked"

    @property
    def id(self) -> str:
        return self.key.removeprefix("own:")

    def says(self) -> tuple[Any, ...]:
        """What a yes is given to."""
        return (
            self.question,
            self.topic,
            self.answer,
            self.owner_only,
            self.last_day,
            self.language,
            self.source,
        )


def _read(key: str, passages: Mapping[int, str], seen: str) -> Draft:
    noted = json.loads(passages[brain.NOTED])
    question, _, answer = passages[brain.CLOSED].partition("\n\n")
    return Draft(
        key=key,
        question=question,
        topic=noted["topic"],
        answer=answer,
        owner_only=noted["owner_only"],
        last_day=date.fromisoformat(noted["last_day"]) if noted["last_day"] else None,
        by=UUID(noted["by"]) if noted["by"] else None,
        at=datetime.fromisoformat(noted["at"]),
        imported=noted["imported"],
        language=noted["language"],
        source=noted["source"],
        seen=seen,
    )


async def drafts(db: AsyncSession, tenant: UUID) -> dict[str, Draft]:
    """Everything that waits, by key, the newest first."""
    return {
        key: _read(key, passages, version.id.hex)
        for key, passages, version in await brain._active(db, tenant, DRAFT_PREFIX)
    }


async def left_out(db: AsyncSession, tenant: UUID) -> dict[str, Draft]:
    """The last words of the drafts that no longer wait: left out, or approved."""
    rows = await db.execute(
        select(KnowledgeSource.source_key, KnowledgeChunk.ordinal, KnowledgeChunk.passage)
        .join(KnowledgeSourceVersion, KnowledgeSourceVersion.source_id == KnowledgeSource.id)
        .join(KnowledgeChunk, KnowledgeChunk.source_version_id == KnowledgeSourceVersion.id)
        .where(
            KnowledgeSource.tenant_id == tenant,
            KnowledgeSource.source_kind == DRAFT_KIND,
            KnowledgeSourceVersion.status == "withdrawn",
        )
        .order_by(KnowledgeSourceVersion.version_no)
    )
    found: dict[str, dict[int, str]] = {}
    for key, ordinal, passage in rows:
        found.setdefault(key.removeprefix(DRAFT_PREFIX), {})[ordinal] = passage
    return {key: _read(key, passages, "") for key, passages in found.items()}


async def put(db: AsyncSession, tenant: UUID, draft: Draft) -> bool:
    """Keeps a draft in place of the one that waited. False when it says the same."""
    if draft.kind == "asked":
        guide = brain.BY_ID[draft.id]
        draft = replace(draft, question=guide.text, topic=guide.part)
    question = brain._clean(draft.question, brain.MAX_QUESTION, "question", line=True)
    answer = brain._clean(draft.answer, brain.MAX_ANSWER, "answer")
    topic = " ".join(draft.topic.replace("\x00", "").split())
    if draft.kind == "own" and len(topic) > brain.MAX_TOPIC:
        raise ValueError("topic")
    if draft.last_day and draft.last_day < brain.today():
        raise Over("last_day")
    draft = replace(draft, question=question, answer=answer, topic=topic)
    before = (await drafts(db, tenant)).get(draft.key)
    if before is not None and before.says() == draft.says():
        return False
    noted = {
        "topic": topic,
        "owner_only": draft.owner_only,
        "last_day": draft.last_day.isoformat() if draft.last_day else "",
        "by": str(draft.by) if draft.by else "",
        "at": draft.at.isoformat(),
        "imported": draft.imported,
        "language": draft.language,
        "source": draft.source,
    }
    await brain._write(
        db,
        tenant,
        f"{DRAFT_PREFIX}{draft.key}",
        {
            brain.CLOSED: f"{question}\n\n{answer}",
            brain.NOTED: json.dumps(noted, ensure_ascii=False, sort_keys=True),
        },
        # The source's own line never changes and is open: it holds none of the words.
        title="An answer that waits for a yes",
        locator=f"founders-brain/draft/{draft.key}",
        kind=DRAFT_KIND,
        backdated=timedelta(hours=1),
    )
    return True


async def drop(db: AsyncSession, tenant: UUID, key: str) -> None:
    """Nothing waits under this key any more."""
    await brain._withdraw(db, tenant, f"{DRAFT_PREFIX}{key}")


async def ends(db: AsyncSession, tenant: UUID, last_day: date | None) -> None:
    """Remembers when the owner has to hear that an answer had its last day."""
    if last_day is None:
        return
    row = await db.get(LeadDeskSettings, tenant, with_for_update=True, populate_existing=True)
    if row is None:
        return
    first = min(str(row.config.get(ENDS) or "9999-12-31"), last_day.isoformat())
    if row.config.get(ENDS) != first:
        row.config = {**row.config, ENDS: first}
        await db.flush()


def _shaped(key: str, one: brain.Kept | brain.Own) -> Draft:
    """An answer that stands, in a draft's shape."""
    if isinstance(one, brain.Own):
        question, topic, answer, imported = one.question, one.topic, one.answer, one.imported
        language, source = one.language, one.source
    else:
        guide = brain.BY_ID[key]
        question, topic, answer, imported = guide.text, guide.part, one.text, False
        language = source = ""
    return Draft(
        key,
        question,
        topic,
        answer,
        one.owner_only,
        one.last_day,
        one.approval.by if one.approval else None,
        one.at,
        imported,
        language,
        source,
        one.version,
    )


async def _live(db: AsyncSession, tenant: UUID, key: str) -> Draft | None:
    """The answer that stands under a key, in a draft's shape; ``seen`` is its version."""
    found = (await standing(db, tenant)).get(key)
    return None if found is None else _shaped(key, found)


async def held_back(
    db: AsyncSession,
    tenant: UUID,
    gate: Gate,
    key: str,
    *,
    answer: str,
    question: str = "",
    owner_only: bool | None = None,
) -> Gate:
    """The gate for these very words: words that name another price than an approved answer
    wait, also the owner's own (lead_desk/say/clash.py)."""
    if not gate.on or gate.drafts or owner_only:
        return gate
    if not key.startswith("own:"):
        question = brain.BY_ID[key].text
    if not await clash.beside(await clash.live(db, tenant), key, question, answer):
        return gate
    standing = await _live(db, tenant, key)
    if standing is not None and (
        (owner_only is None and standing.owner_only)
        or (standing.question, standing.answer) == (question, answer)
    ):
        return gate
    return replace(gate, approval=None)


async def keep(
    db: AsyncSession,
    tenant: UUID,
    gate: Gate,
    key: str,
    *,
    answer: str,
    question: str = "",
    topic: str = "",
    owner_only: bool | None = None,
    last_day: Any = brain.AS_IT_IS,
    language: str = "",
    source: str = "",
    imported: bool = False,
    both: bool = False,
) -> bool:
    """Saves an answer the way this person's saves go: live, or as a draft. Whether anything
    changed. ``both``: another price somewhere was looked at already."""
    if isinstance(last_day, date) and last_day < brain.today():
        raise Over("last_day")
    if not both:
        gate = await held_back(
            db, tenant, gate, key, answer=answer, question=question, owner_only=owner_only
        )
    if gate.drafts:
        standing = await _live(db, tenant, key)
        if last_day is brain.AS_IT_IS:
            last_day = standing.last_day if standing else None
            last_day = last_day if last_day and last_day >= brain.today() else None
        if owner_only is None:
            owner_only = standing is not None and standing.owner_only
        draft = Draft(
            key,
            question,
            topic,
            answer,
            owner_only,
            last_day,
            gate.person,
            datetime.now(UTC),
            imported,
            language,
            source,
        )
        return await put(db, tenant, draft)
    if key.startswith("own:"):
        changed = await brain.save_own(
            db,
            tenant,
            key.removeprefix("own:"),
            question=question,
            answer=answer,
            topic=topic,
            owner_only=bool(owner_only),
            language=language,
            source=source,
            imported=imported,
            approval=gate.approval,
            last_day=last_day,
        )
    else:
        changed = await brain.save(
            db, tenant, key, answer, owner_only, approval=gate.approval, last_day=last_day
        )
    if gate.on:
        # The approver's own words take the place of a draft that waited for them.
        await drop(db, tenant, key)
        await ends(db, tenant, last_day if isinstance(last_day, date) else None)
        if changed:
            from ac_platform.ask_dipak import seller_path

            await seller_path.rests(db, tenant, key, datetime.now(UTC))
    return changed


@dataclass(frozen=True, slots=True)
class Approved:
    key: str
    changed: bool
    owner_only: bool
    # The question somebody asked that is answered with this yes.
    ask: asks.Ask | None = None


async def approve(
    db: AsyncSession,
    tenant: UUID,
    yes: brain.Approval,
    key: str,
    seen: str,
    words: Mapping[str, Any] | None = None,
    both: bool = False,
) -> Approved:
    """A yes to a draft, or to an answer that was live before yeses were needed; ``words`` are
    what the approver changed in it first. KeyError when nothing waits there, clash.Clash when
    another answer names a different price, unless ``both`` are right."""
    await brain.lock(db, tenant)
    waiting = (await drafts(db, tenant)).get(key)
    found = waiting or await _live(db, tenant, key)
    if found is None:
        raise KeyError(key)
    live = await clash.live(db, tenant)
    # One that has its yes comes back only beside another price.
    if (
        waiting is None
        and found.by is not None
        and not await clash.beside(live, key, found.question, found.answer)
    ):
        raise KeyError(key)
    if found.seen != seen:
        raise Stale(key)
    after = replace(found, **dict(words or {}))
    if found.kind == "asked":
        after = replace(after, question=found.question, topic=found.topic)
    others = [] if after.owner_only else await clash.beside(live, key, after.question, after.answer)
    if others and not both:
        raise clash.Clash(key)
    if others:
        await clash.settle(db, tenant, key, after.question, after.answer, others)
    changed = await keep(
        db,
        tenant,
        Gate(True, yes.by, yes),
        key,
        question=after.question,
        answer=after.answer,
        topic=after.topic,
        owner_only=after.owner_only,
        last_day=after.last_day,
        language=after.language,
        source=after.source,
        # Changed on the way: a later file leaves these words alone.
        imported=found.imported and after.says() == found.says(),
        both=True,
    )
    ask = None
    if waiting is not None and found.kind == "own" and not after.owner_only:
        ask = await asks.settle(db, tenant, found.id, yes.by, yes.at)
    return Approved(key, changed, after.owner_only, ask)


async def leave_out(db: AsyncSession, tenant: UUID, key: str, seen: str) -> None:
    """The draft is not used; without one, the answer that stands is put away. Both stay in
    the store and are shown nowhere."""
    await brain.lock(db, tenant)
    waiting = (await drafts(db, tenant)).get(key)
    found = waiting or await _live(db, tenant, key)
    if found is None:
        raise KeyError(key)
    if found.seen != seen:
        raise Stale(key)
    prefix = (
        DRAFT_PREFIX if waiting else brain.OWN_PREFIX if found.kind == "own" else brain.KEY_PREFIX
    )
    await brain._withdraw(db, tenant, f"{prefix}{key if waiting else found.id}")


# ----- what the screen reads --------------------------------------------------------------------


async def standing(db: AsyncSession, tenant: UUID) -> dict[str, brain.Kept | brain.Own]:
    """Every answer of the company, ended and owner-only ones too, by key."""
    found: dict[str, brain.Kept | brain.Own] = {}
    for qid, kept in (await brain.kept(db, tenant, private=True, ended=True)).items():
        if qid in brain.BY_ID:
            found[qid] = kept
    for one in await brain.own(db, tenant, private=True, ended=True):
        found[f"own:{one.id}"] = one
    return found


def _waits(known: Mapping[str, Any], waiting: Mapping[str, Draft]) -> list[str]:
    """The keys that wait for a yes: drafts, then live answers that never had one."""
    return [
        *waiting,
        *(key for key, one in known.items() if key not in waiting and one.approval is None),
    ]


async def summary(db: AsyncSession, tenant: UUID, gate: Gate) -> dict[str, Any]:
    """What the brain's own page needs: how much waits, and beside each answer who said yes to
    it, when, and its last day. For owners and admins only."""
    known, waiting = await standing(db, tenant), await drafts(db, tenant)
    waits = set(_waits(known, waiting))
    waits.update(fact.key for fact, _ in await clash.twice(await clash.live(db, tenant)))
    who = await asks.names(db, {one.approval.by for one in known.values() if one.approval})
    return {
        "approves": not gate.drafts,
        "owner": gate.person is not None and await role_of(db, tenant, gate.person) == "owner",
        "waiting": len(waits),
        "drafts": len(waiting),
        "ended": sum(one.ended for one in known.values()),
        "facts": {
            key: {
                "by": who.get(one.approval.by, "A teammate") if one.approval else None,
                "at": one.approval.at.isoformat() if one.approval else None,
                "last_day": one.last_day.isoformat() if one.last_day else None,
                "ended": one.ended,
                "seen": one.version,
                "draft": key in waiting,
            }
            for key, one in known.items()
        },
    }


async def queue(db: AsyncSession, tenant: UUID) -> list[dict[str, Any]]:
    """What waits, card by card: the words, who wrote them, and the answer they would replace."""
    known, waiting = await standing(db, tenant), await drafts(db, tenant)
    live = await clash.live(db, tenant)
    waits = _waits(known, waiting)
    twice = [fact.key for fact, _ in await clash.twice(live) if fact.key not in waits]
    who = await asks.names(
        db,
        {one.by for one in waiting.values() if one.by}
        | {fact.approved_by for fact in live.facts.values()},
    )
    out: list[dict[str, Any]] = []
    for key in [*waits, *twice]:
        old, draft = known.get(key), waiting.get(key)
        found = draft or _shaped(key, known[key])
        beside = (
            [] if found.owner_only else await clash.beside(live, key, found.question, found.answer)
        )
        out.append(
            {
                "key": key,
                "kind": found.kind,
                "topic": found.topic,
                "question": found.question,
                "answer": found.answer,
                "owner_only": found.owner_only,
                "last_day": found.last_day.isoformat() if found.last_day else None,
                "by": who.get(found.by) if draft and found.by else None,
                "file": found.imported,
                "at": found.at.isoformat(),
                "seen": found.seen,
                # Live already, from before yeses were needed.
                "live": draft is None,
                "old": None
                if draft is None or old is None
                else {
                    "answer": old.answer if isinstance(old, brain.Own) else old.text,
                    "owner_only": old.owner_only,
                    "last_day": old.last_day.isoformat() if old.last_day else None,
                    "ended": old.ended,
                },
                # Approved answers that name another price for the same thing.
                **(
                    {
                        "beside": [
                            {
                                "key": one.key,
                                "seen": known[one.key].version,
                                "question": one.question,
                                "answer": one.answer,
                                "by": who.get(one.approved_by, "A teammate"),
                                "at": one.approved_at.isoformat(),
                            }
                            for one in beside
                        ]
                    }
                    if beside
                    else {}
                ),
            }
        )
    # The company's numbered days in their order, however they came in.
    return in_parts(out, lambda one: str(one["topic"]), lambda one: str(one["question"]))
