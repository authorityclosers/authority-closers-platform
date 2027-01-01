"""From "Connect with Meta" to the first message, one step at a time.

Meta's window gives a code that works once. ``keep_shared`` swaps it at once and keeps every
number with its sealed token, so nothing after that can cost the person a second round. What
is left (``STEPS``) is done one step per request while the page shows it, and by the runner
when the page was closed or the phone went to sleep:

- number: ready for sending and receiving (registered, or already on the phone's app);
- messages: its messages come to Chats, and people may answer from here;
- templates: the ready messages, made only when the account has none;
- payment: what Meta says about sending from this number.

Each step may be asked again: what is done at Meta is seen and left as it is. A refusal is
kept with its key (``refusals.py``), never raised, so the page can say why and offer one way
on. Everything lives in the number's own ``config``; no lock is held on the row while Meta
is asked, only a lock of its own so that two open pages don't do the same step.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from functools import partial
from typing import Any, Final, Literal
from uuid import UUID, uuid5

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk.models import (
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud, dispatch, hello, inbox, refusals, template_rules
from ac_platform.tenancy.models import Membership

log = logging.getLogger(__name__)

KEY: Final[str] = "setup"  # in a number's config
STEPS: Final[tuple[str, ...]] = ("number", "messages", "templates", "payment")
# Without these two nothing goes in or out; the others can wait.
NEEDED: Final[tuple[str, ...]] = ("number", "messages")
PAGE: Final[str] = "/settings/apps/whatsapp/connect"
AT_ONCE: Final[int] = 3  # tries by itself before the page asks the person
# After that the runner still tries, ever later, so a bad hour at Meta needs nobody.
LATER: Final[tuple[timedelta, ...]] = (
    timedelta(minutes=10),
    timedelta(hours=1),
    timedelta(hours=6),
    timedelta(hours=24),
)
REGISTERS: Final[int] = 9  # of Meta's ten in three days: one is left for a person
REGISTER_DAYS: Final[timedelta] = timedelta(hours=72)
PIN: Final[re.Pattern[str]] = re.compile(r"^[0-9]{6}$")
_LOCK: Final[int] = 1803
# The page does it live; the runner takes over what nobody has looked after for this long.
LEFT_ALONE: Final[timedelta] = timedelta(seconds=90)
GIVE_UP: Final[timedelta] = timedelta(days=7)
ANSWER_WITHIN: Final[timedelta] = timedelta(seconds=45)
OPENED: Final[UUID] = UUID("5a0f3a1e-3c55-4b64-9a58-3f3c5a0c7a11")

# The first ready messages, word for word the page's own (wa-templates/starters.ts): one to
# greet somebody new, one for a meeting. Making them costs nothing.
STARTERS: Final[tuple[tuple[str, str, tuple[template_rules.Blank, ...]], ...]] = (
    (
        "MARKETING",
        "Hi {{1}}, thank you for contacting {{2}}. We have your enquiry and will call you"
        " soon. You can also ask us anything here.",
        (
            template_rules.Blank("name", "Their name", "Asha"),
            template_rules.Blank("business", "Your business", ""),
        ),
    ),
    (
        "UTILITY",
        "Hi {{1}}, your meeting with {{2}} is booked for {{3}}. Reply here if you need another"
        " time.",
        (
            template_rules.Blank("name", "Their name", "Asha"),
            template_rules.Blank("business", "Your business", ""),
            template_rules.Blank("other", "Day and time", "Monday, 5 pm"),
        ),
    ),
)


def open_for(tenant_id: UUID, env: Mapping[str, str] | None = None) -> bool:
    """Whether this company may connect its number by itself: ``AC_WHATSAPP_SIGNUP_OPEN`` is
    "all" for every company, or the ids of those that try it first. Off until Meta lets our
    app take in other businesses' numbers."""
    said = ((os.environ if env is None else env).get("AC_WHATSAPP_SIGNUP_OPEN") or "").strip()
    if said.lower() in ("1", "all"):
        return True
    return str(tenant_id) in {part.strip().lower() for part in said.split(",")}


# ----- back from Meta --------------------------------------------------------------------


@dataclass(slots=True)
class Kept:
    rows: list[LeadWhatsAppNumber] = field(default_factory=list)
    # When there are none: why, as the way back says it.
    outcome: str = "nonumbers"


async def _patient[T](ask: Callable[[], Awaitable[T]]) -> T:
    """Meta's code is used up: a line that breaks now is tried again before giving up."""
    for pause in (1.0, 2.0):
        try:
            return await ask()
        except cloud.WhatsAppError as error:
            if refusals.of_api(error.code) != "soon":
                raise
            await asyncio.sleep(pause)
    return await ask()


async def keep_shared(
    desk: LeadDesk, cfg: cloud.WhatsAppConfig, api: cloud.Cloud, business_token: str
) -> Kept:
    """Every number of every account the person shared, each on its own: one that can't be
    used never costs the others."""
    desk._require_manager()
    kept = Kept()
    found: list[tuple[str, str, dict[str, str]]] = []
    trouble: cloud.WhatsAppError | None = None
    for waba_id in await _patient(partial(api.shared_accounts, business_token)):
        try:
            ids = await _patient(partial(api.phone_numbers, waba_id, business_token))
        except cloud.WhatsAppError as error:
            trouble = error
            continue
        for phone_number_id in ids:
            if await inbox.elsewhere(desk, phone_number_id):
                kept.outcome = "taken"
                continue
            try:
                facts = await _patient(partial(api.number, phone_number_id, business_token))
            except cloud.WhatsAppError as error:
                trouble = error
                continue
            found.append((waba_id, phone_number_id, facts))
    # A number whose code was never typed in is left out when another one can be used.
    good = [one for one in found if one[2].get("unverified") != "yes"]
    for waba_id, phone_number_id, facts in good or found:
        row = await inbox.keep_number(
            desk,
            cfg,
            business_token,
            waba_id=waba_id,
            phone_number_id=phone_number_id,
            facts=facts,
        )
        begin(row, desk.now)
        kept.rows.append(row)
    if kept.rows:
        kept.outcome = "connected"
    elif trouble is not None:
        raise trouble
    await desk.db.flush()
    return kept


def begin(row: LeadWhatsAppNumber, now: datetime) -> None:
    """Every step is looked at again; what Meta counts (registrations) stays counted."""
    config = dict(row.config or {})
    before = config.get(KEY)
    before = before if isinstance(before, Mapping) else {}
    config[KEY] = {
        "from": now.isoformat(),
        "seen": now.isoformat(),
        "steps": {},
        "registers": list(before.get("registers") or []),
    }
    config[hello.KEY] = hello.fresh(now)
    row.config = config
    row.updated_at = now


# ----- one step --------------------------------------------------------------------------


def _at(value: object) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def _setup(row: LeadWhatsAppNumber) -> dict[str, Any] | None:
    found = (row.config or {}).get(KEY)
    return found if isinstance(found, dict) and isinstance(found.get("steps"), dict) else None


def _step(setup: Mapping[str, Any], name: str) -> Mapping[str, Any]:
    found = setup["steps"].get(name)
    return found if isinstance(found, Mapping) else {}


def due(setup: Mapping[str, Any], name: str, now: datetime) -> datetime | None:
    """When this step may be asked by itself; None: it is done, or waits for the person."""
    step = _step(setup, name)
    if step.get("is") == "done":
        return None
    if step.get("is") == "stuck":
        return _at(step.get("until"))
    if name == "payment" and _step(setup, "number").get("is") != "done":
        return None  # an unready number can't be asked about
    return _at(step.get("until")) or now


def next_step(setup: Mapping[str, Any], now: datetime) -> tuple[str, datetime] | None:
    waiting = [(at, name) for name in STEPS if (at := due(setup, name, now)) is not None]
    if not waiting:
        return None
    ready = [name for at, name in waiting if at <= now]
    if ready:
        return ready[0], now
    at, name = min(waiting, key=lambda one: one[0])
    return name, at


def is_ready(setup: Mapping[str, Any]) -> bool:
    return all(_step(setup, name).get("is") == "done" for name in NEEDED)


def unfinished(row: LeadWhatsAppNumber) -> bool:
    """Something this number needs is not done; a number from before this has no steps."""
    setup = _setup(row)
    return setup is not None and not is_ready(setup)


@dataclass(slots=True)
class Done:
    """What a step came to: done, or stuck with the key of the way on."""

    why: str | None = None
    said: str | None = None
    keep: dict[str, Any] = field(default_factory=dict)  # more of the setup's own memory
    pin: str | None = None
    facts: Mapping[str, str] | None = None


async def _number(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    row: LeadWhatsAppNumber,
    setup: Mapping[str, Any],
    pin: str | None,
) -> Done:
    token = inbox.token(cfg, row)
    facts = await api.number(row.phone_number_id, token)
    if facts.get("on_app") == "yes":
        # On the phone's WhatsApp Business app too: never registered. Its contacts and older
        # chats have to be asked for within a day, each once, or Meta takes it off again.
        asked = [str(kind) for kind in setup.get("asked") or []]
        kinds = [kind for kind in ("smb_app_state_sync", "history") if kind not in asked]
        if kinds:
            # What Meta sends then comes by webhook and only once: listen first.
            await api.subscribe(row.waba_id, token)
        for kind in kinds:
            try:
                await api.sync_app_data(row.phone_number_id, token, kind)
            except cloud.WhatsAppError as error:
                # Asked for before, or the person keeps the older chats to themselves.
                if error.code not in (2593107, 2593109):
                    return Done(why=refusals.of_api(error.code), keep={"asked": asked, "app": True})
            asked.append(kind)
        return Done(keep={"asked": asked, "app": True}, facts=facts)
    if facts.get("live") == "yes":
        return Done(facts=facts, keep={"app": False})
    tried = [at for at in setup.get("registers") or [] if _lately(at, desk.now)]
    if pin is None and len(tried) >= REGISTERS:
        return Done(why="tries", keep={"registers": tried})
    if pin is None and setup.get("own_pin_refused"):
        return Done(why="pin", keep={"registers": tried})  # ours isn't it: never guessed twice
    using = pin or await inbox.kept_pin(desk, cfg, row.phone_number_id)
    counted: dict[str, Any] = {"registers": [*tried, desk.now.isoformat()], "app": False}
    try:
        await api.register(row.phone_number_id, token, using)
    except cloud.WhatsAppError as error:
        why = refusals.of_api(error.code, pin_typed=pin is not None)
        if why == "pin":
            counted["own_pin_refused"] = True
        return Done(why=why, said=error.said, keep=counted)
    return Done(pin=using, facts=facts, keep={**counted, "own_pin_refused": False})


def _lately(at: object, now: datetime) -> bool:
    when = _at(at)
    return when is not None and now - when < REGISTER_DAYS


async def _messages(
    desk: LeadDesk, cfg: cloud.WhatsAppConfig, api: cloud.Cloud, row: LeadWhatsAppNumber
) -> Done:
    await api.subscribe(row.waba_id, inbox.token(cfg, row))
    policy = dispatch.policy(row.config)
    if policy["mode"] is None and policy["revision"] == 0:
        # Nobody has chosen yet: people may answer; what goes by itself stays off.
        await dispatch.change(
            desk,
            row.id,
            mode="MANUAL_ONLY",
            allowlist=[],
            paused=False,
            revision=0,
            command_id=uuid5(OPENED, str(row.id)),
            reason="rollout",
        )
    return Done()


async def _templates(
    desk: LeadDesk, cfg: cloud.WhatsAppConfig, api: cloud.Cloud, row: LeadWhatsAppNumber
) -> Done:
    await inbox.sync_templates(desk.db, cfg, api, row, now=desk.now)
    ready, waiting = await _messages_there(desk.db, row)
    if ready or waiting:
        return Done()
    business = await inbox.business_name(desk.db, row)
    said: str | None = None
    made = 0
    for category, body, blanks in STARTERS:
        examples = [blank.example or business for blank in blanks]
        try:
            await inbox.create_template(
                desk,
                cfg,
                api,
                row,
                name=None,
                language="en",
                category=category,
                body=body,
                example=examples,
                parts=[
                    template_rules.Blank(blank.means, blank.label, example)
                    for blank, example in zip(blanks, examples, strict=True)
                ],
            )
            made += 1
        except DeskError as error:
            said = str(error)
    return Done() if made else Done(why="templates", said=said)


async def _messages_there(db: AsyncSession, row: LeadWhatsAppNumber) -> tuple[int, int]:
    """How many messages of this account can be sent now, and how many WhatsApp still checks."""
    found = (
        await db.execute(
            select(LeadWhatsAppTemplate.status, func.count())
            .where(
                LeadWhatsAppTemplate.tenant_id == row.tenant_id,
                LeadWhatsAppTemplate.waba_id == row.waba_id,
                LeadWhatsAppTemplate.name != "hello_world",  # Meta's own, for its test number
            )
            .group_by(LeadWhatsAppTemplate.status)
        )
    ).tuples()
    ready = waiting = 0
    for status, count in found:
        where = template_rules.standing(status)
        ready += count if where == "APPROVED" else 0
        waiting += count if where == "PENDING" else 0
    return ready, waiting


_MONEY: Final[re.Pattern[str]] = re.compile(r"payment|billing|credit line|funding", re.IGNORECASE)
_HELD: Final[re.Pattern[str]] = re.compile(
    r"restrict|disabled|violat|banned|integrity", re.IGNORECASE
)


def health_says(found: Mapping[str, Any]) -> tuple[str | None, str | None]:
    """What stops sending, from Meta's ``health_status``: the key of the way on and Meta's own
    advice; nothing when it can send, also within limits."""
    if str(found.get("can_send_message") or "") != "BLOCKED":
        return None, None
    first: str | None = None
    kinds: list[str] = []
    for entity in found.get("entities") or []:
        if not isinstance(entity, Mapping) or entity.get("can_send_message") != "BLOCKED":
            continue
        errors = [one for one in entity.get("errors") or [] if isinstance(one, Mapping)]
        words = " ".join(
            f"{one.get('error_description') or ''} {one.get('possible_solution') or ''}"
            for one in errors
        )
        if _MONEY.search(words) or any(one.get("error_code") == 131042 for one in errors):
            return "payment", None
        kinds.append("held" if _HELD.search(words) else str(entity.get("entity_type") or ""))
        for one in errors:
            first = first or " ".join(
                str(one.get("possible_solution") or one.get("error_description") or "").split()
            )
    if "held" in kinds:
        return "blocked", first
    if kinds == ["APP"]:
        return "ours", None
    return "health", first


async def _payment(
    desk: LeadDesk, cfg: cloud.WhatsAppConfig, api: cloud.Cloud, row: LeadWhatsAppNumber
) -> Done:
    why, said = health_says(await api.health(row.phone_number_id, inbox.token(cfg, row)))
    return Done(why=why, said=said)


async def advance(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    number_id: UUID,
    *,
    pin: str | None = None,
    again: str | None = None,
) -> LeadWhatsAppNumber:
    """Do the next step of this number (or ``again`` the one named), and keep how it went. A
    refusal by Meta is kept, never raised; another page doing it already leaves it alone."""
    desk._require_manager()
    if pin is not None and not PIN.fullmatch(pin):
        raise DeskError(422, "The PIN has 6 figures.")
    row = await inbox.number(desk.db, desk.tenant_id, number_id)
    if not await desk.db.scalar(
        text("SELECT pg_try_advisory_xact_lock(:a, hashtext(:b))"),
        {"a": _LOCK, "b": str(number_id)},
    ):
        return row
    await desk.db.refresh(row)
    if _setup(row) is None:
        # Connected before there were steps: they are looked at now, nothing is undone.
        begin(row, desk.now)
        await desk.db.flush()
    setup = _setup(row)
    assert setup is not None  # noqa: S101 - begun just above
    if pin is not None:
        name = "number"
    elif again in STEPS:
        name = again
    else:
        found = next_step(setup, desk.now)
        if found is None or found[1] > desk.now:
            return row
        name = found[0]
    try:
        if name == "number":
            done = await _number(desk, cfg, api, row, setup, pin)
        elif name == "messages":
            done = await _messages(desk, cfg, api, row)
        elif name == "templates":
            done = await _templates(desk, cfg, api, row)
        else:
            done = await _payment(desk, cfg, api, row)
    except cloud.WhatsAppError as error:
        done = Done(why=refusals.of_api(error.code), said=error.said)
    return await _save(desk, cfg, row, name, done)


async def _save(
    desk: LeadDesk, cfg: cloud.WhatsAppConfig, row: LeadWhatsAppNumber, name: str, done: Done
) -> LeadWhatsAppNumber:
    # A setting saved, or a "hi" that came in, while Meta was asked stays.
    await desk.db.flush()
    await desk.db.refresh(row, with_for_update={"key_share": True})
    config = dict(row.config or {})
    setup = dict(config.get(KEY) or {})
    steps = dict(setup.get("steps") or {})
    before = steps.get(name) if isinstance(steps.get(name), Mapping) else {}
    step: dict[str, Any] = {"at": desk.now.isoformat()}
    if done.why is None:
        step["is"] = "done"
    else:
        way = refusals.way(done.why)
        tries = int((before or {}).get("tries") or 0) + 1
        if done.why == "soon" and tries < AT_ONCE:
            # By itself, a little later each time.
            step |= {"tries": tries, "until": _later(desk.now, timedelta(seconds=2 * tries))}
        else:
            step |= {"is": "stuck", "why": done.why}
            if done.why == "soon":
                wait = LATER[min(tries - AT_ONCE, len(LATER) - 1)]
                step |= {"tries": tries, "until": _later(desk.now, wait)}
            elif way.wait is not None:
                step["until"] = _later(desk.now, way.wait)
        if done.said:
            step["said"] = done.said[:300]
        log.info("whatsapp setup: %s of number %s: %s", name, row.id, done.why)
    steps[name] = step
    config[KEY] = {**setup, **done.keep, "steps": steps, "seen": desk.now.isoformat()}
    row.config = config
    if done.pin is not None:
        row.pin = cloud.seal(cfg, done.pin, phone_number_id=row.phone_number_id, what="pin")
    if done.facts is not None:
        row.display_number = done.facts["display_number"]
        row.verified_name = done.facts["verified_name"] or None
        row.quality = done.facts["quality"] or None
    row.updated_at = desk.now
    await desk.db.flush()
    return row


def _later(now: datetime, wait: timedelta) -> str:
    return (now + wait).isoformat()


# ----- the first "hi" --------------------------------------------------------------------


async def answer(
    sessions: async_sessionmaker[AsyncSession],
    api: cloud.Cloud,
    number_id: UUID,
    message_id: UUID,
    *,
    now: datetime,
) -> None:
    """Answer the test line once. The place is taken and saved first, so nobody gets two."""
    from ac_platform.lead_desk import connected_apps

    async with sessions() as db, db.begin():
        row = await db.scalar(
            select(LeadWhatsAppNumber)
            .where(LeadWhatsAppNumber.id == number_id, LeadWhatsAppNumber.status == "active")
            .with_for_update(key_share=True)
        )
        message = await db.get(LeadWhatsAppMessage, message_id)
        if row is None or message is None or message.direction != "in":
            return
        config = dict(row.config or {})
        mine = dict(config.get(hello.KEY) or {})
        heard = list(mine.get("heard") or [])
        if any(one.get("in") == str(message_id) for one in heard) or len(heard) >= hello.MOST:
            return
        config[hello.KEY] = {
            **mine,
            "heard": [*heard, {"in": str(message_id), "at": now.isoformat()}],
        }
        row.config = config
        tenant_id, person_id, to = row.tenant_id, row.connected_by_person_id, message.wa_id
    outcome: dict[str, Any]
    try:
        async with sessions() as db, db.begin():
            desk = LeadDesk(
                db,
                Viewer(person_id=person_id, tenant_id=tenant_id, role="system", name="WhatsApp"),
                now=now,
            )
            result = await connected_apps.test_whatsapp(desk, cloud.e164(to), number_id, api=api)
            outcome = {"out": str(result.test_id or "").removeprefix("wa-")}
    except DeskError as error:
        outcome = {"failed": str(error)[:200]}
    async with sessions() as db, db.begin():
        row = await db.scalar(
            select(LeadWhatsAppNumber)
            .where(LeadWhatsAppNumber.id == number_id)
            .with_for_update(key_share=True)
        )
        if row is None:
            return
        config = dict(row.config or {})
        mine = dict(config.get(hello.KEY) or {})
        config[hello.KEY] = {
            **mine,
            "heard": [
                {**one, **outcome} if one.get("in") == str(message_id) else one
                for one in mine.get("heard") or []
            ],
        }
        row.config = config


# ----- what the page shows ---------------------------------------------------------------

State = Literal["done", "now", "wait", "stuck"]


@dataclass(slots=True)
class StepView:
    key: str
    title: str
    state: State
    words: str
    way: refusals.Way | None = None
    # Meta's own advice, when it gave one.
    said: str | None = None
    until: datetime | None = None


@dataclass(slots=True)
class HelloView:
    link: str | None
    state: Literal["none", "answering", "sent", "delivered", "failed"]
    words: str


@dataclass(slots=True)
class View:
    row: LeadWhatsAppNumber
    on_app: bool
    ready: bool
    # Seconds until the page asks for the next step; None: nothing happens by itself.
    next_in: float | None
    steps: list[StepView]
    hello: HelloView | None


_TITLES: Final[dict[str, str]] = {
    "number": "Number ready",
    "messages": "Messages come to Chats",
    "templates": "Ready messages",
    "payment": "Payment",
}
_NOW: Final[dict[str, str]] = {
    "number": "Setting up the number with WhatsApp",
    "messages": "Switching on messages",
    "templates": "Looking for your messages",
    "payment": "Asking WhatsApp",
}


def _done_words(name: str, setup: Mapping[str, Any], ready: int, waiting: int) -> str:
    if name == "number":
        return "It stays on your phone too." if setup.get("app") else "It can send and receive."
    if name == "messages":
        return "You answer them. Nothing goes out by itself."
    if name == "templates":
        if ready:
            return "1 can be sent." if ready == 1 else f"{ready} can be sent."
        return "WhatsApp checks them, up to a day." if waiting else "None yet."
    return "WhatsApp asks for nothing now."


async def view(db: AsyncSession, row: LeadWhatsAppNumber, now: datetime) -> View:
    setup = _setup(row)
    if setup is None:  # from before there were steps, and working
        return View(row=row, on_app=False, ready=True, next_in=None, steps=[], hello=None)
    ready, waiting = await _messages_there(db, row)
    coming = next_step(setup, now)
    steps: list[StepView] = []
    for name in STEPS:
        step = _step(setup, name)
        until = _at(step.get("until"))
        title = _TITLES[name]
        if step.get("is") == "done":
            words = _done_words(name, setup, ready, waiting)
            steps.append(StepView(name, title, "done", words))
        elif step.get("is") == "stuck":
            way = refusals.way(str(step.get("why") or "soon"))
            said = str(step.get("said") or "") or None
            steps.append(StepView(name, title, "stuck", way.why, way, said, until))
        elif coming is not None and coming[0] == name:
            steps.append(StepView(name, title, "now", _NOW[name]))
        else:
            steps.append(StepView(name, title, "wait", ""))
    return View(
        row=row,
        on_app=bool(setup.get("app")),
        ready=is_ready(setup),
        next_in=max(0.0, (coming[1] - now).total_seconds()) if coming is not None else None,
        steps=steps,
        hello=await _hello(db, row, now) if is_ready(setup) else None,
    )


async def _hello(db: AsyncSession, row: LeadWhatsAppNumber, now: datetime) -> HelloView:
    mine = (row.config or {}).get(hello.KEY)
    mine = mine if isinstance(mine, Mapping) else {}
    link = hello.link(row.display_number, str(mine.get("figures") or ""))
    heard = [one for one in mine.get("heard") or [] if isinstance(one, Mapping)]
    if not heard:
        return HelloView(link, "none", "")
    last = heard[-1]
    out = None
    if last.get("out"):
        try:
            out = await db.get(LeadWhatsAppMessage, UUID(str(last["out"])))
        except ValueError:
            out = None
    if out is None:
        at = _at(last.get("at"))
        if last.get("failed") or at is None or now - at > ANSWER_WITHIN:
            why = str(last.get("failed") or "The answer didn't go out. Say hi once more.")
            return HelloView(link, "failed", f"Your message came in. {why}")
        return HelloView(link, "answering", "Your message came in. The answer is on its way.")
    if out.status == "failed":
        from ac_platform.lead_desk.whatsapp import reach

        why = reach.plain(out) or "WhatsApp couldn't send the answer."
        return HelloView(link, "failed", f"Your message came in. {why}")
    if out.status in ("delivered", "read"):
        return HelloView(
            link,
            "delivered",
            "It works both ways: your message came in and the answer is on your phone.",
        )
    return HelloView(link, "sent", "Your message came in and the answer is sent.")


# ----- when nobody is looking ------------------------------------------------------------


async def _by_whoever_connected(
    db: AsyncSession, row: LeadWhatsAppNumber, now: datetime
) -> LeadDesk | None:
    """The desk of the person who connected it, while they still run the company here."""
    role = await db.scalar(
        select(Membership.role).where(
            Membership.tenant_id == row.tenant_id,
            Membership.person_id == row.connected_by_person_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    if role is None:
        return None
    desk = LeadDesk(
        db,
        Viewer(
            person_id=row.connected_by_person_id,
            tenant_id=row.tenant_id,
            role=role,
            name="WhatsApp",
        ),
        now=now,
    )
    return desk if desk.viewer.can_manage else None


async def finish_left(
    sessions: async_sessionmaker[AsyncSession],
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    rows: Sequence[LeadWhatsAppNumber],
    *,
    now: datetime,
) -> int:
    """Go on with numbers whose page was closed. The phone's app must be joined within a day,
    so this doesn't wait for the person to come back."""
    done = 0
    for row in rows:
        setup = _setup(row)
        if setup is None:
            continue
        seen, since = _at(setup.get("seen")), _at(setup.get("from"))
        if seen is None or since is None or now - since > GIVE_UP or now - seen < LEFT_ALONE:
            continue
        for _ in STEPS:
            found = next_step(setup, now)
            if found is None or found[1] > now:
                break
            async with sessions() as db, db.begin():
                desk = await _by_whoever_connected(db, row, now)
                if desk is None:
                    break
                try:
                    fresh = await advance(desk, cfg, api, row.id)
                except DeskError:
                    break  # disconnected meanwhile
                setup = _setup(fresh) or setup
            done += 1
    return done


async def check_accounts(
    sessions: async_sessionmaker[AsyncSession],
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    rows: Sequence[LeadWhatsAppNumber],
    *,
    now: datetime,
) -> int:
    """Meta said an account was moved: ask whether this number is still ours, then say so."""
    asked = 0
    for row in rows:
        news = (row.config or {}).get(inbox.ACCOUNT)
        if not isinstance(news, Mapping) or news.get("state") != "moved":
            continue
        try:
            await api.number(row.phone_number_id, inbox.token(cfg, row))
            ended = False
        except cloud.WhatsAppError as error:
            why = refusals.of_api(error.code)
            if why == "soon":
                continue  # nobody knows yet: the next pass asks again
            ended = True
        asked += 1
        async with sessions() as db, db.begin():
            fresh = await db.scalar(
                select(LeadWhatsAppNumber)
                .where(LeadWhatsAppNumber.id == row.id, LeadWhatsAppNumber.status == "active")
                .with_for_update(key_share=True)
            )
            if fresh is None or (fresh.config or {}).get(inbox.ACCOUNT) != news:
                continue
            config = dict(fresh.config or {})
            if ended:
                config[inbox.ACCOUNT] = {**news, "state": "ended"}
            else:
                config.pop(inbox.ACCOUNT)
            fresh.config = config
            fresh.updated_at = now
    return asked


def account_way(row: LeadWhatsAppNumber, now: datetime) -> refusals.Way | None:
    """What Meta did to this number's account, while it still holds."""
    news = (row.config or {}).get(inbox.ACCOUNT)
    if not isinstance(news, Mapping):
        return None
    if news.get("state") == "ended":
        return refusals.way("ended")
    until = _at(news.get("until"))
    if news.get("state") == "restricted" and (until is None or until > now):
        return refusals.way("blocked")
    return None
