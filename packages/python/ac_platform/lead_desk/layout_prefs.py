"""Each person's desktop layout, picked like a theme (owner, 11 Dec 2026: "Layout: Classic /
New", remembered per person, a one-time invite with a way back, the company's default).

- The company default is the workspace setting ``desktop_ui`` (switch desktop_calm, S0):
  ``classic``, ``calm`` (the new layout) or ``choose`` (classic until a person picks; each
  person is invited once), which is also what a company that never set one has. Owners and
  admins set it in Settings, Company; platform staff with the admin action
  org.set_desktop_ui. Both go through ``LeadDesk.set_desktop_ui``.
- A person's own pick beats the company default. The global kill (APP_FEATURES_OFF=
  desktop_calm) beats both; the web reads that itself.
- The invite shows to a person with no pick of their own, in a workspace set to ``choose``,
  until they answer it: "Try it" picks the new layout, "Not now" is kept as answered.

Kept per person in the organisation's Lead Desk settings under ``layout`` (by person id:
``ui``, ``invite`` and ``at``), merged with the row locked and the settings revision
unchanged, as ``notify`` and ``sounds`` are. No migration. Phones never change with any of it:
the web draws the new layout only at 900 px and wider.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Final, Literal, get_args
from uuid import UUID

from ac_platform.lead_desk.contracts import Command, Model
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.tenancy.roles import roles_with

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "layout"
Layout = Literal["classic", "calm"]
TeamLayout = Literal["classic", "calm", "choose"]
LAYOUTS: Final[tuple[Layout, ...]] = get_args(Layout)
TEAM_LAYOUTS: Final[tuple[TeamLayout, ...]] = get_args(TeamLayout)
ANSWERED: Final = "answered"
# Who sets the company default: owners and admins (Settings, Company).
SETTERS: Final = frozenset(roles_with("org.manage"))


def team(config: Mapping[str, Any]) -> TeamLayout:
    """The company default: "choose" when it never set one; anything unknown is classic."""
    from ac_platform.lead_desk.store import desktop_ui

    return desktop_ui(config)


def _entry(config: Mapping[str, Any], person_id: UUID) -> Mapping[str, Any]:
    everyone = config.get(KEY)
    if isinstance(everyone, Mapping):
        entry = everyone.get(str(person_id))
        if isinstance(entry, Mapping):
            return entry
    return {}


def mine(config: Mapping[str, Any], person_id: UUID) -> Layout | None:
    """This person's own pick, or None while they follow the company default."""
    value = _entry(config, person_id).get("ui")
    return value if value in LAYOUTS else None


def invite_answered(config: Mapping[str, Any], person_id: UUID) -> bool:
    """A pick of their own answers the invite too."""
    answered = _entry(config, person_id).get("invite") == ANSWERED
    return answered or mine(config, person_id) is not None


def resolve(config: Mapping[str, Any], person_id: UUID) -> Layout:
    """What this person sees on a computer, before the global kill: their own pick, else the
    company default ("choose" is classic until they pick)."""
    own = mine(config, person_id)
    if own is not None:
        return own
    return "calm" if team(config) == "calm" else "classic"


class LayoutView(Model):
    # This person's own pick, or None while they follow the company default.
    mine: Layout | None
    # The company default.
    team: TeamLayout
    # Show the one-time invite now ("Try the new layout").
    invite: bool
    # Owners and admins set the company default.
    can_set_team: bool


class LayoutCommand(Command):
    ui: Layout


class InviteCommand(Command):
    # "Not now": the invite is answered and never shows again.
    answer: Literal["not_now"]


class TeamLayoutCommand(Command):
    ui: TeamLayout


def view_of(config: Mapping[str, Any], person_id: UUID, role: str) -> LayoutView:
    default = team(config)
    return LayoutView(
        mine=mine(config, person_id),
        team=default,
        invite=default == "choose" and not invite_answered(config, person_id),
        can_set_team=role in SETTERS,
    )


async def view(desk: LeadDesk) -> LayoutView:
    _, config = await desk.settings()
    return view_of(config, desk.viewer.person_id, desk.viewer.role)


async def _row(desk: LeadDesk) -> LeadDeskSettings:
    row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
    if row is None:
        row = LeadDeskSettings(
            tenant_id=desk.tenant_id,
            revision=1,
            config={},
            updated_by_person_id=desk.viewer.person_id,
            updated_at=desk.now,
        )
        desk.db.add(row)
    return row


def _write(row: LeadDeskSettings, person_id: UUID, **changes: Any) -> None:
    config = row.config or {}
    stored = config.get(KEY)
    everyone = dict(stored) if isinstance(stored, Mapping) else {}
    entry = everyone.get(str(person_id))
    merged = dict(entry) if isinstance(entry, Mapping) else {}
    merged.update(changes)
    everyone[str(person_id)] = merged
    row.config = {**config, KEY: everyone}


async def save_mine(desk: LeadDesk, command: LayoutCommand) -> LayoutView:
    """A person's own pick; anyone in the workspace sets their own. It answers the invite."""
    row = await _row(desk)
    _write(row, desk.viewer.person_id, ui=command.ui, invite=ANSWERED, at=desk.now.isoformat())
    await desk.db.flush()
    return view_of(row.config, desk.viewer.person_id, desk.viewer.role)


async def answer_invite(desk: LeadDesk, command: InviteCommand) -> LayoutView:
    """The invite's "Not now": kept, so it never shows to this person again."""
    del command  # One answer only; the command keeps the body explicit.
    row = await _row(desk)
    _write(row, desk.viewer.person_id, invite=ANSWERED)
    await desk.db.flush()
    return view_of(row.config, desk.viewer.person_id, desk.viewer.role)


async def save_team(desk: LeadDesk, command: TeamLayoutCommand) -> LayoutView:
    """The company default (owners and admins). People's own picks are kept."""
    if desk.viewer.role not in SETTERS:
        raise DeskError(403, "Only owners and admins choose the layout for the team.")
    await desk.set_desktop_ui(command.ui)
    return await view(desk)


__all__ = [
    "KEY",
    "LAYOUTS",
    "SETTERS",
    "TEAM_LAYOUTS",
    "InviteCommand",
    "LayoutCommand",
    "LayoutView",
    "TeamLayoutCommand",
    "answer_invite",
    "invite_answered",
    "mine",
    "resolve",
    "save_mine",
    "save_team",
    "team",
    "view",
    "view_of",
]
