"""The models behind AI replies: the companies, models and levels chosen in Admin.

Only the AI replies runner (``ai_replies.cli``) asks a model, and only inside
``infisical run`` with the worker's provider launcher, exactly as the call data engine
does: the keys exist in that child process and nowhere else. The API never holds a
model key; it queues work and acts on the runner's answers.

Without a Claude key Google answers alone, once (``call_data.provider``'s client). With one
(``claude_key``) and Anthropic on the privacy page (``companies``):

- the everyday model writes; hard chats (``levels``) go to the stronger one, within its
  share and the caps;
- a draft the rules refuse is written once more with the reason given, on the stronger model
  when it may; refused again, a person answers;
- when the company asked doesn't answer in time, the other one is asked, once; silent twice
  running, it is left alone for two minutes and the other one is asked first (``Rest``).

What comes from a phone call joins the prompt in ``_call`` alone, for a company that may read
calls (``from_calls``). A chat with such words in it stays with those companies: no other one
writes the second draft or stands in.

Never more than two calls for one message, and one answer comes out of them. What each call
cost is counted by the kinds of tokens its maker bills. Nothing here logs prompts or answers.
"""

from __future__ import annotations

import asyncio
import copy
import json
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field, replace
from datetime import datetime
from decimal import Decimal
from typing import Any, Final
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ai_spend import guard as spend_guard
from ac_platform.call_data import provider as text_models
from ac_platform.conversation_intelligence.admin_pricing import usage_inr
from ac_platform.lead_desk.ai_replies import (
    admin_settings,
    claude,
    closing,
    companies,
    from_calls,
    levels,
)
from ac_platform.lead_desk.ai_replies.rules import After
from ac_platform.lead_desk.ai_replies.service import (
    Completion,
    Model,
    ModelUnavailable,
    Prepared,
    drafted_before,
)
from ac_platform.lead_desk.models import LeadAiReply

SCHEMA: Final[dict[str, Any]] = {
    "type": "object",
    "properties": {
        "reply": {"type": "string"},
        "handoff": {"type": "boolean"},
        "reason": {
            "type": "string",
            "enum": [
                "ok",
                "human",
                "complaint",
                "price",
                "discount",
                "unsure",
                "off_topic",
                "stop",
                "call_only",
            ],
        },
        # Ids of the company's own things to send (``offers``); left out where there are none.
        "send": {"type": "string"},
        "buttons": {"type": "array", "items": {"type": "string"}},
        # Only where the AI leads the chat to the next step (``closing``).
        "step": {"type": "string", "enum": list(closing.STEPS)},
        "agreed": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["reply", "handoff", "reason"],
}
# Only where the company lets the AI remember what a customer said (``memory``).
REMEMBERS: Final[dict[str, Any]] = {
    **SCHEMA,
    "properties": {
        **SCHEMA["properties"],
        "heard": {"type": "array", "items": {"type": "string"}},
    },
}
# A request that got no answer may still be billed: its prompt, and a usual answer.
UNANSWERED: Final[str] = "timeout"
USUAL_OUTPUT: Final[int] = 600
# The makers add a few words of their own for the answer's form.
FORM_TOKENS: Final[int] = 500
# A whole answer of Claude's, however slowly its pieces come.
CLAUDE_LONGEST: Final[float] = claude.SECONDS + 10.0
REST_AFTER: Final[int] = 2
REST_SECONDS: Final[float] = 120.0
AGAIN: Final[str] = (
    "Your last draft can't be sent: it {why}.\n"
    "That draft: {draft}\n"
    "Write a new one that keeps every rule. If the business facts don't have the answer, hand "
    "off. As JSON."
)


def model_name(config: Mapping[str, Any]) -> str:
    """Google's model Admin chose, from the call data menu (its first model otherwise)."""
    return str(_checked(config)["model"])


def _checked(config: Mapping[str, Any]) -> dict[str, Any]:
    try:
        return admin_settings.validate(config)
    except admin_settings.SettingsError:
        return dict(admin_settings.DEFAULTS)


@dataclass(frozen=True, slots=True)
class Tokens:
    """One answer's tokens as its maker bills them; ``output`` has the thinking in it."""

    fresh: int = 0
    cached: int = 0
    written: int = 0
    output: int = 0

    @property
    def input(self) -> int:
        return self.fresh + self.cached + self.written


def counted(company: str, usage: Mapping[str, Any]) -> Tokens:
    def number(name: str) -> int:
        value = usage.get(name)
        return value if isinstance(value, int) and value > 0 else 0

    if company == "anthropic":  # what it read from or wrote to its cache is not in the input
        return Tokens(
            number("input_tokens"),
            number("cache_read_input_tokens"),
            number("cache_creation_input_tokens"),
            number("output_tokens"),
        )
    # Google's prompt count has the cached part in it; its thinking is counted beside the answer.
    whole, cached = number("promptTokenCount"), number("cachedContentTokenCount")
    cached = min(whole, cached)
    return Tokens(
        whole - cached, cached, 0, number("candidatesTokenCount") + number("thoughtsTokenCount")
    )


def _at_most(text: str) -> int:
    """Not fewer tokens than the makers count for a text in any script."""
    return len(text.encode()) // 2 + 1


@dataclass(slots=True)
class Bill:
    """What one message's calls cost together, and which levels were asked."""

    asked: list[str] = field(default_factory=list)
    company: str = ""
    model: str = ""
    tokens_in: int = 0
    tokens_out: int = 0
    inr: Decimal = Decimal(0)
    calls: bool = False  # words made from a call went along

    def add(self, tokens: Tokens) -> None:
        self.tokens_in += tokens.input
        self.tokens_out += tokens.output
        self.inr += usage_inr(
            self.company,
            self.model,
            fresh=tokens.fresh,
            cached=tokens.cached,
            written=tokens.written,
            output=tokens.output,
        )

    def completion(self, said: str, *, by: tuple[str, str] | None = None) -> Completion:
        company, model = by or (self.company, self.model)
        return Completion(
            text=said,
            provider=company,
            model=model,
            input_tokens=self.tokens_in,
            output_tokens=self.tokens_out,
            cost_inr=self.inr,
            usage_ref=self._ref(),
        )

    def _ref(self) -> str | None:
        mark = from_calls.MARK if self.calls else ""
        if self.asked:
            return f"{admin_settings.ASKED}{mark}{';'.join(self.asked)}"
        return mark or None

    def lost(self) -> Completion | None:
        return self.completion("") if self.tokens_in or self.tokens_out else None


@dataclass(slots=True)
class Rest:
    """A company that was silent (or refused the key) ``REST_AFTER`` times running is not asked
    first for ``REST_SECONDS``: one runner answers every chat, and each would wait for it. Then
    one chat tries it again. Kept for the runner's life, not saved."""

    clock: Callable[[], float] = time.monotonic
    missed: dict[str, int] = field(default_factory=dict)
    until: dict[str, float] = field(default_factory=dict)

    def heard(self, company: str) -> None:
        self.missed.pop(company, None)
        self.until.pop(company, None)

    def silent(self, company: str) -> None:
        self.missed[company] = self.missed.get(company, 0) + 1
        if self.missed[company] >= REST_AFTER:
            self.until[company] = self.clock() + REST_SECONDS

    def resting(self, company: str) -> bool:
        return self.clock() < self.until.get(company, float("-inf"))


@dataclass(frozen=True, slots=True)
class Pick:
    """Who is asked: the level it counts as, the company, its model and its thinking."""

    level: str
    company: str
    model: str
    thinking: str = "low"


@dataclass(frozen=True, slots=True)
class Allowed:
    """What one message may use (``allowed``)."""

    hard: bool = True  # the stronger model's share isn't used up
    room: Decimal | None = None  # rupees left under the caps (None: not counted here)
    again: bool = False  # the seller had a draft for this message and wants another


class ProviderModel:
    """The chosen models, asked from inside the runner's ``infisical`` child."""

    def __init__(
        self,
        config: Mapping[str, Any],
        *,
        client: Callable[[], text_models.TextModel] = lambda: text_models.Gemini(
            feature="lead_desk_ai"
        ),
        claude_client: Callable[[], claude.Claude] = claude.Claude,
        may: Allowed | None = None,
        rest: Rest | None = None,
    ) -> None:
        self.provider = str(config.get("provider") or "gemini")
        self.config = _checked(config)
        self.model = str(self.config["model"])
        self.client = client
        self.claude_client = claude_client
        self.may = may or Allowed()
        self.rest = rest or Rest()

    @property
    def two_levels(self) -> bool:
        """With a Claude key, and Anthropic on the privacy page."""
        return companies.named("anthropic") and self.claude_client().ready

    async def _call(
        self,
        bill: Bill,
        company: str,
        model: str,
        system: str,
        user: str,
        thinking: str = "low",
        *,
        private: from_calls.Private = from_calls.NOTHING,
        with_lines: bool = True,
        remember: bool = False,
    ) -> str:
        """One call: its answer as text, its cost on the bill. ``ProviderFailure`` otherwise."""
        if not companies.named(company):
            # The last door before anybody's words leave: the privacy page names who reads them.
            raise text_models.ProviderFailure("company_not_on_privacy_page")
        try:
            whole = private.prompt(company, user, with_lines=with_lines)
        except from_calls.NotForThem:
            raise text_models.ProviderFailure("company_may_not_read_calls") from None
        schema = REMEMBERS if remember else SCHEMA
        made = private.sealed or whole != user
        user = whole
        bill.company, bill.model = company, model
        try:
            if company == "anthropic":
                answer = await _in_time(
                    asyncio.to_thread(
                        self.claude_client().generate_json,
                        model=model,
                        system=system,
                        user=user,
                        schema=schema,
                        thinking=thinking,
                    )
                )
            else:
                answer = await asyncio.to_thread(
                    self.client().generate_json,
                    model=model,
                    system=system,
                    user=user,
                    schema=schema,
                )
        except text_models.ProviderFailure as error:
            if error.usage:
                self.rest.heard(company)
            else:
                self.rest.silent(company)
            if error.usage:
                bill.add(counted(company, error.usage))
            elif error.outcome == UNANSWERED:
                bill.add(Tokens(fresh=_at_most(system + user), output=USUAL_OUTPUT))
            raise
        self.rest.heard(company)
        bill.calls = made
        bill.add(counted(company, answer.usage))
        return json.dumps(answer.value, ensure_ascii=False)

    async def complete(self, *, tenant_id: UUID, system: str, user: str) -> Completion:
        """Google alone, once."""
        return await self._alone(system, user, from_calls.NOTHING, False)

    async def _alone(
        self, system: str, user: str, private: from_calls.Private, remember: bool
    ) -> Completion:
        if self.provider != "gemini":
            raise ModelUnavailable("failed", "provider_unsupported")
        bill = Bill()
        try:
            said = await self._call(
                bill, "gemini", self.model, system, user, private=private, remember=remember
            )
        except text_models.ProviderFailure as error:
            raise ModelUnavailable("failed", error.outcome, bill.lost()) from None
        return bill.completion(said)

    # ----- two levels -------------------------------------------------------------------

    def _other(self, company: str) -> Pick:
        """The company that stands in: Google's model for Claude, Claude's everyday for Google."""
        if company == "anthropic":
            return Pick("other", "gemini", self.model)
        return Pick("other", "anthropic", next(iter(admin_settings.CLAUDE)))

    def _level(self, name: str) -> Pick:
        """A level's company, model and thinking; the other company while that one rests."""
        model = str(self.config[f"{name}_model"])
        company = admin_settings.company_of(model) or "gemini"
        other = self._other(company)
        if self.rest.resting(company) and not self.rest.resting(other.company):
            return other
        return Pick(name, company, model, str(self.config[f"{name}_thinking"]))

    def _fits(self, pick: Pick, prompt: str, bill: Bill) -> bool:
        """Whether the dearest this call can be still fits under the caps."""
        if self.may.room is None:
            return True
        claudes = pick.company == "anthropic"
        dearest = usage_inr(
            pick.company,
            pick.model,
            written=_at_most(prompt) + FORM_TOKENS,
            output=claude.MAX_TOKENS if claudes else text_models.MAX_OUTPUT_TOKENS,
        )
        return bill.inr + dearest <= self.may.room

    def _choose(self, hard: bool, prompt: str, bill: Bill) -> Pick:
        """The stronger model for a hard chat, within its share and the caps; else the everyday
        one, and when Admin made that a dear Claude the caps have no room for, Claude's cheapest."""
        if hard and self.may.hard and self._fits(pick := self._level("hard"), prompt, bill):
            return pick
        pick = self._level("everyday")
        if pick.company == "anthropic" and not self._fits(pick, prompt, bill):
            return Pick("everyday", "anthropic", next(iter(admin_settings.CLAUDE)))
        return pick

    async def checked_draft(
        self, ready: Prepared, *, system: str, user: str, check: Callable[[str], After]
    ) -> tuple[Completion, After]:
        """One checked draft from at most two calls."""
        private, remember = ready.private, ready.card is not None
        if not self.two_levels:
            done = await self._alone(system, user, private, remember)
            return done, check(done.text)
        bill = Bill()

        def reads(pick: Pick) -> Pick:
            """The one asked where words from a call stand in this chat: Google's for Claude's."""
            if private.sealed and not from_calls.may_read(pick.company):
                return self._other(pick.company)
            return pick

        async def ask(pick: Pick, words: str) -> str:
            bill.asked.append(f"{pick.level}={pick.model}")
            return await self._call(
                bill,
                pick.company,
                pick.model,
                system,
                words,
                pick.thinking,
                private=private,
                # Who only stands in gets none: one slow minute would keep the chat there.
                with_lines=pick.level != "other",
                remember=remember,
            )

        why = levels.hard(ready.turns, ready.last_in_text, again=self.may.again)
        whole = f"{system}{private.block()}{user}"
        pick = reads(self._choose(why is not None, whole, bill))
        try:
            first = await ask(pick, user)
        except text_models.ProviderFailure as error:
            # The other company, once. A failure that cost nothing leaves its room to this one.
            other = reads(self._other(pick.company))
            if other.company == pick.company:
                raise ModelUnavailable("failed", error.outcome, bill.lost()) from None
            if bill.inr and not self._fits(other, whole, bill):
                raise ModelUnavailable("failed", error.outcome, bill.lost()) from None
            try:
                said = await ask(other, user)
            except text_models.ProviderFailure as again:
                raise ModelUnavailable("failed", again.outcome, bill.lost()) from None
            return bill.completion(said), check(said)
        checked = check(first)
        if checked.reason != "blocked_reply":
            return bill.completion(first), checked
        # Refused by the rules: once more, with the reason, on the stronger model if it may.
        words = "\n\n".join(
            (user, AGAIN.format(why=" and ".join(checked.notes) or "breaks a rule", draft=first))
        )
        wrote, whole = (pick.company, pick.model), f"{system}{private.block()}{words}"
        if bill.calls:
            private = replace(private, sealed=True)  # the draft itself is made from a call now
        pick = reads(self._choose(True, whole, bill))
        if not self._fits(pick, whole, bill):
            return bill.completion(first), checked
        try:
            second = await ask(pick, words)
        except text_models.ProviderFailure:
            return bill.completion(first, by=wrote), checked
        return bill.completion(second), check(second)


async def _in_time(asked: Awaitable[text_models.Answer]) -> text_models.Answer:
    try:
        return await asyncio.wait_for(asked, CLAUDE_LONGEST)
    except TimeoutError:
        raise text_models.ProviderFailure(UNANSWERED) from None


async def allowed(
    model: Model,
    db: AsyncSession,
    config: Mapping[str, Any],
    row: LeadAiReply,
    *,
    now: datetime,
    environment: str | None = None,
) -> Model:
    """The same model for one message, knowing its room under the caps (``environment``: the AI
    spend guard's too), whether the stronger model has any of its share left, and whether the
    seller asks for another draft."""
    if not isinstance(model, ProviderModel) or not model.two_levels:
        return model
    room = await admin_settings.room(db, config, now, row.tenant_id)
    if environment is not None:
        room = min(
            room,
            await db.run_sync(
                lambda sync: spend_guard.left(sync.connection(), environment=environment, now=now)
            ),
        )
    asked = row.requested_by_person_id is not None and row.message_id is not None
    one = copy.copy(model)
    one.may = Allowed(
        hard=await admin_settings.share_left(db, config),
        room=room,
        again=asked and await drafted_before(db, row.channel, row.message_id, but=row.id),
    )
    return one
