"""Lead capture sources: file upload, website webhook, Google Sheet, sandbox test leads.

Every source ends in ``LeadDesk.ingest``: one record in, the original kept as
the lead's payload, deduped by phone, then allocated by the rules. Meta lead
forms use the same path once the Meta app is set up (``meta.py``).
"""

from __future__ import annotations

import asyncio
import hashlib
import re
import secrets
from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4, uuid5

import httpx
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from ac_platform.conversation_intelligence.synthetic_import_models import (
    ConversationSandboxOrganisation,
    ConversationSyntheticRecord,
)
from ac_platform.identity.models import Person
from ac_platform.lead_desk import (
    enquiry_dates,
    imports,
    intake_memory,
    outbound,
    paid_push,
    purposes_write,
    sheet_rows,
)
from ac_platform.lead_desk.capture import (
    CRM_EXPORTS,
    FIELDS,
    REFERENCE_KEYS,
    CaptureError,
    Extracted,
    clean,
    detect_crm,
    extract,
    language_name,
    read_csv,
    read_file,
    suggest_mapping,
)
from ac_platform.lead_desk.capture import key as header_key
from ac_platform.lead_desk.contracts import (
    ColumnFate,
    FileCheck,
    HistoryCheck,
    ImportCommand,
    ImportGiven,
    ImportPreview,
    ImportResult,
    ImportSkip,
    NewSource,
    OwnerWord,
    ReasonCount,
    RowFate,
    SeedCommand,
    SheetTab,
    Sources,
    SourceView,
    StageWord,
)
from ac_platform.lead_desk.history import HISTORY
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import pipelines
from ac_platform.lead_desk.list_tools import contact_numbers
from ac_platform.lead_desk.models import Lead, LeadRep, LeadSource
from ac_platform.lead_desk.store import (
    MORE_NUMBERS,
    DeskError,
    LeadDesk,
    NumberPlaced,
    Viewer,
    content_ref,
    place_number,
)
from ac_platform.tenancy.models import Membership

MAX_FILE_BYTES: Final[int] = 900 * 1024
SHEET_ID = re.compile(r"/spreadsheets/d/([A-Za-z0-9_-]{20,})")
SHEET_HOSTS: Final[frozenset[str]] = frozenset({"docs.google.com"})
SHEET_FINAL_HOSTS: Final[tuple[str, ...]] = ("docs.google.com", ".googleusercontent.com")
# The dev sandbox loader's identity scheme (scripts/dev/load-sales-xray-sandbox.py).
SANDBOX_PEOPLE = UUID("1dfdfac9-bfa2-49ab-b061-d98776454e0f")


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def sheet_csv_url(config: Mapping[str, Any]) -> str:
    """A connected sheet's tab as CSV, from its source config (``_sheet_config``)."""
    return (
        f"https://docs.google.com/spreadsheets/d/{config['sheet_id']}"
        f"/export?format=csv&gid={config.get('gid', '0')}"
    )


# Stage and owner columns (paste import, 23 Oct 2026): the headers that usually hold them.
STAGE_HEADERS: Final[tuple[str, ...]] = (
    "stage",
    "lead_stage",
    "status",
    "lead_status",
    "pipeline_stage",
    # Other CRMs' exports (universal intake, 25 Oct 2026).
    "deal_stage",
    "lifecycle_stage",
    "current_stage",
    "disposition",
)
# A file's own list name for its leads (ph1-18, 1 Nov 2026: "Expo list", "Old database").
SOURCE_HEADERS: Final[tuple[str, ...]] = (
    "source",
    "lead_source",
    "source_name",
    "list",
    "list_name",
    "lead_list",
)
OWNER_HEADERS: Final[tuple[str, ...]] = (
    "owner",
    "lead_owner",
    "assigned_to",
    "assignee",
    "assigned",
    "sales_rep",
    "salesperson",
    "sales_person",
    "rep",
    "counsellor",
    "counselor",
    "caller",
    "agent",
    "contact_owner",
    "deal_owner",
    "sales_owner",
    "owner_name",
    "lead_owner_name",
    "person_owner",
    "account_owner",
    "assigned_user",
)
# An old lead's enquiry day and campaign (history imports, owner, 2 Nov 2026).
RECEIVED_HEADERS: Final[tuple[str, ...]] = (
    "enquiry_date",
    "inquiry_date",
    "enquired_on",
    "enquiry_on",
    "lead_date",
    "date_of_enquiry",
    "received_at",
    "received_on",
    "created_date",
    "created_on",
    "created_time",
    "date",
)
CAMPAIGN_HEADERS: Final[tuple[str, ...]] = (
    "campaign",
    "campaign_name",
    "utm_campaign",
    "ad_campaign",
)
# What other CRMs call their statuses, by the kind of stage each means here (universal
# intake): a file's "Attempted to Contact" lands in Not Connected, "Closed Won" in Won.
STATUS_KINDS: Final[dict[str, str]] = {
    **dict.fromkeys(
        (
            "open",
            "fresh",
            "fresh_lead",
            "new_lead",
            "not_contacted",
            "uncontacted",
            "untouched",
            "unattended",
            "yet_to_contact",
            "pending",
        ),
        "new",
    ),
    **dict.fromkeys(
        (
            "attempted_to_contact",
            "attempted",
            "no_answer",
            "not_answered",
            "unanswered",
            "not_reachable",
            "unreachable",
            "switched_off",
            "ringing",
            "busy",
            "rnr",
            "dnp",
            "did_not_pick",
            "not_picked",
            "call_not_picked",
        ),
        "not_connected",
    ),
    **dict.fromkeys(
        (
            "contacted",
            "followup",
            "follow_up_required",
            "callback",
            "call_back",
            "in_progress",
            "working",
            "nurturing",
            "nurture",
            "in_discussion",
            "discussion",
            "connected",
        ),
        "follow_up",
    ),
    **dict.fromkeys(
        (
            "qualified",
            "prospect",
            "sales_qualified_lead",
            "marketing_qualified_lead",
            "sql",
            "mql",
            "opportunity",
            "negotiation",
            "proposal",
            "quotation_sent",
            "quote_sent",
            "demo_scheduled",
            "site_visit",
            "site_visit_scheduled",
            "visit_scheduled",
            "demo_done",
            "site_visit_done",
            "meeting_done",
        ),
        "interested",
    ),
    **dict.fromkeys(
        (
            "closed_won",
            "converted",
            "customer",
            "enrolled",
            "admission",
            "booked",
            "booking_done",
            "sold",
            "paid",
            "deal_won",
        ),
        "won",
    ),
    **dict.fromkeys(
        (
            "closed_lost",
            "not_interested",
            "not_qualified",
            "unqualified",
            "dead",
            "lost_lead",
            "deal_lost",
            "dropped",
            "rejected",
        ),
        "lost",
    ),
    **dict.fromkeys(
        (
            "junk_lead",
            "spam",
            "fake",
            "invalid",
            "invalid_number",
            "invalid_no",
            "wrong_number",
            "disqualified",
            # A second enquiry from someone already there (owner, 3 Nov 2026: "Invalid Number
            # and Duplicate become Junk").
            "duplicate",
            "duplicate_enquiry",
            "duplicate_lead",
        ),
        "junk",
    ),
}
CRM_NAMES: Final[frozenset[str]] = frozenset(name for name, _ in CRM_EXPORTS)
# Names that matched nothing are said back, the first this many.
UNMATCHED_SHOWN: Final[int] = 10
# The stages a bulk upload may start new leads in (section 5): the first, or Open Leads or
# Interested when the file has real past talks.
START_KINDS: Final[frozenset[str]] = frozenset({"new", "follow_up", "interested"})
# The details Fill blanks and Replace take from a row for a lead already here (competitor
# teardown 5). The phone has its own rules (Intake._renumber): a row found by its own id
# may bring the lead a number (owner, 20 Dec 2026).
REFRESHED: Final[tuple[str, ...]] = ("name", "email", "company", "city", "language", "interest")
# What a row says when an app or API key brought a lead already here a new number: phone
# and email wait for a person (integrations/write_policy.py, REVIEW_FIELDS).
PHONE_REVIEW: Final = "Phone needs a person's review"
NO_ROOM: Final = f"No room to keep the lead's old number: it has {MORE_NUMBERS + 1} numbers"


@dataclass(frozen=True, slots=True)
class ImportDoor:
    """An import an AI app, an API key or the CLI sent (integrations/lead_imports.py), not
    a person in the app: its name, for the lead's history, and whether it may give an
    empty phone a number (write_policy.import_fills_phone: an organisation's key)."""

    label: str
    fills_phone: bool = False


def unreadable_number(found: Extracted) -> bool:
    """The row's phone cell has words but no number we can read, and it has no email: no
    way to reach the person, so the import skips it and says why."""
    return found.phone is None and bool(found.phone_raw) and not found.email


def suggest_history(headers: Iterable[str], taken: Mapping[str, str]) -> dict[str, str]:
    """For old leads kept as history: the enquiry date and campaign columns, when a header
    says which they are and no other field took it."""
    by_key = {header_key(header): header for header in headers}
    found: dict[str, str] = {}
    for name, aliases in (("received", RECEIVED_HEADERS), ("campaign", CAMPAIGN_HEADERS)):
        for alias in aliases:
            header = by_key.get(alias)
            if header is not None and header not in (*taken.values(), *found.values()):
                found[name] = header
                break
    return found


def suggest_columns(headers: Iterable[str], taken: Mapping[str, str]) -> dict[str, str]:
    """The stage, owner and source columns, when a header says which they are."""
    by_key = {header_key(header): header for header in headers}
    found: dict[str, str] = {}
    for name, aliases in (
        ("stage", STAGE_HEADERS),
        ("owner", OWNER_HEADERS),
        ("source", SOURCE_HEADERS),
    ):
        for alias in aliases:
            header = by_key.get(alias)
            if header is not None and header not in (*taken.values(), *found.values()):
                found[name] = header
                break
    return found


def match_stage(journey: journeys.Journey, text: str) -> journeys.Stage | None:
    """The pipeline's stage a sheet names: by its label or key, else by its kind's word
    ("Interested", "Won", "Lost") or another CRM's word for it ("Closed Won"), the first
    live stage of that kind."""
    wanted = header_key(text)
    live = [stage for stage in journey.stages if not stage.archived]
    for stage in live:
        if wanted in (header_key(stage.label), header_key(stage.key)):
            return stage
    kind = wanted if any(stage.kind == wanted for stage in live) else STATUS_KINDS.get(wanted)
    if kind == "lost" and not journey.sells:
        live.reverse()  # "Not a fit" is the last of a partner list's closed stages.
    return next((stage for stage in live if stage.kind == kind), None)


def people_index(
    people: Iterable[tuple[UUID, str]], emails: Iterable[tuple[UUID, str]] = ()
) -> dict[str, UUID | None]:
    """Who an owner column can name: a teammate's full name, their email, or a first name
    only one teammate has. Two people with the same name match neither (None)."""
    index: dict[str, UUID | None] = {}
    for person_id, email in emails:
        if email and header_key(email):
            index[header_key(email)] = person_id
    firsts: dict[str, set[UUID]] = {}
    for person_id, name in people:
        whole = header_key(name)
        if whole:
            index[whole] = person_id if index.get(whole, person_id) == person_id else None
        words = name.split()
        if words and header_key(words[0]):
            firsts.setdefault(header_key(words[0]), set()).add(person_id)
    for first, ids in firsts.items():
        index.setdefault(first, next(iter(ids)) if len(ids) == 1 else None)
    return index


def same_person(lead: Lead, found: Extracted, default_country: str) -> bool:
    """Whether a record is about the person this lead is: their phone decides, else their
    email; as the lead is now, or as it first came (someone may have corrected it since).
    One left a phone and the other an email: two people, whatever their names. The names
    decide only when the record has neither, and the lead came with neither."""
    first = extract(lead.payload, None, default_country=default_country)
    for theirs, ours in (
        (found.phone, {lead.phone, first.phone}),
        (found.email, {lead.email, first.email}),
    ):
        if theirs is not None and ours - {None}:
            return theirs in ours
    if found.phone or found.email or first.phone or first.email:
        return False
    names = {(name or "").casefold() for name in (lead.name, first.name)}
    return (found.name or "").casefold() in names


def _plain(name: str | None) -> str:
    return " ".join((name or "").split()).casefold()


def someone_else(lead: Lead, found: Extracted, default_country: str) -> bool:
    """Whether a row that carries this lead's id is plainly about another person: no phone
    or email of theirs is the lead's, and both changed, or the name isn't the lead's either.
    One new number under the same name is the same person. When the row or the lead came with
    neither phone nor email, two different names are two people, and without a name the id
    decides. The lead as it is now, or as it first came."""
    first = extract(lead.payload, None, default_country=default_country)
    phones = {
        *contact_numbers(lead.phone, lead.payload, default_country=default_country),
        first.phone,
    } - {None}
    emails = {lead.email, first.email} - {None}
    if found.phone in phones or found.email in emails:
        return False
    another = _plain(found.name) not in {_plain(lead.name), _plain(first.name)} - {""}
    if not (found.phone or found.email) or not (phones or emails):
        return bool(found.name and first.name) and another
    return another or bool(found.phone and found.email and phones and emails)


async def ids_in_turn(desk: LeadDesk, ids: str) -> None:
    """Before the first ``caller_ref``: of two lists that came at once ("csv"), or two leads
    with one id from an app (that id), the second waits until the first is saved, and then
    sees whose each id is."""
    await desk.db.execute(
        select(func.pg_advisory_xact_lock(func.hashtext(f"lead-ids:{desk.tenant_id}:{ids}")))
    )


async def caller_ref(desk: LeadDesk, source: str, ref: str, found: Extracted) -> str:
    """The reference a row or an app's lead is kept under: the id it came with. Two lists
    may both count from 1, so when that id is here for someone else, this one's reference
    also says who they are: their name, else their email or phone. They are a lead of their
    own, and the same row again is the same lead."""
    country = str((await desk.settings())[1]["default_country"])

    async def theirs(lead: Lead) -> bool:
        kept = await desk._live(lead)
        return not (someone_else(lead, found, country) and someone_else(kept, found, country))

    mine = (Lead.tenant_id == desk.tenant_id, Lead.source == source)
    lead = await desk.db.scalar(select(Lead).where(*mine, Lead.source_ref == ref))
    if lead is None or await theirs(lead):
        return ref
    refs = [
        f"{ref}#{hashlib.sha256(who.encode()).hexdigest()[:16]}"
        for who in (found.phone, found.email, _plain(found.name))
        if who
    ]
    here = {
        other.source_ref: other
        for other in await desk.db.scalars(select(Lead).where(*mine, Lead.source_ref.in_(refs)))
    }
    for one in refs:
        if one in here and await theirs(here[one]):
            return one
    # One is free: a lead kept under their own phone or email is theirs. A row with no name,
    # phone or email has none, and makes no lead.
    return next((one for one in reversed(refs) if one not in here), ref)


async def form_ref(
    desk: LeadDesk, source: LeadSource, number: str, record: Mapping[str, Any]
) -> str:
    """The reference a website form's lead is kept under: the form's own number, told apart
    by its source (22 Dec 2026).

    Two forms may both count from 1, and some send the form's number with every lead, so a
    number seen before is the same lead only for the same person. A number that came with
    two people names the form, not the lead: from then on each different answer is its own."""
    own = f"{source.id.hex[:12]}:{number}"[:170]
    whole = f"{own}:{content_ref(record)[2:26]}"
    country = (await desk.settings())[1]["default_country"]
    found = extract(record, None, default_country=country)
    kept = {
        lead.source_ref: lead
        for lead in await desk.db.scalars(
            select(Lead).where(
                Lead.tenant_id == desk.tenant_id,
                Lead.source == "webhook",
                # ``number`` alone: a lead kept before numbers carried their source.
                Lead.source_ref.in_([own, number, whole]),
            )
        )
    }
    shared = await desk.db.scalar(
        select(Lead.id)
        .where(
            Lead.tenant_id == desk.tenant_id,
            Lead.source == "webhook",
            Lead.source_ref.startswith(f"{own}:", autoescape=True),
        )
        .limit(1)
    )
    if whole in kept or shared is not None:
        return whole
    for ref in (own, number):
        if ref in kept and same_person(kept[ref], found, country):
            return ref
    return whole if own in kept else own


def _result(outcomes: list[str], desk_leads: list[Lead | None]) -> ImportResult:
    pairs = zip(desk_leads, outcomes, strict=True)
    created = [lead for lead, outcome in pairs if outcome == "created"]
    return ImportResult(
        created=len(created),
        repeats=outcomes.count("repeat") + outcomes.count("known"),
        skipped=outcomes.count("skipped"),
        assigned=sum(1 for lead in created if lead is not None and lead.owner_person_id),
        waiting=sum(1 for lead in created if lead is not None and not lead.owner_person_id),
    )


class Intake:
    def __init__(self, desk: LeadDesk, *, app_url: str) -> None:
        self.desk = desk
        self.db = desk.db
        self.tenant_id = desk.tenant_id
        self.app_url = app_url.rstrip("/")

    # ----- files -----------------------------------------------------------------

    async def preview(
        self, file_name: str, data: bytes, sheet_name: str | None = None
    ) -> ImportPreview:
        if not data:
            raise DeskError(422, "The file is empty.")
        if len(data) > MAX_FILE_BYTES:
            raise DeskError(
                413, "Files can be up to 900 KB (about 5,000 leads). Split bigger files."
            )
        try:
            sheet = read_file(file_name, data, sheet_name)
        except CaptureError as error:
            raise DeskError(422, str(error)) from None
        mapping = suggest_mapping(sheet.headers)
        mapping.update(suggest_columns(sheet.headers, mapping))
        rows = sheet.rows
        detected = detect_crm(sheet.headers)
        skip: tuple[str, ...] = ()
        # A Facebook lead form export (lead import I2's preset): its ids aren't imported and
        # Meta's cell prefixes ("p:+9198…") come off.
        if intake_memory.is_meta_form(sheet.headers):
            rows = intake_memory.meta_rows(rows)
            detected = detected or intake_memory.META_FORM
            skip = tuple(
                header
                for header in sheet.headers
                if header_key(header) in intake_memory.META_SKIP and header not in mapping.values()
            )
        # The workspace's earlier choices win over the guesses (lead import I2).
        memory = await intake_memory.read(self.db, self.tenant_id)
        mapping, remembered, skipped = intake_memory.remembered_mapping(
            sheet.headers, mapping, memory
        )
        skip = tuple(
            dict.fromkeys(
                [*(h for h in skip if h not in remembered and h not in mapping.values()), *skipped]
            )
        )
        _, config = await self.desk.settings()
        fields = {name: header for name, header in mapping.items() if name in FIELDS}
        found = [
            extract(
                {name: value for name, value in row.items() if name not in skip},
                fields,
                default_country=config["default_country"],
            )
            for row in rows
        ]
        phones = [item.phone for item in found if item.phone is not None]
        emails = {item.email for item in found if item.phone is None and item.email}
        known = 0
        if phones:
            known = (
                await self.db.scalar(
                    select(func.count(func.distinct(Lead.phone))).where(
                        Lead.tenant_id == self.tenant_id, Lead.phone.in_(set(phones))
                    )
                )
            ) or 0
        if emails:
            known += (
                await self.db.scalar(
                    select(func.count(func.distinct(Lead.email))).where(
                        Lead.tenant_id == self.tenant_id, Lead.email.in_(emails)
                    )
                )
            ) or 0
        return ImportPreview(
            file_name=file_name[:200],
            headers=sheet.headers,
            rows=rows,
            total_rows=len(rows),
            truncated=sheet.truncated,
            mapping=mapping,
            with_phone=len(phones),
            repeats_in_file=len(phones) - len(set(phones)),
            known_leads=known,
            detected=detected,
            importable=sum(
                1
                for item in found
                if (item.name or item.phone or item.email) and not unreadable_number(item)
            ),
            bad_numbers=sum(1 for item in found if unreadable_number(item)),
            history_mapping=suggest_history(sheet.headers, mapping),
            sheets=tuple(
                SheetTab(name=tab.name, rows=tab.rows, columns=tab.columns) for tab in sheet.tabs
            ),
            sheet=sheet.tab,
            remembered=remembered,
            skip=skip,
        )

    async def commit(
        self,
        command: ImportCommand,
        *,
        report: list[tuple[str, UUID | None]] | None = None,
        identity: frozenset[str] | None = None,
        door: ImportDoor | None = None,
    ) -> ImportResult:
        """File the rows as leads. ``report``, when given, gets each row's outcome and lead
        (or None), in order: what the API's import jobs tell their caller row by row.
        ``identity``, when given, names the columns that make a row the same lead again
        (an app's own extra columns may change between two uploads of one list).
        ``door``: an app, API key or the CLI sent it, not a person in the app."""
        if command.refs and len(command.refs) != len(command.rows):
            raise DeskError(422, "Send one id per row, or none.")
        command = await self._open(command)
        mapping = {
            name: header for name, header in command.mapping.items() if name in FIELDS and header
        }
        if "name" not in mapping and "phone" not in mapping:
            raise DeskError(422, "Choose which column has the name or the phone number.")
        # Old leads kept as history (owner, 2 Nov 2026): owners and admins only; every stage
        # word in the file has a stage before anything is written, and nobody is given them.
        history = command.side == HISTORY
        placed: dict[str, journeys.Stage | None] = {}
        order: enquiry_dates.Order | None = None
        dates_header = (command.mapping.get("received") or None) if history else None
        campaign_header = (command.mapping.get("campaign") or None) if history else None
        if history:
            self.desk._require_manager()
            _, placed, _, _ = await self._old_leads(command)
            unplaced = [word for word, stage in placed.items() if stage is None]
            if unplaced:
                raise DeskError(
                    422,
                    f"Pick a stage for {len(unplaced)} name{'' if len(unplaced) == 1 else 's'}"
                    f" ({', '.join(unplaced[:3])}).",
                )
            if dates_header:
                order = enquiry_dates.order_of(row.get(dates_header) for row in command.rows)
        undated = 0
        # Only owners and admins give leads to others; anyone else's go on their own desk.
        assign = "none" if history else command.assign if self.desk.viewer.can_manage else "me"
        # Only they change leads already here, which may be anyone's (competitor teardown 5).
        if command.duplicates != "skip" and not self.desk.viewer.can_manage:
            raise DeskError(403, "Only owners and admins change leads that are already here.")
        _, config = await self.desk.settings()
        reps = await self.desk._reps()
        # The salespeople the owner picked and how many each takes, in order (section 5).
        names = {rep.state.person_id: rep.state.name for rep in reps}
        queue: list[list[Any]] = []
        if assign == "people":
            for share in command.shares:
                if share.person_id not in names:
                    raise DeskError(422, "Pick the salespeople from your team.")
                await self.desk._require_seller(share.person_id)
            queue = [[share.person_id, share.count] for share in command.shares if share.count]
        handed: dict[UUID, int] = {}
        chosen = f"Chosen by {await self.desk._name(self.desk.viewer.person_id)}"
        start = None if history else await self._start(command)
        # A row may name its lead's stage, its list (Source), and (owners and admins) its owner.
        stage_header = command.mapping.get("stage") or None
        source_header = command.mapping.get("source") or None
        owner_header = (
            (command.mapping.get("owner") or None) if self.desk.viewer.can_manage else None
        )
        people, memory, team = (
            await self._owners(command, reps)
            if owner_header
            else ({}, await intake_memory.read(self.db, self.tenant_id), set())
        )
        journeys_read: dict[str, journeys.Journey] = {}
        staged = owned = 0
        sold: list[Lead] = []
        missing_stages: dict[str, None] = {}
        missing_owners: dict[str, None] = {}
        outcomes: list[str] = []
        leads: list[Lead | None] = []
        # The leads earlier rows made or found, and every row that made none and changed
        # none, with why.
        used: set[UUID] = set()
        skips: list[ImportSkip] = []
        held: list[ImportSkip] = []
        updated = 0
        label = (
            f"{command.source_name} export: {command.file_name}"
            if command.source_name in CRM_NAMES
            else f"File: {command.file_name}"
        )[:120]
        if any(command.refs):
            await ids_in_turn(self.desk, "csv")
        for index, row in enumerate(command.rows):
            record = {str(k)[:120]: str(v)[:1000] for k, v in row.items() if v not in (None, "")}
            found = extract(record, mapping, default_country=config["default_country"])
            if unreadable_number(found):
                outcomes.append("skipped")
                leads.append(None)
                skips.append(ImportSkip(row=index, reason="Number can't be read"))
                continue
            named = clean(row.get(owner_header)) if owner_header else None
            listed = clean(row.get(source_header)) if source_header else None
            person = self._owner_of(named, command, people, memory, team)[0] if named else None
            if named and person is None:
                missing_owners.setdefault(named[:80])
            # Picked salespeople get theirs after the lead is made: it is made unassigned.
            way: Any = "person" if person else "none" if assign in ("people", "none") else assign
            # An old lead's own enquiry day, and its campaign as the row names it.
            when = (
                enquiry_dates.read(row.get(dates_header), order, now=self.desk.now)
                if dates_header
                else None
            )
            campaign = clean(row.get(campaign_header)) if campaign_header else None
            listed = campaign or listed
            try:
                lead, outcome = await self.desk.ingest(
                    record,
                    source="csv",
                    source_label=listed[:120] if listed else label,
                    # The caller's own id for the row, when it sent one: the same id
                    # again is the same lead, unless it is someone else's (another list
                    # that counts from 1). Else the row's words, as before.
                    source_ref=(
                        await caller_ref(self.desk, "csv", f"ref:{command.refs[index]}", found)
                        if command.refs and command.refs[index]
                        else content_ref(
                            record
                            if identity is None
                            else {key: value for key, value in record.items() if key in identity}
                        )
                    ),
                    mapping=mapping,
                    assign=way,
                    person_id=person,
                    actor=self.desk.viewer.person_id,
                    test_data=self.desk.sandbox,
                    reps=reps,
                    pipeline=command.pipeline,
                    received_at=when,
                    batch=(command.command_id, command.file_name[:120]),
                    as_is=True,
                    side=HISTORY if history else None,
                )
                why = "No name, phone or email"
            except CaptureError as error:
                lead, outcome, why = None, "skipped", str(error)
            outcomes.append(outcome)
            leads.append(lead)
            if lead is None:
                skips.append(ImportSkip(row=index, reason=why))
                continue
            # Only new leads take the row's stage and owner; a number already a lead keeps its
            # own, and only Fill blanks or Replace change its details. A second row for a lead
            # an earlier row made or found changes nothing: the first row wins.
            if lead.id in used:
                skips.append(ImportSkip(row=index, reason="Repeated in the file"))
                continue
            used.add(lead.id)
            if outcome != "created":
                if command.duplicates == "skip":
                    skips.append(ImportSkip(row=index, reason="Already a lead"))
                    continue
                # A number that stayed off the lead says why: beside "updated" when the row
                # changed anything else, else as the row's skip.
                changed, why_held = await self._refresh(
                    lead,
                    found,
                    command,
                    command.start_row + index,
                    door,
                    # Only a row found by its own id may bring another number: one found by
                    # its number has the lead's own (or a lead's merged into it).
                    number=found.phone if outcome == "known" else None,
                )
                if changed:
                    updated += 1
                    if why_held:
                        held.append(ImportSkip(row=index, reason=why_held))
                else:
                    skips.append(
                        ImportSkip(
                            row=index, reason=why_held or "Already a lead with these details"
                        )
                    )
                continue
            if person is not None:
                owned += 1
            if history and when is None:
                undated += 1
            # Inbound or Cold (0146), set on new leads only.
            lead.pipeline = command.side
            if person is None and queue:
                to = queue[0]
                await self.desk._set_owner(
                    lead, to[0], chosen, "manual", actor=self.desk.viewer.person_id
                )
                handed[to[0]] = handed.get(to[0], 0) + 1
                to[1] -= 1
                if not to[1]:
                    queue.pop(0)
            wanted = clean(row.get(stage_header)) if stage_header else None
            if not wanted and start is None:
                continue
            pipeline = journeys.pipeline_of(lead)
            if pipeline not in journeys_read:
                journeys_read[pipeline] = await journeys.read(self.db, self.tenant_id, pipeline)
            journey = journeys_read[pipeline]
            if history:
                # The stage the owner said each of the file's words means (checked above).
                stage = placed.get(wanted) if wanted else None
            else:
                # The importer's pick for the word, else the workspace's earlier import,
                # else its name (lead import I2: "Call back → which stage?").
                stage = None
                if wanted:
                    live = {item.key: item for item in journey.stages if not item.archived}
                    stage = live.get(command.stages.get(wanted) or "") or live.get(
                        memory.stage(wanted) or ""
                    )
                    stage = stage or match_stage(journey, wanted)
                if stage is None and wanted:
                    # A word that is no stage here starts where the owner picked, else in
                    # the first stage; the word stays on the lead as the file's own column
                    # and the Check step said so (owner's import study, 16 Nov 2026).
                    missing_stages.setdefault(wanted[:80])
                if stage is None and start is not None:
                    stage = journey.stage_for(start)
            if stage is None:
                continue
            staged += 1
            now = journey.resolve(lead.stage, lead.step)
            if now is None or now.key != stage.key:
                # The file says where the lead stands: the stage list's moves don't apply,
                # and a Lost or Junk lead without a reason is "Imported" (Lead OS).
                self.desk.to_stage(
                    lead,
                    journey,
                    stage,
                    note=None,
                    command_id=uuid5(
                        command.command_id, f"import-stage:{command.start_row + index}"
                    ),
                    source="import",
                    via="api",
                    # An old lead's stage is where it already stood: nobody's move today.
                    actor=None if history else "viewer",
                )
                if stage.kind == "won":
                    sold.append(lead)
        await self.db.flush()
        if sold and not history:
            await paid_push.listed(
                self.desk,
                sold,
                batch=command.command_id,
                since=self.desk.now - timedelta(hours=1),
                app=door.label if door is not None else None,
            )
            await self.db.flush()
        # The choices made here start the workspace's next import (owners and admins).
        if self.desk.viewer.can_manage and any(outcome == "created" for outcome in outcomes):
            await intake_memory.remember(
                self.db,
                self.tenant_id,
                self.desk.viewer.person_id,
                self.desk.now,
                columns={
                    **{header: intake_memory.KEEP for header in command.kept},
                    **{header: name for name, header in command.mapping.items() if header},
                    **{header: intake_memory.SKIP for header in command.skipped},
                },
                stages=command.stages,
                owners=command.owners,
            )
        if report is not None:
            report.extend(
                (outcome, None if lead is None else lead.id)
                for outcome, lead in zip(outcomes, leads, strict=True)
            )
        given = {
            lead.owner_person_id
            for lead, outcome in zip(leads, outcomes, strict=True)
            if lead is not None and outcome == "created" and lead.owner_person_id is not None
        }
        return _result(outcomes, leads).model_copy(
            update={
                # The limit counts Inbound only: a Cold list never says over it (ph1-17).
                "warnings": tuple(await self.desk.over_limit(given))
                if given and command.side == "live"
                else (),
                "undated": undated,
                "dates_read_as": order,
                "staged": staged,
                "owned": owned,
                "unmatched_stages": tuple(missing_stages)[:UNMATCHED_SHOWN],
                "unmatched_owners": tuple(missing_owners)[:UNMATCHED_SHOWN],
                "given": tuple(
                    ImportGiven(person_id=person_id, name=names.get(person_id, ""), leads=count)
                    for person_id, count in handed.items()
                ),
                "side": command.side,
                "updated": updated,
                "skipped_rows": tuple(skips),
                "phone_held": tuple(held),
                # Undo import, for owners and admins, for 48 hours (imports.py).
                **(
                    {
                        "import_id": command.command_id,
                        "undo_until": self.desk.now + imports.UNDO_FOR,
                    }
                    if self.desk.viewer.can_delete and any(o == "created" for o in outcomes)
                    else {}
                ),
            }
        )

    async def _refresh(
        self,
        lead: Lead,
        found: Extracted,
        command: ImportCommand,
        index: int,
        door: ImportDoor | None,
        *,
        number: str | None,
    ) -> tuple[bool, str | None]:
        """Fill blanks or Replace on a lead already here (competitor teardown 5): only the
        row's filled cells count, so a blank cell never empties a detail. The change is in
        the lead's history with what it replaced, which Undo import puts back (imports.py).
        Whether anything changed, and why the row's number stayed off the lead (or None)."""
        lead = (
            await self.db.scalar(
                select(Lead)
                .where(Lead.tenant_id == self.tenant_id, Lead.id == lead.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            or lead
        )
        replace = command.duplicates == "replace"
        before: dict[str, Any] = {}
        after: dict[str, Any] = {}
        why_held: str | None = None
        if number is not None:
            numbers = await self._renumber(lead, number, replace=replace, door=door)
            if isinstance(numbers, str):
                why_held = numbers
            elif numbers is not None:
                before.update(numbers[0])
                after.update(numbers[1])
        for name in REFRESHED:
            value = found.get(name)
            now = getattr(lead, name)
            if value is None or value == now or (now is not None and not replace):
                continue
            before[name], after[name] = now, value
            setattr(lead, name, value)
        if not before:
            return False, why_held
        lead.revision += 1
        lead.updated_at = self.desk.now
        self.desk._event(
            lead,
            "edited",
            {
                "changed": list(before),
                "source": "import",
                "import_file": command.file_name[:120],
                # This import, for its Undo: what it replaced and what it wrote.
                "import_edit": str(command.command_id),
                "before": before,
                "after": after,
                **({"replaced": before} if replace else {}),
                # The app or key, by name, in the lead's history.
                **({"by_app": {"label": door.label[:80]}} if door is not None else {}),
            },
            actor=self.desk.viewer.person_id,
            command_id=uuid5(command.command_id, f"import-edit:{index}"),
        )
        return True, why_held

    async def _renumber(
        self, lead: Lead, number: str, *, replace: bool, door: ImportDoor | None
    ) -> tuple[dict[str, Any], dict[str, Any]] | str | None:
        """The row's number on a lead already here, by the edit screen's rules (owner, 20 Dec
        2026: an import must be able to put a number on a lead that has none). Fill blanks
        gives an empty phone the number; Replace makes it the main number and keeps the old
        one among the lead's more numbers (store.place_number). Never a number another lead
        has (store.number_taken). An app or key never changes one here, a person reviews;
        an organisation's key may only give an empty phone a number (``fills_phone``).

        What it replaced and wrote, as (before, after); why it stayed off; or None when
        there was nothing to do."""
        _, config = await self.desk.settings()
        placed = place_number(
            lead.phone,
            lead.payload,
            number,
            replace=replace,
            default_country=str(config["default_country"]),
        )
        if not isinstance(placed, NumberPlaced):
            if placed == "full":
                return PHONE_REVIEW if door is not None else NO_ROOM
            return None
        if door is not None and not (door.fills_phone and lead.phone is None):
            return PHONE_REVIEW
        taken = await self.desk.number_taken(number, lead.id)
        if taken is not None:
            return taken
        before: dict[str, Any] = {"phone": lead.phone}
        after: dict[str, Any] = {"phone": placed.phone}
        if placed.more_changed:
            before["phone_numbers"] = lead.payload.get("phone_numbers")
            after["phone_numbers"] = list(placed.more)
        # The rest is written first, so the savepoint holds only the number.
        await self.db.flush()
        try:
            async with self.db.begin_nested():
                if placed.phone != lead.phone:
                    await self.desk.number_from_merged(placed.phone, lead.id)
                lead.phone = placed.phone
                if placed.more_changed:
                    lead.payload = {**lead.payload, "phone_numbers": list(placed.more)}
                await self.db.flush()
        except IntegrityError:
            # Another import or an edit gave a lead this number since the check above.
            await self.db.refresh(lead)
            taken = await self.desk.number_taken(number, lead.id)
            return taken or "That number is already on another lead."
        return before, after

    async def _open(self, command: ImportCommand) -> ImportCommand:
        """The file with its list named, when that is one of the company's lists that are not
        sales; refused when this person may not open it."""
        key = await purposes_write.for_import(self.desk, command.pipeline)
        return command if key == command.pipeline else command.model_copy(update={"pipeline": key})

    async def _start(self, command: ImportCommand) -> str | None:
        """The stage new leads start in when the owner picked one past the first (section 5):
        an in-talks or interested stage of the pipeline they go to. None: the first stage."""
        if not command.step:
            return None
        journey = await journeys.read(
            self.db, self.tenant_id, command.pipeline or journeys.MAIN_PIPELINE
        )
        stage = journey.stage_for(command.step)
        if stage is None or stage.archived or stage.kind not in START_KINDS:
            raise DeskError(
                422, "New leads start in the first stage, an in-talks stage or an interested one."
            )
        return None if stage.kind == "new" else stage.key

    async def _people(self, reps: Iterable[Any]) -> dict[str, UUID | None]:
        """Who a file's owner column can name on this team (people_index)."""
        reps = list(reps)
        team = [rep.state.person_id for rep in reps]
        emails = (
            await self.db.execute(
                select(Person.id, Person.email).where(
                    Person.id.in_(team), Person.email.is_not(None)
                )
            )
        ).tuples()
        return people_index(
            ((rep.state.person_id, rep.state.name) for rep in reps),
            ((person_id, str(email)) for person_id, email in emails),
        )

    async def _owners(
        self, command: ImportCommand, reps: Iterable[Any]
    ) -> tuple[dict[str, UUID | None], intake_memory.Memory, set[UUID]]:
        """Who a file's owner names can be: the team's index (people_index), the workspace's
        import memory, and the teammates' ids (picks and memory must name one of them)."""
        reps = list(reps)
        team = {rep.state.person_id for rep in reps}
        for person in command.owners.values():
            if person not in team:
                raise DeskError(422, "Pick the owners from your team.")
        return (
            await self._people(reps),
            await intake_memory.read(self.db, self.tenant_id),
            team,
        )

    @staticmethod
    def _owner_of(
        named: str,
        command: ImportCommand,
        people: Mapping[str, UUID | None],
        memory: intake_memory.Memory,
        team: set[UUID],
    ) -> tuple[UUID | None, bool]:
        """The teammate a file's owner name is: the importer's pick, else the team's own
        name or email, else the workspace's earlier import. (person, from memory)."""
        picked = command.owners.get(named)
        if picked is not None:
            return picked, False
        person = people.get(header_key(named))
        if person is not None:
            return person, False
        remembered = memory.owner(named)
        if remembered is not None and remembered in team:
            return remembered, True
        return None, False

    async def check(self, command: ImportCommand) -> FileCheck:
        """What a file of new leads would bring in, before anything is written (the import's
        Check step; owner's import study, 16 Nov 2026). Its stage words and the stage each
        becomes, and where a word that is no stage here starts; its owner names and who
        each is, and how many new leads already have an owner from the file (commit gives
        them that owner whatever the owner picked, so only the rest are shared); and what
        becomes of every column. Reads the rows as commit does; writes nothing."""
        history = command.side == HISTORY
        command = await self._open(command)
        journey, placed, words, by_memory = await self._old_leads(command)
        start = None if history else await self._start(command)
        fallback = journey.stage_for(start) if start else journey.resolve("new", None)
        owner_header = (
            (command.mapping.get("owner") or None) if self.desk.viewer.can_manage else None
        )
        reps = await self.desk._reps() if owner_header else []
        names = {rep.state.person_id: rep.state.name for rep in reps}
        people, memory, team = (
            await self._owners(command, reps)
            if owner_header
            else ({}, intake_memory.Memory(), set())
        )
        fields = {name: header for name, header in command.mapping.items() if name in FIELDS}
        _, config = await self.desk.settings()
        found = [
            (
                extract(
                    {str(k): v for k, v in row.items() if v not in (None, "")},
                    fields,
                    default_country=config["default_country"],
                ),
                row,
            )
            for row in command.rows
        ]
        phones = {item.phone for item, _ in found if item.phone}
        emails = {item.email for item, _ in found if not item.phone and item.email}
        # The leads already here by number, else (no number) email: id and name, oldest first.
        known: dict[str, tuple[UUID, str | None]] = {}
        if phones:
            for lead_id, phone, name in (
                await self.db.execute(
                    select(Lead.id, Lead.phone, Lead.name)
                    .where(Lead.tenant_id == self.tenant_id, Lead.phone.in_(phones))
                    .order_by(Lead.created_at)
                )
            ).tuples():
                if phone is not None:
                    known.setdefault(phone, (lead_id, name))
        if emails:
            for lead_id, email, name in (
                await self.db.execute(
                    select(Lead.id, Lead.email, Lead.name)
                    .where(Lead.tenant_id == self.tenant_id, Lead.email.in_(emails))
                    .order_by(Lead.created_at)
                )
            ).tuples():
                if email is not None:
                    known.setdefault(email, (lead_id, name))
        owners: Counter[str] = Counter()
        seen: dict[str, int] = {}
        owned_new = 0
        fates: list[RowFate] = []
        for index, (item, row) in enumerate(found):
            named = clean(row.get(owner_header)) if owner_header else None
            if named:
                owners[named[:80]] += 1
            if not (item.name or item.phone or item.email):
                fates.append(RowFate(row=index, outcome="blank"))
                continue
            if unreadable_number(item):
                fates.append(RowFate(row=index, outcome="bad"))
                continue
            ident = item.phone or item.email
            if ident is not None:
                if ident in known:
                    # Only owners and admins see which lead it is (anyone's lead).
                    known_id: UUID | None = None
                    known_name: str | None = None
                    if self.desk.viewer.can_manage:
                        known_id, known_name = known[ident]
                    fates.append(
                        RowFate(row=index, outcome="known", lead_id=known_id, lead_name=known_name)
                    )
                    continue
                if ident in seen:
                    fates.append(RowFate(row=index, outcome="repeat", same_as=seen[ident]))
                    continue
                seen[ident] = index
            fates.append(RowFate(row=index, outcome="new"))
            if named and self._owner_of(named, command, people, memory, team)[0] is not None:
                owned_new += 1
        used = {
            header: name
            for name, header in command.mapping.items()
            if header
            and (
                name in FIELDS
                or name in ("stage", "source")
                or (name == "owner" and owner_header)
                or (history and name in ("received", "campaign"))
            )
        }
        headers = list(
            dict.fromkeys([*command.headers, *(str(name) for row in command.rows for name in row)])
        )
        columns: list[ColumnFate] = []
        for header in headers:
            if header in used:
                columns.append(ColumnFate(header=header, fate="matched", field=used[header]))
            elif not any(clean(row.get(header)) for row in command.rows):
                columns.append(ColumnFate(header=header, fate="empty"))
            elif header.startswith("_") or header in REFERENCE_KEYS:
                # LeadDesk._source_fields never shows these on the lead.
                columns.append(ColumnFate(header=header, fate="not_imported"))
            else:
                columns.append(ColumnFate(header=header, fate="kept"))
        return FileCheck(
            stages=tuple(
                StageWord(
                    word=word,
                    rows=count,
                    stage=stage.key if stage else None,
                    label=stage.label if stage else None,
                    remembered=word in by_memory,
                )
                for word, count in words.most_common()
                for stage in (placed[word],)
            ),
            unmatched_stage=fallback.label if fallback else None,
            owners=tuple(
                OwnerWord(
                    name=name,
                    rows=count,
                    person_id=person,
                    person_name=names.get(person) if person else None,
                    remembered=remembered,
                )
                for name, count in owners.most_common()
                for person, remembered in (self._owner_of(name, command, people, memory, team),)
            ),
            owned_new=owned_new,
            columns=tuple(columns),
            rows=tuple(fates),
        )

    async def _old_leads(
        self, command: ImportCommand
    ) -> tuple[journeys.Journey, dict[str, journeys.Stage | None], Counter[str], set[str]]:
        """A file's pipeline, each of the file's stage words with the stage it means (the
        importer's pick, else the workspace's earlier import, else match_stage; None: not
        placed yet), how many rows say each word, and the words placed by memory."""
        key = (
            (await self.desk._pipeline(command.pipeline)).key
            if command.pipeline is not None
            else pipelines.route(await self.desk._pipeline_list(), "csv")
        )
        journey = await journeys.read(self.db, self.tenant_id, key)
        header = command.mapping.get("stage") or None
        words: Counter[str] = Counter()
        if header:
            words.update(word for row in command.rows if (word := clean(row.get(header))))
        live = {stage.key: stage for stage in journey.stages if not stage.archived}
        memory = await intake_memory.read(self.db, self.tenant_id) if words else None
        placed: dict[str, journeys.Stage | None] = {}
        remembered: set[str] = set()
        for word in words:
            picked = live.get(command.stages.get(word) or "")
            if picked is None and memory is not None:
                picked = live.get(memory.stage(word) or "")
                if picked is not None:
                    remembered.add(word)
            placed[word] = picked or match_stage(journey, word)
        return journey, placed, words, remembered

    async def history_check(self, command: ImportCommand) -> HistoryCheck:
        """What a file of old leads would bring in, before anything is written (the import's
        Check step): its stage words and their stages, how its dates read, its campaigns."""
        self.desk._require_manager()
        command = await self._open(command)
        _, placed, words, _ = await self._old_leads(command)
        dates = command.mapping.get("received") or None
        cells = [row.get(dates) for row in command.rows] if dates else []
        order = enquiry_dates.order_of(cells)
        undated = (
            sum(1 for cell in cells if enquiry_dates.read(cell, order, now=self.desk.now) is None)
            if dates
            else len(command.rows)
        )
        header = command.mapping.get("campaign") or command.mapping.get("source") or None
        named: Counter[str] = Counter()
        if header:
            named.update(name for row in command.rows if (name := clean(row.get(header))))
        return HistoryCheck(
            stages=tuple(
                StageWord(word=word, rows=count, stage=stage.key if stage else None)
                for word, count in words.most_common()
                for stage in (placed[word],)
            ),
            ready=all(placed.values()),
            dates_read_as=order,
            undated=undated,
            campaigns=tuple(
                ReasonCount(label=name[:120], count=count) for name, count in named.most_common(10)
            ),
        )

    # ----- sources ---------------------------------------------------------------

    def _view(self, source: LeadSource, token: str | None = None) -> SourceView:
        return SourceView(
            source_id=source.id,
            kind=source.kind,
            label=source.label,
            active=source.active,
            received=source.received,
            last_received_at=source.last_received_at,
            endpoint=f"{self.app_url}/v1/lead-desk/capture/{source.id}"
            if source.kind == "webhook"
            else None,
            sheet_url=source.config.get("url") if source.kind == "sheet" else None,
            token=token,
            problem=source.config.get("problem") if source.kind == "sheet" else None,
        )

    async def sources(self, *, meta_ready: bool) -> Sources:
        self.desk._require_manager()
        rows = (
            await self.db.scalars(
                select(LeadSource)
                .where(LeadSource.tenant_id == self.tenant_id)
                .order_by(LeadSource.created_at)
            )
        ).all()
        # Accounts connected with Continue with Google have their own card (connectors/http.py),
        # and so has the website line (websites.py).
        return Sources(
            sources=tuple(
                self._view(row)
                for row in rows
                if (row.config or {}).get("connector") is None
                and not (row.config or {}).get("website")
            ),
            meta="ready" if meta_ready else "not_configured",
        )

    async def add_source(self, command: NewSource) -> SourceView:
        self.desk._require_manager()
        count = await self.db.scalar(
            select(func.count()).where(LeadSource.tenant_id == self.tenant_id)
        )
        if int(count or 0) >= 20:
            raise DeskError(422, "A workspace can connect up to 20 sources.")
        config: dict[str, Any] = {}
        token = None
        if command.kind == "sheet":
            config = self._sheet_config(command.sheet_url or "")
        else:
            token = secrets.token_urlsafe(32)
        source = LeadSource(
            id=uuid4(),
            tenant_id=self.tenant_id,
            kind=command.kind,
            label=command.label,
            token_sha256=token_hash(token) if token else None,
            config=config,
            active=True,
            received=0,
            created_by_person_id=self.desk.viewer.person_id,
            created_at=self.desk.now,
            updated_at=self.desk.now,
        )
        self.db.add(source)
        await self.db.flush()
        return self._view(source, token)

    async def _source(self, source_id: UUID) -> LeadSource:
        self.desk._require_manager()
        source = await self.db.scalar(
            select(LeadSource)
            .where(LeadSource.id == source_id, LeadSource.tenant_id == self.tenant_id)
            .with_for_update()
        )
        if source is None:
            raise DeskError(404, "That source isn't connected to this workspace.")
        return source

    async def rotate(self, source_id: UUID) -> SourceView:
        source = await self._source(source_id)
        if source.kind != "webhook":
            raise DeskError(422, "Only website form sources have a key.")
        if (source.config or {}).get("connector") is not None:
            # Sales Xray wrote this key into the account's lead forms itself.
            raise DeskError(
                422, "This account's key is managed by Sales XRay. Reconnect it instead."
            )
        if (source.config or {}).get("website"):
            raise DeskError(422, "The website line's key changes under Websites.")
        token = secrets.token_urlsafe(32)
        source.token_sha256 = token_hash(token)
        source.updated_at = self.desk.now
        await self.db.flush()
        return self._view(source, token)

    async def set_active(self, source_id: UUID, active: bool) -> SourceView:
        source = await self._source(source_id)
        source.active = active
        source.updated_at = self.desk.now
        await self.db.flush()
        return self._view(source)

    @staticmethod
    def _sheet_config(url: str) -> dict[str, Any]:
        parts = urlsplit(url.strip())
        match = SHEET_ID.search(parts.path)
        if parts.scheme != "https" or parts.hostname not in SHEET_HOSTS or match is None:
            raise DeskError(
                422, "Paste the Google Sheet's link (https://docs.google.com/spreadsheets/d/…)."
            )
        gid = (parse_qs(parts.query).get("gid") or parse_qs(parts.fragment).get("gid") or ["0"])[0]
        if not gid.isdigit():
            gid = "0"
        return {"url": url.strip()[:500], "sheet_id": match.group(1), "gid": gid}

    async def sync_sheet(self, source_id: UUID) -> ImportResult:
        source = await self._source(source_id)
        if source.kind != "sheet" or not source.active:
            raise DeskError(422, "Choose a connected Google Sheet.")
        return await self.file_sheet(source, await self._fetch_sheet(sheet_csv_url(source.config)))

    async def file_sheet(self, source: LeadSource, data: bytes) -> ImportResult:
        """A sheet's rows as leads, for "Sync" and the 10-minute pass (lead_desk/sheet_sync.py).
        A row handled before is "known" and changes nothing, however its cells changed
        (sheet_rows.py). A long list comes in over several passes, oldest rows first: the
        source says there is more and the next pass starts within a minute."""
        config = dict(source.config or {})
        now = int(self.desk.now.timestamp())
        digest = sheet_rows.digest(data)
        handled = sheet_rows.Handled.of(config, now)
        read = config.get(sheet_rows.READ)
        if (
            handled.known
            and isinstance(read, int)
            and config.get(sheet_rows.DIGEST) == digest
            and not config.get(sheet_rows.MORE)
            and config.get("problem") is None
        ):
            # The very same sheet as last time: every row is known.
            source.config = {**config, "synced_at": self.desk.now.timestamp()}
            source.last_received_at = source.updated_at = self.desk.now
            await self.db.flush()
            return _result(["known"] * read, [None] * read)
        try:
            sheet = await asyncio.to_thread(read_csv, data, sheet_rows.SHEET_ROWS)
        except CaptureError as error:
            raise DeskError(422, str(error)) from None
        # A sheet synced before its rows were remembered: a person who is a lead here was
        # handled then, so this reading, in as many passes as it takes, only learns their row.
        learning = config.get(sheet_rows.LEARNING) is True or (
            not handled.known and source.last_received_at is not None
        )
        country = (await self.desk.settings())[1]["default_country"]
        reps = await self.desk._reps()
        # The rest of a long list was there before today: its leads come in without a bell line
        # for each. A row added once the list is read rings as ever.
        self.desk.quiet = config.get(sheet_rows.REST) is True
        outcomes: list[str] = []
        leads: list[Lead | None] = []
        filed = waiting = 0
        for number, row in enumerate(sheet.rows, 1):
            if number % 200 == 0:
                await asyncio.sleep(0)  # a long sheet never holds up other requests
            who = sheet_rows.person(row, country)
            lead: Lead | None = None
            outcome = "skipped"
            if who is not None and handled.seen(who):
                outcome = "known"
            elif who is not None and filed >= sheet_rows.PASS_ROWS:
                waiting += 1
                continue
            elif who is not None:
                filed += 1
                handled.done(who)
                ref = content_ref(row)
                try:
                    lead, outcome = await self.desk.ingest(
                        row,
                        source="sheet",
                        source_label=f"Sheet: {source.label}"[:120],
                        source_ref=ref,
                        actor=None,
                        test_data=self.desk.sandbox,
                        reps=reps,
                        as_is=learning,
                        once=ref,
                    )
                except CaptureError:
                    lead, outcome = None, "skipped"
                if learning and outcome == "repeat":
                    outcome = "known"
            outcomes.append(outcome)
            leads.append(lead)
        self.desk.quiet = False
        result = _result(outcomes, leads)
        source.received += result.created + outcomes.count("repeat")
        source.last_received_at = self.desk.now
        source.updated_at = self.desk.now
        source.config = {
            **config,
            **handled.config(now),
            "synced_at": self.desk.now.timestamp(),
            "problem": (
                f"This sheet has more than {sheet_rows.SHEET_ROWS:,} rows, and the rows after "
                "those don't come in. Put new leads in a new sheet and connect it too."
                if sheet.truncated
                else None
            ),
            sheet_rows.MORE: waiting > 0,
            sheet_rows.LEARNING: learning and waiting > 0,
            sheet_rows.REST: waiting > 0,
            sheet_rows.DIGEST: digest,
            sheet_rows.READ: len(sheet.rows),
        }
        await self.db.flush()
        return result

    @staticmethod
    async def _fetch_sheet(url: str) -> bytes:
        try:
            async with (
                httpx.AsyncClient(
                    timeout=15, follow_redirects=True, verify=await outbound.trusted()
                ) as client,
                client.stream("GET", url) as response,
            ):
                host = response.url.host or ""
                if not (host == "docs.google.com" or host.endswith(".googleusercontent.com")):
                    raise DeskError(422, "Google sent the sheet from an unexpected place.")
                if response.status_code in {401, 403, 404} or "accounts.google" in str(
                    response.url
                ):
                    raise DeskError(
                        422,
                        "Sales XRay can't open this sheet. In Google Sheets, choose Share → "
                        "General access → Anyone with the link (Viewer), then sync again.",
                    )
                if response.status_code != 200:
                    raise DeskError(502, "Google Sheets didn't answer. Try again in a minute.")
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > sheet_rows.SHEET_BYTES:
                        raise DeskError(413, "The sheet is too big to sync (8 MB at most).")
                if body.lstrip()[:15].lower().startswith(b"<!doctype html"):
                    raise DeskError(
                        422,
                        "Sales XRay can't open this sheet. Share it as 'Anyone with the "
                        "link (Viewer)', then sync again.",
                    )
                return bytes(body)
        except httpx.HTTPError:
            raise DeskError(502, "Google Sheets didn't answer. Try again in a minute.") from None

    # ----- website webhook (no session: the source key is the authority) ------------

    @staticmethod
    async def capture(
        database: Any,
        source_id: UUID,
        token: str,
        record: Mapping[str, Any],
        *,
        app_url: str,
        test_data: bool = False,
        kind: str | None = None,
        key_sha256: str | None = None,
        received_at: datetime | None = None,
    ) -> tuple[UUID | None, str]:
        """``test_data``: the sender marked it a test (Google Ads' "Send test data").
        ``kind``: the narrower source it is, for pipelines ("google_ads").
        ``key_sha256`` and ``received_at``: a lead the release spool kept (lead_desk/
        spool.py), which holds only the key's hash and the time the lead reached it."""
        source = await database.scalar(
            select(LeadSource)
            .where(LeadSource.id == source_id, LeadSource.kind == "webhook")
            .with_for_update()
        )
        digest = key_sha256 if key_sha256 is not None else token_hash(token)
        if (
            source is None
            or not source.active
            or source.token_sha256 is None
            or not secrets.compare_digest(source.token_sha256, digest)
            # The website line's key is public (it sits in the site's page): its leads come
            # only through /site/lead, with the page's Origin and the bot checks.
            or (source.config or {}).get("website")
        ):
            raise DeskError(401, "Unknown source or key.")
        desk = LeadDesk(
            database,
            Viewer(
                person_id=source.created_by_person_id,
                tenant_id=source.tenant_id,
                role="system",
                name=source.label,
            ),
        )
        reference = next(
            (
                str(record[key])[:200]
                for key in REFERENCE_KEYS
                if isinstance(record.get(key), (str, int)) and str(record[key]).strip()
            ),
            None,
        )
        content = content_ref(record)
        # Google's own lead id is the same by webhook and by pull. A form's number is only
        # its own: it says little without the source, and nothing about who sent it.
        if reference is not None and kind is None:
            source_ref, record_id = (
                await form_ref(desk, source, reference, record),
                f"{source.id.hex}:{reference}:{content}",
            )
        else:
            source_ref = record_id = reference or content
        try:
            lead, outcome = await desk.ingest(
                record,
                source="webhook",
                source_label=source.label,
                source_ref=source_ref,
                actor=None,
                test_data=test_data,
                pipeline=await purposes_write.from_form(desk, record) if kind is None else None,
                kind=kind,
                received_at=received_at,
                once=record_id,
            )
        except CaptureError as error:
            raise DeskError(422, str(error)) from None
        if outcome in {"created", "repeat"}:
            source.received += 1
            source.last_received_at = desk.now
        await database.flush()
        return (lead.id if lead else None), outcome

    # ----- sandbox test leads ------------------------------------------------------

    async def seed_sandbox(self, command: SeedCommand) -> ImportResult:
        """Owners/admins of the flagged AC Sandbox org: pull recent synthetic leads in."""
        self.desk._require_manager()
        flagged = await self.db.scalar(
            select(ConversationSandboxOrganisation.tenant_id).where(
                ConversationSandboxOrganisation.tenant_id == self.tenant_id
            )
        )
        if flagged is None:
            raise DeskError(403, "Test leads are only for the AC Sandbox organisation.")
        await self._seed_rep_rules()
        taken = set(
            (
                await self.db.scalars(
                    select(Lead.source_ref).where(
                        Lead.tenant_id == self.tenant_id, Lead.source == "synthetic"
                    )
                )
            ).all()
        )
        records = (
            await self.db.scalars(
                select(ConversationSyntheticRecord)
                .where(
                    ConversationSyntheticRecord.tenant_id == self.tenant_id,
                    ConversationSyntheticRecord.kind == "leads",
                )
                .order_by(
                    ConversationSyntheticRecord.occurred_at.desc(),
                    ConversationSyntheticRecord.synthetic_key,
                )
                .limit(command.count + len(taken))
            )
        ).all()
        fresh = [record for record in records if record.synthetic_key not in taken][: command.count]
        related = await self._related(fresh)
        reps = await self.desk._reps()
        outcomes: list[str] = []
        leads: list[Lead | None] = []
        for record in fresh:
            lead_payload = record.payload
            buyer = related.get(("contacts", str(lead_payload.get("person_id"))), {})
            company = related.get(("companies", str(lead_payload.get("company_id"))), {})
            deal = related.get(
                ("deals", str(lead_payload.get("lead_id", "")).replace("-LEAD", "-DEAL")), {}
            )
            world = related.get(("world", record.business_id), {})
            product = next(
                (
                    item.get("name")
                    for item in world.get("products", [])
                    if isinstance(item, dict) and item.get("product_id") == deal.get("product_id")
                ),
                None,
            )
            languages = [lang for lang in buyer.get("languages", []) if isinstance(lang, str)]
            row = {
                "name": buyer.get("name"),
                "company": company.get("name"),
                "city": deal.get("city") or company.get("city"),
                "language": language_name(languages[0]) if languages else None,
                "languages": [language_name(lang) for lang in languages],
                "interest": product,
                "lead_source": lead_payload.get("source"),
                "business": world.get("name"),
                "synthetic_lead_id": record.synthetic_key,
                "original_created_at": lead_payload.get("created_at"),
                "synthetic": True,
            }
            row = {key: value for key, value in row.items() if value not in (None, [], "")}
            lead, outcome = await self.desk.ingest(
                row,
                source="synthetic",
                source_label=f"Test data · {lead_payload.get('source', 'lead')}",
                source_ref=record.synthetic_key,
                actor=self.desk.viewer.person_id,
                test_data=True,
                reps=reps,
                command_id=uuid5(command.command_id, record.synthetic_key),
            )
            outcomes.append(outcome)
            leads.append(lead)
        await self.db.flush()
        return _result(outcomes, leads)

    async def _related(
        self, leads: list[ConversationSyntheticRecord]
    ) -> dict[tuple[str, str], dict[str, Any]]:
        wanted: dict[str, set[str]] = {"contacts": set(), "companies": set(), "deals": set()}
        businesses: set[str] = set()
        for record in leads:
            payload = record.payload
            wanted["contacts"].add(str(payload.get("person_id")))
            wanted["companies"].add(str(payload.get("company_id")))
            wanted["deals"].add(str(payload.get("lead_id", "")).replace("-LEAD", "-DEAL"))
            businesses.add(record.business_id)
        found: dict[tuple[str, str], dict[str, Any]] = {}
        for kind, keys in [*wanted.items(), ("world", businesses)]:
            if not keys:
                continue
            rows = (
                await self.db.scalars(
                    select(ConversationSyntheticRecord).where(
                        ConversationSyntheticRecord.tenant_id == self.tenant_id,
                        ConversationSyntheticRecord.kind == kind,
                        ConversationSyntheticRecord.synthetic_key.in_(keys)
                        if kind != "world"
                        else ConversationSyntheticRecord.business_id.in_(keys),
                    )
                )
            ).all()
            for row in rows:
                key = row.business_id if kind == "world" else row.synthetic_key
                if isinstance(row.payload, dict):
                    found[(kind, key)] = row.payload
        return found

    async def _seed_rep_rules(self) -> None:
        """Give the fictional reps their authored languages, territories and products."""
        people = (
            await self.db.scalars(
                select(ConversationSyntheticRecord).where(
                    ConversationSyntheticRecord.tenant_id == self.tenant_id,
                    ConversationSyntheticRecord.kind == "people",
                )
            )
        ).all()
        worlds = {
            row.business_id: row.payload
            for row in (
                await self.db.scalars(
                    select(ConversationSyntheticRecord).where(
                        ConversationSyntheticRecord.tenant_id == self.tenant_id,
                        ConversationSyntheticRecord.kind == "world",
                    )
                )
            ).all()
        }
        members = set(
            (
                await self.db.scalars(
                    select(Membership.person_id).where(
                        Membership.tenant_id == self.tenant_id, Membership.status == "active"
                    )
                )
            ).all()
        )
        existing = set(
            (
                await self.db.scalars(
                    select(LeadRep.person_id).where(LeadRep.tenant_id == self.tenant_id)
                )
            ).all()
        )
        for record in people:
            payload = record.payload if isinstance(record.payload, dict) else {}
            raw_fields = payload.get("fields")
            fields: dict[str, Any] = raw_fields if isinstance(raw_fields, dict) else {}
            if "manager" in (payload.get("duties") or []):
                continue
            person_id = uuid5(SANDBOX_PEOPLE, f"{self.tenant_id}:person:{record.synthetic_key}")
            if person_id not in members or person_id in existing:
                continue
            world = worlds.get(record.business_id, {})
            products = [
                item["name"]
                for item in world.get("products", [])
                if isinstance(item, dict) and isinstance(item.get("name"), str)
            ]
            self.db.add(
                LeadRep(
                    tenant_id=self.tenant_id,
                    person_id=person_id,
                    revision=1,
                    available=True,
                    max_open=25,
                    languages=[
                        name
                        for lang in fields.get("languages", [])
                        if isinstance(lang, str) and (name := language_name(lang))
                    ][:12],
                    areas=[a for a in fields.get("territory", []) if isinstance(a, str)][:40],
                    interests=products[:40],
                    updated_by_person_id=self.desk.viewer.person_id,
                    updated_at=self.desk.now,
                )
            )
        await self.db.flush()
