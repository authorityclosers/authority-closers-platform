"""Slices 1-2 continued: organisations on the whole platform, and a person's full profile."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, ClassVar, Literal

from pydantic import Field
from sqlalchemy import func, select

from ac_platform.admin_actions.core import (
    ActionError,
    Ctx,
    Input,
    Outcome,
    TenantInput,
    action,
)
from ac_platform.admin_actions.leads import desk, lead_desk_call
from ac_platform.admin_actions.people import (
    EXAMPLE_PERSON,
    EXAMPLE_TENANT,
    domain,
    email_for,
    service,
)
from ac_platform.admin_actions.profile import PersonEditInput, _audit_tenant, _editable_person
from ac_platform.identity.models import Person
from ac_platform.identity.person_emails import owner_of
from ac_platform.lead_desk.older_leads import KEY as OLDER_KEY
from ac_platform.lead_desk.older_leads import OlderDays
from ac_platform.tenancy.models import Membership, Organisation, Tenant, TenantStatus

AREA = "Org & user profile"


class OrgListInput(Input):
    query: str | None = Field(default=None, max_length=80, description="Part of the name.")
    limit: int = Field(default=50, ge=1, le=500)


@action(
    "org.list",
    area=AREA,
    title="List every organisation (name, members, status)",
    input=OrgListInput,
    writes=False,
    tier="operator",
    covers=("org.list_organisations",),
    example={"query": "estate"},
)
async def org_list(ctx: Ctx, data: OrgListInput) -> Outcome:
    protected = [
        t
        for t in (
            getattr(ctx.settings, "operations_tenant_id", None),
            getattr(ctx.settings, "public_learner_tenant_id", None),
        )
        if t is not None
    ]
    members = (
        select(func.count())
        .select_from(Membership)
        .where(
            Membership.tenant_id == Organisation.tenant_id,
            Membership.role != "processing",
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
        .correlate(Organisation)
        .scalar_subquery()
    )
    query = (
        select(Organisation.tenant_id, Tenant.name, Tenant.status, members, Organisation.created_at)
        .join(Tenant, Tenant.id == Organisation.tenant_id)
        .where(
            Organisation.tenant_id.not_in(protected), Tenant.status != TenantStatus.DELETED.value
        )
        .order_by(Organisation.created_at.desc())
        .limit(data.limit)
    )
    if data.query:
        query = query.where(func.lower(Tenant.name).like(f"%{data.query.lower()}%"))
    rows = (await ctx.db.execute(query)).all()
    return Outcome(
        after=[
            {
                "tenant_id": str(tenant_id),
                "name": name,
                "status": status,
                "members": int(count or 0),
                "created_at": created.isoformat() if created else None,
            }
            for tenant_id, name, status, count, created in rows
        ]
    )


class CreateOrgInput(Input):
    name: str = Field(min_length=2, max_length=80)
    owner_email: str = Field(min_length=3, max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@action(
    "org.create",
    area=AREA,
    title="Create an organisation for a person with a verified account (they own it)",
    input=CreateOrgInput,
    writes=True,
    tier="operator",
    covers=("org.create_organisation",),
    example={"name": "Example Realty", "owner_email": "owner@example.com"},
    notes="The owner signs up first. Deleting an organisation stays an owner-approved data change.",
)
async def org_create(ctx: Ctx, data: CreateOrgInput) -> Outcome:
    # The owner's main address, or one they linked and proved (person_emails).
    found = await owner_of(ctx.db, data.owner_email)
    proven = (
        found.row.signs_in
        if found.row is not None
        else found.person is not None and found.person.email_verified_at is not None
    )
    owners: list[Person] = [found.person] if found.person is not None and proven else []
    if len(owners) != 1:
        raise ActionError(
            422,
            "owner_not_ready",
            "The owner needs a Sales XRay account with a verified e-mail first.",
        )
    made = await domain(
        service(ctx).create(
            data.name,
            owners[0].id,
            ctx.command_id,
            ctx.operator_reference or "admin-action",
            reason=ctx.reason,
        )
    )
    return Outcome(
        before=None,
        after={
            "tenant_id": str(made.tenant_id),
            "name": made.name,
            "owner": email_for(ctx, owners[0].email),
        },
        summary=f"Created {made.name}",
        changed=not made.replayed,
        undo_note="Deleting an organisation is an owner-approved data change, not an undo.",
    )


class PersonReadInput(PersonEditInput):
    TENANT_OPTIONAL: ClassVar[bool] = True


@action(
    "person.show",
    area=AREA,
    title="A person's profile: name, phone, photo, user id, title, team, completeness",
    input=PersonReadInput,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    covers=("profile.read_my_profile",),
    example={"person_id": EXAMPLE_PERSON},
    notes="The phone and e-mail are masked except for the superadmin.",
)
async def person_show(ctx: Ctx, data: PersonReadInput) -> Outcome:
    from ac_platform.identity.sales_xray_profile import (
        SalesXrayProfileError,
        get_sales_xray_profile,
    )

    person = (
        await _editable_person(ctx, data.person_id)
        if ctx.caller.tier == "org_admin"
        else (await ctx.db.get(Person, data.person_id))
    )
    if person is None:
        raise ActionError(404, "not_found", "No such person.")
    try:
        snap = await get_sales_xray_profile(ctx.db, person_id=person.id)
    except SalesXrayProfileError:
        snap = None
    full = ctx.caller.tier == "superadmin"
    phone = snap.phone_number_e164 if snap else None
    shown: dict[str, Any] = {
        "person_id": str(person.id),
        "name": person.display_name,
        "email": email_for(ctx, person.email),
        "verified": person.email_verified_at is not None,
        "status": person.status,
    }
    if snap is not None:
        shown.update(
            {
                "phone": phone if full or not phone else f"{phone[:3]}******{phone[-2:]}",
                "phone_verified": snap.phone_verified,
                "photo": "own" if snap.own_photo else ("google" if snap.photo_url else "initials"),
                "handle": snap.handle,
                "title": snap.title,
                "team": snap.team,
                "profile_complete": snap.profile_complete,
                "missing": list(snap.missing),
            }
        )
    return Outcome(after=shown)


class DetailsInput(PersonEditInput):
    handle: str | None = Field(default=None, max_length=30)
    title: str | None = Field(default=None, max_length=80)
    team: str | None = Field(default=None, max_length=80)


@action(
    "person.set_details",
    area=AREA,
    title="Set a person's user id (handle), job title and team",
    input=DetailsInput,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    covers=("profile.set_details",),
    example={"person_id": EXAMPLE_PERSON, "title": "Sales manager", "team": "Pune"},
    notes="Only the fields you send change. A user id can change again only after 30 days.",
)
async def person_set_details(ctx: Ctx, data: DetailsInput) -> Outcome:
    from ac_platform.identity.sales_xray_profile import (
        SalesXrayProfileError,
        get_sales_xray_profile,
        update_profile_details,
    )

    person = await _editable_person(ctx, data.person_id)
    if data.handle is None and data.title is None and data.team is None:
        raise ActionError(422, "nothing_to_change", "Send handle, title or team.")
    try:
        snap = await get_sales_xray_profile(ctx.db, person_id=person.id)
    except SalesXrayProfileError as error:
        raise ActionError(409, "no_profile", str(error)) from None
    before = {"handle": snap.handle, "title": snap.title, "team": snap.team}
    wanted = {
        "handle": data.handle if data.handle is not None else snap.handle,
        "title": data.title if data.title is not None else snap.title,
        "team": data.team if data.team is not None else snap.team,
    }
    if wanted == before:
        return Outcome(before=before, after=before, summary="No change", changed=False)
    try:
        await update_profile_details(
            ctx.db,
            person_id=person.id,
            session_id=None,
            tenant_id=_audit_tenant(ctx),
            handle=data.handle,
            title=wanted["title"],
            team=wanted["team"],
            expected_revision=snap.details_revision,
        )
    except SalesXrayProfileError as error:
        raise ActionError(409, "refused", str(error)) from None
    except ValueError as error:
        raise ActionError(422, "invalid_input", str(error)) from None
    undo_input: dict[str, Any] = {
        "person_id": str(person.id),
        "title": before["title"] or "",
        "team": before["team"] or "",
    }
    if ctx.caller.tier == "org_admin":
        undo_input["tenant_id"] = str(ctx.tenant_id)
    return Outcome(
        before=before,
        after=wanted,
        summary=f"Profile details for {person.display_name}",
        undo={"action": "person.set_details", "input": undo_input},
        undo_note="Undo puts the title and team back; a user id stays (30-day rule).",
    )


class DesktopUiInput(TenantInput):
    ui: Literal["classic", "calm", "choose"] = Field(
        description="classic: today's desktop. calm: the new desktop (BUILD-PLAN S0). "
        "choose: classic until each person picks, and each is invited once to try the new one. "
        "A person's own pick (Layout: Classic / New) beats this default. Phones never change."
    )


@action(
    "org.set_desktop_ui",
    area=AREA,
    title="Turn the new desktop layout (Calm Command) on or off for one organisation",
    input=DesktopUiInput,
    writes=True,
    tier="operator",
    example={"tenant_id": EXAMPLE_TENANT, "ui": "calm"},
    notes="The workspace setting desktop_ui (switch desktop_calm), the company default that "
    "owners and admins also set in Settings, Company. A person's own pick (Layout in the You "
    "menu) and a viewer's ?ui= cookie come first, and the global kill "
    "(APP_FEATURES_OFF=desktop_calm) beats all. Phones and tablets under 900 px never change.",
)
async def org_set_desktop_ui(ctx: Ctx, data: DesktopUiInput) -> Outcome:
    before = await lead_desk_call(desk(ctx).set_desktop_ui(data.ui))
    if before == data.ui:
        return Outcome(
            before={"desktop_ui": before},
            after={"desktop_ui": before},
            summary="No change",
            changed=False,
        )
    return Outcome(
        before={"desktop_ui": before},
        after={"desktop_ui": data.ui},
        summary=f"Desktop layout: {data.ui}",
        undo={
            "action": "org.set_desktop_ui",
            "input": {"tenant_id": str(ctx.tenant_id), "ui": before},
        },
    )


class FoundersBrainInput(TenantInput):
    on: bool = Field(
        description="True turns Founders Brain v0 on for this organisation: its owner and "
        "admins answer a short interview in Sales X-Ray, and Ask Dipak shows the founder's "
        "answer before Dipak's lesson. False turns it off; answers already given are kept."
    )


@action(
    "org.set_founders_brain",
    area=AREA,
    title="Turn Founders Brain on or off for one organisation",
    input=FoundersBrainInput,
    writes=True,
    tier="operator",
    example={"tenant_id": EXAMPLE_TENANT, "on": True},
    notes="The workspace setting founders_brain in the Lead Desk settings (founders_brain.py). "
    "Off for every organisation until turned on here; with it off nothing in the app changes.",
)
async def org_set_founders_brain(ctx: Ctx, data: FoundersBrainInput) -> Outcome:
    from ac_platform.ask_dipak import founders_brain

    assert ctx.tenant_id is not None
    before = await founders_brain.set_enabled(ctx.db, ctx.tenant_id, data.on, None)
    if before == data.on:
        return Outcome(
            before={"founders_brain": before},
            after={"founders_brain": before},
            summary="No change",
            changed=False,
        )
    return Outcome(
        before={"founders_brain": before},
        after={"founders_brain": data.on},
        summary=f"Founders Brain: {'on' if data.on else 'off'}",
        undo={
            "action": "org.set_founders_brain",
            "input": {"tenant_id": str(ctx.tenant_id), "on": before},
        },
    )


class MarketWatchInput(TenantInput):
    on: bool = Field(
        description="True turns Your market on for this organisation: its owner sees who else "
        "sells the same near them, what changed in the trade this week, and cards for what to "
        "say, each with its source and day. False turns it off; what was found is kept."
    )


@action(
    "org.set_market_watch",
    area=AREA,
    title="Turn Your market on or off for one organisation",
    input=MarketWatchInput,
    writes=True,
    tier="operator",
    example={"tenant_id": EXAMPLE_TENANT, "on": True},
    notes="The workspace setting market_watch in the Lead Desk settings (market_watch/store.py). "
    "Off for every organisation until turned on here. On, it still looks nothing up before its "
    "daily money in Admin's AI spend is above ₹0 and the privacy page names the AI company.",
)
async def org_set_market_watch(ctx: Ctx, data: MarketWatchInput) -> Outcome:
    from ac_platform.market_watch import store

    assert ctx.tenant_id is not None
    before = await store.set_enabled(ctx.db, ctx.tenant_id, data.on, None)
    if before == data.on:
        return Outcome(
            before={"market_watch": before},
            after={"market_watch": before},
            summary="No change",
            changed=False,
        )
    return Outcome(
        before={"market_watch": before},
        after={"market_watch": data.on},
        summary=f"Your market: {'on' if data.on else 'off'}",
        undo={
            "action": "org.set_market_watch",
            "input": {"tenant_id": str(ctx.tenant_id), "on": before},
        },
    )


class CompanyNumberInput(TenantInput):
    on: bool = Field(
        description="True shows this organisation's owner and admins the company number's "
        "set-up (Settings, Selling) and lets its calls go from that number once it is live. "
        "False hides it and stops new calls from it, unless staff also listed the "
        "organisation in AC_TELEPHONY_TENANTS; the set-up already done is kept."
    )


@action(
    "org.set_company_number",
    area=AREA,
    title="Turn the company number on or off for one organisation",
    input=CompanyNumberInput,
    writes=True,
    tier="operator",
    example={"tenant_id": EXAMPLE_TENANT, "on": True},
    notes="The workspace setting company_number_on (lead_desk/telephony/number_setup.py). Off "
    "for every organisation until turned on here. It never lifts the legal check: calls to "
    "real customers wait for AC_TELEPHONY_COUNSEL_CLEARED.",
)
async def org_set_company_number(ctx: Ctx, data: CompanyNumberInput) -> Outcome:
    from ac_platform.lead_desk.telephony import number_setup

    assert ctx.tenant_id is not None
    before = await number_setup.set_switch(ctx.db, ctx.tenant_id, data.on, datetime.now(UTC))
    if before == data.on:
        return Outcome(
            before={"company_number": before},
            after={"company_number": before},
            summary="No change",
            changed=False,
        )
    return Outcome(
        before={"company_number": before},
        after={"company_number": data.on},
        summary=f"Company number: {'on' if data.on else 'off'}",
        undo={
            "action": "org.set_company_number",
            "input": {"tenant_id": str(ctx.tenant_id), "on": before},
        },
    )


class OlderAfterInput(TenantInput):
    older_after_days: OlderDays | None = Field(description="Days of inactivity. Null means never.")


@action(
    "org.set_older_after",
    area=AREA,
    title="Choose when inactive leads move to Older on the new desktop",
    input=OlderAfterInput,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    example={"tenant_id": EXAMPLE_TENANT, OLDER_KEY: 30},
    notes="Changes only what the new desktop lists on read. No lead is updated.",
)
async def org_set_older_after(ctx: Ctx, data: OlderAfterInput) -> Outcome:
    before = await lead_desk_call(desk(ctx).set_older_after(data.older_after_days))
    previous = {OLDER_KEY: before}
    if before == data.older_after_days:
        return Outcome(before=previous, after=previous, summary="No change", changed=False)
    return Outcome(
        before=previous,
        after={OLDER_KEY: data.older_after_days},
        summary="Updated when leads move to Older",
        undo={
            "action": "org.set_older_after",
            "input": {"tenant_id": str(ctx.tenant_id), **previous},
        },
    )
