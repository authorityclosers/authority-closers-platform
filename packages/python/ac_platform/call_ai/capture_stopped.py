"""The seller hears once that their phone stopped recording their calls.

The phone reports the state of its capture (``capture_health.report``). When a phone that
was ready reports that a permission is gone (the recordings folder, the call history), its
seller gets one bell line and one phone alert, both opening Leads at that phone's own fix
(``/leads#fix-recording``).

- Only a phone that worked: one still being set up has its setup, not an alert.
- Not at once: a permission given back within ``WAIT`` was the seller in the settings.
  Ready again before it is told: nothing is sent.
- In the day only: inside the team's work hours, or 9 to 8 where none are set. It waits.
- At most one in ``AGAIN`` for a person, however often a phone comes and goes.

What waits and what was told live in the workspace's Lead Desk settings JSON under ``KEY``,
merged under the row lock with the settings' revision unchanged, like the Founders Brain's
notice: a device id, the cause and times, never a call or a number. It runs in the lead
alerts' pass (``lead_desk.push.tick``), under that pass's lock.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID, uuid4

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import notify_prefs
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.models import LeadDeskSettings, LeadDevice
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership, Organisation

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "capture_stopped"
STORED_KIND: Final = "analysis_paused"
DEDUPE: Final = "capture-stopped:"
HREF: Final = "/leads#fix-recording"
TITLE: Final = "Your calls stopped reaching Sales XRay"
BODY: Final[Mapping[str, str]] = {
    "folder_access_lost": (
        "The recordings folder isn't allowed any more. Allow it again on your phone."
    ),
    "call_permission_lost": "Call history isn't allowed any more. Allow it again on your phone.",
}
WAIT: Final = timedelta(minutes=5)
# Later than this it is no news: the seller may have changed phones.
LATEST: Final = timedelta(days=4)
AGAIN: Final = timedelta(days=3)
# The app reads the words as the push arrives; they answer this long.
WORDS_NOW: Final = timedelta(minutes=3)


@dataclass(slots=True)
class StoppedAlert:
    """One push to one seller: that their phone needs them, never why."""

    tenant_id: UUID
    person_id: UUID
    tokens: list[str] = field(default_factory=list)

    def data(self) -> dict[str, str]:
        return {
            "type": "lead_desk",
            "kind": "capture",
            "tenant": str(self.tenant_id),
            "count": "1",
        }


def _when(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _part(state: Mapping[str, Any], name: str) -> dict[str, Any]:
    raw = state.get(name)
    return dict(raw) if isinstance(raw, Mapping) else {}


def _daytime(config: Mapping[str, Any], now: datetime) -> bool:
    """A phone loses a permission at night by itself: nobody is woken for it."""
    hours = work_hours.parse(config)
    if hours is not None:
        return work_hours.inside(hours, now)
    return 9 <= now.astimezone(work_hours.IST).hour < 20


def _state(config: Mapping[str, Any]) -> dict[str, Any]:
    return _part(config, KEY)


def _with(config: Mapping[str, Any], pending: Any, told: Any) -> dict[str, Any]:
    """The settings with this state; an empty ``pending`` is left out, so the pass skips it."""
    kept = {name: value for name, value in (("pending", pending), ("told", told)) if value}
    rest = {name: value for name, value in config.items() if name != KEY}
    return {**rest, KEY: kept} if kept else rest


def noted(
    config: Mapping[str, Any],
    person: str,
    before: Any,
    *,
    device: str,
    state: str,
    cause: str,
    now: datetime,
) -> dict[str, Any]:
    """The settings after this phone's report; ``before`` is its capture state until now."""
    kept = _state(config)
    pending, told = _part(kept, "pending"), _part(kept, "told")
    waiting = _part(pending, person)
    if state == "permission_lost" and cause in BODY:
        if waiting.get("device") == device:
            pending[person] = {**waiting, "cause": cause}
        elif isinstance(before, Mapping) and before.get("state") == "ready":
            pending[person] = {"device": device, "cause": cause, "since": now.isoformat()}
        else:
            return dict(config)
    elif waiting.get("device") == device:
        pending.pop(person)
    else:
        return dict(config)
    return _with(config, pending, told)


async def _sellers(db: AsyncSession, tenant: UUID, people: list[UUID]) -> set[UUID]:
    """Of these, who still works in this company."""
    return set(
        await db.scalars(
            select(Membership.person_id).where(
                Membership.tenant_id == tenant,
                Membership.person_id.in_(people),
                Membership.status == "active",
                Membership.ended_at.is_(None),
                exists().where(Organisation.tenant_id == Membership.tenant_id),
            )
        )
    )


def _ids(pending: Mapping[str, Any]) -> list[UUID]:
    out: list[UUID] = []
    for person in pending:
        try:
            out.append(UUID(person))
        except ValueError:
            continue
    return out


async def collect(db: AsyncSession, now: datetime) -> list[StoppedAlert]:
    """The phones to tell about now: their bell lines written, their pushes returned (the
    caller commits, then sends)."""
    out: list[StoppedAlert] = []
    rows = await db.scalars(
        select(LeadDeskSettings)
        .where(LeadDeskSettings.config[(KEY, "pending")].as_string().is_not(None))
        .order_by(LeadDeskSettings.tenant_id)
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    for row in rows.all():
        kept = _state(row.config)
        pending = _part(kept, "pending")
        told = {
            person: entry
            for person, entry in _part(kept, "told").items()
            if isinstance(entry, Mapping)
            and (at := _when(entry.get("at"))) is not None
            and now - at < AGAIN
        }
        here = await _sellers(db, row.tenant_id, _ids(pending))
        tell: dict[UUID, StoppedAlert] = {}
        for person, entry in list(pending.items()):
            entry = entry if isinstance(entry, Mapping) else {}
            since, body = _when(entry.get("since")), BODY.get(str(entry.get("cause")))
            who = next((one for one in here if str(one) == person), None)
            if since is None or body is None or who is None or person in told:
                pending.pop(person)
                continue
            if now - since > LATEST:
                pending.pop(person)
                continue
            if now - since < WAIT or not _daytime(row.config, now):
                continue
            pending.pop(person)
            told[person] = {"at": now.isoformat(), "cause": entry["cause"]}
            db.add(
                Notification(
                    id=uuid4(),
                    person_id=who,
                    tenant_id=row.tenant_id,
                    kind=STORED_KIND,
                    dedupe_key=f"{DEDUPE}{uuid4()}",
                    title=TITLE,
                    body=body,
                    href=HREF,
                    urgent=False,
                    created_at=now,
                )
            )
            tell[who] = StoppedAlert(row.tenant_id, who)
        if tell:
            for who, token in (
                await db.execute(
                    select(LeadDevice.person_id, LeadDevice.token).where(
                        LeadDevice.tenant_id == row.tenant_id, LeadDevice.person_id.in_(tell)
                    )
                )
            ).tuples():
                tell[who].tokens.append(token)
        # A seller who switched every alert off keeps the bell line alone.
        out.extend(
            alert
            for alert in tell.values()
            if alert.tokens and any(notify_prefs.read(row.config, alert.person_id).on.values())
        )
        config = _with(row.config, pending, told)
        if config != row.config:
            row.config = config
    await db.flush()
    return out


async def words(desk: LeadDesk) -> tuple[AlertText, datetime] | None:
    """The words of the alert just sent to this seller, and when it went; None when none is
    that fresh, so the usual words answer."""
    _, config = await desk.settings()
    entry = _part(_part(_state(config), "told"), str(desk.viewer.person_id))
    at, body = _when(entry.get("at")), BODY.get(str(entry.get("cause")))
    if at is None or body is None or not timedelta(0) <= desk.now - at <= WORDS_NOW:
        return None
    return AlertText(title=TITLE, body=body, lead_id=None, url=HREF), at
