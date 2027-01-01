"""Where the money goes and whether reminders go by themselves (``config["money"]``).

The UPI address is the company's own: money goes from the customer's bank to it and never
through Sales XRay. Only an owner or an admin sets it, and each change is in the audit log.
The ladder is off until a manager switches it on, and remembers when: only days after that
count, so an old list never sends a flood of messages."""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Final, Literal

from pydantic import Field, field_validator

from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk.contracts import Command, Model
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "money"
Step = Literal["before", "day", "after3", "after7"]
# How many days after the due day each reminder goes.
STEPS: Final[dict[Step, int]] = {"before": -2, "day": 0, "after3": 3, "after7": 7}
UPI: Final[re.Pattern[str]] = re.compile(
    r"^[A-Za-z0-9][A-Za-z0-9._-]{1,99}@[A-Za-z][A-Za-z0-9]{1,49}$"
)
_UPI_IN: Final[re.Pattern[str]] = re.compile(
    r"(?<![\w.@-])([A-Za-z0-9][A-Za-z0-9._-]{1,99}@[A-Za-z][A-Za-z0-9]{1,49})(?![\w@]|\.\w)"
)


@dataclass(frozen=True, slots=True)
class Settings:
    upi: str | None = None
    payee: str | None = None
    ladder: bool = False
    steps: tuple[Step, ...] = tuple(STEPS)
    since: datetime | None = None


def read(config: Mapping[str, Any]) -> Settings:
    raw = config.get(KEY)
    if not isinstance(raw, Mapping):
        return Settings()
    steps = raw.get("steps")
    since = raw.get("since")
    upi = raw.get("upi")
    return Settings(
        upi=upi if isinstance(upi, str) and UPI.fullmatch(upi) else None,
        payee=str(raw["payee"]) if raw.get("payee") else None,
        ladder=raw.get("ladder") is True and isinstance(since, str),
        steps=tuple(step for step in STEPS if not isinstance(steps, list) or step in steps),
        since=datetime.fromisoformat(since) if isinstance(since, str) else None,
    )


class SettingsCommand(Command):
    """What is left out stays as it is."""

    expected_revision: int = Field(ge=0)
    upi: str | None = Field(default=None, max_length=150)
    payee: str | None = Field(default=None, max_length=60)
    ladder: bool | None = None
    steps: list[Step] | None = Field(default=None, min_length=1, max_length=4)

    @field_validator("upi")
    @classmethod
    def _address(cls, value: str | None) -> str | None:
        if value and not UPI.fullmatch(value):
            raise ValueError("Write the UPI address like name@bank.")
        return value


class SettingsView(Model):
    revision: int
    upi: str | None
    payee: str | None
    # An address standing in the workspace's own "How to pay" words, to take over with a tap.
    suggested_upi: str | None
    company: str
    ladder: bool
    steps: tuple[Step, ...]
    # Whether the ladder can send at all: "ready", "no_number" or "no_template".
    whatsapp: str
    template: str | None
    # That message as a made-up customer would read it, so nobody switches on words unseen.
    sample: str | None
    can_set_upi: bool
    can_manage: bool
    # The company's own Razorpay is connected: who owes can be sent a payment link.
    pay_link: bool = False


def upi_in(config: Mapping[str, Any]) -> str | None:
    """A UPI address in the text of "How to pay" (whatsapp/things.py)."""
    things = config.get("things")
    for one in things if isinstance(things, list) else []:
        if isinstance(one, Mapping) and one.get("id") == "pay":
            found = _UPI_IN.search(str(one.get("text") or ""))
            return found.group(1) if found else None
    return None


async def save(desk: LeadDesk, command: SettingsCommand, *, ready: str) -> None:
    row = await desk.settings_for_edit()
    # Nothing was ever set: the row was only just made for this.
    fresh = command.expected_revision == 0 and row.revision == 1 and not row.config
    if row.revision != command.expected_revision and not fresh:
        raise DeskError(409, "Someone changed these settings. Reload and try again.")
    before = read(row.config or {})
    given = command.model_fields_set
    raw = dict((row.config or {}).get(KEY) or {})
    if given & {"upi", "payee"}:
        if not desk.viewer.can_delete:
            raise DeskError(403, "Only an owner or an admin sets where the money goes.")
        for name in given & {"upi", "payee"}:
            raw[name] = getattr(command, name) or None
        if raw.get("upi") and not raw.get("payee"):
            raise DeskError(422, "Write whose UPI address it is, as the customer should see it.")
    if "steps" in given and command.steps is not None:
        raw["steps"] = [step for step in STEPS if step in command.steps]
    if "ladder" in given and command.ladder is not None:
        if command.ladder and ready == "no_number":
            raise DeskError(409, "Connect your WhatsApp number first.")
        if command.ladder and ready == "no_template":
            raise DeskError(409, "Get a payment reminder approved by WhatsApp first.")
        raw["ladder"] = command.ladder
        if command.ladder and not before.ladder:
            raw["since"] = desk.now.isoformat()
    row.config = {**(row.config or {}), KEY: raw}
    row.revision += 1
    row.updated_at, row.updated_by_person_id = desk.now, desk.viewer.person_id
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        actor_type="person",
        action="lead_desk.money.settings_saved",
        resource_type="lead_desk_settings",
        resource_id=desk.tenant_id,
        payload={"before": before.upi, **raw},
        now=desk.now,
    )
    await desk.db.flush()
