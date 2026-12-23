"""Slice 3: leads and lead rules (owner, 10 Dec 2026). Each runs through the Lead Desk the app
uses (LeadDesk, the bulk jobs with their own Undo, the routing rules), as the organisation's
owner for a platform caller, as the key's own person (owner or admin) for an organisation's
key. A bulk change over many leads needs a production snapshot first (runner.py)."""

from __future__ import annotations

from datetime import date
from typing import Any, Literal
from uuid import UUID

from pydantic import AwareDatetime, Field, model_validator

from ac_platform.admin_actions.core import ActionError, Ctx, Input, Outcome, TenantInput, action
from ac_platform.admin_actions.people import EXAMPLE_PERSON, EXAMPLE_TENANT, members

AREA = "Leads"
RULES_AREA = "Sources, forms & rules"
EXAMPLE_LEAD = "55555555-5555-4555-8555-555555555555"
PAGE = 100


def desk(ctx: Ctx) -> Any:
    from ac_platform.lead_desk.store import LeadDesk, Viewer

    assert ctx.tenant_id is not None
    if ctx.caller.tier == "org_admin":
        role = "owner" if ctx.caller.is_owner else "admin"
        name = ctx.caller.key_prefix or "Admin key"
    else:
        role, name = "owner", "Sales XRay admin"
    return LeadDesk(
        ctx.db,
        Viewer(person_id=ctx.caller.person_id, tenant_id=ctx.tenant_id, role=role, name=name),
    )


async def lead_desk_call(change: Any) -> Any:
    from ac_platform.lead_desk.errors import DeskError

    try:
        return await change
    except DeskError as error:
        status = getattr(error, "status", 422)
        raise ActionError(
            status if isinstance(status, int) else 422, "refused", str(error)
        ) from None
    except ValueError as error:
        raise ActionError(422, "refused", str(error)) from None


async def _member_or_refuse(ctx: Ctx, person_id: UUID | None) -> None:
    assert ctx.tenant_id is not None
    if person_id is not None and person_id not in await members(ctx, ctx.tenant_id):
        raise ActionError(422, "not_a_member", "Leads go only to an active member.")


# ----- reading -------------------------------------------------------------------------------


class Where(Input):
    """The Leads list's own filter (GET /v1/lead-desk/leads)."""

    scope: Literal["team", "unassigned"] = "team"
    side: Literal["inbound", "cold"] | None = None
    stage: str | None = Field(default=None, max_length=16)
    step: str | None = Field(default=None, max_length=40)
    search: str | None = Field(default=None, max_length=80)
    owner: UUID | None = None
    pipeline: str | None = Field(default=None, max_length=40)
    source: str | None = Field(default=None, max_length=120)
    shelf: Literal["archived", "bin"] | None = None


class LeadListInput(TenantInput):
    where: Where = Field(default_factory=Where)
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=50, ge=1, le=PAGE)


def _row(row: Any) -> dict[str, Any]:
    return {
        "lead_id": str(row.lead_id),
        "name": row.name,
        "company": row.company,
        "city": row.city,
        "phone_last4": row.phone_last4,
        "stage": row.stage_label,
        "step": getattr(row, "step", None),
        "source": row.source_label,
        "owner_person_id": str(row.owner_person_id) if row.owner_person_id else None,
        "owner": row.owner_name,
        "next_action_at": row.next_action_at.isoformat() if row.next_action_at else None,
        "created_at": row.created_at.isoformat(),
    }


@action(
    "leads.list",
    area=AREA,
    title="List an organisation's leads with the Leads list's filters",
    input=LeadListInput,
    writes=False,
    tier="org_admin",
    org_scope="leads:read",
    covers=("leads.list", "leads.list_leads", "leads.search"),
    example={"tenant_id": EXAMPLE_TENANT, "where": {"scope": "unassigned"}, "limit": 20},
    notes="Phones show their last four digits only.",
)
async def leads_list(ctx: Ctx, data: LeadListInput) -> Outcome:
    w = data.where
    page = await lead_desk_call(
        desk(ctx).leads(
            scope=w.scope,
            stage=w.stage,
            search=w.search,
            offset=data.offset,
            limit=data.limit,
            owner=w.owner,
            pipeline=w.pipeline,
            source=w.source,
            side=w.side,
            step=w.step,
            shelf=w.shelf,
        )
    )
    return Outcome(
        after={
            "total": page.total,
            "next_offset": page.next_offset,
            "stage_counts": dict(page.stage_counts),
            "leads": [_row(row) for row in page.leads],
        }
    )


class LeadInput(TenantInput):
    lead_id: UUID


@action(
    "leads.show",
    area=AREA,
    title="One lead: details, owner, stage, source, answers and history",
    input=LeadInput,
    writes=False,
    tier="org_admin",
    org_scope="leads:read",
    covers=("leads.get",),
    example={"tenant_id": EXAMPLE_TENANT, "lead_id": EXAMPLE_LEAD},
)
async def leads_show(ctx: Ctx, data: LeadInput) -> Outcome:
    detail = await lead_desk_call(desk(ctx).detail(data.lead_id))
    full = ctx.caller.tier in {"superadmin", "org_admin"}
    shown = _row(detail.lead)
    shown.update(
        {
            "phone": detail.phone if full else None,
            "email": detail.email if full else None,
            "owner_reason": detail.owner_reason,
            "next_action_note": detail.next_action_note,
            "fields": [f.model_dump(mode="json") for f in detail.fields],
            "source_fields": [f.model_dump(mode="json") for f in detail.source_fields],
            "attribution": dict(detail.attribution),
            "events": [e.model_dump(mode="json") for e in detail.events[:30]],
        }
    )
    return Outcome(after=shown)


# ----- adding ---------------------------------------------------------------------------------


class AddLeadInput(TenantInput):
    name: str = Field(min_length=1, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=320)
    company: str | None = Field(default=None, max_length=120)
    city: str | None = Field(default=None, max_length=120)
    note: str | None = Field(default=None, max_length=1000)
    owner_person_id: UUID | None = Field(default=None, description="None: the lead rules pick.")
    pipeline: str | None = Field(default=None, max_length=40)
    side: Literal["live", "cold"] = "live"


@action(
    "leads.add",
    area=AREA,
    title="Add one lead (to a person, or by the lead rules)",
    input=AddLeadInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:write",
    covers=("leads.add",),
    example={"tenant_id": EXAMPLE_TENANT, "name": "Asha Rao", "phone": "+919800000000"},
    notes="The same name and phone again is caught as a repeat, as in the app.",
)
async def leads_add(ctx: Ctx, data: AddLeadInput) -> Outcome:
    from ac_platform.lead_desk.contracts import NewLead

    await _member_or_refuse(ctx, data.owner_person_id)
    made = await lead_desk_call(
        desk(ctx).add(
            NewLead(
                command_id=ctx.command_id,
                name=data.name,
                phone=data.phone,
                email=data.email,
                company=data.company,
                city=data.city,
                note=data.note,
                assign="person" if data.owner_person_id else "rules",
                person_id=data.owner_person_id,
                pipeline=data.pipeline,
                side=data.side,
            )
        )
    )
    row = made.lead
    return Outcome(
        after={
            "lead_id": str(row.lead_id),
            "owner_person_id": str(row.owner_person_id) if row.owner_person_id else None,
            "stage": row.stage_label,
        },
        summary=f"Lead {row.name} added",
        undo={
            "action": "leads.shelve",
            "input": {
                "tenant_id": str(ctx.tenant_id),
                "lead_ids": [str(row.lead_id)],
                "move": "bin",
            },
        },
        undo_note="Undo moves the lead to the Bin (kept 30 days).",
    )


# ----- bulk changes (the app's bulk jobs) ----------------------------------------------------


class Selection(TenantInput):
    lead_ids: list[UUID] | None = Field(default=None, min_length=1, max_length=2000)
    where: Where | None = None
    expected_total: int | None = Field(
        default=None, ge=1, description="The count you saw; refused when the list changed."
    )

    @model_validator(mode="after")
    def _one(self) -> Selection:
        if (self.lead_ids is None) == (self.where is None):
            raise ValueError("Choose lead_ids or where, not both.")
        return self


async def _bulk(ctx: Ctx, data: Selection, act: str, **fields: Any) -> Outcome:
    from ac_platform.lead_desk import bulk_jobs
    from ac_platform.lead_desk.contracts import BulkJobCommand, LeadFilter

    selection = None
    if data.where is not None:
        selection = LeadFilter(**data.where.model_dump(exclude_none=True))
    command = BulkJobCommand(
        command_id=ctx.command_id,
        lead_ids=tuple(dict.fromkeys(data.lead_ids)) if data.lead_ids else None,
        filter=selection,
        expected_total=data.expected_total,
        action=act,
        **fields,
    )
    job = await lead_desk_call(bulk_jobs.run(desk(ctx), command))
    failed = {item.reason: item.count for item in job.failed}
    return Outcome(
        before={"selected": job.selected, "not_found": job.not_found},
        after={
            "changed": job.changed,
            "unchanged": job.unchanged,
            "failed": failed,
            "job_id": str(job.job_id),
        },
        summary=job.words,
        changed=bool(job.changed),
        rows=job.changed,
        undo={
            "action": "leads.undo_bulk",
            "input": {"tenant_id": str(ctx.tenant_id), "job_id": str(job.job_id)},
        }
        if job.changed
        else None,
        undo_note="" if job.changed else "Nothing changed.",
    )


class AssignInput(Selection):
    to_person_id: UUID | None = Field(default=None, description="None: the lead rules pick.")


@action(
    "leads.assign",
    area=AREA,
    title="Give leads to a person, or by the lead rules (up to 2,000 at once)",
    input=AssignInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:assign",
    bulk=True,
    covers=("leads.assign", "leads.bulk_assign"),
    example={
        "tenant_id": EXAMPLE_TENANT,
        "where": {"owner": EXAMPLE_PERSON},
        "to_person_id": EXAMPLE_PERSON,
    },
    notes="Every lead one person owns: where.owner = that person.",
)
async def leads_assign(ctx: Ctx, data: AssignInput) -> Outcome:
    await _member_or_refuse(ctx, data.to_person_id)
    return await _bulk(ctx, data, "assign", person_id=data.to_person_id)


class StageInput(Selection):
    step: str = Field(min_length=1, max_length=40, description="The business's stage key.")
    outcome_reason: str | None = Field(default=None, max_length=40)
    reason_note: str | None = Field(default=None, max_length=500)
    next_action_at: AwareDatetime | None = None


@action(
    "leads.set_stage",
    area=AREA,
    title="Move leads to a stage (with a Lost/Junk reason or next action when it asks)",
    input=StageInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:stage",
    bulk=True,
    covers=("leads.move_stage", "leads.bulk_stage"),
    example={"tenant_id": EXAMPLE_TENANT, "lead_ids": [EXAMPLE_LEAD], "step": "interested"},
)
async def leads_set_stage(ctx: Ctx, data: StageInput) -> Outcome:
    return await _bulk(
        ctx,
        data,
        "stage",
        step=data.step,
        outcome_reason=data.outcome_reason,
        reason_note=data.reason_note,
        next_action_at=data.next_action_at,
    )


class ShelveInput(Selection):
    move: Literal["archive", "bin", "restore_archive", "restore_bin"]


@action(
    "leads.shelve",
    area=AREA,
    title="Archive leads, move them to the Bin, or restore them",
    input=ShelveInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:archive",
    destructive=True,
    bulk=True,
    covers=("leads.archive", "leads.bin", "leads.restore_archive", "leads.restore_bin"),
    example={"tenant_id": EXAMPLE_TENANT, "lead_ids": [EXAMPLE_LEAD], "move": "archive"},
    notes="The Bin keeps leads 30 days; the purge stays in the app.",
)
async def leads_shelve(ctx: Ctx, data: ShelveInput) -> Outcome:
    return await _bulk(ctx, data, data.move)


class PipelineInput(Selection):
    pipeline: str = Field(min_length=1, max_length=40)


@action(
    "leads.set_pipeline",
    area=AREA,
    title="Move leads to another pipeline",
    input=PipelineInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:write",
    bulk=True,
    covers=("leads.move_pipeline", "leads.bulk_move_pipeline"),
    example={"tenant_id": EXAMPLE_TENANT, "lead_ids": [EXAMPLE_LEAD], "pipeline": "default"},
)
async def leads_set_pipeline(ctx: Ctx, data: PipelineInput) -> Outcome:
    return await _bulk(ctx, data, "pipeline", pipeline=data.pipeline)


class UndoBulkInput(TenantInput):
    job_id: UUID


@action(
    "leads.undo_bulk",
    area=AREA,
    title="Undo a bulk lead change by its job id (leads changed since stay as they are)",
    input=UndoBulkInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:write",
    covers=("leads.undo_bulk_job",),
    example={"tenant_id": EXAMPLE_TENANT, "job_id": "66666666-6666-4666-8666-666666666666"},
)
async def leads_undo_bulk(ctx: Ctx, data: UndoBulkInput) -> Outcome:
    from ac_platform.lead_desk import bulk_jobs

    done = await lead_desk_call(bulk_jobs.undo(desk(ctx), data.job_id))
    return Outcome(
        before={"job_id": str(data.job_id)},
        after={"restored": done.restored, "skipped": done.skipped},
        summary=f"{done.restored} leads put back, {done.skipped} changed since",
        rows=done.restored,
        undo_note="Run the original change again to redo it.",
    )


# ----- lead rules, settings and work hours ---------------------------------------------------


class TenantOnly(TenantInput):
    pass


@action(
    "rules.show",
    area=RULES_AREA,
    title="An organisation's lead rules, lead settings and work hours",
    input=TenantOnly,
    writes=False,
    tier="org_admin",
    org_scope="leads:read",
    covers=("rules.read_lead_rules", "rules.read_seller_load"),
    example={"tenant_id": EXAMPLE_TENANT},
)
async def rules_show(ctx: Ctx, data: TenantOnly) -> Outcome:
    d = desk(ctx)
    view = await lead_desk_call(d.routing_view())
    team = await lead_desk_call(d.team())
    return Outcome(
        after={
            "routing": view.model_dump(mode="json", by_alias=True),
            "settings": team.settings.model_dump(mode="json"),
        }
    )


class RoutingInput(TenantInput):
    rules: list[dict[str, Any]] = Field(
        max_length=30,
        description="ALL rules, top to bottom: {name, enabled, when: [{field, values}], "
        "give_to: [person ids], shares: [percent per person, optional]}. Read rules.show first.",
    )
    value_answer: str | None = Field(default=None, max_length=80)


@action(
    "rules.set_routing",
    area=RULES_AREA,
    title="Replace who gets new leads (the lead rules, incl. form -> person and % splits)",
    input=RoutingInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:assign",
    covers=("rules.set_routing_rules", "leads.set_lead_rules", "rules.set_percent_split"),
    example={
        "tenant_id": EXAMPLE_TENANT,
        "rules": [{"name": "Everyone", "give_to": [EXAMPLE_PERSON]}],
    },
    notes="Undo puts the previous rules back.",
)
async def rules_set_routing(ctx: Ctx, data: RoutingInput) -> Outcome:
    from ac_platform.lead_desk import routing_rules

    d = desk(ctx)
    now = await lead_desk_call(d.routing_view())
    before = {
        "rules": [r.model_dump(mode="json") for r in now.rules],
        "value_answer": now.value_answer,
    }
    try:
        command = routing_rules.RoutingCommand(
            expected_revision=now.revision,
            rules=tuple(routing_rules.Rule(**rule) for rule in data.rules),
            value_answer=data.value_answer,
        )
    except ValueError as error:
        raise ActionError(
            422, "invalid_rules", f"These lead rules are not valid: {error}"
        ) from None
    saved = await lead_desk_call(d.save_routing(command))
    after = {
        "rules": [r.model_dump(mode="json") for r in saved.rules],
        "value_answer": saved.value_answer,
    }
    return Outcome(
        before=before,
        after=after,
        summary=f"{len(saved.rules)} lead rules saved",
        changed=before != after,
        undo={"action": "rules.set_routing", "input": {"tenant_id": str(ctx.tenant_id), **before}},
    )


class SettingsInput(TenantInput):
    auto_reassign: bool | None = None
    reassign_minutes: int | None = Field(default=None, ge=5, le=1440)
    show_full_phones: bool | None = None
    default_max_open: int | None = Field(default=None, ge=1, le=1000)
    strict_language: bool | None = None
    sellers_reassign: bool | None = None


SETTING_FIELDS = (
    "auto_reassign",
    "reassign_minutes",
    "show_full_phones",
    "default_max_open",
    "strict_language",
    "sellers_reassign",
)


@action(
    "rules.set_settings",
    area=RULES_AREA,
    title="Lead settings: auto-reassign and its minutes, full phones, open-lead limit, "
    "strict language, sellers may give leads away",
    input=SettingsInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:assign",
    covers=(
        "rules.set_auto_reassign",
        "rules.set_default_cap_and_language",
        "rules.set_sellers_can_give",
    ),
    example={"tenant_id": EXAMPLE_TENANT, "auto_reassign": True, "reassign_minutes": 15},
    notes="Only the fields you send change.",
)
async def rules_set_settings(ctx: Ctx, data: SettingsInput) -> Outcome:
    from ac_platform.lead_desk.contracts import SettingsCommand

    d = desk(ctx)
    current = (await lead_desk_call(d.team())).settings
    given = {f: getattr(data, f) for f in SETTING_FIELDS if getattr(data, f) is not None}
    if not given:
        raise ActionError(422, "nothing_to_change", "Send at least one setting.")
    before = {f: getattr(current, f) for f in given}
    if all(before[f] == v for f, v in given.items()):
        return Outcome(before=before, after=before, summary="No change", changed=False)
    command = SettingsCommand(
        expected_revision=current.revision,
        auto_reassign=given.get("auto_reassign", current.auto_reassign),
        reassign_minutes=given.get("reassign_minutes", current.reassign_minutes),
        show_full_phones=given.get("show_full_phones"),
        default_max_open=given.get("default_max_open"),
        strict_language=given.get("strict_language"),
        sellers_reassign=given.get("sellers_reassign"),
    )
    saved = (await lead_desk_call(d.save_settings(command))).settings
    after = {f: getattr(saved, f) for f in given}
    return Outcome(
        before=before,
        after=after,
        summary="Lead settings: " + ", ".join(sorted(given)),
        undo={
            "action": "rules.set_settings",
            "input": {
                "tenant_id": str(ctx.tenant_id),
                **{k: v for k, v in before.items() if v is not None},
            },
        },
    )


class BreakInput(Input):
    start: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")


class HoursInput(TenantInput):
    days: list[int] = Field(max_length=7, description="0 = Monday ... 6 = Sunday; [] clears.")
    start: str = Field(default="09:30", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(default="19:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    pause_leads: bool = False
    breaks: list[BreakInput] | None = Field(default=None, max_length=3)
    days_off: list[date] | None = Field(
        default=None, max_length=60, description="Holidays, the whole list; left out, they stay."
    )


async def _days_off(d: Any, hours: Any) -> list[str]:
    """The company's days off: its work hours', or the ones that wait while it has none."""
    from ac_platform.lead_desk.leakage import settings as leakage_settings

    found = (
        hours.days_off
        if hours is not None
        else leakage_settings.read((await d.settings())[1]).days_off
    )
    return [day.isoformat() for day in found]


@action(
    "rules.set_work_hours",
    area=RULES_AREA,
    title="The team's work days, hours (India time), breaks, and whether leads wait outside them",
    input=HoursInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:assign",
    covers=("rules.set_work_hours", "leads.set_work_hours"),
    example={
        "tenant_id": EXAMPLE_TENANT,
        "days": [0, 1, 2, 3, 4, 5],
        "start": "10:00",
        "end": "19:00",
    },
)
async def rules_set_work_hours(ctx: Ctx, data: HoursInput) -> Outcome:
    from ac_platform.lead_desk.contracts import BreakTime, WorkHoursCommand

    d = desk(ctx)
    current = (await lead_desk_call(d.team())).settings
    hours = current.work_hours
    before: dict[str, Any] = (
        {
            "days": list(hours.days),
            "start": hours.start,
            "end": hours.end,
            "pause_leads": hours.pause_leads,
            "breaks": [b.model_dump() for b in hours.breaks],
        }
        if hours is not None
        else {"days": [], "start": "09:30", "end": "19:00", "pause_leads": False, "breaks": []}
    )
    before["days_off"] = await _days_off(d, hours)
    try:
        command = WorkHoursCommand(
            expected_revision=current.revision,
            days=tuple(data.days),
            start=data.start,
            end=data.end,
            pause_leads=data.pause_leads,
            breaks=None
            if data.breaks is None
            else tuple(BreakTime(start=b.start, end=b.end) for b in data.breaks),
            days_off=None if data.days_off is None else tuple(data.days_off),
        )
    except ValueError as error:
        raise ActionError(422, "invalid_input", str(error)) from None
    saved = (await lead_desk_call(d.save_work_hours(command))).settings.work_hours
    after: dict[str, Any] = (
        {
            "days": list(saved.days),
            "start": saved.start,
            "end": saved.end,
            "pause_leads": saved.pause_leads,
            "breaks": [b.model_dump() for b in saved.breaks],
        }
        if saved is not None
        else {"days": []}
    )
    after["days_off"] = await _days_off(d, saved)
    return Outcome(
        before=before,
        after=after,
        summary="Work hours saved",
        changed=before != after,
        undo={
            "action": "rules.set_work_hours",
            "input": {"tenant_id": str(ctx.tenant_id), **before},
        },
    )


# ----- tags ---------------------------------------------------------------------------------


@action(
    "tags.list",
    area=AREA,
    title="The workspace's lead tags with how many leads carry each",
    input=TenantInput,
    writes=False,
    tier="org_admin",
    org_scope="leads:read",
    covers=("leads.list_tags",),
    example={"tenant_id": EXAMPLE_TENANT},
)
async def tags_list(ctx: Ctx, data: TenantInput) -> Outcome:
    from ac_platform.lead_desk import tags

    seen = await lead_desk_call(tags.listed(desk(ctx)))
    return Outcome(after=seen.model_dump(mode="json", by_alias=True))


class TagLeadsInput(Selection):
    tag_ids: list[UUID] = Field(min_length=1, max_length=10)
    remove: bool = Field(default=False, description="true takes the tags off.")


@action(
    "leads.tag",
    area=AREA,
    title="Add tags to leads, or take them off (up to 2,000 at once)",
    input=TagLeadsInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:write",
    bulk=True,
    covers=("leads.bulk_tag", "leads.set_tags"),
    example={
        "tenant_id": EXAMPLE_TENANT,
        "lead_ids": [EXAMPLE_LEAD],
        "tag_ids": ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"],
    },
    notes="Tag ids come from tags.list.",
)
async def leads_tag(ctx: Ctx, data: TagLeadsInput) -> Outcome:
    return await _bulk(
        ctx, data, "untag" if data.remove else "tag", tag_ids=tuple(dict.fromkeys(data.tag_ids))
    )


# ----- one lead: details and notes ------------------------------------------------------------

EDITABLE = ("name", "phone", "email", "company", "city", "language", "interest")


class EditLeadInput(TenantInput):
    lead_id: UUID
    name: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=320)
    company: str | None = Field(default=None, max_length=120)
    city: str | None = Field(default=None, max_length=120)
    language: str | None = Field(default=None, max_length=40)
    interest: str | None = Field(default=None, max_length=120)


@action(
    "leads.edit",
    area=AREA,
    title="Edit one lead's name, phone, e-mail, company, city, language or interest",
    input=EditLeadInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:update",
    covers=("leads.edit_details",),
    example={"tenant_id": EXAMPLE_TENANT, "lead_id": EXAMPLE_LEAD, "city": "Pune"},
    notes="Only the fields you send change; undo puts them back.",
)
async def leads_edit(ctx: Ctx, data: EditLeadInput) -> Outcome:
    from ac_platform.lead_desk.contracts import LeadEdit

    d = desk(ctx)
    now = await lead_desk_call(d.detail(data.lead_id))
    given = {f: getattr(data, f) for f in EDITABLE if getattr(data, f) is not None}
    if not given:
        raise ActionError(422, "nothing_to_change", "Send at least one field.")
    current = {
        "name": now.lead.name,
        "phone": now.phone,
        "email": now.email,
        "company": now.lead.company,
        "city": now.lead.city,
        "language": now.lead.language,
        "interest": now.lead.interest,
    }
    before = {f: current[f] for f in given}
    if before == given:
        return Outcome(before=before, after=before, summary="No change", changed=False)
    saved = await lead_desk_call(
        d.edit(
            data.lead_id,
            LeadEdit(command_id=ctx.command_id, expected_revision=now.lead.revision, **given),
        )
    )
    after = {
        "name": saved.lead.name,
        "phone": saved.phone,
        "email": saved.email,
        "company": saved.lead.company,
        "city": saved.lead.city,
        "language": saved.lead.language,
        "interest": saved.lead.interest,
    }
    restore = {f: v for f, v in before.items() if v is not None}
    return Outcome(
        before=before,
        after={f: after[f] for f in given},
        summary="Lead details: " + ", ".join(sorted(given)),
        undo={
            "action": "leads.edit",
            "input": {"tenant_id": str(ctx.tenant_id), "lead_id": str(data.lead_id), **restore},
        }
        if restore
        else None,
        undo_note="" if restore else "The fields were empty before; clear them in the app.",
    )


class NoteInput(TenantInput):
    lead_id: UUID
    note: str = Field(min_length=1, max_length=1000)
    follow_up_at: AwareDatetime | None = None


@action(
    "leads.add_note",
    area=AREA,
    title="Add a note to a lead (and book a follow-up with it)",
    input=NoteInput,
    writes=True,
    tier="org_admin",
    org_scope="leads:notes",
    covers=("leads.add_note",),
    example={
        "tenant_id": EXAMPLE_TENANT,
        "lead_id": EXAMPLE_LEAD,
        "note": "Asked for a site visit",
    },
    notes="Notes are the lead's history: they are not undone.",
)
async def leads_add_note(ctx: Ctx, data: NoteInput) -> Outcome:
    from ac_platform.lead_desk.contracts import NoteCommand

    saved = await lead_desk_call(
        desk(ctx).note(
            data.lead_id,
            NoteCommand(command_id=ctx.command_id, note=data.note, follow_up_at=data.follow_up_at),
        )
    )
    return Outcome(
        after={"lead_id": str(data.lead_id), "events": len(saved.events)},
        summary="Note added",
        undo_note="Notes are the lead's history and stay.",
    )
