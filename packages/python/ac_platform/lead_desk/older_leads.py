"""Read-time inactivity for the Leads work lists."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Annotated, Any, Literal
from uuid import UUID

from pydantic import Field
from sqlalchemy import DateTime, and_, false, func, or_, select

from ac_platform.lead_desk.contracts import Model
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.history import worked
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.vocabulary import OPEN_STAGES
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import roles_with

if TYPE_CHECKING:
    from ac_platform.application.settings import Settings
    from ac_platform.lead_desk.store import LeadDesk


OlderDays = Literal[14, 30, 60, 90]
AgeBand = Literal["14-30", "30-60", "60-90", "90+"]
OwnerState = Literal["none", "left"]
DAYS: tuple[OlderDays, ...] = (14, 30, 60, 90)
DEFAULT_DAYS: OlderDays = 30
KEY = "older_after_days"
META_TEST_LEAD = "<test lead:%"
AGE_BANDS: dict[AgeBand, tuple[int, int | None]] = {
    "14-30": (14, 30),
    "30-60": (30, 60),
    "60-90": (60, 90),
    "90+": (90, None),
}


def days(config: Mapping[str, Any]) -> OlderDays | None:
    value = config.get(KEY, DEFAULT_DAYS)
    if value is None:
        return None
    return next((choice for choice in DAYS if type(value) is int and choice == value), DEFAULT_DAYS)


def open_lead() -> Any:
    return and_(
        worked(),
        Lead.stage.in_(OPEN_STAGES),
        Lead.merged_into_id.is_(None),
        Lead.merged_at.is_(None),
        Lead.test_data.is_(False),
        Lead.name.not_like(META_TEST_LEAD),
    )


def no_follow_up(now: datetime) -> Any:
    return or_(Lead.next_action_at.is_(None), Lead.next_action_at < now)


def last_activity() -> tuple[Any, ...]:
    # The event index starts with (tenant_id, lead_id) and can walk backwards by time.
    repeat = (
        select(LeadEvent.created_at)
        .where(
            LeadEvent.tenant_id == Lead.tenant_id,
            LeadEvent.lead_id == Lead.id,
            LeadEvent.kind == "repeat",
        )
        .order_by(LeadEvent.created_at.desc())
        .limit(1)
        .correlate(Lead)
        .scalar_subquery()
    )
    return (
        func.greatest(
            func.coalesce(Lead.received_at, Lead.created_at), repeat, type_=DateTime(timezone=True)
        ),
        Lead.last_contact_at,
        Lead.stage_at,
        Lead.assigned_at,
    )


def last_touched() -> Any:
    return func.greatest(*last_activity())


def predicate(now: datetime, threshold: OlderDays | None) -> Any:
    if threshold is None:
        return false()
    return and_(open_lead(), no_follow_up(now), last_touched() < now - timedelta(days=threshold))


def age_band(now: datetime, band: AgeBand, at: Any) -> Any:
    lower, upper = AGE_BANDS[band]
    clause = at < now - timedelta(days=lower)
    return clause if upper is None else and_(clause, at >= now - timedelta(days=upper))


def active_owner() -> Any:
    return (
        select(Membership.person_id)
        .where(
            Membership.tenant_id == Lead.tenant_id,
            Membership.person_id == Lead.owner_person_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
            Membership.role.in_(roles_with("leads.work")),
        )
        .exists()
    )


class Preview(Model):
    older_after_days: OlderDays | None
    open: int
    by_days: dict[int, int]
    can_edit: bool


async def preview(desk: LeadDesk) -> Preview:
    if desk.viewer.role not in ("owner", "admin", "manager"):
        raise DeskError(403, "Only owners, admins and managers see this setting.")
    _, config = await desk.settings()
    activity = (
        select(last_touched().label("at"), no_follow_up(desk.now).label("unscheduled"))
        .where(Lead.tenant_id == desk.tenant_id, open_lead(), *await desk._counted_leads())
        .subquery()
    )
    counts = (
        await desk.db.execute(
            select(
                func.count(),
                *(
                    func.count().filter(
                        activity.c.unscheduled, activity.c.at < desk.now - timedelta(days=day)
                    )
                    for day in DAYS
                ),
            ).select_from(activity)
        )
    ).one()
    return Preview(
        older_after_days=days(config),
        open=int(counts[0]),
        by_days=dict(zip(DAYS, map(int, counts[1:]), strict=True)),
        can_edit=desk.viewer.role in roles_with("org.manage"),
    )


class ChangeSetting(Model):
    action: Literal["set"]
    request_id: UUID
    older_after_days: OlderDays | None


class UndoSetting(Model):
    action: Literal["undo"]
    request_id: UUID
    run_id: UUID


SaveSetting = Annotated[ChangeSetting | UndoSetting, Field(discriminator="action")]


async def save(desk: LeadDesk, command: SaveSetting, settings: Settings) -> dict[str, Any]:
    from ac_platform.admin_actions.core import ActionError, Caller
    from ac_platform.admin_actions.runner import APPLIED, run
    from ac_platform.audit.models import AuditEvent

    if desk.viewer.role not in roles_with("org.manage"):
        raise DeskError(403, "Only owners and admins change this setting.")
    action_name = "org.set_older_after"
    payload: dict[str, Any]
    if isinstance(command, UndoSetting):
        event = await desk.db.get(AuditEvent, command.run_id)
        if (
            event is None
            or event.tenant_id != desk.tenant_id
            or event.action != APPLIED
            or event.resource_id != action_name
        ):
            raise DeskError(404, "This setting change was not found.")
        action_name = "admin.undo"
        payload = {"run_id": str(command.run_id)}
    else:
        payload = {KEY: command.older_after_days}
    try:
        return await run(
            desk.db,
            Caller(
                person_id=desk.viewer.person_id,
                session_id=desk.viewer.session_id,
                tenant_id=desk.tenant_id,
                tier="org_admin",
                channel="web",
                is_owner=desk.viewer.role == "owner",
                scopes=frozenset({"org:manage"}),
            ),
            action_name,
            payload,
            apply=True,
            reason="Keep lists fresh",
            request_id=str(command.request_id),
            settings=settings,
        )
    except ActionError as error:
        raise DeskError(error.status, error.message) from None
