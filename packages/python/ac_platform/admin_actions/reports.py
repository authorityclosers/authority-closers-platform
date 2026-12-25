"""Slice 4 (first part): the team's numbers as the owner sees them, read through the Lead Desk
(performance, effort, activity, calls by seller, pipeline). Counts and names only; no call
content (owner decision pending: keys never read transcripts or reports today)."""

from __future__ import annotations

from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import Field, model_validator

from ac_platform.admin_actions.core import ActionError, Ctx, Outcome, TenantInput, action
from ac_platform.admin_actions.leads import desk, lead_desk_call
from ac_platform.admin_actions.people import EXAMPLE_TENANT

AREA = "Calls & reports"


class PerformanceInput(TenantInput):
    days: int = Field(default=7, ge=1, le=90)


@action(
    "reports.performance",
    area=AREA,
    title="Seller performance: work done and missed, wins, growth tiles",
    input=PerformanceInput,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    covers=("reports.read_performance", "reports.read_results_overview"),
    example={"tenant_id": EXAMPLE_TENANT, "days": 7},
)
async def reports_performance(ctx: Ctx, data: PerformanceInput) -> Outcome:
    seen = await lead_desk_call(desk(ctx).performance(data.days))
    return Outcome(after=seen.model_dump(mode="json", by_alias=True))


class EffortInput(TenantInput):
    days: int = Field(default=1, ge=1, le=31)
    month: bool = False
    day: date | None = None


@action(
    "reports.effort",
    area=AREA,
    title="Per-seller effort: tries, connects, talk time, breaks, last call",
    input=EffortInput,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    covers=("home.read_seller_effort",),
    example={"tenant_id": EXAMPLE_TENANT, "days": 1},
)
async def reports_effort(ctx: Ctx, data: EffortInput) -> Outcome:
    seen = await lead_desk_call(desk(ctx).effort(data.days, month=data.month, chosen=data.day))
    return Outcome(after=seen.model_dump(mode="json", by_alias=True))


class ActivityInput(TenantInput):
    days: int = Field(default=30, ge=1, le=90)
    person_id: UUID | None = None


@action(
    "reports.activity",
    area=AREA,
    title="Team or one seller's activity summary (calls, outcomes, notes, moves, messages)",
    input=ActivityInput,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    covers=("reports.read_team_activity", "leads.read_activity", "reports.read_person_overview"),
    example={"tenant_id": EXAMPLE_TENANT, "days": 7},
)
async def reports_activity(ctx: Ctx, data: ActivityInput) -> Outcome:
    from ac_platform.lead_desk.activity_summary import summarize

    seen = await lead_desk_call(
        summarize(desk(ctx), days=data.days, team=data.person_id is None, person=data.person_id)
    )
    return Outcome(after=seen.model_dump(mode="json", by_alias=True))


class CallReportInput(TenantInput):
    start: date
    end: date

    @model_validator(mode="after")
    def _order(self) -> CallReportInput:
        if self.end < self.start or (self.end - self.start).days > 92:
            raise ValueError("end must be on or after start, at most 92 days later")
        return self


@action(
    "reports.calls_by_seller",
    area=AREA,
    title="Calls by seller by day for a date range",
    input=CallReportInput,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    covers=("reports.read_team_call_report", "calls.list_phone_calls"),
    example={"tenant_id": EXAMPLE_TENANT, "start": "2026-12-01", "end": "2026-12-09"},
)
async def reports_calls_by_seller(ctx: Ctx, data: CallReportInput) -> Outcome:
    seen = await lead_desk_call(desk(ctx).call_report(data.start, data.end))
    return Outcome(after=seen.model_dump(mode="json", by_alias=True))


class PipelineInput(TenantInput):
    days: Literal[0, 7, 30, 90] = 30
    pipeline: str | None = Field(default=None, max_length=40)
    owner: UUID | None = None
    source: str | None = Field(default=None, max_length=16)


@action(
    "reports.pipeline",
    area=AREA,
    title="Lead analytics: outcomes, conversions, campaigns, sellers compared",
    input=PipelineInput,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    covers=("reports.read_pipeline_analytics",),
    example={"tenant_id": EXAMPLE_TENANT, "days": 30},
    notes="days 0 = all time.",
)
async def reports_pipeline(ctx: Ctx, data: PipelineInput) -> Outcome:
    seen = await lead_desk_call(
        desk(ctx).pipeline_report(
            days=data.days, pipeline=data.pipeline, owner=data.owner, source=data.source
        )
    )
    return Outcome(after=seen.model_dump(mode="json", by_alias=True))


@action(
    "reports.day_summary",
    area=AREA,
    title="Today's work per seller, as the owner's evening summary counts it",
    input=TenantInput,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    covers=("reports.read_day_summary",),
    example={"tenant_id": EXAMPLE_TENANT},
)
async def reports_day_summary(ctx: Ctx, data: TenantInput) -> Outcome:
    from ac_platform.lead_desk import owner_alerts

    d = desk(ctx)
    if ctx.caller.tier != "org_admin":
        # The summary is "as this person sees the team": a platform caller reads it as the
        # organisation's owner (the first one, when there are several).
        from ac_platform.admin_actions.people import owner_of

        assert ctx.tenant_id is not None
        person = (await owner_of(ctx, ctx.tenant_id)).person_id
    else:
        person = ctx.caller.person_id
    try:
        seen = await owner_alerts.day_summary(d.db, d.tenant_id, person, now=d.now)
    except ValueError as error:
        raise ActionError(422, "refused", str(error)) from None
    return Outcome(after=seen.model_dump(mode="json", by_alias=True))
