"""The owner's switch for "What do I say?" on a lead, and the two choices beside it.

``config["say"]`` of the workspace's Lead Desk settings. Off until the owner switches it on,
and it counts only where answers need a yes (``founders_brain_review``): everything here is
made of approved answers. ``hold`` is a switch of its own: whether a message with a wrong
price, date or promise waits. ``after`` says how long a seller waits for the founder before
the safe line is offered."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Final, Literal

from ac_platform.ask_dipak import founders_brain_review as review
from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk.contracts import Command, Model
from ac_platform.lead_desk.errors import DeskError

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "say"
After = Literal[15, 30, 60, 120, 240]


@dataclass(frozen=True, slots=True)
class Rule:
    on: bool = False
    hold: bool = False
    after: int = 60


OFF: Final = Rule()


def read(config: Mapping[str, Any]) -> Rule:
    raw = config.get(KEY)
    if not isinstance(raw, Mapping):
        return OFF
    after = raw.get("after")
    return Rule(
        on=raw.get("on") is True,
        hold=raw.get("hold") is True,
        after=after if after in (15, 30, 60, 120, 240) else 60,
    )


async def rule(desk: LeadDesk) -> Rule:
    """What counts now. Nothing more than the settings is read where the switch is off."""
    found = read((await desk.settings())[1])
    if not found.on or not await review.is_on(desk.db, desk.tenant_id):
        return OFF
    return found


async def required(desk: LeadDesk) -> Rule:
    found = await rule(desk)
    if not found.on:
        raise DeskError(404, "This isn't on in your workspace.")
    return found


class SayCommand(Command):
    """What is left out stays as it is."""

    on: bool | None = None
    hold: bool | None = None
    after: After | None = None


class SaySettings(Model):
    on: bool
    hold: bool
    after: int
    #: Answers here need a yes first: without that there is nothing approved to say.
    ready: bool
    can_set: bool


async def view(desk: LeadDesk) -> SaySettings:
    found = read((await desk.settings())[1])
    ready = await review.is_on(desk.db, desk.tenant_id)
    return SaySettings(
        on=found.on and ready,
        hold=found.hold,
        after=found.after,
        ready=ready,
        can_set=desk.viewer.role == "owner",
    )


async def save(desk: LeadDesk, command: SayCommand) -> SaySettings:
    if desk.viewer.role != "owner":
        raise DeskError(403, "Only the owner switches this.")
    if command.on and not await review.is_on(desk.db, desk.tenant_id):
        raise DeskError(409, "First switch on that answers need your yes.")
    row = await desk.settings_for_edit()
    before = read(row.config or {})
    chosen = {name: value for name, value in command.model_dump().items() if value is not None}
    after = replace(before, **chosen)
    if after != before:
        kept = {"on": after.on, "hold": after.hold, "after": after.after}
        row.config = {**(row.config or {}), KEY: kept}
        row.revision += 1
        row.updated_at, row.updated_by_person_id = desk.now, desk.viewer.person_id
        await AuditRepository(desk.db).append(
            tenant_id=desk.tenant_id,
            actor_person_id=desk.viewer.person_id,
            actor_type="person",
            action="lead_desk.say.settings_saved",
            resource_type="lead_desk_settings",
            resource_id=desk.tenant_id,
            payload=kept,
            now=desk.now,
        )
        await desk.db.flush()
    return await view(desk)
