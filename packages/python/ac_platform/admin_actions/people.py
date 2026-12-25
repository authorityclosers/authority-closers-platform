"""Slice 1: people and access (owner, 10 Dec 2026). Each goes through the app's own
OrganisationService / LeadDesk, so the app's rules and its own audit rows still apply; an
operator acts with an operator reference (no membership needed), an organisation's key as its
own person, checked as in the app."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import Field
from sqlalchemy import func, or_, select

from ac_platform.admin_actions.core import (
    ActionError,
    Ctx,
    Input,
    Outcome,
    TenantInput,
    action,
    mask_email,
)
from ac_platform.identity.models import Person
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.identity.person_emails import person_for_email
from ac_platform.kernel.errors import (
    AuthorizationDenied,
    DomainError,
    ResourceConflict,
    ResourceNotFound,
)
from ac_platform.organisations.invitations import active_pending_invites
from ac_platform.organisations.owners import active_owners, usable_owners
from ac_platform.organisations.service import OrganisationService
from ac_platform.tenancy.models import Membership, OrganisationInvite, Tenant

AREA = "People & access"
Role = Literal["admin", "manager", "member", "viewer", "finance"]
EXAMPLE_TENANT = "11111111-1111-4111-8111-111111111111"
EXAMPLE_PERSON = "22222222-2222-4222-8222-222222222222"


def service(ctx: Ctx) -> OrganisationService:
    settings = ctx.settings
    if (
        settings is None
        or settings.operations_tenant_id is None
        or settings.public_learner_tenant_id is None
    ):
        raise ActionError(503, "not_ready", "Team changes aren't set up on this server yet.")
    return OrganisationService(
        ctx.db,
        operations_tenant_id=settings.operations_tenant_id,
        public_learner_tenant_id=settings.public_learner_tenant_id,
    )


async def domain(change: Any) -> Any:
    """The app's refusals, in the action's words."""
    try:
        return await change
    except AuthorizationDenied as error:
        raise ActionError(403, "not_allowed", str(error)) from None
    except ResourceNotFound as error:
        raise ActionError(404, "not_found", str(error)) from None
    except ResourceConflict as error:
        raise ActionError(409, "conflict", str(error)) from None
    except DomainError as error:
        raise ActionError(422, "refused", str(error)) from None
    except ValueError as error:
        raise ActionError(422, "refused", str(error)) from None


def email_for(ctx: Ctx, email: str | None) -> str | None:
    return email if ctx.caller.tier == "superadmin" else mask_email(email)


async def members(ctx: Ctx, tenant_id: UUID) -> dict[UUID, Membership]:
    rows = await ctx.db.scalars(
        select(Membership).where(
            Membership.tenant_id == tenant_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
            Membership.role != "processing",
        )
    )
    return {row.person_id: row for row in rows}


async def member(ctx: Ctx, person_id: UUID) -> tuple[Person, Membership]:
    assert ctx.tenant_id is not None
    target = (await members(ctx, ctx.tenant_id)).get(person_id)
    person = await ctx.db.get(Person, person_id)
    if person is None or target is None:
        raise ActionError(404, "not_a_member", "That person is not an active member here.")
    return person, target


async def owner_of(ctx: Ctx, tenant_id: UUID) -> Membership:
    """An owner to read or act as: the longest-standing one who can still sign in, always the
    same one while nothing changes. A change of owners names the person instead."""
    people = await members(ctx, tenant_id)
    owners = [*await usable_owners(ctx.db, tenant_id), *await active_owners(ctx.db, tenant_id)]
    if not owners:
        raise ActionError(409, "no_owner", "This organisation has no active owner.")
    return people[owners[0]]


async def open_leads(ctx: Ctx, tenant_id: UUID, person_id: UUID) -> int:
    from ac_platform.lead_desk.models import Lead

    return int(
        await ctx.db.scalar(
            select(func.count())
            .select_from(Lead)
            .where(
                Lead.tenant_id == tenant_id,
                Lead.owner_person_id == person_id,
                Lead.archived_at.is_(None),
                Lead.binned_at.is_(None),
            )
        )
        or 0
    )


# ----- reads -----------------------------------------------------------------------------------


class TenantOnly(TenantInput):
    pass


@action(
    "people.list",
    area=AREA,
    covers=("people.list_members", "people.list_pending_invites"),
    title="List an organisation's members and pending invites",
    input=TenantOnly,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    example={"tenant_id": EXAMPLE_TENANT},
    notes="E-mails are masked except for the superadmin.",
)
async def people_list(ctx: Ctx, data: TenantOnly) -> Outcome:
    assert ctx.tenant_id is not None
    rows = await ctx.db.execute(
        select(Membership, Person)
        .join(Person, Person.id == Membership.person_id)
        .where(Membership.tenant_id == ctx.tenant_id, Membership.role != "processing")
        .order_by(Membership.role, Person.display_name, Person.id)
    )
    people = [
        {
            "person_id": str(m.person_id),
            "name": p.display_name,
            "email": email_for(ctx, p.email),
            "role": m.role,
            "status": "ended" if m.ended_at is not None else m.status,
        }
        for m, p in rows
    ]
    invites = [
        {
            "invite_id": str(i.id),
            "email": email_for(ctx, i.email_normalized),
            "role": i.role,
            "invited_at": i.created_at.isoformat() if getattr(i, "created_at", None) else None,
        }
        for i in await active_pending_invites(ctx.db, tenant_id=ctx.tenant_id)
    ]
    return Outcome(after={"members": people, "invites": invites})


class FindInput(Input):
    query: str = Field(min_length=2, max_length=120, description="Part of a name or e-mail.")
    limit: int = Field(default=20, ge=1, le=50)


@action(
    "people.find",
    area=AREA,
    covers=("workspace.list_my_workspaces", "workspaces.list_my_workspaces"),
    title="Find a person on the whole platform by name or e-mail",
    input=FindInput,
    writes=False,
    tier="operator",
    example={"query": "ketan"},
)
async def people_find(ctx: Ctx, data: FindInput) -> Outcome:
    like = f"%{data.query.lower()}%"
    found = list(
        await ctx.db.scalars(
            select(Person)
            .where(
                or_(func.lower(Person.email).like(like), func.lower(Person.display_name).like(like))
            )
            .order_by(Person.display_name, Person.id)
            .limit(data.limit)
        )
    )
    ids = [p.id for p in found]
    joined: dict[UUID, list[dict[str, str]]] = {i: [] for i in ids}
    if ids:
        rows = await ctx.db.execute(
            select(Membership, Tenant)
            .join(Tenant, Tenant.id == Membership.tenant_id)
            .where(
                Membership.person_id.in_(ids),
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
        for m, t in rows:
            joined[m.person_id].append({"tenant_id": str(t.id), "name": t.name, "role": m.role})
    return Outcome(
        after=[
            {
                "person_id": str(p.id),
                "name": p.display_name,
                "email": email_for(ctx, p.email),
                "verified": p.email_verified_at is not None,
                "status": p.status,
                "workspaces": joined[p.id],
            }
            for p in found
        ]
    )


class PersonInput(TenantInput):
    person_id: UUID


@action(
    "people.show",
    area=AREA,
    covers=("people.read_person",),
    title="One member: role, status, open leads, sign-ins",
    input=PersonInput,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    example={"tenant_id": EXAMPLE_TENANT, "person_id": EXAMPLE_PERSON},
)
async def people_show(ctx: Ctx, data: PersonInput) -> Outcome:
    assert ctx.tenant_id is not None
    person, membership = await member(ctx, data.person_id)
    shown: dict[str, Any] = {
        "person_id": str(person.id),
        "name": person.display_name,
        "email": email_for(ctx, person.email),
        "role": membership.role,
        "open_leads": await open_leads(ctx, ctx.tenant_id, person.id),
    }
    if ctx.caller.at_least("operator"):
        now = datetime.now(UTC)
        shown["active_sessions"] = int(
            await ctx.db.scalar(
                select(func.count())
                .select_from(IdentitySession)
                .where(
                    IdentitySession.person_id == person.id,
                    IdentitySession.revoked_at.is_(None),
                    IdentitySession.expires_at > now,
                )
            )
            or 0
        )
        last = await ctx.db.scalar(
            select(func.max(IdentitySession.created_at)).where(
                IdentitySession.person_id == person.id
            )
        )
        shown["last_sign_in"] = last.isoformat() if last else None
    return Outcome(after=shown)


# ----- invites ----------------------------------------------------------------------------------


class InviteInput(TenantInput):
    # Checked by the app's own normalize_email, as an invite from the app is.
    email: str = Field(min_length=3, max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    role: Role = "member"


async def _undo_for_new(ctx: Ctx, email: str, role: str) -> tuple[dict[str, Any] | None, str]:
    assert ctx.tenant_id is not None
    # Main or linked address (person_emails), as the invite itself matched it.
    person = await person_for_email(ctx.db, email)
    if person is not None and person.id in await members(ctx, ctx.tenant_id):
        return (
            {
                "action": "people.remove",
                "input": {"tenant_id": str(ctx.tenant_id), "person_id": str(person.id)},
            },
            "",
        )
    for invite in await active_pending_invites(ctx.db, tenant_id=ctx.tenant_id):
        if invite.email_normalized.lower() == email.lower():
            return (
                {
                    "action": "people.revoke_invite",
                    "input": {"tenant_id": str(ctx.tenant_id), "invite_id": str(invite.id)},
                },
                "",
            )
    return None, "Nothing to undo."


def _asks_first(ctx: Ctx) -> bool:
    """An organisation's key invites as its Team page does: the person says yes first."""
    return ctx.caller.tier == "org_admin"


@action(
    "people.invite",
    area=AREA,
    covers=("people.invite_member", "people.add_member"),
    title="Invite a person by e-mail with a role",
    input=InviteInput,
    writes=True,
    tier="org_admin",
    org_scope="team:manage",
    example={"tenant_id": EXAMPLE_TENANT, "email": "new.seller@example.com", "role": "member"},
    notes="With an organisation's key the person gets the app's invitation e-mail and joins "
    "when they accept it. A platform operator adds a verified account at once. "
    "An admin's key may add members only (the app's rule).",
)
async def people_invite(ctx: Ctx, data: InviteInput) -> Outcome:
    assert ctx.tenant_id is not None
    result = await domain(
        service(ctx).request_member(
            ctx.tenant_id,
            str(data.email),
            data.role,
            ctx.command_id,
            actor_person_id=ctx.caller.person_id,
            operator_reference=ctx.operator_reference,
            require_acceptance=_asks_first(ctx),
        )
    )
    undo, note = await _undo_for_new(ctx, str(data.email), data.role)
    status = str(result.get("status", "invited")) if isinstance(result, dict) else "invited"
    return Outcome(
        before=None,
        after={"email": email_for(ctx, str(data.email)), "role": data.role, "status": status},
        summary=f"{email_for(ctx, str(data.email))} {status} as {data.role}",
        undo=undo,
        undo_note=note,
    )


class InviteIdInput(TenantInput):
    invite_id: UUID


async def _pending(ctx: Ctx, invite_id: UUID) -> OrganisationInvite:
    assert ctx.tenant_id is not None
    for invite in await active_pending_invites(ctx.db, tenant_id=ctx.tenant_id):
        if invite.id == invite_id:
            return invite
    raise ActionError(404, "invite_not_found", "No pending invite with that id here.")


@action(
    "people.revoke_invite",
    area=AREA,
    covers=("people.revoke_invite",),
    title="Cancel a pending invite",
    input=InviteIdInput,
    writes=True,
    tier="org_admin",
    org_scope="team:manage",
    destructive=True,
    example={"tenant_id": EXAMPLE_TENANT, "invite_id": "33333333-3333-4333-8333-333333333333"},
)
async def people_revoke_invite(ctx: Ctx, data: InviteIdInput) -> Outcome:
    assert ctx.tenant_id is not None
    invite = await _pending(ctx, data.invite_id)
    email, role = invite.email_normalized, invite.role
    await domain(
        service(ctx).revoke_invite(
            ctx.tenant_id,
            data.invite_id,
            ctx.command_id,
            actor_person_id=ctx.caller.person_id,
            operator_reference=ctx.operator_reference,
        )
    )
    return Outcome(
        before={"invite_id": str(data.invite_id), "email": email_for(ctx, email), "role": role},
        after={"invite_id": str(data.invite_id), "status": "revoked"},
        summary=f"Invite for {email_for(ctx, email)} cancelled",
        undo={
            "action": "people.invite",
            "input": {"tenant_id": str(ctx.tenant_id), "email": email, "role": role},
        },
    )


@action(
    "people.resend_invite",
    area=AREA,
    covers=("people.resend_invite",),
    title="Send a pending invite again (a fresh link)",
    input=InviteIdInput,
    writes=True,
    tier="org_admin",
    org_scope="team:manage",
    example={"tenant_id": EXAMPLE_TENANT, "invite_id": "33333333-3333-4333-8333-333333333333"},
    notes="The pending invite is cancelled and a new one sent, as the app does.",
)
async def people_resend_invite(ctx: Ctx, data: InviteIdInput) -> Outcome:
    from uuid import uuid5

    assert ctx.tenant_id is not None
    invite = await _pending(ctx, data.invite_id)
    email, role = invite.email_normalized, invite.role
    svc = service(ctx)
    await domain(
        svc.revoke_invite(
            ctx.tenant_id,
            data.invite_id,
            uuid5(ctx.command_id, "revoke"),
            actor_person_id=ctx.caller.person_id,
            operator_reference=ctx.operator_reference,
        )
    )
    await domain(
        svc.request_member(
            ctx.tenant_id,
            email,
            role,
            uuid5(ctx.command_id, "invite"),
            actor_person_id=ctx.caller.person_id,
            operator_reference=ctx.operator_reference,
            require_acceptance=_asks_first(ctx),
        )
    )
    return Outcome(
        before={"invite_id": str(data.invite_id), "status": "pending"},
        after={"email": email_for(ctx, email), "role": role, "status": "sent"},
        summary=f"Invite for {email_for(ctx, email)} sent again",
        undo_note="An e-mail cannot be unsent; cancel the new invite with people.revoke_invite.",
    )


# ----- roles, removal, ownership -------------------------------------------------------------


class RoleInput(TenantInput):
    person_id: UUID
    role: Role


@action(
    "people.set_role",
    area=AREA,
    covers=("people.set_role",),
    title="Change a member's role",
    input=RoleInput,
    writes=True,
    tier="org_admin",
    org_scope="team:manage",
    example={"tenant_id": EXAMPLE_TENANT, "person_id": EXAMPLE_PERSON, "role": "manager"},
    notes="Never an owner's role (use people.owner_step_down or people.transfer_owner).",
)
async def people_set_role(ctx: Ctx, data: RoleInput) -> Outcome:
    assert ctx.tenant_id is not None
    person, target = await member(ctx, data.person_id)
    before = {"role": target.role}
    if target.role == "owner":
        raise ActionError(
            409, "owner_role", "An owner's role changes only by owner_step_down or transfer_owner."
        )
    if target.role == data.role:
        return Outcome(before=before, after=before, summary="No change", changed=False)
    await domain(
        service(ctx).change_member_role(
            ctx.tenant_id,
            data.person_id,
            data.role,
            ctx.command_id,
            actor_person_id=ctx.caller.person_id,
            operator_reference=ctx.operator_reference,
        )
    )
    return Outcome(
        before=before,
        after={"role": data.role},
        summary=f"{person.display_name}: {before['role']} -> {data.role}",
        undo={
            "action": "people.set_role",
            "input": {
                "tenant_id": str(ctx.tenant_id),
                "person_id": str(data.person_id),
                "role": before["role"],
            },
        },
    )


@action(
    "people.remove",
    area=AREA,
    covers=("people.remove_member",),
    title="Remove a member from the organisation",
    input=PersonInput,
    writes=True,
    tier="org_admin",
    org_scope="team:manage",
    destructive=True,
    example={"tenant_id": EXAMPLE_TENANT, "person_id": EXAMPLE_PERSON},
    notes="Never an owner. Their leads stay where they are; reassign them with leads tools.",
)
async def people_remove(ctx: Ctx, data: PersonInput) -> Outcome:
    assert ctx.tenant_id is not None
    person, target = await member(ctx, data.person_id)
    if target.role == "owner":
        raise ActionError(
            409, "owner_role", "An owner is never removed; use owner_step_down or transfer_owner."
        )
    before = {
        "role": target.role,
        "status": "active",
        "open_leads": await open_leads(ctx, ctx.tenant_id, data.person_id),
    }
    await domain(
        service(ctx).remove_member(
            ctx.tenant_id,
            data.person_id,
            ctx.command_id,
            actor_person_id=ctx.caller.person_id,
            operator_reference=ctx.operator_reference,
        )
    )
    undo = None
    note = ""
    if person.email:
        undo = {
            "action": "people.invite",
            "input": {"tenant_id": str(ctx.tenant_id), "email": person.email, "role": target.role},
        }
        if _asks_first(ctx):
            note = "Undo sends an invitation; they are a member again once they accept it."
    else:
        note = "The account has no e-mail to invite back."
    return Outcome(
        before=before,
        after={"role": target.role, "status": "removed"},
        summary=f"{person.display_name} removed",
        undo=undo,
        undo_note=note,
    )


class TransferInput(PersonInput):
    from_person_id: UUID | None = Field(
        default=None,
        description="Whose ownership moves; needed only when there are several owners.",
    )


@action(
    "people.transfer_owner",
    area=AREA,
    covers=("people.transfer_owner",),
    title="Move one ownership to another member (that owner becomes an admin)",
    input=TransferInput,
    writes=True,
    tier="org_admin",
    org_scope="team:manage",
    example={"tenant_id": EXAMPLE_TENANT, "person_id": EXAMPLE_PERSON},
    notes="An organisation's key may do this only when an owner holds it, and then moves that "
    "owner's own ownership. Further owners stay. Every owner is e-mailed, as in the app.",
)
async def people_transfer_owner(ctx: Ctx, data: TransferInput) -> Outcome:
    assert ctx.tenant_id is not None
    if ctx.caller.tier == "org_admin":
        if not ctx.caller.is_owner:
            raise ActionError(403, "owner_only", "Only an owner's key may move ownership.")
        if data.from_person_id not in {None, ctx.caller.person_id}:
            raise ActionError(403, "own_only", "An owner gives away only their own ownership.")
        giving = ctx.caller.person_id
    else:
        owners = await active_owners(ctx.db, ctx.tenant_id)
        if not owners:
            raise ActionError(409, "no_owner", "This organisation has no active owner.")
        if data.from_person_id is None and len(owners) > 1:
            raise ActionError(409, "owner_unclear", "Several owners: name one with from_person_id.")
        giving = data.from_person_id or owners[0]
        if giving not in owners:
            raise ActionError(404, "not_an_owner", "from_person_id is not an owner here.")
    person, target = await member(ctx, data.person_id)
    before = {"owner": str(giving), "new_owner_role": target.role}
    if target.role == "owner":
        return Outcome(before=before, after=before, summary="Already an owner", changed=False)
    if person.email_verified_at is None:
        raise ActionError(422, "unverified", "The new owner needs a verified e-mail.")
    await domain(
        service(ctx).transfer_ownership(
            ctx.tenant_id,
            data.person_id,
            ctx.command_id,
            actor_person_id=ctx.caller.person_id,
            operator_reference=ctx.operator_reference,
            from_person_id=giving,
        )
    )
    return Outcome(
        before=before,
        after={"owner": str(data.person_id), "former_owner_role": "admin"},
        summary=f"{person.display_name} is now an owner",
        undo={
            "action": "people.transfer_owner",
            "input": {
                "tenant_id": str(ctx.tenant_id),
                "person_id": str(giving),
                "from_person_id": str(data.person_id),
            },
        },
        undo_note="Undo moves ownership back; the other person then stays an admin.",
    )


@action(
    "people.add_owner",
    area=AREA,
    covers=("people.add_owner",),
    title="Make another member an owner too (nobody loses anything)",
    input=PersonInput,
    writes=True,
    tier="operator",
    example={"tenant_id": EXAMPLE_TENANT, "person_id": EXAMPLE_PERSON},
    notes="Owners are equal. In the app only an owner does this, typing the organisation's "
    "name; an organisation's key never can. Every owner is e-mailed.",
)
async def people_add_owner(ctx: Ctx, data: PersonInput) -> Outcome:
    assert ctx.tenant_id is not None
    person, target = await member(ctx, data.person_id)
    before = {"role": target.role}
    if target.role == "owner":
        return Outcome(before=before, after=before, summary="Already an owner", changed=False)
    if person.email_verified_at is None:
        raise ActionError(422, "unverified", "The new owner needs a verified e-mail.")
    result = await domain(
        service(ctx).add_owner(
            ctx.tenant_id,
            data.person_id,
            ctx.command_id,
            actor_person_id=ctx.caller.person_id,
            operator_reference=ctx.operator_reference,
        )
    )
    return Outcome(
        before=before,
        after={"role": "owner", "owners": result["owner_count"]},
        summary=f"{person.display_name} is now an owner",
        undo={
            "action": "people.owner_step_down",
            "input": {"tenant_id": str(ctx.tenant_id), "person_id": str(data.person_id)},
        },
        undo_note=f"Undo makes them an admin; before, they were {before['role']}.",
    )


@action(
    "people.owner_step_down",
    area=AREA,
    covers=("people.owner_step_down",),
    title="Make an owner an admin (another owner must remain)",
    input=PersonInput,
    writes=True,
    tier="operator",
    example={"tenant_id": EXAMPLE_TENANT, "person_id": EXAMPLE_PERSON},
    notes="In the app an owner steps down only himself. Refused for the last owner who can "
    "still sign in. Every owner is e-mailed.",
)
async def people_owner_step_down(ctx: Ctx, data: PersonInput) -> Outcome:
    assert ctx.tenant_id is not None
    person, target = await member(ctx, data.person_id)
    if target.role != "owner":
        raise ActionError(409, "not_an_owner", "That person is not an owner here.")
    result = await domain(
        service(ctx).step_down(
            ctx.tenant_id,
            ctx.command_id,
            actor_person_id=ctx.caller.person_id,
            person_id=data.person_id,
            operator_reference=ctx.operator_reference,
        )
    )
    return Outcome(
        before={"role": "owner"},
        after={"role": "admin", "owners": result["owner_count"]},
        summary=f"{person.display_name} is no longer an owner",
        undo={
            "action": "people.add_owner",
            "input": {"tenant_id": str(ctx.tenant_id), "person_id": str(data.person_id)},
        },
    )


class TakingInput(TenantInput):
    person_id: UUID
    taking: bool


@action(
    "people.set_taking_leads",
    area=AREA,
    covers=("people.set_taking_new_leads",),
    title="Turn a member's 'Taking new leads' switch on or off",
    input=TakingInput,
    writes=True,
    tier="org_admin",
    org_scope="team:manage",
    example={"tenant_id": EXAMPLE_TENANT, "person_id": EXAMPLE_PERSON, "taking": False},
)
async def people_set_taking_leads(ctx: Ctx, data: TakingInput) -> Outcome:
    from ac_platform.lead_desk.contracts import RepRules
    from ac_platform.lead_desk.models import LeadRep
    from ac_platform.lead_desk.store import LeadDesk, Viewer, default_cap, takes_new_leads

    assert ctx.tenant_id is not None
    _, membership = await member(ctx, data.person_id)
    desk = LeadDesk(
        ctx.db,
        Viewer(person_id=ctx.caller.person_id, tenant_id=ctx.tenant_id, role="owner", name="Admin"),
    )
    row = await ctx.db.get(LeadRep, (ctx.tenant_id, data.person_id), with_for_update=True)
    before = {"taking": takes_new_leads(membership.role, row)}
    if before["taking"] == data.taking:
        return Outcome(before=before, after=before, summary="No change", changed=False)
    rules = RepRules(
        expected_revision=row.revision if row else 0,
        available=data.taking,
        max_open=row.max_open if row else default_cap((await desk.settings())[1]),
        languages=tuple(row.languages or ()) if row else (),
        areas=tuple(row.areas or ()) if row else (),
        interests=tuple(row.interests or ()) if row else (),
    )
    await domain(desk.save_rep(data.person_id, rules))
    saved = await ctx.db.get(LeadRep, (ctx.tenant_id, data.person_id))
    after = {"taking": takes_new_leads(membership.role, saved)}
    return Outcome(
        before=before,
        after=after,
        summary=f"Taking new leads: {before['taking']} -> {after['taking']}",
        undo={
            "action": "people.set_taking_leads",
            "input": {
                "tenant_id": str(ctx.tenant_id),
                "person_id": str(data.person_id),
                "taking": before["taking"],
            },
        },
    )


# ----- superadmin only: reset, read-only view-as --------------------------------------------


class AccountInput(Input):
    person_id: UUID


@action(
    "people.sign_out_everywhere",
    area=AREA,
    covers=("people.force_sign_out", "auth.sign_out"),
    title="Sign a person out on every device (account reset)",
    input=AccountInput,
    writes=True,
    tier="superadmin",
    destructive=True,
    example={"person_id": EXAMPLE_PERSON},
    notes="Ends every session (app, phone, Admin). They sign in again with Google or e-mail. "
    "Their keys and connected apps are not touched.",
)
async def people_sign_out_everywhere(ctx: Ctx, data: AccountInput) -> Outcome:
    person = await ctx.db.get(Person, data.person_id)
    if person is None:
        raise ActionError(404, "not_found", "No such person.")
    now = datetime.now(UTC)
    live = list(
        await ctx.db.scalars(
            select(IdentitySession)
            .where(
                IdentitySession.person_id == data.person_id,
                IdentitySession.revoked_at.is_(None),
                IdentitySession.expires_at > now,
            )
            .with_for_update()
        )
    )
    for row in live:
        row.revoked_at = now
        row.revocation_reason = "admin_sign_out_everywhere"
        row.revision += 1
    await ctx.db.flush()
    return Outcome(
        before={"active_sessions": len(live)},
        after={"active_sessions": 0},
        summary=f"{person.display_name}: {len(live)} sessions ended",
        changed=bool(live),
        undo_note="Sessions cannot be restored; the person signs in again.",
    )


@action(
    "people.view_as",
    area=AREA,
    covers=("people.impersonate_read_only",),
    title="See what a person sees in an organisation (read only, audited)",
    input=PersonInput,
    writes=False,
    tier="superadmin",
    audit_reads=True,
    example={"tenant_id": EXAMPLE_TENANT, "person_id": EXAMPLE_PERSON},
    notes="Impersonation without a session: their role, leads by stage, open tasks, last "
    "calls and lead settings. Nothing is changed; the read itself is audited.",
)
async def people_view_as(ctx: Ctx, data: PersonInput) -> Outcome:
    from ac_platform.conversation_intelligence.models import ConversationRecording
    from ac_platform.lead_desk.models import Lead, LeadRep, LeadTask
    from ac_platform.lead_desk.store import takes_new_leads

    assert ctx.tenant_id is not None
    person, membership = await member(ctx, data.person_id)
    stage_rows = (
        await ctx.db.execute(
            select(Lead.stage, func.count())
            .where(
                Lead.tenant_id == ctx.tenant_id,
                Lead.owner_person_id == data.person_id,
                Lead.archived_at.is_(None),
                Lead.binned_at.is_(None),
            )
            .group_by(Lead.stage)
        )
    ).all()
    by_stage: dict[str, int] = {str(stage): int(count) for stage, count in stage_rows}
    open_tasks = int(
        await ctx.db.scalar(
            select(func.count())
            .select_from(LeadTask)
            .where(
                LeadTask.tenant_id == ctx.tenant_id,
                LeadTask.owner_person_id == data.person_id,
                LeadTask.done_at.is_(None),
            )
        )
        or 0
    )
    calls = [
        {"call_id": str(c.id), "state": c.state, "created_at": c.created_at.isoformat()}
        for c in await ctx.db.scalars(
            select(ConversationRecording)
            .where(
                ConversationRecording.tenant_id == ctx.tenant_id,
                ConversationRecording.person_id == data.person_id,
                ConversationRecording.deleted_at.is_(None),
            )
            .order_by(ConversationRecording.created_at.desc())
            .limit(10)
        )
    ]
    rep = await ctx.db.get(LeadRep, (ctx.tenant_id, data.person_id))
    return Outcome(
        after={
            "person_id": str(person.id),
            "name": person.display_name,
            "role": membership.role,
            "leads_by_stage": by_stage,
            "open_tasks": open_tasks,
            "last_calls": calls,
            "taking_new_leads": takes_new_leads(membership.role, rep),
            "max_open_leads": rep.max_open if rep else None,
        }
    )
