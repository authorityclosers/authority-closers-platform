"""Bring in older Meta leads: everything Meta still keeps for a Page (90 days).

Connecting a Page brings in only the leads sent after it was connected (``connected_at``,
owner, 2 Nov 2026: old enquiries came in as fresh ones, topped To Call and filled the
15-minute alert). Older ones come in only when a manager asks (the last 7, 30 or 90
days before the Page went on), as older enquiries: on Cold, given to nobody, so they
start no clock, alert or push. In the background, each step reads a few pages of one
form's leads, files them through ``LeadDesk.ingest`` like the webhook and the pull, and
keeps its place (the form and Meta's cursor) in the source's config. A step runs when a
manager asks
("Bring in older leads") and then once a minute in the puller until every form is
read. The Meta lead id is the source reference, so a lead already here is "known"
and changes nothing: running it twice adds nothing. A Meta lead whose person is already
a lead made at or after the form was sent (imported from a sheet or a file of Meta's
leads first) is "linked": a note on that lead keeps the Meta lead id and source, a lead
with no number gets the form's, and nothing else changes. The same e-mail with another
number is another lead. New leads then go through the duplicate engine at once
(``duplicate_intake``): a certain pair is merged, any other waits for review.

State, under ``config["backfill"]``:
``{"state": "running" | "done" | "blocked", "since": epoch, "until": epoch, "days": n,
"forms": [form ids],
"form": index, "after": cursor | None, "created": n, "linked": n, "repeat": n,
"known": n, "seen": n, "started_at": epoch,
"finished_at": epoch | None, "error": text | None}``. "blocked" means Meta refused in
a way only the customer can fix (Leads Access Manager, a lost connection); asking
again starts over.

A step reads from Meta first (``read``, no database) and then files what it read
(``apply``, in a short transaction), so no lock waits on Meta. A slice is applied only
to the backfill it was read for, from the place it was read from.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Final, Protocol
from uuid import UUID, uuid5

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from ac_platform.lead_desk import dupes, duplicate_intake
from ac_platform.lead_desk.capture import extract
from ac_platform.lead_desk.connectors import meta
from ac_platform.lead_desk.list_tools import contact_numbers
from ac_platform.lead_desk.models import Lead, LeadEvent, LeadSource
from ac_platform.lead_desk.sides import COLD
from ac_platform.lead_desk.store import LeadDesk

KEY: Final[str] = "backfill"
# When the Page was switched on (epoch seconds): the webhook and the pull file only the
# leads sent from then on. A Page switched on before this was kept has none, and its
# pull goes on as it did.
CONNECTED: Final[str] = "connected_at"
STEP_LEADS: Final[int] = 300  # leads read in one step (one request, or one puller tick)
_STOPS: Final[frozenset[str]] = frozenset({"token", "permission", "lead_access"})


# The Page's own "Who gets these leads?" (owner, 2 Nov 2026): {"mode": "share" | "one" |
# "none", "person": id}. Shared between the sellers unless the owner picks otherwise.
ASSIGN: Final[str] = "assign"


def assign_choice(config: Mapping[str, Any]) -> tuple[str, UUID | None]:
    """Who gets the Page's new leads: ("share", None), ("one", seller) or ("none", None)."""
    value = config.get(ASSIGN)
    if not isinstance(value, Mapping):
        return "share", None
    if value.get("mode") == "none":
        return "none", None
    if value.get("mode") == "one":
        try:
            return "one", UUID(str(value.get("person")))
        except ValueError:
            return "share", None
    return "share", None


async def give(
    desk: LeadDesk, source: LeadSource, lead: Lead, mode: str, person: UUID | None
) -> None:
    """A new lead from this Page to the one seller picked, or left for the owner. A seller
    who has left the team since: shared between the sellers instead."""
    if mode == "one" and person is not None and await desk._on_team(person):
        name = (await desk._names([person])).get(person, "the seller picked")
        await desk._set_owner(
            lead, person, f"{source.label}: its new leads go to {name}.", "source"
        )
    elif mode == "none":
        await desk._set_owner(lead, None, f"{source.label}: left for you to assign.", "source")
    else:
        await desk._allocate(lead)


def connected_at(config: Mapping[str, Any]) -> int | None:
    value = config.get(CONNECTED)
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


class _Graph(Protocol):
    async def forms(self, page_id: str, page_token: str) -> list[dict[str, str]]: ...

    async def leads_page(
        self, form_id: str, page_token: str, *, since: int, after: str | None = None
    ) -> tuple[list[dict[str, Any]], str | None]: ...


def state(config: Mapping[str, Any]) -> dict[str, Any] | None:
    value = config.get(KEY)
    return dict(value) if isinstance(value, Mapping) else None


def running(config: Mapping[str, Any]) -> bool:
    current = state(config)
    return current is not None and current.get("state") == "running"


def begin(
    config: Mapping[str, Any],
    *,
    form_ids: list[str],
    now: int,
    days: int = meta.BACKFILL_DAYS,
) -> dict[str, Any]:
    """The source config with a fresh backfill of these forms' older leads: those sent in
    the ``days`` before the Page was switched on (before now, for a Page switched on
    before that was kept). Leads sent after it are the pull's."""
    until = connected_at(config) or now
    return {
        **config,
        KEY: {
            "state": "running",
            "since": until - days * 86400,
            "until": until,
            "days": days,
            "forms": [str(form) for form in form_ids][: meta.MAX_FORMS],
            "form": 0,
            "after": None,
            "created": 0,
            "linked": 0,
            "repeat": 0,
            "known": 0,
            "seen": 0,
            "started_at": now,
            "finished_at": None,
            "error": None,
        },
    }


def remember_forms(
    config: Mapping[str, Any], forms: list[dict[str, Any]], *, now: int | None = None
) -> dict[str, Any]:
    """Keep the Page's forms (id, name, status, leads Meta holds, the day each was made), so
    the page can list them all and say which are covered. With ``now``, each form keeps when
    it was first seen here (``first_seen_at``): one new since the last read gets ``now``."""
    seen = {
        str(form.get("id")): form.get("first_seen_at")
        for form in config.get("form_list") or []
        if isinstance(form, Mapping)
    }
    kept: list[dict[str, Any]] = []
    for form in forms[: meta.MAX_FORMS]:
        row: dict[str, Any] = {
            "id": form["id"],
            "name": form["name"],
            "status": form.get("status", ""),
            "leads": form.get("leads"),
        }
        if form.get("created_at"):
            row["created_at"] = form["created_at"]
        first = seen.get(str(form["id"]))
        if isinstance(first, int) and not isinstance(first, bool):
            row["first_seen_at"] = first
        elif now is not None:
            row["first_seen_at"] = now
        kept.append(row)
    return {**config, "form_list": kept}


UNPICKED: Final = "unpicked"


def note_parked(
    config: Mapping[str, Any], lead: Mapping[str, Any], outcome: str, *, now: int
) -> dict[str, Any]:
    """Count a lead from a form the Page was not set to take (``parked``), per form:
    ``config["unpicked"][form_id] = {"name", "waiting", "first_at", "last_at"}``.
    Only a new lead counts as waiting; one whose person is already a lead does not."""
    if outcome != "created":
        return dict(config)
    form_id = str(lead.get("form_id") or "unknown")[:64]
    names = {
        str(form.get("id")): str(form.get("name") or "")
        for form in config.get("form_list") or []
        if isinstance(form, Mapping)
    }
    current = config.get(UNPICKED)
    unpicked = dict(current) if isinstance(current, Mapping) else {}
    previous = unpicked.get(form_id)
    row = dict(previous) if isinstance(previous, Mapping) else {"first_at": now}
    row["name"] = names.get(form_id) or row.get("name") or form_id
    row["waiting"] = int(row.get("waiting") or 0) + 1
    row["last_at"] = now
    unpicked[form_id] = row
    return {**config, UNPICKED: unpicked}


def waiting(config: Mapping[str, Any]) -> int:
    """How many leads from forms the Page was not set to take are waiting (parked)."""
    current = config.get(UNPICKED)
    if not isinstance(current, Mapping):
        return 0
    return sum(int(row.get("waiting") or 0) for row in current.values() if isinstance(row, Mapping))


def submitted_at(lead: Mapping[str, Any]) -> datetime | None:
    """When the person sent Meta's form (``created_time``, e.g. 2026-09-01T10:00:00+0000)."""
    raw = lead.get("created_time")
    if not isinstance(raw, str):
        return None
    try:
        return datetime.strptime(raw, "%Y-%m-%dT%H:%M:%S%z")
    except ValueError:
        return None


async def earlier_lead(
    desk: LeadDesk, record: Mapping[str, Any], ref: str, sent: datetime
) -> Lead | None:
    """The lead this Meta lead's person already is, when it was made at or after they sent
    the form: the same enquiry, brought in first some other way (a sheet or a file of
    Meta's leads). The phone decides when a lead has it; else the email, unless that lead
    has another number or another name: one email and two numbers, or two names, are two
    people until a person says otherwise (dupes.py), so the form comes in as its own lead.
    Owner's demo prep, 25 Oct 2026: AC's own Page holds 100 leads its team had already imported, and
    filing them as repeats would reset every follow-up to now and reopen Lost leads. A
    form sent after the lead was made is a real repeat, and this Meta lead filed as its
    own lead is left to intake ("known")."""
    _, config = await desk.settings()
    country = config["default_country"]
    found = extract(record, None, default_country=country)
    lead: Lead | None = None
    for same in (
        Lead.phone == found.phone if found.phone else None,
        Lead.email == found.email if found.email else None,
    ):
        if same is None:
            continue
        lead = await desk.db.scalar(
            select(Lead)
            .where(Lead.tenant_id == desk.tenant_id, same)
            .order_by(Lead.created_at)
            .limit(1)
        )
        if lead is not None:
            break
    if lead is None or lead.created_at < sent or (lead.source, lead.source_ref) == ("meta", ref):
        return None
    # A lead merged into another: the link goes to the lead it went into.
    kept = await desk._live(lead)
    numbers = {
        number
        for item in (lead, kept)
        for number in contact_numbers(item.phone, item.payload, default_country=country)
    }
    if found.phone and lead.phone != found.phone and numbers and found.phone not in numbers:
        return None
    if found.phone not in numbers and all(
        dupes.two_names(found.name, one.name) for one in (lead, kept)
    ):
        return None
    return kept


async def _add_number(desk: LeadDesk, lead: Lead, record: Mapping[str, Any]) -> bool:
    """The form's number on a lead that has none, so the person can be called. Left off when
    it is another lead's (``number_taken``)."""
    _, config = await desk.settings()
    country = config["default_country"]
    phone = extract(record, None, default_country=country).phone
    if phone is None or contact_numbers(lead.phone, lead.payload, default_country=country):
        return False
    await desk.db.flush()
    await desk.db.refresh(lead, with_for_update=True)
    if (
        contact_numbers(lead.phone, lead.payload, default_country=country)
        or await desk.number_taken(phone, lead.id) is not None
    ):
        return False
    try:
        async with desk.db.begin_nested():
            await desk.number_from_merged(phone, lead.id)
            lead.phone = phone
            lead.revision += 1
            lead.updated_at = desk.now
            await desk.db.flush()
    except IntegrityError:
        # Someone gave a lead this number since the check above.
        await desk.db.refresh(lead)
        return False
    return True


def _link_id(desk: LeadDesk, ref: str) -> UUID:
    return uuid5(desk.tenant_id, f"meta-link:{ref}")


async def linked(desk: LeadDesk, ref: str) -> bool:
    """Whether this Meta lead was linked to a lead before: it stays with that lead, also
    when someone has changed the lead's number or email since."""
    seen = await desk.db.scalar(
        select(LeadEvent.id).where(
            LeadEvent.tenant_id == desk.tenant_id, LeadEvent.command_id == _link_id(desk, ref)
        )
    )
    return seen is not None


async def link(
    desk: LeadDesk,
    source: LeadSource,
    lead: Lead,
    ref: str,
    sent: datetime,
    record: Mapping[str, Any],
) -> str:
    """Keep the Meta lead id and source on the lead, once (``linked``), as a note from the
    desk. A lead with no number gets the form's; else the lead itself is left as it is (no
    follow-up reset, no reopening, no "asked again")."""
    numbered = await _add_number(desk, lead, record)
    desk._event(
        lead,
        "note",
        {
            "note": f"Also on {source.label}: their form was sent before this lead was "
            "added, so it is the same enquiry. Linked; "
            + ("their number was added." if numbered else "nothing else changed."),
            "source": "meta",
            "source_label": source.label,
            "source_ref": ref,
            "submitted_at": sent.isoformat(),
            "linked": True,
        },
        actor=None,
        command_id=_link_id(desk, ref),
    )
    return "linked"


async def file_lead(
    desk: LeadDesk,
    source: LeadSource,
    lead: Mapping[str, Any],
    *,
    page_name: str,
    made: list[UUID] | None = None,
    older: bool = False,
    parked: bool = False,
) -> str:
    """One Meta lead into the CRM, like the webhook and the pull; returns the outcome.
    A lead Meta's testing tools made is test data, so it stays out of partner sends,
    SLA reports and lead stages sent back to the ad platforms like any test lead. A form
    sent before its person's lead was made is "linked" to that lead (``earlier_lead``).
    A new lead arrives when the person sent the form (``received_at``), not when we filed it.
    A new lead's id is added to ``made``, for the duplicate engine after the batch.
    A form sent before the Page was switched on is "older" and left out, unless older
    leads were asked for (``older``): then it is an older enquiry, kept on Cold and given
    to nobody, so it starts no clock, alert or push; a person already a lead is left as
    they are (owner, 2 Nov 2026). A lead from a form the Page was not set to take
    (``parked``) is kept the same way, never dropped: on Cold, given to nobody, no
    clock, alert or push, until a manager decides (9 Dec 2026: such leads were lost)."""
    record = meta.lead_record(lead, page_name=page_name)
    ref = str(lead.get("id") or "")[:200] or None
    test = meta.is_test_lead(lead)
    sent = submitted_at(lead)
    since = connected_at(source.config or {})
    if not older and since is not None and sent is not None and sent.timestamp() < since:
        return "older"
    held = older or parked
    mode, person = ("share", None) if held else assign_choice(source.config or {})
    if ref is not None and sent is not None and not test:
        if await linked(desk, ref):
            return "known"
        earlier = await earlier_lead(desk, record, ref, sent)
        if earlier is not None:
            return await link(desk, source, earlier, ref, sent, record)
    # When the person sent the form (owner's dev report #7, 26 Oct 2026: an old lead
    # brought in later showed as new): it counts where it arrived, not today.
    filed, outcome = await desk.ingest(
        record,
        source="meta",
        source_label=source.label,
        source_ref=ref,
        actor=None,
        test_data=test,
        received_at=sent,
        assign="none" if held or mode != "share" else "rules",
        as_is=held,
        once=ref,
    )
    if held and outcome == "created" and filed is not None:
        filed.pipeline = COLD
    elif outcome == "created" and filed is not None and mode != "share":
        await give(desk, source, filed, mode, person)
    if outcome == "created" and filed is not None and made is not None:
        made.append(filed.id)
    if outcome in {"created", "repeat"}:
        source.received = int(source.received or 0) + 1
        source.last_received_at = desk.now
    return outcome


@dataclass(frozen=True, slots=True)
class Slice:
    """One step's reading from Meta: the leads, where it started and where it got to."""

    started_at: int
    from_form: int
    from_after: str | None
    leads: list[dict[str, Any]]
    form: int
    after: str | None
    error: meta.MetaError | None = None


async def read(
    config: Mapping[str, Any],
    graph: _Graph,
    cfg: meta.MetaConfig,
    *,
    now: int,
    budget: int = STEP_LEADS,
    ads_token: str | None = None,
) -> Slice | None:
    """Read up to ``budget`` older leads from Meta (a page is read whole); no database.
    None when no backfill is running. A refusal ends the slice with what was read."""
    current = state(config)
    if current is None or current.get("state") != "running":
        return None
    forms = [str(form) for form in current.get("forms") or []]
    start = int(current.get("form") or 0)
    first = current.get("after") if isinstance(current.get("after"), str) else None
    since = int(current.get("since") or now - meta.BACKFILL_DAYS * 86400)
    index, after = start, first
    leads: list[dict[str, Any]] = []
    error: meta.MetaError | None = None
    try:
        page_id = str(config.get("page_id") or "")
        token = meta.unseal(cfg.token_key, config["token"], page_id=page_id)
        while index < len(forms) and len(leads) < budget:
            rows, after = await graph.leads_page(forms[index], token, since=since, after=after)
            leads.extend(rows)
            if after is None:
                index, after = index + 1, None
    except meta.MetaError as refused:
        error = refused
    await meta.enrich_leads(graph, leads, ads_token)
    return Slice(int(current.get("started_at") or 0), start, first, leads, index, after, error)


async def apply(desk: LeadDesk, source: LeadSource, piece: Slice, *, now: int) -> int:
    """File one slice and move the backfill on, in the caller's transaction. A backfill
    started again, or moved on by another step meanwhile, is left alone."""
    config = dict(source.config or {})
    current = state(config)
    if (
        current is None
        or current.get("state") != "running"
        or int(current.get("started_at") or 0) != piece.started_at
        or int(current.get("form") or 0) != piece.from_form
        or (current.get("after") if isinstance(current.get("after"), str) else None)
        != piece.from_after
    ):
        return 0
    page_name = str(config.get("page_name") or "")
    counts = dict.fromkeys(("created", "linked", "repeat", "known"), 0)
    made: list[UUID] = []
    until = current.get("until") if isinstance(current.get("until"), int) else None
    for lead in piece.leads:
        # One sent after the Page went on is a new lead, filed as the pull files it.
        sent = submitted_at(lead)
        older = until is None or sent is None or sent.timestamp() < until
        outcome = await file_lead(desk, source, lead, page_name=page_name, made=made, older=older)
        if outcome in counts:
            counts[outcome] += 1
    await duplicate_intake.after_intake(desk, made)
    current.update(
        {key: int(current.get(key) or 0) + count for key, count in counts.items()},
        form=piece.form,
        after=piece.after,
        seen=int(current.get("seen") or 0) + len(piece.leads),
        error=str(piece.error) if piece.error is not None else None,
    )
    if piece.error is not None and piece.error.kind in _STOPS:
        current.update(state="blocked", finished_at=now)
    if current["state"] == "running" and piece.form >= len(current.get("forms") or []):
        current.update(state="done", finished_at=now, after=None)
    config[KEY] = current
    source.config = config
    return counts["created"]


async def step(
    desk: LeadDesk,
    source: LeadSource,
    graph: _Graph,
    cfg: meta.MetaConfig,
    *,
    now: int,
    budget: int = STEP_LEADS,
    ads_token: str | None = None,
) -> int:
    """Read up to ``budget`` older leads and file them; returns how many were new."""
    piece = await read(source.config or {}, graph, cfg, now=now, budget=budget, ads_token=ads_token)
    if piece is None:
        return 0
    return await apply(desk, source, piece, now=now)
