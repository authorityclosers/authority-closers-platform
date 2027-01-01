"""Saying what a list is for, its word, and who may open it (owners, admins, managers).

``purposes.py`` reads the answer; this is the only place that writes it: the company's
settings (``lead_desk_settings.config["lists"]``), where only lists that are not sales are
written. The first list is always Sales, because every lead no other list takes lands there.

A change of purpose says first how many people leave or join the sales numbers, and how much
won money goes with them, and is made only when the caller repeats both. A list that is not
sales has no Won, Hot or Junk stage, so a sales list that becomes one also takes its new
stages, and each of its people goes to the stage picked for theirs. All of it is one job with
Undo for 48 hours (``list_moves.py``). Nothing is ever deleted: earlier stages stay, archived.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import replace
from typing import TYPE_CHECKING, Any, Final, Literal, get_args
from uuid import UUID

from pydantic import Field
from sqlalchemy import func, select

from ac_platform.audit.service import AuditRepository
from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.contracts import BulkJob, Model
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import pipelines
from ac_platform.lead_desk.journey.model import Journey, JourneyError, Stage
from ac_platform.lead_desk.journey.templates import list_template
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadJourneyVersion
from ac_platform.lead_desk.older_leads import META_TEST_LEAD
from ac_platform.tenancy.models import Membership

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

Purpose = Literal["sales", "partners", "suppliers", "experts", "other"]
PURPOSES: Final[tuple[str, ...]] = get_args(Purpose)
KEY: Final = "lists"
# A website form's own field that names a list.
FORM_FIELD: Final = "list"
CHANGED: Final = "lead_desk.list.changed"
RESOURCE: Final = "lead_desk.list"
MAX_WORD: Final = 20
MAX_PEOPLE: Final = 200
# More than this in one list: move them to a new list in parts instead.
MAX_INSIDE: Final = 10_000
WORDS: Final[dict[str, str]] = {
    "partners": "creator",
    "suppliers": "supplier",
    "experts": "expert",
    "other": "contact",
}
PURPOSE_NAMES: Final[dict[str, str]] = {
    "sales": "Sales",
    "partners": "Partners",
    "suppliers": "Suppliers",
    "experts": "Experts",
    "other": "Something else",
}


class OwnerWithout(Model):
    person_id: UUID
    name: str
    leads: int


class StageChoice(Model):
    key: str
    label: str
    kind: str


class StageRow(Model):
    """The people of one of today's stages, and where they go."""

    key: str
    from_pipeline: str
    from_step: str
    label: str
    count: int
    to: str
    choices: tuple[str, ...]
    # Only our letter went out and nothing came back: they start as Asked, not Talking.
    no_reply: bool = Field(default=False, exclude_if=lambda v: not v)


class PurposePreview(Model):
    """What changing a list's purpose does, before it is done."""

    key: str
    purpose: str
    was: str
    # How many people leave (``joins`` false) or join the sales numbers.
    people: int
    joins: bool
    won: int
    amount: int
    owners_without_access: tuple[OwnerWithout, ...]
    # Its stages change with it: where each of today's stages goes. ``new_stages`` false:
    # only offered (send ``places`` to take them).
    new_stages: bool
    stages_to_map: tuple[StageRow, ...]
    targets: tuple[StageChoice, ...]


# ----- reading ---------------------------------------------------------------------------


async def config_of(desk: LeadDesk) -> dict[str, Any]:
    return (await desk.settings())[1]


async def opened(
    desk: LeadDesk, found: Sequence[pipelines.Pipeline]
) -> tuple[pipelines.Pipeline, ...]:
    """The lists among these the person may open."""
    config = await config_of(desk)
    return tuple(
        item
        for item in found
        if purposes.may_open(
            config,
            item.key,
            manages=desk.viewer.can_manage,
            person_id=desk.viewer.person_id,
        )
    )


def named(found: Iterable[pipelines.Pipeline], text: str) -> pipelines.Pipeline | None:
    """The list a program or a form names, by its key or its name in any case."""
    wanted = " ".join(text.split()).casefold()
    lists = tuple(found)
    return next((item for item in lists if item.key.casefold() == wanted), None) or next(
        (item for item in lists if item.name.casefold() == wanted), None
    )


async def from_form(desk: LeadDesk, record: Mapping[str, Any]) -> str | None:
    """The list a website form asks for in its own field ``list``, when it is one of the
    company's lists that are not sales; None: wherever this source's leads go. A form with
    a field of that name at a company with no such list is as it was."""
    text = next(
        (
            value
            for name, value in record.items()
            if str(name).strip().casefold() == FORM_FIELD and isinstance(value, str)
        ),
        None,
    )
    if not text or not text.strip():
        return None
    rules = purposes.read(await config_of(desk))
    if not rules:
        return None
    item = named(await desk._pipeline_list(), text)
    if item is None or item.key not in rules:
        return None
    try:
        return (await desk._pipeline(item.key)).key
    except DeskError:
        return None  # A list this source can't file in: the lead is kept, where it always went.


async def for_import(desk: LeadDesk, key: str | None) -> str | None:
    """The list a file's people go to, when this person may open it: the one picked, else
    None when it is Sales, as before."""
    rules = purposes.read(await config_of(desk))
    if not rules:
        return key
    lists = await desk._pipeline_list()
    goes = key if key is not None else pipelines.route(lists, "csv")
    if goes not in {item.key for item in await opened(desk, lists)}:
        raise DeskError(
            422,
            "That list isn't there any more." if key is not None else "Pick the list they go to.",
        )
    return goes if goes in rules else key


async def opens(desk: LeadDesk, person_id: UUID) -> Callable[[Lead], bool]:
    """Whether this teammate may open the list a lead is in."""
    from ac_platform.lead_desk.store import MANAGERS

    config = await config_of(desk)
    if not purposes.read(config):
        return lambda lead: True
    role = await desk.db.scalar(
        select(Membership.role).where(
            Membership.tenant_id == desk.tenant_id,
            Membership.person_id == person_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    return lambda lead: purposes.may_open(
        config, lead.pipeline_key, manages=role in MANAGERS, person_id=person_id
    )


async def owners_without(
    desk: LeadDesk, key: str, owners: Mapping[UUID, int], *, people: Iterable[UUID] | None = None
) -> tuple[OwnerWithout, ...]:
    """The owners of these people who couldn't open the list they would be in, with how many
    they have. Somebody who left the company is not asked about: their leads stay theirs.
    ``people``: who may open it, when that is about to be set."""
    from ac_platform.lead_desk.store import MANAGERS

    config = await config_of(desk)
    rule = purposes.read(config).get(key)
    if not owners or (rule is None and people is None):
        return ()
    allowed = frozenset(people) if people is not None else rule.people if rule else frozenset()
    members = (
        await desk.db.execute(
            select(Membership.person_id, Membership.role).where(
                Membership.tenant_id == desk.tenant_id,
                Membership.person_id.in_(list(owners)),
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
    ).tuples()
    shut = [
        person_id
        for person_id, role in members
        if role not in MANAGERS and person_id not in allowed
    ]
    names = await desk._names(shut)
    return tuple(
        sorted(
            (
                OwnerWithout(person_id=one, name=names.get(one, "A teammate"), leads=owners[one])
                for one in shut
            ),
            key=lambda item: (-item.leads, item.name.casefold()),
        )
    )


def _entry(config: Mapping[str, Any], key: str) -> dict[str, Any] | None:
    lists = config.get(KEY)
    item = lists.get(key) if isinstance(lists, Mapping) else None
    return dict(item) if isinstance(item, Mapping) else None


def _write(row: LeadDeskSettings, desk: LeadDesk, key: str, entry: dict[str, Any] | None) -> None:
    """One list's entry, beside everything else in the settings; None: back to Sales."""
    config = dict(row.config or {})
    current = config.get(KEY)
    lists = dict(current) if isinstance(current, Mapping) else {}
    if entry is None:
        lists.pop(key, None)
    else:
        lists[key] = entry
    if lists:
        config[KEY] = lists
    else:
        config.pop(KEY, None)
    row.config = config
    row.revision += 1
    row.updated_by_person_id = desk.viewer.person_id
    row.updated_at = desk.now


async def _audit(
    desk: LeadDesk, key: str, before: Mapping[str, Any] | None, after: Mapping[str, Any] | None
) -> None:
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        session_id=desk.viewer.session_id,
        action=CHANGED,
        resource_type=RESOURCE,
        resource_id=key,
        payload={"before": before, "after": after},
        reason="A list's purpose or access changed",
        now=desk.now,
    )


def clean_word(value: Any, purpose: str) -> str:
    word = " ".join(value.split()) if isinstance(value, str) else ""
    if len(word) > MAX_WORD:
        raise DeskError(422, f"Keep the word to {MAX_WORD} letters or fewer.")
    return word or WORDS[purpose]


async def _people(desk: LeadDesk, wanted: Iterable[UUID], kept: Iterable[Any]) -> list[str]:
    """Who may open the list: people of this company. Somebody it already named who has left
    since is dropped without a word; anybody else unknown is refused."""
    ids = list(dict.fromkeys(wanted))
    if len(ids) > MAX_PEOPLE:
        raise DeskError(422, f"Pick {MAX_PEOPLE} people or fewer.")
    if not ids:
        return []
    here = set(
        await desk.db.scalars(
            select(Membership.person_id).where(
                Membership.tenant_id == desk.tenant_id,
                Membership.person_id.in_(ids),
                Membership.status == "active",
                Membership.ended_at.is_(None),
                Membership.role.in_(SALES_XRAY_MEMBER_ROLES),
            )
        )
    )
    before = {str(value) for value in kept}
    if any(one not in here and str(one) not in before for one in ids):
        raise DeskError(422, "Pick people from your team.")
    return [str(one) for one in ids if one in here]


# ----- the stages a purpose needs --------------------------------------------------------


def fits(journey: Journey, purpose: str) -> bool:
    """Whether the list's stages already suit the purpose."""
    if purpose == purposes.SALES:
        return journey.sells
    return all(stage.kind in journeys.LIST_KINDS for stage in journey.live)


def sales_stages(journey: Journey) -> tuple[Stage, ...]:
    """A list that becomes Sales keeps its stages and gets its Won back (the one it had, or
    a new one), so nobody in it moves."""
    old = [stage for stage in journey.stages if stage.kind == "won" and stage.archived]
    names = {stage.label.casefold() for stage in journey.live}
    old = [stage for stage in old if stage.label.casefold() not in names][:1]
    won = replace(old[0], archived=False) if old else Stage("won", "Won", "won", "won")
    rest = [stage for stage in journey.stages if stage.key != won.key]
    at = next(
        (i for i, stage in enumerate(rest) if stage.kind == "lost" and not stage.archived),
        len(rest),
    )
    return journeys.check((*rest[:at], won, *rest[at:]))


def _draft(journey: Journey, purpose: str) -> Journey:
    """The list's stages under this purpose, not saved yet."""
    if purpose == purposes.SALES:
        stages, industry = sales_stages(journey), None
    else:
        profile = list_template(purpose)
        # Its people are placed one by one below, so no stage has to keep its meaning.
        stages = journeys.from_profile(profile, journey, {}, sells=False)
        industry = profile.id
    return Journey(journey.version + 1, industry, stages, pipeline=journey.pipeline)


# ----- preview and change ----------------------------------------------------------------


async def _facts(desk: LeadDesk, key: str) -> tuple[int, int, int, dict[UUID, int]]:
    """The list's people in the sales numbers, its won deals and what they are worth, and
    who owns how many."""
    from ac_platform.lead_desk import list_moves

    here = (Lead.tenant_id == desk.tenant_id, purposes.shown(desk.tenant_id, key))
    real = (
        ()
        if await list_moves.practice(desk)
        else (Lead.test_data.is_(False), Lead.name.not_like(META_TEST_LEAD))
    )
    people = int(
        await desk.db.scalar(
            select(func.count()).select_from(Lead).where(*here, *real, Lead.binned_at.is_(None))
        )
        or 0
    )
    won = list(await desk.db.scalars(select(Lead.id).where(*here, *real, Lead.stage == "won")))
    owners = {
        person_id: int(count)
        for person_id, count in (
            await desk.db.execute(
                select(Lead.owner_person_id, func.count())
                .where(*here, Lead.owner_person_id.is_not(None), Lead.binned_at.is_(None))
                .group_by(Lead.owner_person_id)
            )
        ).tuples()
        if person_id is not None
    }
    return people, len(won), await list_moves.amounts(desk, won), owners


async def _found(desk: LeadDesk, key: str) -> pipelines.Pipeline:
    try:
        return pipelines.find(await pipelines.listed(desk.db, desk.tenant_id), key)
    except JourneyError:
        raise DeskError(422, "That list isn't there any more.") from None


def _checked(key: str, purpose: str) -> None:
    if purpose not in PURPOSES:
        raise DeskError(422, "Pick what this list is for.")
    if key == journeys.MAIN_PIPELINE and purpose != purposes.SALES:
        raise DeskError(
            422, "Your first list is always Sales: every lead no other list takes comes to it."
        )


async def preview(
    desk: LeadDesk,
    key: str,
    purpose: str,
    *,
    places: Mapping[str, str] | None = None,
    people: Iterable[UUID] | None = None,
) -> PurposePreview:
    """What the change does. Nothing is saved."""
    from ac_platform.lead_desk import list_moves

    desk._require_manager()
    _checked(key, purpose)
    item = await _found(desk, key)
    config = await config_of(desk)
    was = purposes.purpose_of(config, key)
    count, won, amount, owners = await _facts(desk, key)
    crosses = (was == purposes.SALES) != (purpose == purposes.SALES)
    leaves = crosses and was == purposes.SALES
    rule = purposes.read(config).get(key)
    allowed = list(people) if people is not None else list(rule.people) if rule else []
    journey = await journeys.read(desk.db, desk.tenant_id, key)
    must = not fits(journey, purpose)
    rows: tuple[StageRow, ...] = ()
    after = journey
    if was != purpose and (must or purpose != purposes.SALES):
        after = _draft(journey, purpose)
        if purpose != purposes.SALES:
            leads = (
                await desk.db.execute(
                    select(*list_moves._COLUMNS).where(
                        Lead.tenant_id == desk.tenant_id, purposes.shown(desk.tenant_id, key)
                    )
                )
            ).all()
            made = await list_moves.plan(
                desk, leads, item, places or {}, journey=after, inside=journey
            )
            rows = tuple(made.rows.values())
    return PurposePreview(
        key=key,
        purpose=purpose,
        was=was,
        people=count if crosses else 0,
        joins=crosses and not leaves,
        won=won if leaves else 0,
        amount=amount if leaves else 0,
        owners_without_access=()
        if purpose == purposes.SALES
        else await owners_without(desk, key, owners, people=allowed),
        new_stages=must,
        stages_to_map=rows,
        targets=list_moves.targets(after),
    )


def _crossing_words(seen: PurposePreview) -> str:
    from ac_platform.lead_desk.list_moves import leaving_words

    one = seen.people == 1
    words = (
        f"{seen.people:,} {'person' if one else 'people'} will "
        f"{'join' if seen.joins else 'leave'} your sales numbers."
    )
    return f"{words} {leaving_words(seen.won, seen.amount)}" if seen.won else words


async def start(
    desk: LeadDesk,
    key: str,
    purpose: str,
    *,
    word: str | None = None,
    people: Iterable[UUID] | None = None,
) -> None:
    """The purpose of a list just made: nobody is in it yet."""
    _checked(key, purpose)
    if purpose == purposes.SALES:
        return
    row = await desk.settings_for_edit()
    entry = {
        "purpose": purpose,
        "word": clean_word(word, purpose),
        "people": await _people(desk, people or (), ()),
    }
    before = _entry(row.config or {}, key)
    _write(row, desk, key, entry)
    await _audit(desk, key, before, entry)
    await desk.db.flush()


async def change(
    desk: LeadDesk,
    key: str,
    *,
    job_id: UUID,
    purpose: str | None = None,
    word: str | None = None,
    people: Sequence[UUID] | None = None,
    places: Mapping[str, str] | None = None,
    confirm_people: int | None = None,
    confirm_amount: int | None = None,
) -> BulkJob | None:
    """Change what the list is for, its word, or who may open it; only what is given
    changes. A new purpose is a job with Undo (returned); the rest is not."""
    from ac_platform.lead_desk import bulk_jobs, list_moves

    desk._require_manager()
    done = await bulk_jobs.done_before(desk, job_id)
    if done is not None:
        return done
    row = await desk.settings_for_edit()
    done = await bulk_jobs.done_before(desk, job_id)
    if done is not None:
        return done
    config = row.config or {}
    was = purposes.purpose_of(config, key)
    wanted = purpose or was
    _checked(key, wanted)
    item = await _found(desk, key)
    before = _entry(config, key) if was != purposes.SALES else None
    if wanted == purposes.SALES:
        if purpose is None and (word is not None or people is not None):
            raise DeskError(422, "Everyone works in Sales, so it has no word or people to set.")
        entry = None
    else:
        old_people = (before or {}).get("people") or ()
        old_people = old_people if isinstance(old_people, (list, tuple)) else ()
        entry = {
            "purpose": wanted,
            # A new purpose takes its own word, unless one is given.
            "word": clean_word(
                word if word is not None else (before or {}).get("word") if was == wanted else None,
                wanted,
            ),
            "people": await _people(desk, people, old_people)
            if people is not None
            else [str(value) for value in old_people],
        }
    if wanted == was:
        if entry != before:
            _write(row, desk, key, entry)
            await _audit(desk, key, before, entry)
            await desk.db.flush()
        return None
    seen = await preview(
        desk,
        key,
        wanted,
        places=places,
        people=[UUID(value) for value in entry["people"]] if entry else None,
    )
    if (seen.people or seen.won) and (
        confirm_people != seen.people or (seen.won and confirm_amount != seen.amount)
    ):
        raise DeskError(409, f"{_crossing_words(seen)} Confirm it to go on.")
    journey = await journeys.read(desk.db, desk.tenant_id, key)
    after: Journey | None = None
    made: list_moves.Plan | None = None
    leads: list[Lead] = []
    if seen.new_stages or (places is not None and wanted != purposes.SALES):
        after = _draft(journey, wanted)
        if wanted != purposes.SALES:
            leads = await _all_of(desk, key)
            made = await list_moves.plan(
                desk, leads, item, places or {}, journey=after, inside=journey
            )
        after = await journeys.save(
            desk.db,
            desk.tenant_id,
            stages=after.stages,
            industry=after.industry or journey.industry,
            expected_version=journey.version,
            note=f"Changed to {PURPOSE_NAMES[wanted]}",
            by=desk.viewer.person_id,
            now=desk.now,
            pipeline=key,
        )
        desk._journeys[key] = after
    _write(row, desk, key, entry)
    await _audit(desk, key, before, entry)
    moved = await list_moves.put(desk, job_id, leads, made) if made is not None else []
    event = await list_moves.record(
        desk,
        job_id,
        "list_purpose",
        selection={"kind": "ids"},
        selected=len(leads),
        changed=len(moved),
        unchanged=0,
        not_found=0,
        pipeline=key,
        pipeline_label=item.name,
        purpose=wanted,
        purpose_label=PURPOSE_NAMES[wanted],
        list_before=before,
        list_after=entry,
        version=after.version if after is not None else None,
        version_before=journey.version if after is not None else None,
        people=seen.people,
        won=seen.won,
        amount=seen.amount,
    )
    return await bulk_jobs._view(desk, event, None)


async def _all_of(desk: LeadDesk, key: str) -> list[Lead]:
    """Everyone in the list, locked in id order, archived and binned ones too: nobody keeps a
    stage the list no longer has."""
    leads = list(
        await desk.db.scalars(
            select(Lead)
            .where(Lead.tenant_id == desk.tenant_id, purposes.shown(desk.tenant_id, key))
            .order_by(Lead.id)
            .limit(MAX_INSIDE + 1)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )
    if len(leads) > MAX_INSIDE:
        raise DeskError(
            422,
            f"This list has more than {MAX_INSIDE:,} people. "
            "Make a new list and move them there in parts.",
        )
    return leads


async def back(desk: LeadDesk, job: Mapping[str, Any]) -> None:
    """Undo of a purpose change: the list is for what it was for, with the stages it had.
    The people follow (``list_moves.undo``)."""
    key = str(job["pipeline"])
    row = await desk.settings_for_edit()
    before, entry = job.get("list_before"), job.get("list_after")
    now = purposes.purpose_of(row.config or {}, key)
    if now != (entry or {}).get("purpose", purposes.SALES):
        raise DeskError(409, "This list was changed again since. Change it back from its settings.")
    if job.get("version") is not None:
        current = await journeys.read(desk.db, desk.tenant_id, key)
        if current.version != job["version"]:
            raise DeskError(409, "This list's stages were changed since, so they stay.")
        old = await _version(desk, key, int(job["version_before"] or 0))
        kept = {stage.key for stage in old.stages}
        stages = (
            *old.stages,
            *(replace(s, archived=True) for s in current.stages if s.key not in kept),
        )
        desk._journeys[key] = await journeys.save(
            desk.db,
            desk.tenant_id,
            stages=journeys.check(stages, sells=old.sells),
            industry=old.industry,
            expected_version=current.version,
            note=f"Back to {PURPOSE_NAMES[(before or {}).get('purpose', purposes.SALES)]}",
            by=desk.viewer.person_id,
            now=desk.now,
            pipeline=key,
        )
    _write(row, desk, key, dict(before) if before else None)
    await _audit(desk, key, entry, before)
    await desk.db.flush()


async def _version(desk: LeadDesk, key: str, version: int) -> Journey:
    row = await desk.db.scalar(
        select(LeadJourneyVersion).where(
            LeadJourneyVersion.tenant_id == desk.tenant_id,
            LeadJourneyVersion.version == version,
            journeys.version_in(key),
        )
    )
    stages = journeys.from_rows(row.stages) if row is not None else ()
    if row is None or not stages:
        return replace(journeys.default_journey(), pipeline=key)
    return Journey(row.version, row.industry, stages, pipeline=key)


# ----- who may open it, from a move ------------------------------------------------------


async def let_in(desk: LeadDesk, key: str, people: Iterable[UUID]) -> None:
    """Also these people may open the list (the owners of those just moved there)."""
    row = await desk.settings_for_edit()
    entry = _entry(row.config or {}, key)
    if entry is None:
        return
    had = [str(value) for value in entry.get("people") or ()]
    after = {**entry, "people": list(dict.fromkeys([*had, *(str(one) for one in people)]))}
    if after["people"] != had:
        _write(row, desk, key, after)
        await _audit(desk, key, entry, after)


async def let_out(desk: LeadDesk, key: str, people: Iterable[UUID]) -> None:
    """The people a move let in, when it is undone: only those who have nobody there now."""
    wanted = {str(one) for one in people}
    row = await desk.settings_for_edit()
    entry = _entry(row.config or {}, key)
    if entry is None:
        return
    still = {
        str(one)
        for one in await desk.db.scalars(
            select(Lead.owner_person_id)
            .where(
                Lead.tenant_id == desk.tenant_id,
                purposes.shown(desk.tenant_id, key),
                Lead.owner_person_id.is_not(None),
            )
            .distinct()
        )
    }
    had = [str(value) for value in entry.get("people") or ()]
    kept = [one for one in had if one not in wanted or one in still]
    if kept != had:
        after = {**entry, "people": kept}
        _write(row, desk, key, after)
        await _audit(desk, key, entry, after)
