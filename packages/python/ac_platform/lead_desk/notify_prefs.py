"""Each person's own notification choices (competitor teardown 26, 1 Nov 2026): one page
that says what reaches their phone and when.

- New enquiry: a lead given to them, at once.
- Chats: a buyer who wrote and waits for a person (``chat_push``); as new enquiries, until the
  person chooses.
- AI chats: the AI answers a buyer who starts to write, or has set a time with them
  (``chat_push`` too); as chats, until the person chooses.
- Follow-up due: at the time they planned, or 15 minutes or an hour before.
- Missed follow-up: the sweep of what is late (12, 2, 4 and 6 o'clock).
- Team alerts: owners' and admins' alerts (``owner_alerts``).
- Payments: somebody paid, or a lead was won (``paid_push``); without the amount on the lock
  screen where they say so.
- Quiet outside working hours: nothing buzzes outside the team's working hours, except a
  follow-up the person set for that time themselves, and payments, unless they are held too:
  then they come in one alert when the hours begin. Without working hours every hour counts.

Every type is on and on time, and quiet hours off, by default, so a person who never opens
the page hears what they heard before (the Leads session's condition, 1 Nov 2026). Kept
per person in the organisation's Lead Desk settings under ``notify``, merged with the row
locked and the revision unchanged, as each phone's setup is.
The senders ask :func:`allows` and :func:`due_lead`; a test push goes to the person's own
phones, and its words are read on their own session like every alert's.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal, get_args
from uuid import UUID

from sqlalchemy import func, select

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.contracts import AlertText, Command, Model
from ac_platform.lead_desk.models import LeadDeskSettings, LeadDevice

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "notify"
Kind = Literal[
    "new_enquiry",
    "chats",
    "ai_chats",
    "follow_up_due",
    "missed_follow_up",
    "team_alerts",
    "payments",
]
KINDS: Final[tuple[Kind, ...]] = get_args(Kind)
# A follow-up's alert: at the time, 15 minutes before, or an hour before.
DUE_LEADS: Final[tuple[int, ...]] = (0, 15, 60)
# How far ahead the alerts' pass looks for follow-ups someone hears early.
MAX_DUE_LEAD: Final = timedelta(minutes=max(DUE_LEADS))
# A test's words answer the app's read for this long.
TEST_WORDS_FOR: Final = timedelta(minutes=3)
TEST_EVERY: Final = timedelta(minutes=1)


@dataclass(frozen=True, slots=True)
class Prefs:
    on: Mapping[Kind, bool]
    due_lead_minutes: int
    quiet: bool
    test_at: datetime | None
    # Payments wait for the end of the quiet hours; the lock screen says no amount.
    hold_payments: bool = False
    hide_amounts: bool = False


def _when(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def read(config: Mapping[str, Any], person_id: UUID) -> Prefs:
    everyone = config.get(KEY)
    mine: Mapping[str, Any] = {}
    if isinstance(everyone, Mapping) and isinstance(everyone.get(str(person_id)), Mapping):
        mine = everyone[str(person_id)]
    lead = mine.get("due_lead_minutes")
    on: dict[Kind, bool] = {
        kind: mine[kind] if isinstance(mine.get(kind), bool) else True for kind in KINDS
    }
    if not isinstance(mine.get("chats"), bool):
        on["chats"] = on["new_enquiry"]
    if not isinstance(mine.get("ai_chats"), bool):
        on["ai_chats"] = on["chats"]
    if not isinstance(mine.get("payments"), bool):
        # Who switched everything off before there were payments to hear of wants quiet.
        on["payments"] = any(chosen for kind, chosen in on.items() if kind != "payments")
    return Prefs(
        on=on,
        due_lead_minutes=lead if lead in DUE_LEADS else 0,
        quiet=mine["quiet"] if isinstance(mine.get("quiet"), bool) else False,
        test_at=_when(mine.get("test_at")),
        hold_payments=mine.get("hold_payments") is True,
        hide_amounts=mine.get("hide_amounts") is True,
    )


def allows(config: Mapping[str, Any], person_id: UUID, kind: Kind, now: datetime) -> bool:
    """Whether this person hears this kind now: switched on, and, with quiet on, inside the
    team's working hours (a follow-up they set for a time is theirs to hear)."""
    prefs = read(config, person_id)
    if not prefs.on[kind]:
        return False
    if kind == "payments" and not prefs.hold_payments:
        return True
    if prefs.quiet and kind != "follow_up_due":
        return work_hours.inside(work_hours.parse(config), now)
    return True


def due_lead(config: Mapping[str, Any], person_id: UUID) -> timedelta:
    """How long before a follow-up this person hears of it (0 is at the time)."""
    return timedelta(minutes=read(config, person_id).due_lead_minutes)


def _write(row: LeadDeskSettings, person_id: UUID, **changes: Any) -> None:
    everyone = dict(row.config.get(KEY) or {}) if isinstance(row.config.get(KEY), Mapping) else {}
    mine = everyone.get(str(person_id))
    merged = dict(mine) if isinstance(mine, Mapping) else {}
    merged.update(changes)
    everyone[str(person_id)] = merged
    row.config = {**row.config, KEY: everyone}


# ----- the page -------------------------------------------------------------------------------


class NotifyView(Model):
    new_enquiry: bool
    chats: bool
    ai_chats: bool
    follow_up_due: bool
    missed_follow_up: bool
    team_alerts: bool
    due_lead_minutes: int
    quiet: bool
    payments: bool
    hold_payments: bool
    hide_amounts: bool
    # The team's working hours in words ("10:30–7:00, Mon–Sat"), or None when none are set.
    working_hours: str | None
    # Whether a chat may ring for them this minute (``allows``): the computer app asks here.
    chats_now: bool
    # Owners and admins also choose team alerts and the day's summary.
    manager: bool
    phones: int


class NotifyCommand(Command):
    new_enquiry: bool
    # An older page sends none, and the choice stays as it is.
    chats: bool | None = None
    ai_chats: bool | None = None
    follow_up_due: bool
    missed_follow_up: bool
    team_alerts: bool
    due_lead_minutes: int
    quiet: bool
    payments: bool | None = None
    hold_payments: bool | None = None
    hide_amounts: bool | None = None


_DAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def _clock(value: Any) -> str:
    """A time as the rest of the app says it: 9:30 am."""
    text = value.strftime("%H:%M")
    hours, minutes = (int(part) for part in text.split(":"))
    return f"{hours % 12 or 12}:{minutes:02d} {'am' if hours < 12 else 'pm'}"


def hours_words(config: Mapping[str, Any]) -> str | None:
    hours = work_hours.parse(config)
    if hours is None:
        return None
    days = list(hours.days)
    run = days == list(range(days[0], days[-1] + 1))
    named = (
        f"{_DAYS[days[0]]}–{_DAYS[days[-1]]}"
        if run and len(days) > 2
        else ", ".join(_DAYS[day] for day in days)
    )
    return f"{_clock(hours.start)}–{_clock(hours.end)}, {named}"


async def view(desk: LeadDesk) -> NotifyView:
    _, config = await desk.settings()
    prefs = read(config, desk.viewer.person_id)
    phones = await desk.db.scalar(
        select(func.count()).where(
            LeadDevice.tenant_id == desk.tenant_id,
            LeadDevice.person_id == desk.viewer.person_id,
        )
    )
    return NotifyView(
        new_enquiry=prefs.on["new_enquiry"],
        chats=prefs.on["chats"],
        ai_chats=prefs.on["ai_chats"],
        follow_up_due=prefs.on["follow_up_due"],
        missed_follow_up=prefs.on["missed_follow_up"],
        team_alerts=prefs.on["team_alerts"],
        due_lead_minutes=prefs.due_lead_minutes,
        quiet=prefs.quiet,
        payments=prefs.on["payments"],
        hold_payments=prefs.hold_payments,
        hide_amounts=prefs.hide_amounts,
        working_hours=hours_words(config),
        chats_now=allows(config, desk.viewer.person_id, "chats", desk.now),
        manager=desk.viewer.can_manage,
        phones=int(phones or 0),
    )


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


async def save(desk: LeadDesk, command: NotifyCommand) -> NotifyView:
    """A person's own choices; anyone in the workspace sets their own."""
    from ac_platform.lead_desk.errors import DeskError

    if command.due_lead_minutes not in DUE_LEADS:
        raise DeskError(422, "Pick at the time, 15 minutes before or an hour before.")
    row = await _row(desk)
    _write(
        row,
        desk.viewer.person_id,
        new_enquiry=command.new_enquiry,
        follow_up_due=command.follow_up_due,
        missed_follow_up=command.missed_follow_up,
        team_alerts=command.team_alerts,
        due_lead_minutes=command.due_lead_minutes,
        quiet=command.quiet,
        **{
            name: chosen
            for name in ("chats", "ai_chats", "payments", "hold_payments", "hide_amounts")
            if (chosen := getattr(command, name)) is not None
        },
    )
    await desk.db.flush()
    return await view(desk)


@dataclass(slots=True)
class TestPush:
    tenant_id: UUID
    person_id: UUID
    tokens: list[str]

    def data(self) -> dict[str, str]:
        """No lead and no words: the app reads them on the person's own session."""
        return {"type": "lead_desk", "kind": "test", "tenant": str(self.tenant_id)}


async def test(desk: LeadDesk) -> TestPush:
    """A test to this person's own phones (the caller commits, then sends). Once a minute."""
    from ac_platform.lead_desk.errors import DeskError

    row = await _row(desk)
    prefs = read(row.config or {}, desk.viewer.person_id)
    if prefs.test_at is not None and desk.now - prefs.test_at < TEST_EVERY:
        raise DeskError(429, "A test just went. Try again in a minute.")
    tokens = list(
        (
            await desk.db.scalars(
                select(LeadDevice.token).where(
                    LeadDevice.tenant_id == desk.tenant_id,
                    LeadDevice.person_id == desk.viewer.person_id,
                )
            )
        ).all()
    )
    _write(row, desk.viewer.person_id, test_at=desk.now.isoformat())
    await desk.db.flush()
    return TestPush(desk.tenant_id, desk.viewer.person_id, tokens)


async def test_words(desk: LeadDesk, *, now: datetime | None = None) -> AlertText | None:
    """The words of a test this person just sent, for the app's plain alert read."""
    now = now or desk.now
    _, config = await desk.settings()
    at = read(config, desk.viewer.person_id).test_at
    if at is None or not timedelta(0) <= now - at <= TEST_WORDS_FOR:
        return None
    return AlertText(
        title="Test notification",
        body="Alerts reach this phone. Tap to open Sales XRay.",
        lead_id=None,
        url="/leads",
    )
