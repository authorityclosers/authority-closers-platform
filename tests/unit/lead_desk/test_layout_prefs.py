"""Each person's desktop layout (owner, 11 Dec 2026): Classic or New picked like a theme and
kept per person, the company default (Classic, New, or Let each person choose), and the
one-time invite that never shows again once answered. Kept in the Lead Desk settings JSON."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from pydantic import ValidationError

from ac_platform.lead_desk import layout_prefs
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.store import LeadDesk, Viewer

NOW = datetime(2026, 12, 11, 9, 30, tzinfo=UTC)


class _Db:
    """The one settings row, as the desk reads and locks it."""

    def __init__(self, row: Any = None) -> None:
        self.row = row
        self.flushed = 0

    async def get(self, *_: Any, **__: Any) -> Any:
        return self.row

    def add(self, row: Any) -> None:
        self.row = row

    async def flush(self) -> None:
        self.flushed += 1


def _row(config: dict[str, Any]) -> SimpleNamespace:
    return SimpleNamespace(config=config, revision=3)


def _desk(role: str = "member", db: _Db | None = None, tenant: Any = None) -> LeadDesk:
    return LeadDesk(
        db or _Db(),  # type: ignore[arg-type]
        Viewer(person_id=uuid4(), tenant_id=tenant or uuid4(), role=role, name="Asha"),
        now=NOW,
    )


def test_resolution_is_mine_then_the_company_default_then_classic() -> None:
    me, other = uuid4(), uuid4()
    assert layout_prefs.resolve({}, me) == "classic"
    assert layout_prefs.resolve({"desktop_ui": "calm"}, me) == "calm"
    # "choose" is classic until the person picks.
    assert layout_prefs.resolve({"desktop_ui": "choose"}, me) == "classic"
    config = {"desktop_ui": "calm", "layout": {str(me): {"ui": "classic"}}}
    assert layout_prefs.resolve(config, me) == "classic"
    assert layout_prefs.resolve(config, other) == "calm"
    config = {"desktop_ui": "classic", "layout": {str(me): {"ui": "calm"}}}
    assert layout_prefs.resolve(config, me) == "calm"
    # Anything unknown is no pick.
    for odd in ("Calm", "new", None, 1, ""):
        assert layout_prefs.mine({"layout": {str(me): {"ui": odd}}}, me) is None
    assert layout_prefs.mine({"layout": "calm"}, me) is None
    assert layout_prefs.mine({"layout": {str(me): "calm"}}, me) is None


def test_the_invite_is_only_for_choose_and_only_until_answered() -> None:
    me = uuid4()
    # A company that never set a default asks each person once.
    assert layout_prefs.view_of({}, me, "member").invite
    assert not layout_prefs.view_of({"desktop_ui": "classic"}, me, "member").invite
    assert not layout_prefs.view_of({"desktop_ui": "calm"}, me, "member").invite
    assert layout_prefs.view_of({"desktop_ui": "choose"}, me, "member").invite
    answered = {"desktop_ui": "choose", "layout": {str(me): {"invite": "answered"}}}
    assert not layout_prefs.view_of(answered, me, "member").invite
    # A pick of their own answers it too (picked in the You menu before the invite came).
    picked = {"desktop_ui": "choose", "layout": {str(me): {"ui": "classic"}}}
    assert not layout_prefs.view_of(picked, me, "member").invite


def test_a_person_picks_their_own_and_it_is_kept_per_person() -> None:
    db = _Db(_row({"desktop_ui": "choose", "work_hours": {"days": [0]}}))
    tenant = uuid4()
    asha = _desk(db=db, tenant=tenant)
    ravi = _desk(db=db, tenant=tenant)
    view = asyncio.run(layout_prefs.save_mine(asha, layout_prefs.LayoutCommand(ui="calm")))
    assert (view.mine, view.team, view.invite) == ("calm", "choose", False)
    # Kept on the person, with when; the rest of the settings untouched; the revision unchanged.
    stored = db.row.config["layout"][str(asha.viewer.person_id)]
    assert stored == {"ui": "calm", "invite": "answered", "at": NOW.isoformat()}
    assert db.row.config["work_hours"] == {"days": [0]}
    assert db.flushed == 1 and db.row.revision == 3
    # Another person in the same workspace is still asked and still follows the default.
    other = asyncio.run(layout_prefs.view(ravi))
    assert (other.mine, other.invite) == (None, True)
    # Back to classic: the same person, the pick replaced.
    view = asyncio.run(layout_prefs.save_mine(asha, layout_prefs.LayoutCommand(ui="classic")))
    assert view.mine == "classic"
    assert layout_prefs.mine(db.row.config, asha.viewer.person_id) == "classic"
    assert layout_prefs.mine(db.row.config, ravi.viewer.person_id) is None


def test_not_now_answers_the_invite_and_keeps_the_default() -> None:
    desk = _desk(db=_Db(_row({"desktop_ui": "choose"})))
    view = asyncio.run(
        layout_prefs.answer_invite(desk, layout_prefs.InviteCommand(answer="not_now"))
    )
    assert (view.mine, view.invite) == (None, False)
    assert asyncio.run(layout_prefs.view(desk)).invite is False
    with pytest.raises(ValidationError):
        layout_prefs.InviteCommand.model_validate({"answer": "later"})


def test_a_person_without_a_settings_row_gets_one() -> None:
    # As the other per-person settings do (notify, sounds).
    db = _Db(None)
    desk = _desk(db=db)
    view = asyncio.run(layout_prefs.save_mine(desk, layout_prefs.LayoutCommand(ui="calm")))
    assert view.mine == "calm"
    assert db.row.revision == 1 and db.row.tenant_id == desk.tenant_id


def test_only_owners_and_admins_set_the_company_default() -> None:
    assert sorted(layout_prefs.SETTERS) == ["admin", "owner"]
    for role in ("manager", "member", "viewer", "finance"):
        desk = _desk(role=role, db=_Db(None))
        with pytest.raises(DeskError) as refused:
            asyncio.run(layout_prefs.save_team(desk, layout_prefs.TeamLayoutCommand(ui="calm")))
        assert refused.value.status == 403
        assert desk.db.row is None  # type: ignore[attr-defined]
        assert not layout_prefs.view_of({}, uuid4(), role).can_set_team


@pytest.mark.parametrize("role", ["owner", "admin"])
def test_the_company_default_is_desktop_ui_and_keeps_own_picks(role: str) -> None:
    db = _Db(None)
    desk = _desk(role=role, db=db)
    seller = uuid4()
    for ui in ("calm", "choose", "classic"):
        view = asyncio.run(layout_prefs.save_team(desk, layout_prefs.TeamLayoutCommand(ui=ui)))
        assert view.team == ui and view.can_set_team
        assert db.row.config["desktop_ui"] == ui
    db.row.config = {**db.row.config, "layout": {str(seller): {"ui": "calm"}}}
    asyncio.run(layout_prefs.save_team(desk, layout_prefs.TeamLayoutCommand(ui="classic")))
    # A person's own pick stays and still wins.
    assert layout_prefs.resolve(db.row.config, seller) == "calm"
    with pytest.raises(ValidationError):
        layout_prefs.TeamLayoutCommand.model_validate({"ui": "dark"})
    with pytest.raises(ValidationError):
        layout_prefs.LayoutCommand.model_validate({"ui": "choose"})
