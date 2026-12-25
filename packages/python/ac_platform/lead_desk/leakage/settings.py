"""The revenue leakage report's own settings, and the company's rules it judges by.

Work hours, the first-call time and a sale's usual value are set elsewhere too and are read
from there, so one company never has two answers. The rest is kept in the workspace's Lead
Desk settings under ``leakage``. Days off belong to the work hours; a company without work
hours, not set yet or cleared, keeps them here until it sets them."""

from __future__ import annotations

import contextlib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date
from typing import TYPE_CHECKING, Any, Final

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import revenue
from ac_platform.lead_desk.company_profile.told import earns
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.leakage import contracts as view
from ac_platform.lead_desk.leakage.engine import hours_view
from ac_platform.lead_desk.leakage.facts import ASSUMED_HOURS, Rules
from ac_platform.lead_desk.models import LeadDeskSettings

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "leakage"
_USUAL: Final = Rules()


@dataclass(frozen=True, slots=True)
class Kept:
    """What the workspace keeps for this report; its defaults until somebody sets them."""

    outcome_days: int = _USUAL.window_days
    grace_minutes: int = _USUAL.grace_minutes
    quiet_days: int = _USUAL.quiet_days
    routine_tries: int | None = None
    # Only used while the company has no work hours of its own.
    days_off: tuple[date, ...] = ()


def _number(value: Any, low: int, high: int, usual: int) -> int:
    whole = isinstance(value, int) and not isinstance(value, bool)
    return value if whole and low <= value <= high else usual


def _dates(value: Any) -> tuple[date, ...]:
    found: set[date] = set()
    for item in value if isinstance(value, list) else ():
        if isinstance(item, str):
            with contextlib.suppress(ValueError):
                found.add(date.fromisoformat(item))
    return tuple(sorted(found))[-work_hours.DAYS_OFF_KEPT :]


def read(config: Mapping[str, Any]) -> Kept:
    raw = config.get(KEY)
    kept: Mapping[str, Any] = raw if isinstance(raw, Mapping) else {}
    usual = Kept()
    days = kept.get("outcome_days")
    return Kept(
        outcome_days=days if days in view.OUTCOME_DAYS else usual.outcome_days,
        grace_minutes=_number(kept.get("grace_minutes"), 15, 480, usual.grace_minutes),
        quiet_days=_number(kept.get("quiet_days"), 2, 60, usual.quiet_days),
        routine_tries=_number(kept.get("routine_tries"), 1, 20, 0) or None,
        days_off=_dates(kept.get("days_off")),
    )


def rules_of(config: Mapping[str, Any], *, cut: bool = False) -> Rules:
    """The company's rules: what it set, else the assumed ones, and which of the two."""
    from ac_platform.lead_desk import owner_alerts, sla

    kept = read(config)
    hours = work_hours.parse(config)
    minutes, _ = owner_alerts.first_call_minutes(config)
    ladder = config.get("response_ladder")
    _, typical = revenue.settings_of(dict(config))
    return Rules(
        hours=hours or replace(ASSUMED_HOURS, days_off=kept.days_off),
        hours_set=hours is not None,
        first_call_minutes=minutes,
        first_call_set=(isinstance(ladder, Mapping) and ladder.get("on") is True)
        or sla.read(config).on,
        window_days=kept.outcome_days,
        grace_minutes=kept.grace_minutes,
        quiet_days=kept.quiet_days,
        routine_tries=kept.routine_tries,
        typical_deal=typical,
        earns=earns(config),
        cut=cut,
    )


def days_off_after(
    config: Mapping[str, Any], sent: Sequence[date] | None, *, hours: bool
) -> tuple[date, ...]:
    """The company's days off once its work hours are saved, or cleared (``hours`` false).

    The list sent is the whole list; left out, the days off stay. Only where the company had
    no work hours do the ones kept here join it: the work hours' form didn't show them."""
    before = work_hours.parse(config)
    kept = before.days_off if before is not None else read(config).days_off
    if sent is None:
        return kept
    joined = {*sent, *kept} if hours and before is None else set(sent)
    return tuple(sorted(joined))[-work_hours.DAYS_OFF_KEPT :]


def keep_days_off(config: Mapping[str, Any], days_off: Sequence[date]) -> dict[str, Any]:
    """The workspace's settings while it has no work hours: its days off wait here, this list
    and no older one."""
    after = dict(config)
    if tuple(days_off) != read(config).days_off:
        raw = config.get(KEY)
        kept = dict(raw) if isinstance(raw, Mapping) else {}
        after[KEY] = {**kept, "days_off": [day.isoformat() for day in days_off]}
    return after


async def show(desk: LeadDesk) -> view.LeakageSettingsView:
    """The report's settings, for whoever may see the team."""
    desk._require_team_view()
    revision, config = await desk.settings()
    return _view(desk, revision, config)


def _view(desk: LeadDesk, revision: int, config: Mapping[str, Any]) -> view.LeakageSettingsView:
    rules = rules_of(config)
    return view.LeakageSettingsView(
        revision=revision,
        outcome_days=rules.window_days,
        grace_minutes=rules.grace_minutes,
        quiet_days=rules.quiet_days,
        routine_tries=rules.routine_tries,
        typical_deal=rules.typical_deal,
        hours=hours_view(rules),
        can_manage=desk.viewer.can_manage,
    )


def changed(config: Mapping[str, Any], command: view.LeakageSettingsCommand) -> dict[str, Any]:
    """The workspace's settings with what was sent; everything left out stays as it is."""
    after = dict(config)
    raw = config.get(KEY)
    kept = dict(raw) if isinstance(raw, Mapping) else {}
    for name in ("outcome_days", "grace_minutes", "quiet_days"):
        value = getattr(command, name)
        if value is not None:
            kept[name] = value
    if command.routine_tries is not None:
        kept["routine_tries"] = command.routine_tries or None
    if command.typical_deal is not None:
        money = config.get("revenue")
        after["revenue"] = {
            **(dict(money) if isinstance(money, Mapping) else {}),
            "typical_deal": command.typical_deal or None,
        }
    if command.days_off is not None:
        days_off = tuple(sorted(set(command.days_off)))
        hours = work_hours.parse(config)
        if hours is None:
            kept["days_off"] = [day.isoformat() for day in days_off]
        else:
            after[work_hours.KEY] = work_hours.as_config(replace(hours, days_off=days_off))
    after[KEY] = kept
    return after


async def save(desk: LeadDesk, command: view.LeakageSettingsCommand) -> view.LeakageSettingsView:
    """An owner or manager changes how the report counts."""
    desk._require_manager()
    row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
    current = row.revision if row else 0
    if current != command.expected_revision:
        raise DeskError(409, "Someone changed these settings. Reload and try again.")
    config = changed(row.config if row else {}, command)
    if row is None:
        row = LeadDeskSettings(tenant_id=desk.tenant_id, revision=0, config={})
        desk.db.add(row)
    row.revision = current + 1
    row.config = config
    row.updated_by_person_id = desk.viewer.person_id
    row.updated_at = desk.now
    await desk.db.flush()
    return _view(desk, row.revision, config)
