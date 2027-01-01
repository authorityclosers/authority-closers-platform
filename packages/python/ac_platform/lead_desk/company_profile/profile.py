"""What a company answered about itself, and what those answers set up.

The answers live in the workspace's settings row under ``company_profile`` (small: the row
is read on nearly every request) and are merged in under its row lock. They are no part of
the team settings form, so its revision stays; only the worth of one sale, which that form
also edits, moves it. Every answer is kept with who gave it, when and how.

- ``sells`` and ``closest`` pick a trade and a branch (``trades.py``);
- ``usual_sale`` fills the usual deal Home already estimates with (``revenue.settings_of``):
  a one-time amount, a range by its lower end. A monthly or yearly amount is kept and fills
  nothing, because Home adds up one-time sales;
- ``good_call`` and ``path`` change the suggested stages before they are used.

Nothing about the lead stages changes until ``use``. It puts the trade's stages in place of
the recommended ones a new company starts with. A company with leads keeps its stages here
(Lead stages changes them, with a preview of where each lead lands); one with stages of its
own and no leads has to say so. ``keep`` leaves everything as it is.

Several people answer on several phones. An answer may say what it was given to (the trade,
the question's words, the stages on that screen); when another phone changed that meanwhile
it is refused, so a flat's price never becomes a policy's and nobody puts stages in place
that he has not seen.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal

from pydantic import Field, StrictInt
from sqlalchemy import exists, select
from sqlalchemy.exc import IntegrityError

from ac_platform.lead_desk import revenue
from ac_platform.lead_desk.company_profile import heard
from ac_platform.lead_desk.company_profile.told import KEY, answers_of, stored, value_of
from ac_platform.lead_desk.company_profile.trades import (
    OTHER,
    Branch,
    Count,
    Money,
    Said,
    Sale,
    Trade,
    trades,
)
from ac_platform.lead_desk.contracts import DEAL_AMOUNT_MAX, Command, Model
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey.model import Journey, JourneyError, Stage
from ac_platform.lead_desk.journey.templates import MILESTONE_WORDS, Template, TemplateStage
from ac_platform.lead_desk.models import Lead, LeadDeskSettings
from ac_platform.tenancy.models import Tenant

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

# The settings row is read on nearly every request (checked by a test).
MOST_BYTES: Final = 8000
WORDS_MAX: Final = 80
# "Later": Home asks again after this long, and the second time was the last.
PAUSE: Final = timedelta(days=7)
MOST_SKIPS: Final = 2

Question = Literal["sells", "closest", "usual_sale", "good_call", "path"]
Step = Literal["sells", "closest", "usual_sale", "path", "ready"]
AnswerState = Literal["typed", "confirmed", "later"]
Choice = Literal["use", "keep"]
Why = Literal["own_stages", "has_leads"]
PathState = Literal["open", "used", "kept"]

# What each question's body may carry.
FIELDS: Final[dict[str, frozenset[str]]] = {
    "sells": frozenset({"trade", "words", "later", "source"}),
    "closest": frozenset({"branch", "trade", "later", "source"}),
    "usual_sale": frozenset({"low", "high", "count", "asked", "later", "source"}),
    "good_call": frozenset({"key", "stages"}),
    "path": frozenset({"labels", "removed", "stages"}),
}
STAGES_CHANGED: Final = "Someone changed the stages just now. Check them and try again."
CHANGED: Final = "This was changed on another phone. Look again."
# Without a mark of its own, the step a list most likely means by a good call.
_GOOD: Final = ("appointment_booked", "proposal", "qualified", "application", "negotiation", "won")
_OPEN: Final = frozenset({"follow_up", "interested"})


# ----- shapes ---------------------------------------------------------------------------


class BranchView(Model):
    id: str
    label: str


class TradeView(Model):
    id: str
    tile: str
    name: str
    icon: str
    scene: str
    search: tuple[str, ...]
    branches: tuple[BranchView, ...]


class TradesView(Model):
    version: str
    first: tuple[str, ...]
    trades: tuple[TradeView, ...]


class SellsAnswer(Model):
    state: AnswerState
    trade: str | None = None
    words: str | None = None


class ClosestAnswer(Model):
    state: AnswerState
    branch: str | None = None


class SaleAnswer(Model):
    state: AnswerState
    low: int | None = None
    high: int | None = None
    count: Count | None = None


class Answers(Model):
    sells: SellsAnswer | None
    closest: ClosestAnswer | None
    usual_sale: SaleAnswer | None


class PickedTrade(Model):
    id: str
    tile: str
    name: str
    icon: str
    scene: str
    branch: BranchView | None


class SaleView(Model):
    ask: str
    money: Money
    counts: tuple[Count, ...]
    unit: Literal["lakh"] | None
    # What Home's money card counts for one sale now; None: its own estimate.
    home_uses: int | None
    from_answer: bool


class AfterCallView(Model):
    ask: str
    said: Said | None


class PathStage(Model):
    key: str
    label: str
    usual: str
    kind: str
    meaning: str
    good_call: bool
    can_be_good_call: bool
    can_remove: bool


class RemovedStage(Model):
    key: str
    label: str


class PathView(Model):
    state: PathState
    choices: tuple[Choice, ...]
    why: Why | None
    version: int
    good_call: str | None
    stages: tuple[PathStage, ...]
    removed: tuple[RemovedStage, ...]
    mine: tuple[PathStage, ...] | None


class ProfileView(Model):
    version: str
    company: str
    next: Step
    steps: tuple[Step, ...]
    answers: Answers
    trade: PickedTrade | None
    sale: SaleView
    after_call: AfterCallView | None
    path: PathView | None


class GoodCallView(Model):
    key: str
    label: str


class WordsView(Model):
    trade: str | None
    ask: str | None
    said: Said | None
    good_call: GoodCallView | None


class CardView(Model):
    show: bool
    kind: Literal["start", "go_on"] | None = None
    ask: str | None = None
    next: Step | None = None


class AnswerCommand(Command):
    trade: str | None = Field(default=None, max_length=40)
    words: str | None = Field(default=None, max_length=WORDS_MAX)
    branch: str | None = Field(default=None, max_length=40)
    low: StrictInt | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    high: StrictInt | None = Field(default=None, ge=1, le=DEAL_AMOUNT_MAX)
    count: Count = "once"
    key: str | None = Field(default=None, max_length=40)
    labels: dict[str, str] = Field(default_factory=dict, max_length=journeys.MAX_LIVE)
    removed: list[str] = Field(default_factory=list, max_length=journeys.MAX_LIVE)
    # What stood on the screen: the words of the price question, the names of the stages.
    # ``closest`` says it with ``trade``.
    asked: str | None = Field(default=None, max_length=200)
    stages: list[str] | None = Field(default=None, max_length=journeys.MAX_LIVE)
    later: bool = False
    # "talk": said into the phone, then the person said yes to it.
    source: Literal["typed", "talk"] = "typed"


class UseCommand(Command):
    expected_version: int = Field(ge=0)
    # The company has stages of its own and no leads: it wants these instead.
    replace_mine: bool = False
    # The names of the stages on the screen, first to last.
    stages: list[str] | None = Field(default=None, max_length=journeys.MAX_LIVE)


class HeardCommand(Command):
    words: str = Field(max_length=heard.MOST_WORDS)


class Proposal(Model):
    question: Literal["sells", "closest", "usual_sale"]
    label: str
    from_words: str = Field(serialization_alias="from")
    # The body that saves it, once the person said yes.
    body: dict[str, str | int]


class HeardView(Model):
    proposals: tuple[Proposal, ...]
    unsure: tuple[str, ...]


# ----- the kept answers -----------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Standing:
    """A profile as it reads today: an answer that is not on the list any more is none."""

    profile: dict[str, Any]
    answers: dict[str, dict[str, Any]]
    trade: Trade | None
    branch: Branch | None

    @property
    def sale(self) -> Sale:
        general = trades().get(OTHER)
        assert general is not None
        return (self.trade or general).sale_of(self.branch)

    def steps(self) -> tuple[Step, ...]:
        found: list[Step] = ["sells"]
        if self.trade and self.trade.branches:
            found.append("closest")
        found.append("usual_sale")
        if self.trade:
            found.append("path")
        return tuple(found)

    @property
    def path_state(self) -> PathState:
        choice = self._part("path_choice").get("choice")
        return "used" if choice == "use" else "kept" if choice == "keep" else "open"

    def next(self) -> Step:
        for step in self.steps():
            if step == "path":
                if self.path_state == "open":
                    return "path"
            elif step not in self.answers:
                return step
        return "ready"

    def _part(self, key: str) -> dict[str, Any]:
        part = self.profile.get(key)
        return dict(part) if isinstance(part, Mapping) else {}

    @property
    def installed(self) -> int | None:
        """The version of the stage list this flow put in place."""
        version = self.profile.get("installed_version")
        return version if isinstance(version, int) and version > 0 else None


def standing(config: Mapping[str, Any]) -> Standing:
    profile = stored(config)
    answers = answers_of(profile)
    trade = trades().get(value_of(answers, "sells").get("trade"))
    if trade is None and answers.get("sells", {}).get("state") != "later":
        answers.pop("sells", None)
    branch = trade.branch(value_of(answers, "closest").get("branch")) if trade else None
    if branch is None and answers.get("closest", {}).get("state") != "later":
        answers.pop("closest", None)
    return Standing(profile, answers, trade, branch)


# ----- the path -------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Plan:
    """The stages the answers make, with the company's own changes to them."""

    usual: tuple[Stage, ...]
    stages: tuple[Stage, ...]
    removed: tuple[Stage, ...]
    good_call: str | None


def _blank() -> Journey:
    return journeys.default_journey()


def good_call_of(stages: Sequence[Stage], *wanted: str | None) -> str | None:
    able = {stage.key: stage for stage in stages if _can_be_good(stage)}
    for key in wanted:
        if key in able:
            return key
    for milestone in _GOOD:
        for stage in able.values():
            if stage.milestone == milestone:
                return stage.key
    return None


def _can_be_good(stage: Stage) -> bool:
    return stage.kind in _OPEN or stage.kind == "won"


def plan(now: Standing) -> Plan | None:
    if now.trade is None:
        return None
    usual = journeys.from_profile(now.trade.stages_of(now.branch), _blank(), {})
    change = value_of(now.answers, "path")
    labels = change.get("labels") if isinstance(change.get("labels"), Mapping) else {}
    off = set(change.get("removed") or ())
    renamed = tuple(
        replace(stage, label=str((labels or {}).get(stage.key, stage.label))) for stage in usual
    )
    stages = tuple(s for s in renamed if s.key not in off or s.kind not in _OPEN)
    return Plan(
        usual=usual,
        stages=stages,
        removed=tuple(s for s in renamed if s not in stages),
        good_call=good_call_of(
            stages, value_of(now.answers, "good_call").get("key"), now.trade.good_call
        ),
    )


def as_journey(change: Plan, before: Journey, *, archive: bool) -> tuple[Stage, ...]:
    """The plan as a saved list. What the company had stays archived when it was its own;
    the recommended list nobody touched leaves nothing behind."""
    profile = Template(
        "", "", "", "", tuple(TemplateStage(s.key, s.label, s.milestone) for s in change.stages)
    )
    return journeys.from_profile(profile, before if archive else _blank(), {})


def untouched(journey: Journey) -> bool:
    """Whether the stages are the ones every new company starts with."""
    if journey.version == 0:
        return True
    given = journeys.from_template(journeys.NEW_ORGANISATION_TEMPLATE, _blank(), {})
    return [s.as_json() for s in journey.stages] == [s.as_json() for s in given]


def choices(
    journey: Journey, *, installed: int | None, leads: bool
) -> tuple[tuple[Choice, ...], Why | None]:
    if leads:
        return ("keep",), "has_leads"
    if untouched(journey) or journey.version == installed:
        return ("use",), None
    return ("keep", "use"), "own_stages"


def _stage_views(
    stages: Sequence[Stage], usual: Mapping[str, str], good: str | None, *, removable: bool
) -> tuple[PathStage, ...]:
    several = sum(stage.kind in _OPEN for stage in stages) > 1
    return tuple(
        PathStage(
            key=stage.key,
            label=stage.label,
            usual=usual.get(stage.key, stage.label),
            kind=stage.kind,
            meaning=MILESTONE_WORDS[stage.milestone],
            good_call=stage.key == good,
            can_be_good_call=_can_be_good(stage),
            can_remove=removable and several and stage.kind in _OPEN,
        )
        for stage in stages
    )


async def _has_leads(desk: LeadDesk) -> bool:
    return bool(
        await desk.db.scalar(
            select(
                exists().where(
                    Lead.tenant_id == desk.tenant_id,
                    journeys.lead_in(journeys.MAIN_PIPELINE),
                )
            )
        )
    )


async def _path(desk: LeadDesk, now: Standing) -> PathView | None:
    change = plan(now)
    if change is None:
        return None
    journey = await journeys.read(desk.db, desk.tenant_id)
    offered, why = choices(journey, installed=now.installed, leads=await _has_leads(desk))
    mine = None
    if "keep" in offered:
        live = [stage for stage in journey.live if not stage.hidden]
        good = good_call_of(live, value_of(now.answers, "good_call").get("key"))
        mine = _stage_views(live, {}, good, removable=False)
    return PathView(
        state=now.path_state,
        choices=offered,
        why=why,
        version=journey.version,
        good_call=change.good_call,
        stages=_stage_views(
            change.stages,
            {stage.key: stage.label for stage in change.usual},
            change.good_call,
            removable=True,
        ),
        removed=tuple(RemovedStage(key=s.key, label=s.label) for s in change.removed),
        mine=mine,
    )


# ----- reading --------------------------------------------------------------------------


def trades_view() -> TradesView:
    known = trades()
    return TradesView(
        version=known.version,
        first=known.first,
        trades=tuple(
            TradeView(
                id=item.id,
                tile=item.tile,
                name=item.name,
                icon=item.icon,
                scene=item.scene,
                # Also the words in Hindi and Marathi letters: people type them too.
                search=tuple(dict.fromkeys((*item.search, *item.hear))),
                branches=tuple(BranchView(id=b.id, label=b.label) for b in item.branches),
            )
            for item in known.every
        ),
    )


def _picked(now: Standing) -> PickedTrade | None:
    trade, branch = now.trade, now.branch
    if trade is None:
        return None
    return PickedTrade(
        id=trade.id,
        tile=trade.tile,
        name=trade.name,
        icon=trade.icon,
        scene=trade.scene,
        branch=BranchView(id=branch.id, label=branch.label) if branch else None,
    )


def _after_call(now: Standing) -> AfterCallView | None:
    if now.trade is None:
        return None
    asked = now.trade.after_call_of(now.branch)
    return AfterCallView(ask=asked.ask, said=asked.said)


def _answers_view(now: Standing) -> Answers:
    sells, closest, sale = (now.answers.get(key) for key in ("sells", "closest", "usual_sale"))
    return Answers(
        sells=SellsAnswer(state=sells["state"], **value_of(now.answers, "sells"))
        if sells
        else None,
        closest=ClosestAnswer(state=closest["state"], **value_of(now.answers, "closest"))
        if closest
        else None,
        usual_sale=SaleAnswer(state=sale["state"], **value_of(now.answers, "usual_sale"))
        if sale
        else None,
    )


def _sale_view(now: Standing, config: Mapping[str, Any]) -> SaleView:
    _, typical = revenue.settings_of(dict(config))
    asked = now.sale
    filled = now.profile.get("home_filled")
    return SaleView(
        ask=asked.ask,
        money=asked.money,
        counts=asked.counts,
        unit=asked.unit,
        home_uses=typical,
        from_answer=typical is not None and filled == typical,
    )


async def _view(desk: LeadDesk, config: Mapping[str, Any]) -> ProfileView:
    now = standing(config)
    company = await desk.db.scalar(select(Tenant.name).where(Tenant.id == desk.tenant_id))
    return ProfileView(
        version=trades().version,
        company=company or "",
        next=now.next(),
        steps=now.steps(),
        answers=_answers_view(now),
        trade=_picked(now),
        sale=_sale_view(now, config),
        after_call=_after_call(now),
        path=await _path(desk, now),
    )


async def view(desk: LeadDesk) -> ProfileView:
    desk._require_manager()
    return await _view(desk, (await desk.settings())[1])


async def words(desk: LeadDesk) -> WordsView:
    """The trade's words for whoever works the leads: the price question after a call and
    the step that says a call went well, by the name it has in the stages in use."""
    now = standing((await desk.settings())[1])
    if now.trade is None:
        return WordsView(trade=None, ask=None, said=None, good_call=None)
    asked = now.trade.after_call_of(now.branch)
    journey = await journeys.read(desk.db, desk.tenant_id)
    live = [stage for stage in journey.live if not stage.hidden]
    change = plan(now)
    good = None
    if now.path_state != "open":
        key = good_call_of(
            live,
            value_of(now.answers, "good_call").get("key"),
            change.good_call if change else None,
        )
        good = next((GoodCallView(key=s.key, label=s.label) for s in live if s.key == key), None)
    return WordsView(trade=now.trade.id, ask=asked.ask, said=asked.said, good_call=good)


# ----- writing --------------------------------------------------------------------------


def _at(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def _skip(profile: dict[str, Any], now: datetime) -> None:
    """ "Later": away for a week, and the second time for good. A second tap inside the week
    is the same one."""
    skips = profile.get("skips")
    count = skips if isinstance(skips, int) else 0
    until = _at(profile.get("ask_after"))
    if count and until is not None and now < until:
        return
    profile["skips"] = count + 1
    profile["ask_after"] = (now + PAUSE).isoformat()


def _go_on(profile: dict[str, Any]) -> bool:
    """An answer ends the wait of an earlier "Later". True when there was one."""
    waited = [profile.pop(key, None) for key in ("skips", "ask_after")]
    return any(item is not None for item in waited)


def _fill_home(config: dict[str, Any], profile: dict[str, Any], low: int | None) -> bool:
    """One sale's worth on Home: ``low``, or what stood there before this answer filled it.
    True when it changed. A figure somebody set since is theirs and stays."""
    raw = config.get("revenue")
    money = dict(raw) if isinstance(raw, Mapping) else {}
    typical = revenue.settings_of(config)[1]
    filled = profile.get("home_filled")
    ours = filled is not None and filled == typical
    if low is None:
        profile.pop("home_filled", None)
        before = profile.pop("home_before", None)
        if not ours:
            return False
        money["typical_deal"] = before
        config["revenue"] = money
        return bool(before != typical)
    if not ours:
        profile["home_before"] = typical
    profile["home_filled"] = low
    if low == typical:
        return False
    money["typical_deal"] = low
    config["revenue"] = money
    return True


async def _save(
    desk: LeadDesk, row: LeadDeskSettings, config: dict[str, Any], *, form: bool = False
) -> ProfileView:
    """``form``: the team settings form shows what changed, so its open copies must reload."""
    row.config = config
    if form:
        row.revision += 1
        row.updated_by_person_id = desk.viewer.person_id
        row.updated_at = desk.now
    await desk.db.flush()
    return await _view(desk, config)


def _check_fields(question: Question, command: AnswerCommand) -> None:
    if command.model_fields_set - FIELDS[question]:
        raise DeskError(422, "That answer belongs to another question.")


def _same_question(now: Standing, question: Question, command: AnswerCommand) -> None:
    """The answer was given to what is asked now."""
    trade = now.trade.id if now.trade else None
    if question == "closest" and command.trade not in (None, trade):
        raise DeskError(409, CHANGED)
    if command.asked not in (None, now.sale.ask):
        raise DeskError(409, CHANGED)
    _same_stages(plan(now), command.stages)


def _same_stages(change: Plan | None, seen: list[str] | None) -> None:
    if seen is not None and seen != [s.label for s in (change.stages if change else ())]:
        raise DeskError(409, CHANGED)


def _written(words: str) -> str:
    """Words as they are kept: no letter that can't be, and at least one that is seen."""
    if any(unicodedata.category(letter) in ("Cc", "Cs") for letter in words):
        raise DeskError(422, "Write it with ordinary letters.")
    if words and all(unicodedata.category(letter) == "Cf" for letter in words):
        raise DeskError(422, "Write it with ordinary letters.")
    return words


def _sells(command: AnswerCommand) -> dict[str, Any]:
    trade = trades().get(command.trade)
    if trade is None:
        raise DeskError(422, "Pick one of the kinds of business.")
    said = _written(" ".join((command.words or "").split()))
    if said and trade.id != OTHER:
        raise DeskError(422, "Own words go with Something else.")
    return {"trade": trade.id, "words": said or None}


def _closest(now: Standing, command: AnswerCommand) -> dict[str, Any]:
    if now.trade is None:
        raise DeskError(409, "Say what you sell first.")
    branch = now.trade.branch(command.branch)
    if branch is None:
        raise DeskError(422, "Pick the closest one from the list.")
    return {"branch": branch.id}


def _usual_sale(now: Standing, command: AnswerCommand) -> dict[str, Any]:
    if command.low is None:
        raise DeskError(422, "Type an amount.")
    if command.high is not None and command.high < command.low:
        raise DeskError(422, "The second amount is the higher one.")
    if command.count not in now.sale.counts:
        raise DeskError(422, "Type what one sale is worth.")
    high = command.high if command.high != command.low else None
    return {"low": command.low, "high": high, "count": command.count}


def _path_change(now: Standing, command: AnswerCommand) -> dict[str, Any]:
    if now.trade is None:
        raise DeskError(409, "Say what you sell first.")
    usual = {
        stage.key: stage
        for stage in journeys.from_profile(now.trade.stages_of(now.branch), _blank(), {})
    }
    if (set(command.labels) | set(command.removed)) - set(usual):
        raise DeskError(422, "That stage isn't in the list any more. Reload the page.")
    if any(usual[key].kind not in _OPEN for key in command.removed):
        raise DeskError(422, "A path needs its first, Won and Lost stages.")
    labels = {key: _written(journeys.clean_label(label)) for key, label in command.labels.items()}
    labels = {key: label for key, label in labels.items() if label != usual[key].label}
    removed = [key for key in usual if key in set(command.removed)]
    left = [stage for key, stage in usual.items() if key not in removed]
    if not any(stage.kind in _OPEN for stage in left):
        raise DeskError(422, "Keep one step between the lead and the sale.")
    journeys.check(tuple(replace(s, label=labels.get(s.key, s.label)) for s in left))
    return {"labels": labels, "removed": removed}


async def answer(desk: LeadDesk, question: Question, command: AnswerCommand) -> ProfileView:
    """Keep one answer, and drop what it makes untrue."""
    desk._require_manager()
    _check_fields(question, command)
    row = await desk.settings_for_edit()
    config = dict(row.config or {})
    now = standing(config)
    profile, answers = dict(now.profile), dict(now.answers)
    form = False

    if command.later:
        if question not in answers:
            answers[question] = _entry(desk, None, "later", command)
            if question == "sells":
                _skip(profile, desk.now)
        elif question == "sells" and now.trade is None:
            _skip(profile, desk.now)
        profile["answers"] = answers
        config[KEY] = profile
        return await _save(desk, row, config)

    _same_question(now, question, command)
    if question == "good_call":
        value = await _good_call(desk, now, command)
    elif question == "sells":
        value = _sells(command)
    elif question == "closest":
        value = _closest(now, command)
    elif question == "usual_sale":
        value = _usual_sale(now, command)
    else:
        value = _path_change(now, command)
    # Somebody goes on with the questions: what is still open is asked again on Home.
    waited = _go_on(profile)
    if answers.get(question, {}).get("value") == value:
        if not waited:
            return await _view(desk, config)
        config[KEY] = profile
        return await _save(desk, row, config)

    answers[question] = _entry(
        desk, value, "confirmed" if command.source == "talk" else "typed", command
    )
    if question == "sells" and value_of(now.answers, "sells").get("trade") != value["trade"]:
        for other in ("closest", "good_call", "path"):
            answers.pop(other, None)
    if question in ("sells", "closest"):
        after = standing({KEY: {**profile, "answers": answers}})
        if question == "closest":
            # A change to a step this branch does not have is no change any more.
            answers.pop("path", None)
        # The worth of a flat is not what a broker earns on one: ask again.
        if (after.sale.ask, after.sale.money) != (now.sale.ask, now.sale.money) or (
            after.trade is not now.trade
        ):
            answers.pop("usual_sale", None)
            form = _fill_home(config, profile, None)
    if question == "usual_sale":
        form = _fill_home(config, profile, value["low"] if value["count"] == "once" else None)
    profile["answers"] = answers
    made, made_before = plan(standing({KEY: profile})), plan(now)
    if (made and made.stages) != (made_before and made_before.stages):
        # The stages would be others now: the path is a question again.
        profile.pop("path_choice", None)
    config[KEY] = profile
    return await _save(desk, row, config, form=form)


def _entry(
    desk: LeadDesk, value: dict[str, Any] | None, state: AnswerState, command: AnswerCommand
) -> dict[str, Any]:
    return {
        "value": value,
        "state": state,
        "source": command.source,
        "saved_at": desk.now.isoformat(timespec="seconds"),
        "saved_by": str(desk.viewer.person_id),
    }


async def _good_call(desk: LeadDesk, now: Standing, command: AnswerCommand) -> dict[str, Any]:
    change = plan(now)
    if change is None:
        raise DeskError(409, "Say what you sell first.")
    journey = await journeys.read(desk.db, desk.tenant_id)
    able = {s.key for s in (*change.stages, *journey.live) if _can_be_good(s)}
    if command.key not in able:
        raise DeskError(422, "Pick a step between the lead and the sale.")
    return {"key": command.key}


async def use(desk: LeadDesk, command: UseCommand) -> ProfileView:
    """Put the trade's stages in place."""
    desk._require_manager()
    row = await desk.settings_for_edit()
    config = dict(row.config or {})
    now = standing(config)
    change = plan(now)
    if change is None or now.trade is None:
        raise DeskError(409, "Say what you sell first.")
    _same_stages(change, command.stages)
    before = await journeys.read(desk.db, desk.tenant_id)
    if now.path_state == "used" and now.installed == before.version:
        return await _view(desk, config)  # The same tap again.
    offered, _ = choices(before, installed=now.installed, leads=await _has_leads(desk))
    if "use" not in offered:
        raise DeskError(409, "You have leads, so your stages stay. Change them in Lead stages.")
    if "keep" in offered and not command.replace_mine:
        raise DeskError(409, "You have stages of your own. Keep them, or say to replace them.")
    if before.version != command.expected_version:
        raise DeskError(409, STAGES_CHANGED)
    stages = as_journey(change, before, archive="keep" in offered)
    try:
        after = await journeys.save(
            desk.db,
            desk.tenant_id,
            stages=stages,
            industry=now.trade.template,
            expected_version=before.version,
            note=f"Used the {now.trade.name} stages",
            by=desk.viewer.person_id,
            now=desk.now,
        )
    except IntegrityError:
        # Lead stages saved a list at this very moment: it does not wait for our lock.
        raise DeskError(409, STAGES_CHANGED) from None
    return await _choose(desk, row, config, now, "use", installed=after.version)


async def keep(desk: LeadDesk) -> ProfileView:
    """Everything stays as it is; the questions are done."""
    desk._require_manager()
    row = await desk.settings_for_edit()
    config = dict(row.config or {})
    now = standing(config)
    if now.trade is None:
        raise DeskError(409, "Say what you sell first.")
    if now.path_state == "kept":
        return await _view(desk, config)
    return await _choose(desk, row, config, now, "keep", installed=now.installed)


async def _choose(
    desk: LeadDesk,
    row: LeadDeskSettings,
    config: dict[str, Any],
    now: Standing,
    choice: Choice,
    *,
    installed: int | None,
) -> ProfileView:
    profile = {
        **now.profile,
        "path_choice": {
            "choice": choice,
            "saved_at": desk.now.isoformat(timespec="seconds"),
            "saved_by": str(desk.viewer.person_id),
        },
        "done": True,
    }
    if installed is not None:
        profile["installed_version"] = installed
    config[KEY] = profile
    return await _save(desk, row, config)


# ----- Home's card ----------------------------------------------------------------------


def card_of(config: Mapping[str, Any], role: str, now: datetime) -> CardView:
    """The one card on an owner's or admin's Home: not begun, or left half way."""
    here = standing(config)
    skips = here.profile.get("skips")
    until = _at(here.profile.get("ask_after"))
    if (
        role not in ("owner", "admin")
        or here.profile.get("done") is True
        or (isinstance(skips, int) and skips >= MOST_SKIPS)
        or (until is not None and now < until)
    ):
        return CardView(show=False)
    from ac_platform.lead_desk.company_start.start import ask_of  # it stands on this module

    if (waiting := ask_of(config)) is not None:
        # The new company's own way goes first; its page opens at the step it stands on.
        return CardView(show=True, kind="go_on", ask=waiting, next=here.next())
    if here.trade is None:
        return CardView(show=True, kind="start", ask="What do you sell?", next="sells")
    return CardView(show=True, kind="go_on", ask=_ask(here), next=here.next())


def _ask(now: Standing) -> str:
    return {
        "closest": "Which is closest?",
        "usual_sale": now.sale.ask,
    }.get(now.next(), "Your sales path is built")


async def card(desk: LeadDesk) -> CardView:
    return card_of((await desk.settings())[1], desk.viewer.role, desk.now)


async def card_later(desk: LeadDesk) -> CardView:
    if desk.viewer.role != "owner":
        raise DeskError(403, "Only the owner has this card.")
    row = await desk.settings_for_edit()
    config = dict(row.config or {})
    profile = stored(config)
    _skip(profile, desk.now)
    config[KEY] = profile
    row.config = config
    await desk.db.flush()
    return card_of(config, desk.viewer.role, desk.now)


# ----- hold and talk --------------------------------------------------------------------


async def listen(desk: LeadDesk, command: HeardCommand) -> HeardView:
    """Proposed answers from what was said. Nothing is saved and the words are not kept."""
    desk._require_manager()
    now = standing((await desk.settings())[1])
    found = heard.listen(command.words, trade=now.trade, branch=now.branch)
    proposals: list[Proposal] = []
    if found.trade:
        proposals.append(
            Proposal(
                question="sells",
                label=found.trade.tile,
                from_words=found.trade_said,
                body={"trade": found.trade.id},
            )
        )
    if found.branch:
        proposals.append(
            Proposal(
                question="closest",
                label=found.branch.label,
                from_words=found.branch_said,
                body={"branch": found.branch.id},
            )
        )
    if found.price:
        price = found.price
        proposals.append(
            Proposal(
                question="usual_sale",
                label=heard.price_words(price.low, price.high, price.count),
                from_words=price.said,
                body={
                    "low": price.low,
                    **({"high": price.high} if price.high is not None else {}),
                    "count": price.count,
                },
            )
        )
    return HeardView(proposals=tuple(proposals), unsure=found.unsure)


__all__ = [
    "KEY",
    "MOST_BYTES",
    "AnswerCommand",
    "CardView",
    "HeardCommand",
    "HeardView",
    "JourneyError",
    "ProfileView",
    "Question",
    "TradesView",
    "UseCommand",
    "WordsView",
    "answer",
    "card",
    "card_later",
    "keep",
    "listen",
    "trades_view",
    "use",
    "view",
    "words",
]
