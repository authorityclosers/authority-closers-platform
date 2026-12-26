"""Slice 2: organisation and person profile: names, details, the organisation's logo and a
person's photo (owner, 10 Dec 2026: "down to small things like changing an organisation's
image or any user's image").

Images come as base64 in the input (the CLI reads a file for you). They pass the same checks
the app's uploads do; a dry run checks the image and stores nothing.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
from typing import Any, ClassVar, Literal
from uuid import UUID

from pydantic import Field
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

from ac_platform.admin_actions.core import ActionError, Ctx, Outcome, TenantInput, action
from ac_platform.admin_actions.people import (
    EXAMPLE_PERSON,
    EXAMPLE_TENANT,
    domain,
    members,
)
from ac_platform.identity.models import Person
from ac_platform.identity.sales_xray_profile_models import PersonPhoto
from ac_platform.organisations.settings import (
    OrganisationDetails,
    OrganisationSettingsService,
    logo_key,
    settings_result,
)
from ac_platform.tenancy.models import Membership, Organisation, Tenant

AREA = "Org & user profile"
ImageType = Literal["image/png", "image/jpeg", "image/webp"]
DETAIL_FIELDS = ("legal_name", "gstin", "address", "industry", "team_size", "website", "city")
# 2 MB of image is about 2.8 M base64 characters.
MAX_BASE64 = 2_800_000


async def _org(ctx: Ctx) -> tuple[Tenant, Organisation]:
    assert ctx.tenant_id is not None
    tenant = await ctx.db.get(Tenant, ctx.tenant_id)
    organisation = await ctx.db.get(Organisation, ctx.tenant_id)
    if tenant is None or organisation is None:
        raise ActionError(404, "organisation_not_found", "Organisation not found.")
    return tenant, organisation


def _view(tenant: Tenant, organisation: Organisation) -> dict[str, Any]:
    return dict(settings_result(tenant, organisation))


def _settings_service(ctx: Ctx) -> OrganisationSettingsService:
    s = ctx.settings
    if s is None or s.operations_tenant_id is None or s.public_learner_tenant_id is None:
        raise ActionError(503, "not_ready", "Organisation settings aren't set up on this server.")
    return OrganisationSettingsService(
        ctx.db,
        operations_tenant_id=s.operations_tenant_id,
        public_learner_tenant_id=s.public_learner_tenant_id,
    )


def _decode(data: str, limit: int) -> bytes:
    raw = data.split(",", 1)[1] if data.startswith("data:") else data
    try:
        blob = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError):
        raise ActionError(422, "bad_image", "image_base64 is not valid base64.") from None
    if not 0 < len(blob) <= limit:
        raise ActionError(422, "bad_image", "Images must be at most 2 MB.")
    return blob


class TenantOnly(TenantInput):
    pass


@action(
    "org.show",
    area=AREA,
    covers=("org.read_organisation", "org.read_company_details"),
    title="An organisation's name, details and logo",
    input=TenantOnly,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    example={"tenant_id": EXAMPLE_TENANT},
)
async def org_show(ctx: Ctx, data: TenantOnly) -> Outcome:
    tenant, organisation = await _org(ctx)
    view = _view(tenant, organisation)
    view["members"] = len(await members(ctx, tenant.id))
    return Outcome(after=view)


async def _save_details(ctx: Ctx, details: OrganisationDetails) -> None:
    """An organisation's key saves through the app's own settings service (its role checks
    and audit row); a platform caller writes the same fields, audited by the runner."""
    assert ctx.tenant_id is not None
    if ctx.caller.tier == "org_admin":
        await domain(
            _settings_service(ctx).save(
                ctx.tenant_id, ctx.command_id, actor_person_id=ctx.caller.person_id, details=details
            )
        )
        return
    tenant = await ctx.db.scalar(
        select(Tenant).where(Tenant.id == ctx.tenant_id).with_for_update(nowait=True)
    )
    organisation = await ctx.db.get(Organisation, ctx.tenant_id)
    assert tenant is not None and organisation is not None
    tenant.name = details.name
    organisation.details = details.model_dump(exclude={"name"})
    tenant.revision += 1
    await ctx.db.flush()


def _details_now(tenant: Tenant, organisation: Organisation) -> OrganisationDetails:
    return OrganisationDetails(name=tenant.name, **organisation.details)


class RenameOrgInput(TenantInput):
    name: str = Field(min_length=2, max_length=80)


@action(
    "org.rename",
    area=AREA,
    covers=("org.rename_organisation",),
    title="Rename an organisation",
    input=RenameOrgInput,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    example={"tenant_id": EXAMPLE_TENANT, "name": "Estate Autopilots"},
)
async def org_rename(ctx: Ctx, data: RenameOrgInput) -> Outcome:
    tenant, organisation = await _org(ctx)
    before = {"name": tenant.name}
    if tenant.name == data.name:
        return Outcome(before=before, after=before, summary="No change", changed=False)
    current = _details_now(tenant, organisation)
    await _save_details(ctx, current.model_copy(update={"name": data.name}))
    return Outcome(
        before=before,
        after={"name": data.name},
        summary=f"Renamed '{before['name']}' -> '{data.name}'",
        undo={
            "action": "org.rename",
            "input": {"tenant_id": str(tenant.id), "name": before["name"]},
        },
    )


class DetailsInput(TenantInput):
    legal_name: str | None = Field(default=None, max_length=200)
    gstin: str | None = Field(default=None, max_length=32)
    address: str | None = Field(default=None, max_length=1000)
    industry: str | None = Field(default=None, max_length=100)
    team_size: str | None = Field(default=None, max_length=80)
    website: str | None = Field(default=None, max_length=500)
    city: str | None = Field(default=None, max_length=100)


@action(
    "org.set_details",
    area=AREA,
    covers=("org.update_company_details",),
    title="Change an organisation's details (legal name, GSTIN, address, city, website...)",
    input=DetailsInput,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    example={"tenant_id": EXAMPLE_TENANT, "city": "Pune", "website": "https://example.com"},
    notes='Only the fields you send change; send "" to clear one.',
)
async def org_set_details(ctx: Ctx, data: DetailsInput) -> Outcome:
    tenant, organisation = await _org(ctx)
    current = _details_now(tenant, organisation)
    changes = {f: getattr(data, f) for f in DETAIL_FIELDS if getattr(data, f) is not None}
    if not changes:
        raise ActionError(422, "nothing_to_change", "Send at least one detail field.")
    before = {f: getattr(current, f) for f in changes}
    if all(before[f] == v for f, v in changes.items()):
        return Outcome(before=before, after=before, summary="No change", changed=False)
    try:
        updated = OrganisationDetails.model_validate({**current.model_dump(), **changes})
    except ValueError as error:
        raise ActionError(422, "invalid_input", str(error)) from None
    await _save_details(ctx, updated)
    return Outcome(
        before=before,
        after=changes,
        summary="Details: " + ", ".join(sorted(changes)),
        undo={"action": "org.set_details", "input": {"tenant_id": str(tenant.id), **before}},
    )


class LogoInput(TenantInput):
    image_base64: str = Field(min_length=8, max_length=MAX_BASE64)
    content_type: ImageType


def _avatar_runtime(ctx: Ctx) -> Any:
    from ac_platform.media.local_avatar_runtime import LocalAvatarRuntime

    runtime = getattr(ctx.state, "organisation_avatar_runtime", None)
    if not isinstance(runtime, LocalAvatarRuntime):
        raise ActionError(503, "media_unavailable", "Logo storage isn't available on this server.")
    return runtime


@action(
    "org.set_logo",
    area=AREA,
    covers=("org.set_logo",),
    title="Set an organisation's logo (PNG, JPG or WebP up to 2 MB)",
    input=LogoInput,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    example={"tenant_id": EXAMPLE_TENANT, "image_base64": "<base64>", "content_type": "image/png"},
    notes="The CLI takes --file logo.png. The image is re-encoded and scanned as in the app; "
    "undo puts the previous logo back.",
)
async def org_set_logo(ctx: Ctx, data: LogoInput) -> Outcome:
    from ac_platform.media.errors import MediaProcessingError
    from ac_platform.media.local_avatar_processing import (
        MAX_LOGO_BYTES,
        sanitize_organisation_logo,
    )

    tenant, organisation = await _org(ctx)
    body = _decode(data.image_base64, MAX_LOGO_BYTES)
    try:
        pixels = await run_in_threadpool(sanitize_organisation_logo, body, data.content_type)
    except MediaProcessingError:
        raise ActionError(
            422, "bad_image", "Use a valid still PNG, JPG or WebP up to 2 MB."
        ) from None
    before = {"logo_id": str(organisation.logo_id) if organisation.logo_id else None}
    image_sha = hashlib.sha256(body).hexdigest()
    new_id = ctx.command_id
    if ctx.apply:
        runtime = _avatar_runtime(ctx)
        key = logo_key(tenant.id, new_id)

        def store_and_scan() -> None:
            meta = runtime.storage.put(object_key=key, body=pixels, content_type="image/webp")
            scan = runtime.service.scanner.scan(
                storage=runtime.storage,
                object_key=key,
                declared_content_type="image/webp",
                content_length=len(pixels),
                checksum_sha256=meta.checksum_sha256,
            )
            if not scan.clean or scan.verified_checksum_sha256 != meta.checksum_sha256:
                raise ActionError(422, "bad_image", "The logo failed image inspection.")

        await run_in_threadpool(store_and_scan)
    if ctx.caller.tier == "org_admin":
        await domain(
            _settings_service(ctx).save(
                tenant.id,
                ctx.command_id,
                actor_person_id=ctx.caller.person_id,
                logo_id=new_id,
                image_sha256=image_sha,
            )
        )
    else:
        organisation.logo_id = new_id
        tenant.revision += 1
        await ctx.db.flush()
    undo = (
        {
            "action": "org.restore_logo",
            "input": {"tenant_id": str(tenant.id), "logo_id": before["logo_id"]},
        }
        if before["logo_id"]
        else {"action": "org.remove_logo", "input": {"tenant_id": str(tenant.id)}}
    )
    return Outcome(
        before=before,
        after={"logo_id": str(new_id), "image_sha256": image_sha[:16], "bytes": len(pixels)},
        summary=f"New logo for {tenant.name}",
        undo=undo,
    )


@action(
    "org.remove_logo",
    area=AREA,
    covers=("org.set_logo",),
    title="Remove an organisation's logo (initials show instead)",
    input=TenantOnly,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    example={"tenant_id": EXAMPLE_TENANT},
)
async def org_remove_logo(ctx: Ctx, data: TenantOnly) -> Outcome:
    tenant, organisation = await _org(ctx)
    before = {"logo_id": str(organisation.logo_id) if organisation.logo_id else None}
    if organisation.logo_id is None:
        return Outcome(before=before, after=before, summary="No logo", changed=False)
    organisation.logo_id = None
    tenant.revision += 1
    await ctx.db.flush()
    return Outcome(
        before=before,
        after={"logo_id": None},
        summary=f"Logo removed for {tenant.name}",
        undo={
            "action": "org.restore_logo",
            "input": {"tenant_id": str(tenant.id), "logo_id": before["logo_id"]},
        },
    )


class RestoreLogoInput(TenantInput):
    logo_id: UUID


@action(
    "org.restore_logo",
    area=AREA,
    covers=("org.set_logo",),
    title="Put back an earlier logo by its id (what undo uses)",
    input=RestoreLogoInput,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    example={"tenant_id": EXAMPLE_TENANT, "logo_id": "44444444-4444-4444-8444-444444444444"},
)
async def org_restore_logo(ctx: Ctx, data: RestoreLogoInput) -> Outcome:
    tenant, organisation = await _org(ctx)
    runtime = getattr(ctx.state, "organisation_avatar_runtime", None)
    if runtime is not None:
        try:
            await run_in_threadpool(runtime.storage.read, logo_key(tenant.id, data.logo_id))
        except Exception:
            raise ActionError(404, "logo_not_found", "That logo is no longer stored.") from None
    before = {"logo_id": str(organisation.logo_id) if organisation.logo_id else None}
    if organisation.logo_id == data.logo_id:
        return Outcome(before=before, after=before, summary="No change", changed=False)
    organisation.logo_id = data.logo_id
    tenant.revision += 1
    await ctx.db.flush()
    undo = (
        {
            "action": "org.restore_logo",
            "input": {"tenant_id": str(tenant.id), "logo_id": before["logo_id"]},
        }
        if before["logo_id"]
        else {"action": "org.remove_logo", "input": {"tenant_id": str(tenant.id)}}
    )
    return Outcome(
        before=before,
        after={"logo_id": str(data.logo_id)},
        summary=f"Earlier logo back for {tenant.name}",
        undo=undo,
    )


# ----- a person's name and photo ------------------------------------------------------------


class PersonEditInput(TenantInput):
    """The organisation is how an org key reaches the person; platform callers may leave it out."""

    TENANT_OPTIONAL: ClassVar[bool] = True
    person_id: UUID


async def _editable_person(ctx: Ctx, person_id: UUID) -> Person:
    person = await ctx.db.get(Person, person_id)
    if person is None:
        raise ActionError(404, "not_found", "No such person.")
    if ctx.caller.tier != "org_admin":
        return person
    # An organisation's key edits only its own people: active here, not an owner (unless that
    # owner holds the key), and in no other organisation (a name and photo are global).
    assert ctx.tenant_id is not None
    here = (await members(ctx, ctx.tenant_id)).get(person_id)
    if here is None:
        raise ActionError(404, "not_a_member", "That person is not an active member here.")
    if here.role == "owner" and person_id != ctx.caller.person_id:
        raise ActionError(403, "owner_only", "Only an owner's own key changes their profile.")
    elsewhere = await ctx.db.scalar(
        select(Membership.tenant_id)
        .join(Organisation, Organisation.tenant_id == Membership.tenant_id)
        .where(
            Membership.person_id == person_id,
            Membership.tenant_id != ctx.tenant_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
        .limit(1)
    )
    if elsewhere is not None:
        raise ActionError(
            403,
            "shared_person",
            "This person is also in another organisation; ask Sales XRay support to change it.",
        )
    return person


def _audit_tenant(ctx: Ctx) -> UUID:
    chosen = ctx.tenant_id or getattr(ctx.settings, "operations_tenant_id", None)
    if chosen is None:
        raise ActionError(503, "not_ready", "Profile changes aren't set up on this server.")
    return chosen


class RenamePersonInput(PersonEditInput):
    name: str = Field(min_length=1, max_length=120)


@action(
    "person.rename",
    area=AREA,
    covers=("profile.update_name_phone",),
    title="Change a person's display name",
    input=RenamePersonInput,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    example={"person_id": EXAMPLE_PERSON, "name": "Ketan Bathe"},
)
async def person_rename(ctx: Ctx, data: RenamePersonInput) -> Outcome:
    person = await _editable_person(ctx, data.person_id)
    before = {"name": person.display_name}
    if person.display_name == data.name:
        return Outcome(before=before, after=before, summary="No change", changed=False)
    person.display_name = data.name
    person.revision += 1
    await ctx.db.flush()
    undo_input: dict[str, Any] = {"person_id": str(person.id), "name": before["name"]}
    if ctx.caller.tier == "org_admin":
        undo_input["tenant_id"] = str(ctx.tenant_id)
    return Outcome(
        before=before,
        after={"name": data.name},
        summary=f"'{before['name']}' -> '{data.name}'",
        undo={"action": "person.rename", "input": undo_input} if before["name"] else None,
        undo_note="" if before["name"] else "There was no name before.",
    )


class PhotoInput(PersonEditInput):
    image_base64: str = Field(min_length=8, max_length=MAX_BASE64)
    content_type: ImageType


@action(
    "person.set_photo",
    area=AREA,
    covers=("profile.set_photo",),
    title="Set a person's profile photo (JPEG, PNG or WebP up to 2 MB)",
    input=PhotoInput,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    example={"person_id": EXAMPLE_PERSON, "image_base64": "<base64>", "content_type": "image/jpeg"},
    notes="The CLI takes --file photo.jpg. Resized to 256 px as in the app. The old photo is not "
    "kept, so there is no undo: remove it to go back to Google's photo or initials.",
)
async def person_set_photo(ctx: Ctx, data: PhotoInput) -> Outcome:
    from ac_platform.identity import person_photos

    person = await _editable_person(ctx, data.person_id)
    body = _decode(data.image_base64, person_photos.MAX_BYTES)
    if person_photos._kind(body) != data.content_type:
        raise ActionError(422, "bad_image", "The image isn't the content_type you named.")
    had = await ctx.db.scalar(
        select(PersonPhoto.person_id).where(PersonPhoto.person_id == person.id)
    )
    url = None
    if ctx.apply:
        try:
            url = await person_photos.save_upload(
                ctx.db,
                person_id=person.id,
                session_id=None,
                tenant_id=_audit_tenant(ctx),
                content_type=data.content_type,
                data=body,
            )
        except person_photos.PhotoRejected as error:
            raise ActionError(422, "bad_image", str(error)) from None
    return Outcome(
        before={"had_photo": had is not None},
        after={"photo": "set", "url": url, "sha256": hashlib.sha256(body).hexdigest()[:16]},
        summary=f"New photo for {person.display_name}",
        undo_note="The old photo is not kept; use person.remove_photo to go back to initials.",
    )


@action(
    "person.remove_photo",
    area=AREA,
    covers=("profile.set_photo",),
    title="Remove a person's uploaded photo (back to Google's photo or initials)",
    input=PersonEditInput,
    writes=True,
    tier="org_admin",
    org_scope="org:manage",
    destructive=True,
    example={"person_id": EXAMPLE_PERSON},
)
async def person_remove_photo(ctx: Ctx, data: PersonEditInput) -> Outcome:
    from ac_platform.identity import person_photos

    person = await _editable_person(ctx, data.person_id)
    had = await ctx.db.scalar(
        select(PersonPhoto.person_id).where(PersonPhoto.person_id == person.id)
    )
    if had is None:
        return Outcome(before={"had_photo": False}, after={"had_photo": False}, changed=False)
    if ctx.apply:
        await person_photos.remove_upload(
            ctx.db, person_id=person.id, session_id=None, tenant_id=_audit_tenant(ctx)
        )
    return Outcome(
        before={"had_photo": True},
        after={"had_photo": False},
        summary=f"Photo removed for {person.display_name}",
        undo_note="The removed photo is not kept; set a new one with person.set_photo.",
    )
