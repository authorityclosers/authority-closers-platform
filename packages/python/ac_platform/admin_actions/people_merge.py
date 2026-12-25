"""Merge two Sales XRay persons who are one human, and undo it (owner, 12 Dec 2026).

Ankita signed in with her Gmail (one person) while Estate Autopilots knew her as
hr@estateautopilots.com (a second person, never signed in): two accounts for one human. A
merge folds the second person (``merge_person_id``) into the first (``keep_person_id``):

- memberships: the kept person joins every workspace the merged one is active in, with the
  same role (a workspace both are in keeps the kept person's role); the merged person's
  memberships end. A merged person who owns a workspace is refused: move ownership first;
- current Sales XRay data moves to the kept person: leads, tasks, meetings, calls and call
  touches, targets, deal credit, saved views, seller rules (lead_desk_reps), outreach senders
  and mailboxes (``MOVES``), in workspaces the kept person is active in. A row that cannot
  move without clashing with one the kept person already has stays, and is listed;
- routing rules that give leads to the merged person give them to the kept person;
- sign-ins: Google, Apple, Facebook and Vitals OS keys move; a password moves when the kept
  person has none; the merged person's email becomes one of the kept person's addresses
  (``person_emails``, source ``merge``), and any extra addresses move too;
- the merged person is suspended and recorded in ``person_merges``, and their open
  sessions end. History (audit events, ledgers, who-did-what columns) is left as it was.

The run's audit keeps a ledger of every row it moved; ``people.unmerge`` (the run's undo,
``admin.undo {run_id}``) moves exactly those rows back and restores memberships, rules,
addresses and the merged person. Ended sessions cannot be restored.

Superadmin only; dry run by default. On staging and production ``apply`` also needs the id
of a database snapshot taken first (``snapshot_reference``), whatever the size.
"""

from __future__ import annotations

import copy
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from pydantic import Field
from sqlalchemy import and_, select, update
from sqlalchemy.exc import IntegrityError

import ac_platform.conversation_intelligence.models
import ac_platform.lead_desk.email.models
import ac_platform.lead_desk.models
import ac_platform.pulse.models  # noqa: F401  (the tables MOVES names)
from ac_platform.admin_actions.core import ActionError, Ctx, Input, Outcome, action, mask_email
from ac_platform.db.base import Base
from ac_platform.identity.application import has_platform_staff_membership
from ac_platform.identity.models import (
    PasswordCredential,
    Person,
    PersonEmail,
    PersonMerge,
    PersonStatus,
    ProviderIdentity,
)
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.identity.person_emails import PersonEmailError, link_vouched
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.organisations.owners import lock_organisations_of
from ac_platform.tenancy.models import Membership

# (table, person column): a person's current Sales X-Ray data, all tenant-scoped (tenant_id).
MOVES: tuple[tuple[str, str], ...] = (
    ("lead_desk_leads", "owner_person_id"),
    ("lead_desk_tasks", "owner_person_id"),
    ("lead_desk_meetings", "host_person_id"),
    ("lead_desk_touches", "person_id"),
    ("lead_desk_targets", "person_id"),
    ("lead_desk_revenue_targets", "person_id"),
    ("lead_desk_deal_amounts", "credited_person_id"),
    ("lead_desk_saved_views", "owner_person_id"),
    ("lead_desk_reps", "person_id"),
    ("lead_desk_outreach_senders", "person_id"),
    ("lead_email_mailboxes", "person_id"),
    ("conversation_recordings", "person_id"),
    ("app_call_uploads", "person_id"),
)
ROUTING_KEY = "routing_rules"


class MergeInput(Input):
    keep_person_id: UUID = Field(description="The person who stays (their sign-ins, profile).")
    merge_person_id: UUID = Field(description="The person folded into the kept one.")


class UnmergeInput(Input):
    keep_person_id: UUID
    merge_person_id: UUID
    # The merge run's ledger (written by people.merge; admin.undo passes it back).
    ledger: dict[str, Any]


def _now() -> datetime:
    return datetime.now(UTC)


def _shown(person: Person, into: UUID | None = None) -> dict[str, Any]:
    return {
        "person_id": str(person.id),
        "email": mask_email(person.email),
        "name": person.display_name,
        "status": person.status,
        "merged_into_person_id": str(into) if into else None,
    }


def _pk_text(row: Any, columns: list[Any]) -> list[str]:
    return [str(getattr(row, column.name)) for column in columns]


async def _locked_pair(ctx: Ctx, keep_id: UUID, merge_id: UUID) -> tuple[Person, Person]:
    if keep_id == merge_id:
        raise ActionError(422, "same_person", "Choose two different people.")
    found: dict[UUID, Person] = {}
    # Lock in id order, as every other two-person change would.
    for person_id in sorted((keep_id, merge_id), key=str):
        person = await ctx.db.scalar(select(Person).where(Person.id == person_id).with_for_update())
        if person is None:
            raise ActionError(404, "person_not_found", f"No person {person_id}.")
        found[person_id] = person
    return found[keep_id], found[merge_id]


async def _memberships(ctx: Ctx, person_id: UUID) -> dict[UUID, Membership]:
    rows = await ctx.db.scalars(
        select(Membership).where(Membership.person_id == person_id).with_for_update()
    )
    return {row.tenant_id: row for row in rows}


def _membership_state(row: Membership) -> dict[str, Any]:
    return {
        "role": row.role,
        "status": row.status,
        "ended_at": row.ended_at.isoformat() if row.ended_at else None,
    }


def _rules_with(
    rules: list[dict[str, Any]], old: str, new: str
) -> tuple[list[dict[str, Any]], int]:
    """Routing rules with ``old`` replaced by ``new`` (merged into ``new``'s place and share
    when both were named); how many rules changed."""

    changed = 0
    result: list[dict[str, Any]] = []
    for rule in rules:
        give_to = [str(item) for item in rule.get("give_to") or []]
        if old not in give_to:
            result.append(rule)
            continue
        changed += 1
        shares = list(rule.get("shares") or [])
        updated = dict(rule)
        index = give_to.index(old)
        if new in give_to:
            if shares and len(shares) == len(give_to):
                shares[give_to.index(new)] += shares[index]
                del shares[index]
            del give_to[index]
        else:
            give_to[index] = new
        updated["give_to"] = give_to
        if "shares" in rule:
            updated["shares"] = shares
        result.append(updated)
    return result, changed


async def _move_rows(
    ctx: Ctx, table_name: str, column_name: str, old: UUID, new: UUID, tenants: set[UUID]
) -> tuple[list[list[str]], int]:
    """Point ``column_name`` from ``old`` to ``new`` in ``tenants``; the moved rows' keys
    and how many rows had to stay (they clash with one ``new`` already has)."""

    table = Base.metadata.tables.get(table_name)
    if table is None or not tenants:
        return [], 0
    column = table.c[column_name]
    pk = list(table.primary_key.columns)
    where = and_(column == old, table.c.tenant_id.in_(tenants))
    rows = (await ctx.db.execute(select(*pk).where(where))).all()
    if not rows:
        return [], 0
    moved: list[list[str]] = []
    kept = 0
    try:
        async with ctx.db.begin_nested():
            await ctx.db.execute(update(table).where(where).values({column_name: new}))
        return [_pk_text(row, pk) for row in rows], 0
    except IntegrityError:
        pass
    # One by one: a clash leaves that row with the merged person.
    for row in rows:
        match = and_(*(c == getattr(row, c.name) for c in pk), column == old)
        try:
            async with ctx.db.begin_nested():
                await ctx.db.execute(update(table).where(match).values({column_name: new}))
            moved.append(_pk_text(row, pk))
        except IntegrityError:
            kept += 1
    return moved, kept


def _value(column: Any, text: str) -> Any:
    """A ledger key part back in its column's type."""

    try:
        python_type = column.type.python_type
    except NotImplementedError:  # pragma: no cover - every MOVES key is uuid, int or text
        python_type = str
    if python_type is UUID:
        return UUID(text)
    if python_type is int:
        return int(text)
    return text


async def _move_back(
    ctx: Ctx, table_name: str, column_name: str, keys: list[list[str]], keep: UUID, merged: UUID
) -> int:
    """Point exactly the ledger's rows back from ``keep`` to ``merged``."""

    table = Base.metadata.tables.get(table_name)
    if table is None:
        return 0
    column = table.c[column_name]
    pk = list(table.primary_key.columns)
    back = 0
    for key in keys:
        # When the person column is part of the key (lead_desk_reps) the ledger holds the
        # merged person there; the row now sits under the kept person.
        match = and_(
            *(
                c == _value(c, text)
                for c, text in zip(pk, key, strict=True)
                if c.name != column_name
            ),
            column == keep,
        )
        result = await ctx.db.execute(update(table).where(match).values({column_name: merged}))
        back += int(getattr(result, "rowcount", 0) or 0)
    return back


@action(
    "people.merge",
    area="People",
    title="Merge two people who are one human (dry run first; snapshot on production)",
    input=MergeInput,
    writes=True,
    tier="superadmin",
    destructive=True,
    bulk=True,
    snapshot_always=True,
    example={
        "keep_person_id": "00000000-0000-4000-8000-000000000001",
        "merge_person_id": "00000000-0000-4000-8000-000000000002",
    },
    notes="Moves memberships, leads and other current Sales XRay data, routing-rule "
    "targets, sign-ins and email addresses to the kept person, suspends the merged one, and "
    "keeps a ledger in the audit. admin.undo {run_id} puts it all back (ended sessions "
    "excepted).",
)
async def merge(ctx: Ctx, data: MergeInput) -> Outcome:
    keep, merged = await _locked_pair(ctx, data.keep_person_id, data.merge_person_id)
    if await ctx.db.get(PersonMerge, merged.id) is not None:
        raise ActionError(409, "already_merged", "That person was already merged.")
    if (
        await ctx.db.get(PersonMerge, keep.id) is not None
        or keep.status != PersonStatus.ACTIVE.value
    ):
        raise ActionError(409, "keep_unavailable", "The person to keep must be active.")
    for person in (keep, merged):
        if await has_platform_staff_membership(ctx.db, person.id):
            raise ActionError(403, "platform_staff", "Platform staff accounts are not merged.")
    before = {"keep": _shown(keep), "merge": _shown(merged)}
    now = _now()
    ledger: dict[str, Any] = {"at": now.isoformat(), "moves": {}, "kept": {}}

    # 1. Memberships. Nobody makes the merged person an owner in the same second.
    await lock_organisations_of(ctx.db, merged.id)
    keep_rows = await _memberships(ctx, keep.id)
    merge_rows = await _memberships(ctx, merged.id)
    if any(row.role == "owner" and row.status == "active" for row in merge_rows.values()):
        raise ActionError(
            409,
            "merged_person_owns",
            "The person to merge is an owner of a workspace: they step down or move it first.",
        )
    created: list[str] = []
    reactivated: dict[str, dict[str, Any]] = {}
    ended: dict[str, dict[str, Any]] = {}
    for tenant_id, row in merge_rows.items():
        mine = keep_rows.get(tenant_id)
        if row.status == "active":
            if mine is None:
                ctx.db.add(
                    Membership(
                        tenant_id=tenant_id,
                        person_id=keep.id,
                        role=row.role,
                        status="active",
                        created_at=now,
                    )
                )
                created.append(str(tenant_id))
            elif mine.status != "active":
                reactivated[str(tenant_id)] = _membership_state(mine)
                mine.role, mine.status, mine.ended_at = row.role, "active", None
                mine.revision += 1
            ended[str(tenant_id)] = _membership_state(row)
            row.status, row.ended_at = "inactive", now
            row.revision += 1
    await ctx.db.flush()
    ledger["memberships"] = {"created": created, "reactivated": reactivated, "ended": ended}
    active = {
        tenant_id
        for tenant_id, row in (await _memberships(ctx, keep.id)).items()
        if row.status == "active"
    }

    # 2. Current Sales X-Ray data.
    rows_moved = 0
    for table_name, column_name in MOVES:
        moved, kept = await _move_rows(ctx, table_name, column_name, merged.id, keep.id, active)
        if moved:
            ledger["moves"][f"{table_name}.{column_name}"] = moved
            rows_moved += len(moved)
        if kept:
            ledger["kept"][f"{table_name}.{column_name}"] = kept

    # 3. Routing rules.
    routing: dict[str, Any] = {}
    for settings in await ctx.db.scalars(
        select(LeadDeskSettings).where(LeadDeskSettings.tenant_id.in_(active)).with_for_update()
    ):
        rules = list((settings.config or {}).get(ROUTING_KEY) or [])
        updated, changed = _rules_with(rules, str(merged.id), str(keep.id))
        if not changed:
            continue
        config = copy.deepcopy(dict(settings.config))
        config[ROUTING_KEY] = updated
        routing[str(settings.tenant_id)] = {"before": rules, "after": updated, "rules": changed}
        settings.config = config
        settings.revision += 1
        settings.updated_at = now
        settings.updated_by_person_id = ctx.caller.person_id
    ledger["routing"] = routing

    # 4. Sign-ins.
    keys = [
        str(row_id)
        for row_id in await ctx.db.scalars(
            select(ProviderIdentity.id).where(ProviderIdentity.person_id == merged.id)
        )
    ]
    if keys:
        await ctx.db.execute(
            update(ProviderIdentity)
            .where(ProviderIdentity.person_id == merged.id)
            .values(person_id=keep.id)
        )
    ledger["provider_identities"] = keys
    local_login_moved = False
    if await ctx.db.scalar(
        select(PasswordCredential.id).where(PasswordCredential.person_id == keep.id)
    ) is None and await ctx.db.scalar(
        select(PasswordCredential.id).where(PasswordCredential.person_id == merged.id)
    ):
        await ctx.db.execute(
            update(PasswordCredential)
            .where(PasswordCredential.person_id == merged.id)
            .values(person_id=keep.id)
        )
        local_login_moved = True
    ledger["local_login_moved"] = local_login_moved
    extra = [
        str(row_id)
        for row_id in await ctx.db.scalars(
            select(PersonEmail.id).where(PersonEmail.person_id == merged.id)
        )
    ]
    if extra:
        await ctx.db.execute(
            update(PersonEmail).where(PersonEmail.person_id == merged.id).values(person_id=keep.id)
        )
    ledger["person_emails_moved"] = extra
    merged_email = merged.email
    ledger["email"] = {
        "address": merged_email,
        "verified_at": merged.email_verified_at.isoformat() if merged.email_verified_at else None,
        "row_id": None,
    }
    if merged_email:
        # Free the address first (persons.email is unique), then give it to the kept person.
        merged.email = None
        await ctx.db.flush()
        try:
            linked = await link_vouched(
                ctx.db,
                person_id=keep.id,
                email=merged_email,
                source="merge",
                now=now,
                verified_at=merged.email_verified_at,
            )
            ledger["email"]["row_id"] = str(linked.id)
        except PersonEmailError as error:
            if error.code != "already_yours":
                raise ActionError(
                    409, "email_in_use", "The merged person's email belongs to someone else."
                ) from None

    # 5. The merged person.
    ledger["merged_status"] = merged.status
    merged.status = PersonStatus.SUSPENDED.value
    ctx.db.add(PersonMerge(merged_person_id=merged.id, into_person_id=keep.id, merged_at=now))
    merged.revision += 1
    revoked = 0
    for session in await ctx.db.scalars(
        select(IdentitySession)
        .where(IdentitySession.person_id == merged.id, IdentitySession.revoked_at.is_(None))
        .with_for_update()
    ):
        session.revoked_at = now
        session.revocation_reason = "person_merged"
        session.revision += 1
        revoked += 1
    await ctx.db.flush()

    after = {
        "keep": _shown(keep),
        "merge": _shown(merged, keep.id),
        "workspaces_joined": len(created) + len(reactivated),
        "memberships_ended": len(ended),
        "rows_moved": {name: len(keys) for name, keys in ledger["moves"].items()},
        "rows_kept": ledger["kept"],
        "routing_rules_changed": sum(item["rules"] for item in routing.values()),
        "sign_in_keys_moved": len(keys),
        "local_login_moved": local_login_moved,
        "email_linked": mask_email(merged_email),
        "sessions_ended": revoked,
    }
    return Outcome(
        before=before,
        after=after,
        summary=(
            f"Merged {merged.id} into {keep.id}: {rows_moved} rows, {len(keys)} sign-in keys, "
            f"{len(created) + len(reactivated)} workspaces."
        ),
        undo={
            "action": "people.unmerge",
            "input": {
                "keep_person_id": str(keep.id),
                "merge_person_id": str(merged.id),
                "ledger": ledger,
            },
        },
        rows=rows_moved + len(keys) + len(created) + len(ended) + 2,
    )


@action(
    "people.unmerge",
    area="People",
    title="Undo a merge from its ledger (run through admin.undo)",
    input=UnmergeInput,
    writes=True,
    tier="superadmin",
    destructive=True,
    bulk=True,
    snapshot_always=True,
    notes="Moves back exactly the rows the merge moved, restores memberships, routing rules, "
    "sign-ins, addresses and the merged person. Ended sessions are not restored.",
)
async def unmerge(ctx: Ctx, data: UnmergeInput) -> Outcome:
    keep, merged = await _locked_pair(ctx, data.keep_person_id, data.merge_person_id)
    marker = await ctx.db.get(PersonMerge, merged.id)
    if marker is None or marker.into_person_id != keep.id:
        raise ActionError(409, "not_merged", "That person is not merged into the kept one.")
    ledger = data.ledger
    before = {"keep": _shown(keep), "merge": _shown(merged, keep.id)}
    now = _now()
    notes: list[str] = []
    # The undo ends (or puts back) the memberships the merge gave the kept person. An owner is
    # never taken away here: they may be the only one.
    await lock_organisations_of(ctx.db, keep.id)
    given = ledger.get("memberships") or {}
    given_ids = [*(given.get("created") or []), *(given.get("reactivated") or {})]
    now_owned = await ctx.db.scalar(
        select(Membership.tenant_id)
        .where(
            Membership.person_id == keep.id,
            Membership.tenant_id.in_([UUID(item) for item in given_ids]),
            Membership.role == "owner",
            Membership.status == "active",
        )
        .limit(1)
    )
    if now_owned is not None:
        raise ActionError(
            409,
            "kept_person_owns",
            "The kept person owns a workspace now: they step down or pass it on first.",
        )

    # Addresses first: the merged person's email goes home before anything else.
    email = ledger.get("email") or {}
    if email.get("row_id"):
        email_row = await ctx.db.get(PersonEmail, UUID(email["row_id"]))
        if email_row is not None and email_row.person_id == keep.id:
            await ctx.db.delete(email_row)
            await ctx.db.flush()
    if email.get("address"):
        taken = await ctx.db.scalar(
            select(Person.id).where(Person.email.ilike(email["address"]), Person.id != merged.id)
        )
        if taken is None:
            merged.email = email["address"]
        else:
            notes.append("the merged person's email is now someone else's main address")
    moved_emails = [UUID(item) for item in ledger.get("person_emails_moved") or []]
    if moved_emails:
        await ctx.db.execute(
            update(PersonEmail)
            .where(PersonEmail.id.in_(moved_emails), PersonEmail.person_id == keep.id)
            .values(person_id=merged.id)
        )
    keys = [UUID(item) for item in ledger.get("provider_identities") or []]
    if keys:
        await ctx.db.execute(
            update(ProviderIdentity)
            .where(ProviderIdentity.id.in_(keys), ProviderIdentity.person_id == keep.id)
            .values(person_id=merged.id)
        )
    if ledger.get("local_login_moved"):
        await ctx.db.execute(
            update(PasswordCredential)
            .where(PasswordCredential.person_id == keep.id)
            .values(person_id=merged.id)
        )

    # The merged person is back, so memberships and rows can point at them again.
    merged.status = ledger.get("merged_status") or PersonStatus.ACTIVE.value
    await ctx.db.delete(marker)
    merged.revision += 1
    await ctx.db.flush()

    memberships = ledger.get("memberships") or {}
    for tenant_text, state in (memberships.get("ended") or {}).items():
        row = await ctx.db.get(Membership, (UUID(tenant_text), merged.id))
        if row is not None:
            row.role, row.status = state["role"], state["status"]
            row.ended_at = datetime.fromisoformat(state["ended_at"]) if state["ended_at"] else None
            row.revision += 1
    await ctx.db.flush()

    rows_back = 0
    for name, keys_moved in (ledger.get("moves") or {}).items():
        table_name, column_name = name.split(".", 1)
        rows_back += await _move_back(ctx, table_name, column_name, keys_moved, keep.id, merged.id)

    for tenant_text in memberships.get("created") or []:
        row = await ctx.db.get(Membership, (UUID(tenant_text), keep.id))
        if row is not None and row.status == "active":
            row.status, row.ended_at = "inactive", now
            row.revision += 1
    for tenant_text, state in (memberships.get("reactivated") or {}).items():
        row = await ctx.db.get(Membership, (UUID(tenant_text), keep.id))
        if row is not None:
            row.role, row.status = state["role"], state["status"]
            row.ended_at = datetime.fromisoformat(state["ended_at"]) if state["ended_at"] else None
            row.revision += 1

    for tenant_text, change in (ledger.get("routing") or {}).items():
        settings = await ctx.db.scalar(
            select(LeadDeskSettings)
            .where(LeadDeskSettings.tenant_id == UUID(tenant_text))
            .with_for_update()
        )
        if settings is None:
            continue
        if list((settings.config or {}).get(ROUTING_KEY) or []) != change["after"]:
            notes.append(
                f"routing rules in {tenant_text} changed since the merge; left as they are"
            )
            continue
        config = copy.deepcopy(dict(settings.config))
        config[ROUTING_KEY] = change["before"]
        settings.config = config
        settings.revision += 1
        settings.updated_at = now
        settings.updated_by_person_id = ctx.caller.person_id
    await ctx.db.flush()

    return Outcome(
        before=before,
        after={
            "keep": _shown(keep),
            "merge": _shown(merged),
            "rows_moved_back": rows_back,
            "notes": notes,
        },
        summary=f"Unmerged {merged.id} from {keep.id}: {rows_back} rows back.",
        undo_note="Run people.merge again to redo it. Ended sessions are not restored.",
        rows=rows_back + len(keys) + 2,
    )


# ----- link one more email to a person ---------------------------------------------------------


class LinkEmailInput(Input):
    person_id: UUID
    email: str = Field(min_length=3, max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class UnlinkEmailInput(Input):
    person_id: UUID
    email_id: UUID


@action(
    "people.link_email",
    area="People",
    title="Link one more email address to a person (it signs them in with a code)",
    input=LinkEmailInput,
    writes=True,
    tier="superadmin",
    example={"person_id": "00000000-0000-4000-8000-000000000001", "email": "hr@example.com"},
    notes="For an address the owner confirms is the same human's. Refused when the address is "
    "anyone else's (merge those people instead). The person can remove it in Settings.",
)
async def link_email(ctx: Ctx, data: LinkEmailInput) -> Outcome:
    person = await ctx.db.scalar(
        select(Person).where(Person.id == data.person_id).with_for_update()
    )
    if person is None or person.status != PersonStatus.ACTIVE.value:
        raise ActionError(404, "person_not_found", "No active person with that id.")
    try:
        row = await link_vouched(
            ctx.db,
            person_id=person.id,
            email=data.email,
            source="operator",
            now=_now(),
            verified_at=None,
        )
    except PersonEmailError as error:
        words = {
            "in_use": "That address is another person's: merge the two people instead.",
            "already_yours": "That address already signs this person in.",
        }
        raise ActionError(409, error.code, words.get(error.code, error.code)) from None
    except ValueError:
        raise ActionError(422, "invalid_email", "That is not an email address.") from None
    return Outcome(
        before={"person": _shown(person), "email": None},
        after={"person": _shown(person), "email": mask_email(row.email), "email_id": str(row.id)},
        summary=f"Linked {mask_email(row.email)} to {person.id}.",
        undo={
            "action": "people.unlink_email",
            "input": {"person_id": str(person.id), "email_id": str(row.id)},
        },
        rows=1,
    )


@action(
    "people.unlink_email",
    area="People",
    title="Take a linked email address off a person",
    input=UnlinkEmailInput,
    writes=True,
    tier="superadmin",
    destructive=True,
    notes="Removes one extra address (never the main one).",
)
async def unlink_email(ctx: Ctx, data: UnlinkEmailInput) -> Outcome:
    row = await ctx.db.scalar(
        select(PersonEmail)
        .where(PersonEmail.id == data.email_id, PersonEmail.person_id == data.person_id)
        .with_for_update()
    )
    if row is None:
        raise ActionError(404, "email_not_found", "That address is not linked to that person.")
    shown = mask_email(row.email)
    await ctx.db.delete(row)
    await ctx.db.flush()
    return Outcome(
        before={"email": shown, "email_id": str(data.email_id)},
        after={"email": None},
        summary=f"Unlinked {shown} from {data.person_id}.",
        undo_note="Link the address again with people.link_email.",
        rows=1,
    )


__all__ = ["MOVES", "link_email", "merge", "unlink_email", "unmerge"]
