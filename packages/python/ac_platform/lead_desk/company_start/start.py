"""One way from a new company's name to its first leads, and back to it after leaving.

1. **found**: what its website says, each fact to keep, correct or leave out. Without a
   website the same facts are typed. ``keep`` puts what was kept where it belongs at once:
   the organisation's details, the AI's page about the company, the kind of business in the
   company profile (only when the words name exactly one) and Founders Brain.
2. **brain**: Founders Brain, on from now and already holding those facts, asks the few things
   a website never says.
3. **leads**: the company profile's own questions (``company_profile``), the stages, the first
   lead.

Where the owner stands is one entry in the lead settings (``KEY``); every step can be left and
taken up again, and a company from before this has no entry and is asked nothing.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final, Literal, get_args
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import Field

from ac_platform.ask_dipak import founders_brain
from ac_platform.lead_desk.ai_replies import training
from ac_platform.lead_desk.company_profile import heard, profile
from ac_platform.lead_desk.company_start import reading
from ac_platform.lead_desk.company_start.reading import FACTS, LONGEST, FactId, Reading
from ac_platform.lead_desk.contracts import Command, Model
from ac_platform.lead_desk.store import DeskError, LeadDesk

KEY: Final = "company_start"
Step = Literal["found", "brain", "leads", "done"]
From = Literal["website", "you"]
# What a website never says, the most useful first.
ASKED: Final = ("q023", "q047", "q004", "q009", "q002")
MOST_ASKED: Final = 3
# How each fact stands in Founders Brain: a question somebody in the team would ask.
BRAIN: Final[Mapping[str, tuple[str, str]]] = {
    "about": ("What does our company do?", "Company"),
    "offers": ("What do we sell?", "Products"),
    "address": ("Where are we?", "Company"),
    "contact": ("How does a customer reach us?", "Company"),
    "hours": ("When are we open?", "Company"),
}


class FactView(Model):
    id: FactId
    value: str
    source: From
    kept: bool


class AskView(Model):
    id: str
    text: str


class StartView(Model):
    # None: this company was made before the one way, or finished it long ago.
    step: Step | None
    host: str | None
    # Whether the page answered; None: nobody looked yet.
    reached: bool | None
    # We guessed the address from the name: the owner says whether it is theirs.
    guessed: bool
    more: bool
    facts: tuple[FactView, ...]
    questions: tuple[AskView, ...]
    # How many facts and answers the brain holds of this company.
    knows: int
    brain_on: bool


class FindCommand(Command):
    address: str | None = Field(default=None, max_length=500)


class FactCommand(Command):
    value: str | None = Field(default=None, max_length=500)
    kept: bool | None = None


class StepCommand(Command):
    step: Step


def stored(config: Mapping[str, Any] | None) -> dict[str, Any]:
    value = (config or {}).get(KEY)
    return dict(value) if isinstance(value, Mapping) else {}


def step_of(config: Mapping[str, Any] | None) -> Step | None:
    step = stored(config).get("step")
    return step if step in get_args(Step) else None


def begun(config: Mapping[str, Any], at: str) -> dict[str, Any]:
    """The settings of a company that was just made: its way starts at what we find."""
    return {**config, KEY: {"at": at, "step": "found"}}


def _teaches(desk: LeadDesk) -> None:
    if desk.viewer.role not in ("owner", "admin"):
        raise DeskError(403, "Only owners and admins set the company up.")


def _facts(state: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    value = state.get("facts")
    return {
        key: dict(one)
        for key, one in (value.items() if isinstance(value, Mapping) else ())
        if key in FACTS and isinstance(one, Mapping) and isinstance(one.get("value"), str)
    }


async def _put(desk: LeadDesk, row: Any, state: Mapping[str, Any]) -> None:
    row.config = {**(row.config or {}), KEY: dict(state)}
    await desk.db.flush()


async def view(desk: LeadDesk) -> StartView:
    _, config = await desk.settings()
    state, facts = stored(config), _facts(stored(config))
    on = await founders_brain.enabled(desk.db, desk.tenant_id)
    asks: list[AskView] = []
    knows = 0
    if on and step_of(config) in ("brain", "leads"):
        answered = await founders_brain.kept(desk.db, desk.tenant_id, private=True)
        aside = await founders_brain.skipped(desk.db, desk.tenant_id)
        knows = len(answered) + len(await founders_brain.own(desk.db, desk.tenant_id, private=True))
        settled = sum(1 for one in ASKED if one in answered or one in aside)
        asks = [
            AskView(id=one, text=founders_brain.BY_ID[one].text)
            for one in ASKED
            if one not in answered and one not in aside
        ][: max(0, MOST_ASKED - settled)]
    return StartView(
        step=step_of(config),
        host=state.get("host"),
        reached=state.get("reached"),
        guessed=state.get("guessed") is True,
        more=isinstance(state.get("more"), str),
        facts=tuple(
            FactView(
                id=one,
                value=facts[one]["value"],
                source="website" if facts[one].get("from") == "website" else "you",
                kept=facts[one].get("kept") is not False,
            )
            for one in FACTS
            if one in facts
        ),
        questions=tuple(asks),
        knows=knows,
        brain_on=on,
    )


async def found(
    desk: LeadDesk, host: str, read: Reading | None, *, guessed: bool = False, more: bool = False
) -> StartView:
    """What a page of the website said. What the owner typed or corrected stays."""
    _teaches(desk)
    row = await desk.settings_for_edit()
    state = stored(row.config)
    facts = _facts(state)
    if state.get("host") != host:
        facts = {key: one for key, one in facts.items() if one.get("from") != "website"}
        state.pop("found", None)
    for key, value in (read.facts if read else {}).items():
        if key not in facts:
            facts[key] = {"value": value, "from": "website"}
    if read is not None:
        state["found"] = {**read.found, **dict(state.get("found") or {})}
    if not more:
        state.update(host=host, reached=read is not None, guessed=guessed)
        state["more"] = read.more if read else None
    else:
        state["more"] = None
    state["facts"] = facts
    state.setdefault("step", "found")
    await _put(desk, row, state)
    return await view(desk)


async def nothing_found(desk: LeadDesk) -> StartView:
    """We looked by the name and no page was surely theirs."""
    _teaches(desk)
    row = await desk.settings_for_edit()
    state = stored(row.config)
    state.update(host=None, reached=False, guessed=False, more=None)
    state.setdefault("step", "found")
    await _put(desk, row, state)
    return await view(desk)


async def not_ours(desk: LeadDesk) -> StartView:
    """ "Not us": everything that page said goes, what the owner typed stays."""
    _teaches(desk)
    row = await desk.settings_for_edit()
    state = stored(row.config)
    for key in ("host", "found", "more"):
        state.pop(key, None)
    state["facts"] = {
        key: one for key, one in _facts(state).items() if one.get("from") != "website"
    }
    state.update(reached=False, guessed=False)
    await _put(desk, row, state)
    return await view(desk)


async def ours(desk: LeadDesk) -> StartView:
    _teaches(desk)
    row = await desk.settings_for_edit()
    await _put(desk, row, {**stored(row.config), "guessed": False})
    return await view(desk)


async def change_fact(desk: LeadDesk, fact: FactId, command: FactCommand) -> StartView:
    _teaches(desk)
    row = await desk.settings_for_edit()
    state = stored(row.config)
    facts = _facts(state)
    one = facts.get(fact, {"value": "", "from": "you"})
    if command.value is not None:
        value = " ".join(profile._written(command.value).split())
        if len(value) > LONGEST[fact]:
            raise DeskError(422, f"Keep it to {LONGEST[fact]} letters.")
        if not value:
            facts.pop(fact, None)
            await _put(desk, row, {**state, "facts": facts})
            return await view(desk)
        if fact == "name" and len(value) < 2:
            raise DeskError(422, "Use at least 2 letters for the name.")
        if value != one["value"]:
            one = {"value": value, "from": "you"}
    if not one["value"]:
        raise DeskError(422, "Type it first.")
    if command.kept is not None:
        one["kept"] = command.kept
    facts[fact] = one
    state.setdefault("step", "found")
    await _put(desk, row, {**state, "facts": facts})
    return await view(desk)


def kept_facts(state: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    return {key: one for key, one in _facts(state).items() if one.get("kept") is not False}


def details_from(before: Mapping[str, Any], state: Mapping[str, Any]) -> dict[str, Any]:
    """The organisation's details with what was kept; nothing kept takes nothing away."""
    kept = kept_facts(state)
    after = dict(before)
    if "name" in kept:
        after["name"] = kept["name"]["value"]
    if "address" in kept:
        after["address"] = kept["address"]["value"]
        after["city"] = reading.city_of(kept["address"]["value"]) or before.get("city", "")
    if state.get("host") and state.get("guessed") is not True and state.get("reached"):
        after["website"] = str(state["host"])
    return after


def website_words(state: Mapping[str, Any]) -> dict[str, Any]:
    """What the page stated, without what was left out and with what was corrected."""
    kept, page = kept_facts(state), dict(state.get("found") or {})
    for fact, key in (("name", "name"), ("about", "description"), ("address", "address")):
        if fact in kept:
            page[key] = kept[fact]["value"]
        else:
            page.pop(key, None)
    for fact in ("offers", "hours", "links"):
        if fact not in kept or kept[fact].get("from") != "website":
            page.pop(fact, None)
    if "offers" in kept and "offers" not in page:
        page["offers"] = [
            said for part in kept["offers"]["value"].split(",") if (said := part.strip()[:80])
        ][:20]
    return page


def answered(state: Mapping[str, Any]) -> None:
    """Nothing from a page we guessed is kept before its owner says whether it is theirs."""
    if state.get("guessed") is True:
        raise DeskError(409, "Say first whether this website is yours.")


async def keep(desk: LeadDesk) -> StartView:
    """Everything kept goes where it belongs; the brain opens. The details are the caller's."""
    _teaches(desk)
    row = await desk.settings_for_edit()
    state = stored(row.config)
    answered(state)
    kept = kept_facts(state)
    host = state.get("host")
    if host and state.get("reached"):
        await training.keep_website(desk, str(host), website_words(state))
    said = ". ".join(kept[one]["value"] for one in ("offers", "about") if one in kept)
    if said and profile.standing(row.config or {}).trade is None:
        words = heard.listen(said[: heard.MOST_WORDS])
        if words.trade is not None and "sells" not in words.unsure:
            await profile.answer(desk, "sells", profile.AnswerCommand(trade=words.trade.id))
    await founders_brain.set_enabled(desk.db, desk.tenant_id, True, desk.viewer.person_id)
    await _teach_brain(desk, kept)
    await desk.db.refresh(row)
    await _put(desk, row, {**stored(row.config), "step": "brain"})
    return await view(desk)


async def _teach_brain(desk: LeadDesk, kept: Mapping[str, dict[str, Any]]) -> None:
    contact = [kept[one] for one in ("phone", "email", "links") if one in kept]
    told: dict[str, dict[str, Any]] = {
        **{key: kept[key] for key in ("about", "offers", "address", "hours") if key in kept},
        **(
            {
                "contact": {
                    "value": "\n".join(one["value"] for one in contact),
                    "from": "website"
                    if all(one.get("from") == "website" for one in contact)
                    else "you",
                }
            }
            if contact
            else {}
        ),
    }
    for fact, (question, topic) in BRAIN.items():
        own_id = f"start-{fact}"
        if fact not in told:
            await founders_brain.archive_own(desk.db, desk.tenant_id, own_id)
            continue
        await founders_brain.save_own(
            desk.db,
            desk.tenant_id,
            own_id,
            question=question,
            answer=told[fact]["value"],
            topic=topic,
            source="website" if told[fact].get("from") == "website" else "",
        )


async def go(desk: LeadDesk, step: Step) -> StartView:
    _teaches(desk)
    row = await desk.settings_for_edit()
    state = stored(row.config)
    if not state:
        return await view(desk)  # a company from before: nothing to follow
    await _put(desk, row, {**state, "step": step})
    return await view(desk)


def keep_command(tenant_id: UUID, details: Mapping[str, Any]) -> UUID:
    """One command id for one set of details: a second tap keeps nothing twice."""
    told = "|".join(f"{key}={details[key]}" for key in sorted(details))
    return uuid5(NAMESPACE_URL, f"company-start:{tenant_id}:{told}")


def ask_of(config: Mapping[str, Any]) -> str | None:
    """What Home's one card says while the way is not finished; None: the profile's own words."""
    step = step_of(config)
    if step == "found":
        return "Finish setting up your company"
    if step == "brain":
        return "A few questions for your brain"
    return None


def fact_id(value: str) -> FactId:
    if value not in FACTS:
        raise DeskError(404, "There is no such fact.")
    return value


__all__ = [
    "KEY",
    "FactCommand",
    "FindCommand",
    "StartView",
    "StepCommand",
    "ask_of",
    "begun",
    "change_fact",
    "details_from",
    "found",
    "go",
    "keep",
    "keep_command",
    "not_ours",
    "nothing_found",
    "ours",
    "step_of",
    "stored",
    "view",
]
