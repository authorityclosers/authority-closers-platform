"""AI replies: drafting for a seller, answering by itself, and handing to a person.

Each reply runs in steps so no database lock is held while the model thinks, and so
only the AI replies runner (``ai_replies.cli``, inside ``infisical run``) ever holds a
model key:

1. ``prepare`` (in a transaction): the organisation's settings, the lead, this
   channel's last messages, and whether Meta's 24-hour window is open.
2. The rules (``rules.before``, ``decide``) settle what needs no model: a stop or a
   hand-off. Everything else is queued (``lead_desk_ai_replies``, outcome "queued").
3. The runner asks the model Admin chose (``Model.complete``) within Admin's cap, then
   ``rules.after`` checks the draft, and ``apply`` writes the outcome, model, tokens and
   cost onto the row.
4. The API acts on it (``runner``): a suggestion is shown to the seller; an automatic
   reply goes through the channel's own send (``auto="ai_reply"``) unless someone
   answered meanwhile; a hand-off alerts the lead's seller.

A stop marks the person's no (so no template goes to them either) and nothing automatic
goes to them again on any channel; whose chat it is and how much may go is ``gate``'s to
say, and ``notices`` tells a person whatever can't go. AI replies never stop the
first-response clock: they are automatic.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from itertools import takewhile
from typing import Any, Final, Protocol
from uuid import UUID, uuid4

from sqlalchemy import and_, case, exists, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.ai_replies import (
    admin_settings,
    booking,
    brain,
    closing,
    fits,
    founder_says,
    from_calls,
    gate,
    holding,
    intent,
    knows,
    memory,
    memory_store,
    offers,
    prompt,
    rules,
    when,
)
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.social import graph as social_graph
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud, counts, things
from ac_platform.lead_desk.whatsapp import inbox as whatsapp_inbox

log = logging.getLogger(__name__)

AUTO_WITHIN: Final[timedelta] = timedelta(minutes=10)
AUTO_BATCH: Final[int] = 20
HANDOFF_LOOK_BACK: Final[timedelta] = timedelta(days=2)
# Hand-overs only because time or budget ran out: news to nobody once a person has answered.
TOO_LATE: Final[tuple[tuple[str, str], ...]] = (("handoff", "late"), ("handoff", "budget"))


class ModelUnavailable(Exception):
    """The model couldn't answer (``reason``: "budget" or "failed"); ``completion``: what the
    asking cost all the same."""

    def __init__(self, reason: str, message: str, completion: Completion | None = None) -> None:
        super().__init__(message)
        self.reason = reason
        self.completion = completion


@dataclass(frozen=True, slots=True)
class Completion:
    text: str
    provider: str
    model: str
    input_tokens: int
    output_tokens: int
    cost_inr: Decimal | None
    usage_ref: str | None = None


class Model(Protocol):
    """The text model Admin chose (``registry.ProviderModel``)."""

    async def complete(self, *, tenant_id: UUID, system: str, user: str) -> Completion: ...


# ----- one conversation -----------------------------------------------------------------


@dataclass(slots=True)
class Prepared:
    tenant_id: UUID
    lead_id: UUID | None  # None: "Try it", a sample message with no lead
    lead_name: str
    owner_person_id: UUID | None
    channel: str
    account_id: UUID | None
    settings: rules.Settings
    turns: list[prompt.Turn] = field(default_factory=list)
    last_in_id: UUID | None = None
    last_in_text: str | None = None
    window_open: bool = False
    stopped: bool = False  # their last message is a tap on a button that says stop
    answered: bool = False  # something went to them after their last message
    auto: bool = False  # it would go by itself, with nobody reading it first
    # What the company has ready to send, where the channel takes it and the page shows it.
    shelf: things.Shelf | None = None
    tapped: str | None = None  # their last message is a tap that asks for this thing
    # Our words right before what they wrote last, templates too (None: not kept). For the rules
    # alone, never for the model. Not read: the turns say it.
    ours: list[str | None] | None = None
    # Only where the company lets the AI lead to the next step.
    talk: closing.Talk | None = None
    # What this lead said before, where the company lets the AI remember it.
    card: memory.Card | None = None
    # The part that is made from phone calls: for the companies that may read calls alone.
    private: from_calls.Private = from_calls.NOTHING
    # The founder's own answers that go along with this question.
    said: tuple[founder_says.Said, ...] = ()

    @property
    def known(self) -> list[str]:
        """What stands beside the business facts in every prompt. Never what calls hold."""
        return [
            *founder_says.lines(self.said),
            *(memory.lines(self.card) if self.card is not None else []),
        ]

    @property
    def wanted(self) -> things.Thing | None:
        """The thing they asked for with a tap, while it is ready."""
        if self.shelf is None or self.auto or self.tapped is None:
            return None
        return next((one for one in self.shelf.offered if one.id == self.tapped), None)

    @property
    def along(self) -> things.Shelf | None:
        """What may go along with the answer: less where nobody reads it first."""
        if not self.auto:
            return self.shelf
        return offers.alone(self.shelf, prices=self.settings.quote_prices)


async def _settings(db: AsyncSession, tenant_id: UUID) -> rules.Settings:
    row = await db.get(LeadDeskSettings, tenant_id)
    return rules.read((row.config if row else None) or {})


async def _read(db: AsyncSession, tenant_id: UUID) -> tuple[rules.Settings, Mapping[str, Any]]:
    row = await db.get(LeadDeskSettings, tenant_id)
    config = (row.config if row else None) or {}
    return rules.read(config), config


async def prepare(
    db: AsyncSession,
    lead: Lead,
    channel: str,
    *,
    account_id: UUID | None = None,
    now: datetime,
) -> Prepared:
    """What the reply needs, read in one go."""
    settings, config = await _read(db, lead.tenant_id)
    out = Prepared(
        tenant_id=lead.tenant_id,
        lead_id=lead.id,
        # A name from Meta lead ads never goes to an AI provider (the Leads app's review).
        lead_name=await from_calls.name_for(db, lead),
        owner_person_id=lead.owner_person_id,
        channel=channel,
        account_id=account_id,
        settings=settings,
    )
    if channel == "whatsapp":
        # A reaction neither asks nor answers anything.
        wa_query = select(LeadWhatsAppMessage).where(
            await whatsapp_inbox.lead_chat_filter(db, lead),
            LeadWhatsAppMessage.kind != "reaction",
            # Nor does an order, a form's answers or a message they took back.
            LeadWhatsAppMessage.media["aside"].as_string().is_(None),
            LeadWhatsAppMessage.media["deleted"].as_string().is_(None),
        )
        out.shelf = await things.load(db, lead.tenant_id, config, now)
        rows: Sequence[Any] = (
            await db.scalars(wa_query.order_by(*_newest(LeadWhatsAppMessage)).limit(20))
        ).all()
        kinds_ok = {"text", "button", "interactive"}
    else:
        query = select(LeadSocialMessage).where(
            LeadSocialMessage.tenant_id == lead.tenant_id,
            LeadSocialMessage.lead_id == lead.id,
            LeadSocialMessage.channel == channel,
            LeadSocialMessage.erased_at.is_(None),
            LeadSocialMessage.kind != "comment",
        )
        if account_id is not None:
            query = query.where(LeadSocialMessage.account_id == account_id)
        rows = (await db.scalars(query.order_by(*_newest(LeadSocialMessage)).limit(20))).all()
        kinds_ok = {"text", "postback"}
    ordered = list(reversed(rows))
    if channel == "whatsapp":
        ordered = await _changed_last(db, lead, ordered)
    for row in ordered:
        # Filled-in templates can carry lead-ads details (a first reply's name): left out.
        if row.body and row.kind != "template":
            by_hand = row.direction == "out" and row.auto is None
            sent = ""
            if out.shelf is not None and row.direction == "out":
                thing = out.shelf.get(str((row.media or {}).get("thing") or ""))
                sent = thing.name if thing is not None else ""
            out.turns.append(
                prompt.Turn(
                    row.direction,
                    row.body,
                    person=by_hand,
                    sent=sent,
                    id=row.id,
                    at=row.meta_time or row.created_at,
                    channel=channel,
                )
            )
    last_in = next((row for row in reversed(ordered) if row.direction == "in"), None)
    out.answered = _answered(ordered)
    out.ours = _before_theirs(ordered)
    if last_in is not None:
        at = last_in.meta_time or last_in.created_at
        out.last_in_id = last_in.id
        out.last_in_text = last_in.body if last_in.kind in kinds_ok else None
        if channel == "whatsapp":
            out.tapped = things.tapped((last_in.media or {}).get(cloud.CHOICE))
        out.stopped = channel == "whatsapp" and bool((last_in.media or {}).get(cloud.STOPPED))
        out.window_open = (
            cloud.window_open(at, now)
            if channel == "whatsapp"
            else social_graph.window_open(at, now)
        )
        if account_id is None and channel != "whatsapp":
            out.account_id = getattr(last_in, "account_id", None)
    if settings.leads:
        choice = (
            (last_in.media or {}).get(cloud.CHOICE) if channel == "whatsapp" and last_in else None
        )
        talk = await booking.talk(db, lead, channel, config, choice=choice, now=now)
        out.talk = replace(talk, asked=_questions_asked(out.turns))
    if knows.uses(config, "chats"):
        out.card = await remembered(db, lead, out.turns, now=now)
    out.private = await from_calls.part(db, lead, on=knows.uses(config, "calls"))
    await _founder(db, out, config)
    return out


async def remembered(
    db: AsyncSession, lead: Lead, turns: Sequence[prompt.Turn], *, now: datetime
) -> memory.Card:
    """What stands about this lead now: what was kept, what went to them and how they write."""
    card = await memory_store.load(db, lead)
    sent = memory.went(turns)
    return replace(
        card,
        facts=tuple(one for one in card.facts if memory.stands(one, sent, now)),
        sent=sent,
        writes=memory.writes(turns, fits.read(turns).how if turns else None),
    )


async def _founder(db: AsyncSession, ready: Prepared, config: Mapping[str, Any]) -> None:
    """The founder's own answers to what they ask now, where the owner lets the AI tell them."""
    asked = _unanswered(ready) or [ready.last_in_text or ""]
    if not founder_says.on(config) or not any(map(str.strip, asked)):
        return
    known = await founder_says.answers(db, ready.tenant_id, config)
    ready.said = founder_says.choose(asked, known)
    if ready.said:
        ready.settings = replace(ready.settings, says="\n\n".join(one.words for one in ready.said))


def _questions_asked(turns: Sequence[prompt.Turn]) -> int:
    """Our questions since the last time we offered; a hello's "How can we help?" is none."""
    asked = 0
    for turn in reversed(turns):
        if turn.direction != "out":
            continue
        if closing.is_offer(turn.text):
            break
        asked += bool(closing.questions(turn.text)) and not turn.text.startswith(rules.WELCOMES)
    return asked


def _newest(table: Any) -> tuple[Any, ...]:
    """The newest first, as ``brain`` reads them: messages of one delivery came in together."""
    written = func.coalesce(table.meta_time, table.created_at)
    return table.created_at.desc(), written.desc(), table.id.desc()


async def _changed_last(db: AsyncSession, lead: Lead, ordered: list[Any]) -> list[Any]:
    """What they changed after it was answered stands behind that answer, as ``brain`` has it."""
    theirs = [row for row in ordered if row.direction == "in"]
    came = {row.id: at for row in theirs if (at := counts.again_at(row)) is not None}
    if not came:
        return ordered
    told = set((await db.scalars(brain.told(lead.id))).all())
    answers = [
        row.created_at
        for row in ordered
        if row.direction == "out"
        and _answers(row)
        and row.auto not in brain.FIXED
        and row.id not in told
    ]
    last = max(answers, default=None)
    if last is None:
        return ordered
    places = {
        row.id: came[row.id] if row.id in came and row.created_at <= last else row.created_at
        for row in ordered
    }
    return sorted(ordered, key=lambda row: places[row.id])


def _went(message: Any) -> bool:
    return bool(message.status != "failed" or message.error_code == brain.INTERRUPTED)


def _answers(message: Any) -> bool:
    """It went, and to them alone: what failed or went to many people answers nothing."""
    return _went(message) and message.auto not in brain.TO_MANY


def _before_theirs(ordered: Sequence[Any]) -> list[str | None]:
    """The words of ours that their last ones stand behind."""
    ours: list[str | None] = []
    for row in reversed(ordered):
        if row.direction == "in":
            if ours:
                break
        elif _went(row):
            ours.append(row.body)
    return ours


def _answered(ordered: Sequence[Any]) -> bool:
    """Something went to them after their last message. A fixed text (the first reply, the
    after-hours text) answers the message it was sent for, not one that came in behind it."""
    last = next((i for i in reversed(range(len(ordered))) if ordered[i].direction == "in"), None)
    after = [row for row in ordered[0 if last is None else last + 1 :] if _answers(row)]
    if last is None or not after:
        return bool(after)
    if any(row.auto not in brain.FIXED for row in after):
        return True
    before = ordered[last - 1] if last else None
    behind = (
        before is not None
        and before.direction == "in"
        and before.created_at >= ordered[last].created_at - gate.FIXED_LOOK_BACK
    )
    return not behind


@dataclass(slots=True)
class Outcome:
    outcome: str  # queued, drafted, sent, handoff, opted_out, failed, paused, waiting
    reason: str | None = None
    draft: str | None = None
    completion: Completion | None = None
    notes: list[str] = field(default_factory=list)
    offer: offers.Offer | None = None
    step: closing.Step | None = None  # what the program does with it (``closing``)
    heard: tuple[str, ...] = ()  # what the model says this chat told (``memory.hear``)


def decide(ready: Prepared) -> Outcome | None:
    """What the rules settle without any model: a stop or a hand-off (None: ask it)."""
    decided = rules.before(_asked(ready), ready.settings, window_open=ready.window_open)
    if decided.stop or ready.stopped:
        return Outcome("opted_out", "opt_out")
    if ready.window_open and (wanted := ready.wanted) is not None:
        # They tapped it: what they want is clear, and nobody needs to be asked.
        return Outcome("drafted", draft=offers.words(wanted), offer=offers.Offer(wanted.id))
    if not decided.go:
        return Outcome("handoff", decided.reason)
    if ready.talk is not None and (led := _led(ready, ready.talk)) is not None:
        return led
    if _only_thanks(ready):
        return Outcome("handoff", brain.THANKS)
    if ready.auto and _repeated(ready):
        return Outcome("handoff", "repeated")
    return None


def _last_ours(ready: Prepared) -> str | None:
    """Our words they answer now."""
    if ready.ours is not None:
        return ready.ours[0] if ready.ours else None
    theirs = len(_unanswered(ready))
    before = ready.turns[: len(ready.turns) - theirs]
    return before[-1].text if before else None


def _led(ready: Prepared, talk: closing.Talk) -> Outcome | None:
    """What the program settles by itself where the AI leads: what only a person may promise,
    the yes to a read-back, and the time they picked."""
    said = ready.last_in_text
    if (why := closing.for_a_person(said)) is not None:
        return Outcome("handoff", why)
    ours = _last_ours(ready)
    if closing.is_read_back(ours):
        if closing.says_yes(said):
            return Outcome("handoff", brain.CLOSE)
        return None if intent.asks_something(said) else Outcome("handoff", "unsure")
    if not ready.auto:
        return None  # a person reads it, and books with the button of the chat
    if talk.planned is not None and (
        rules.wants_time(said) or any(map(closing.changes_plan, _unanswered(ready) or [said or ""]))
    ):
        return Outcome("handoff", "time")  # another time than the one that stands
    return _picked(ready, talk, ours)


def agreed(ready: Prepared) -> list[str]:
    """What they said yes to, from the read-back they answered."""
    return closing.agreed_in(_last_ours(ready))


def voice(ready: Prepared) -> str | None:
    """What to read their tongue from: our own offer when they answer it, else their words."""
    return closing.voice(_last_ours(ready)) or ready.last_in_text


def _picked(ready: Prepared, talk: closing.Talk, ours: str | None) -> Outcome | None:
    """They answer the times we offered: this program writes the answer, never the model."""
    said = ready.last_in_text
    if talk.tapped is not None:
        found = next((one for one in talk.offered if talk.tapped in one.times), None)
        pick: closing.Pick | None = closing.Pick(at=talk.tapped)
    elif closing.is_offer(ours) and talk.offered:
        found = talk.offered[0]
        pick = closing.pick(said, found.times, talk.now)
    else:
        return None
    if pick is None:
        return None
    if found is None or talk.planned is not None or not talk.host:
        return Outcome("handoff", "time")
    said = voice(ready)
    if pick.at is not None:
        if pick.at >= talk.now + closing.STILL and talk.free(pick.at, found.what):
            step = closing.Step("book", found.what, (pick.at,))
            return Outcome("drafted", draft=closing.set_words(found.what, pick.at, said), step=step)
        return _offer_again(talk, found.what, None, said)
    if pick.other is not None:
        return _offer_again(talk, found.what, pick.other, said)
    return Outcome("handoff", "time")


def _offer_again(
    talk: closing.Talk, what: closing.What, first: datetime | None, said: str | None
) -> Outcome:
    times = talk.times(what, first)
    if len(times) < 2:
        return Outcome("handoff", "time")
    asked = first is not None and first in times
    words = (closing.offer_words if asked else closing.gone_words)(what, times, said)
    return Outcome("drafted", draft=words, step=closing.Step("offer", what, times))


def _unanswered(ready: Prepared) -> list[str]:
    """What they wrote since our last message, the newest first."""
    behind = takewhile(lambda turn: turn.direction == "in", reversed(ready.turns))
    return [turn.text for turn in behind]


def _question_before(ready: Prepared) -> bool:
    """A hello came right behind a question nobody answered: the question gets the answer."""
    return any(not gate.greeting(text) for text in _unanswered(ready)[1:])


def _asks_nothing(text: str) -> bool:
    return intent.acknowledges(text) is not None or gate.greeting(text)


def _asked(ready: Prepared) -> str | None:
    """The words to answer: their last ones, or what stands unanswered before a "thanks"."""
    if intent.acknowledges(ready.last_in_text) is None:
        return ready.last_in_text
    open_ = (text for text in _unanswered(ready) if not _asks_nothing(text))
    return next(open_, ready.last_in_text)


def _only_thanks(ready: Prepared) -> bool:
    """A plain thanks or ok with nothing else open: no model is asked and nobody is called.
    "Ok" or "ok thanks" to a question or an offer of ours is an answer; so is a plain "thanks"
    where the AI goes on by itself."""
    theirs = _unanswered(ready)
    if intent.acknowledges(ready.last_in_text) is None or not all(map(_asks_nothing, theirs)):
        return False
    ours = ready.ours
    if ours is None:
        behind = reversed(ready.turns[: len(ready.turns) - len(theirs)])
        ours = [turn.text for turn in takewhile(lambda turn: turn.direction == "out", behind)]
    if not any(words is None or intent.leaves_open(words) for words in ours):
        return True
    return not ready.auto and not any(map(intent.agrees, theirs))


def _repeated(ready: Prepared) -> bool:
    """The same words from them a third time: another machine, or an answer that didn't help."""
    said = [turn.text.strip().casefold() for turn in ready.turns if turn.direction == "in"]
    return len(said) >= 3 and len(set(said[-3:])) == 1


async def think(model: Model, ready: Prepared) -> Outcome:
    """The rules, then (only if they allow) the model, then the rules on its draft. What the
    model heard in the chat comes along also where a person answers."""
    heard: list[tuple[str, ...]] = [()]
    result = await _thought(model, ready, heard)
    return replace(result, heard=heard[0]) if heard[0] else result


async def _thought(model: Model, ready: Prepared, heard: list[tuple[str, ...]]) -> Outcome:
    settled = decide(ready)
    if settled is not None:
        return settled
    welcome = rules.greeting_reply(
        ready.last_in_text or "", names=(ready.lead_name, ready.settings.business_name)
    )
    if welcome and not _question_before(ready):
        return Outcome("drafted", draft=welcome)
    asked, shelf = fits.read(ready.turns, _asked(ready)), ready.along
    if asked.only_nudge:
        # A dot or "test" and nothing else in this chat: somebody tries whether we are there.
        return Outcome("drafted", draft=holding.listening(asked.tongue))
    system, user = prompt.build(
        ready.settings,
        channel=ready.channel,
        lead_name=ready.lead_name,
        turns=ready.turns,
        shelf=shelf,
        by_person=not ready.auto,
        talk=ready.talk,
        asked=asked,
        known=ready.known,
        remember=ready.card is not None,
    )
    steps: list[closing.Step | None] = [None]
    links = [one.url for one in shelf.offered if one.url] if shelf is not None else []

    def check(said: str) -> rules.After:
        answer = prompt.read_answer(said)
        steps[0], heard[0] = None, answer.heard if ready.card is not None else ()
        offer = offers.Offer()
        if not answer.handoff:
            chosen = offers.chosen(answer.send, answer.buttons, shelf)
            if chosen is None and ready.auto:
                # A name that isn't there: what they asked for is looked up by the program.
                chosen = offers.Offer()
            if chosen is None:
                return rules.After(
                    False, reason="blocked_reply", notes=["promises something that isn't ready"]
                )
            offer = _goes_along(ready, asked, shelf, chosen, answer)
            fitted = fits.fit(
                answer.reply,
                asked,
                thing=shelf.get(offer.thing) if shelf is not None and offer.thing else None,
                names=[one.name for one in shelf.offered] if shelf is not None else (),
                alone=ready.auto,
            )
            if fitted.notes:
                return rules.After(False, reason="blocked_reply", notes=list(fitted.notes))
            answer = replace(answer, reply=fitted.words)
        words = answer.reply
        if ready.talk is not None and not answer.handoff:
            words = _led_words(ready, ready.talk, answer, asked)
        elif later(_unanswered(ready) or [ready.last_in_text or ""]):
            # Who says later or goodbye is not asked one more thing.
            words = closing.no_question(words) or words
        checked = rules.after(
            words,
            ready.settings,
            model_handoff=answer.handoff,
            model_reason=answer.reason,
            by_person=not ready.auto,
            links=links,
        )
        if checked.ok and ready.talk is not None:
            over = closing.overstates(checked.reply, ready.settings.known())
            if over is not None:
                return rules.After(False, reason="blocked_reply", notes=[over])
            checked, steps[0] = _with_offer(ready, ready.talk, answer, checked, asked)
        if not checked.ok:
            return checked
        if ready.auto:
            return replace(checked, offer=offer or None)
        return replace(checked, offer=offers.with_yes(offer, checked.reply, ready.shelf))

    # A model with two levels asks at most twice and checks each draft itself.
    levels = getattr(model, "checked_draft", None)
    try:
        if levels is not None:
            completion, checked = await levels(ready, system=system, user=user, check=check)
        else:
            completion = await model.complete(tenant_id=ready.tenant_id, system=system, user=user)
            checked = check(completion.text)
    except ModelUnavailable as error:
        outcome = "paused" if error.reason in ("budget", "off") else "failed"
        return Outcome(outcome, error.reason, completion=error.completion)
    if not checked.ok:
        given = _from_facts(ready, asked, shelf, checked)
        if given is not None:
            return replace(given, completion=completion, notes=checked.notes)
        return Outcome("handoff", checked.reason, completion=completion, notes=checked.notes)
    offer = checked.offer
    if ready.auto and not intent.money(checked.reply):
        thing = shelf.get(offer.thing) if shelf is not None and offer and offer.thing else None
        if (thing is not None and offers.priced(thing)) or _leaves_only_the_price(ready, checked):
            # The company's own price list answers it, or a person is told to write the price
            # and the rest is answered: no amount stands in our words.
            return Outcome("drafted", draft=checked.reply, completion=completion, offer=offer)
    priced = intent.asks_price(ready.last_in_text or "") or intent.money(checked.reply)
    if ready.auto and priced and not _price_as_written(ready, checked.reply):
        # No amount goes out by itself: a person sends it, with the draft ready.
        return Outcome("handoff", "price", draft=checked.reply, completion=completion)
    return Outcome(
        "drafted",
        None,
        draft=checked.reply,
        completion=completion,
        offer=checked.offer,
        step=steps[0],
    )


def _goes_along(
    ready: Prepared,
    asked: fits.Asked,
    shelf: things.Shelf | None,
    chosen: offers.Offer,
    answer: prompt.Answer,
) -> offers.Offer:
    """What the model picked, where nobody reads it first: one thing at most, only one they asked
    for, and never beside two times to tap. The very thing they asked for goes along even when
    the model forgot it."""
    if not ready.auto:
        return chosen
    if shelf is None or (
        ready.talk is not None
        and ready.talk.may_offer
        and _goal(ready, ready.talk, answer, asked) in ("offer", "agree")
    ):
        return offers.Offer()
    thing = shelf.get(chosen.thing) if chosen.thing else None
    if thing is None or not fits.fits(thing, asked):
        thing = fits.direct(asked, shelf)
    return offers.Offer(thing.id if thing is not None else None)


# A wish of a few words asks for no fact that only a person knows.
FEW_WORDS: Final = 7


def _from_facts(
    ready: Prepared, asked: fits.Asked, shelf: things.Shelf | None, checked: rules.After
) -> Outcome | None:
    """They asked for details, a photo, a video or a brochure and the model's words can't go: what
    the company wrote about itself goes instead, under the same checks. Where a person reads it
    first, only when nothing but ``fits`` spoke against the draft. None: a person answers."""
    if checked.reason not in ("blocked_reply", "unsure"):
        return None
    if not ready.auto and not (checked.notes and fits.WHY.issuperset(checked.notes)):
        return None
    if checked.reason == "unsure" and len(asked.said.split()) > FEW_WORDS:
        return None
    given = fits.from_facts(asked, ready.settings, shelf)
    if given is None:
        return None
    again = rules.after(given.words, ready.settings, model_handoff=False, model_reason=None)
    if not again.ok:
        return None
    return Outcome("drafted", draft=again.reply, offer=offers.Offer(given.thing))


def _leaves_only_the_price(ready: Prepared, checked: rules.After) -> bool:
    """They asked the price and something else: the reply answers the rest and says that a person
    writes the price. That person is told (``runner``)."""
    if not any(map(intent.asks_more, _unanswered(ready) or [ready.last_in_text or ""])):
        return False
    said = [one for one in intent.sentences(checked.reply) if one.strip()]
    left = [one for one in said if intent.promises(one)]
    rest = " ".join(one for one in said if not intent.promises(one))
    return any(map(intent.asks_price, left)) and len(rest.split()) >= 3


def _price_as_written(ready: Prepared, reply: str) -> bool:
    """A price goes out by itself only where the AI leads, the company lets it say prices, and
    every figure stands in the one answer of the company that fits what they ask."""
    if ready.talk is None or not ready.settings.quote_prices or not intent.money(reply):
        return False
    theirs = [turn.text for turn in ready.turns if turn.direction == "in"]
    return closing.price_as_written(reply, ready.settings.priced(), theirs)


def later(theirs: Sequence[str]) -> bool:
    """They want to be left for now, in what they wrote last or right before it (the newest
    first), unless they ask for something since."""
    for words in theirs:
        if closing.says_later(words):
            return True
        if "?" in words or rules.wants_time(words):
            return False
    return False


def _goal(
    ready: Prepared, talk: closing.Talk, answer: prompt.Answer, asked: fits.Asked
) -> closing.Goal:
    """What this message is for. The model says it; the rules have the last word."""
    if later(_unanswered(ready) or [ready.last_in_text or ""]):
        return "none"
    if not ready.auto and closing.is_offer(_last_ours(ready)):
        return "none"  # they answer the times: the person who reads it books
    if answer.step == "agree" and answer.agreed:
        return "agree"
    wants = rules.wants_time(ready.last_in_text)
    if not wants and (asked.gives or asked.pushed):
        # They asked to be given something, or left the last offer alone: no next step now.
        return "ask" if closing.questions(answer.reply) else "none"
    asks = answer.step == "ask" or bool(closing.questions(answer.reply))
    if (
        wants
        or answer.step in ("offer", "agree")
        or (asks and talk.asked >= closing.MOST_QUESTIONS)
    ):
        return "offer"
    return "ask" if asks else "none"


def _led_words(
    ready: Prepared, talk: closing.Talk, answer: prompt.Answer, asked: fits.Asked
) -> str:
    """The model's words with one goal: one question at most, none beside an offer."""
    goal, known = _goal(ready, talk, answer, asked), ready.settings.known()
    if goal == "agree":
        return closing.read_back(answer.agreed, ready.last_in_text)
    if goal == "offer" and talk.may_offer:
        return closing.no_question(closing.without_own_times(answer.reply, known, talk.now)) or OPEN
    words = answer.reply
    if ready.auto:
        # The time that stands may be said; any other one is the program's to name.
        if talk.planned is not None:
            at = talk.planned[1]
            known = f"{known}\n{when.clock(at)}\n{closing.button(at, 'en')}"
        words = closing.without_own_times(words, known, talk.now, days=False)
    if later(_unanswered(ready) or [ready.last_in_text or ""]):
        return closing.no_question(words)
    return closing.one_question(words)


# Stands for "nothing to say before the offer" until the offer is there.
OPEN: Final = "-"


def _with_offer(
    ready: Prepared,
    talk: closing.Talk,
    answer: prompt.Answer,
    checked: rules.After,
    asked: fits.Asked,
) -> tuple[rules.After, closing.Step | None]:
    """The two times under the words the rules let through."""
    if _goal(ready, talk, answer, asked) != "offer" or not talk.may_offer:
        return checked, None
    said = ready.last_in_text
    named = when.asked(said, talk.now)
    first = named.at if named is not None and named.exact else None
    day = named.at.astimezone(work_hours.IST).date() if named is not None else None
    what: closing.What = "call" if intent.wants_call(said or "") else talk.what
    times = talk.times(what, first, day)
    words = "" if checked.reply == OPEN else checked.reply
    if len(times) < 2:
        return (checked, None) if words else (rules.After(False, reason="unsure"), None)
    offer = closing.offer_words(what, times, said)
    return replace(checked, reply=f"{words} {offer}".strip()), closing.Step("offer", what, times)


def company_used_up(ready: Prepared) -> Outcome:
    """This company's part of the cap is used: a person answers, or the suggestion pauses."""
    settled = decide(ready)
    if settled is not None:
        return settled
    return Outcome("handoff" if ready.auto else "paused", "budget")


def audit(
    ready: Prepared,
    result: Outcome,
    *,
    mode: str,
    now: datetime,
    by: UUID | None = None,
    sent_message_id: UUID | None = None,
) -> LeadAiReply:
    done = result.completion
    return LeadAiReply(
        id=uuid4(),
        tenant_id=ready.tenant_id,
        lead_id=ready.lead_id,
        channel=ready.channel,
        message_id=ready.last_in_id,
        mode=mode,
        outcome=result.outcome,
        reason=result.reason[:24] if result.reason else None,
        draft=(result.draft or None) if result.outcome in ("drafted", "sent", "handoff") else None,
        sample=founder_says.keep(
            (closing.dump(result.step) if mode == "auto" else None) or offers.dump(result.offer),
            ready.said if result.draft else (),
        )
        if mode in ("suggest", "auto")
        else None,
        sent_message_id=sent_message_id,
        provider=done.provider[:64] if done else None,
        model=done.model[:128] if done else None,
        input_tokens=done.input_tokens if done else None,
        output_tokens=done.output_tokens if done else None,
        cost_inr=done.cost_inr if done else None,
        usage_ref=done.usage_ref[:64] if done and done.usage_ref else None,
        requested_by_person_id=by,
        created_at=now,
    )


FIELDS: Final[tuple[str, ...]] = (
    "outcome",
    "reason",
    "draft",
    "sent_message_id",
    "provider",
    "model",
    "input_tokens",
    "output_tokens",
    "cost_inr",
    "usage_ref",
)


def apply(row: LeadAiReply, ready: Prepared, result: Outcome, *, now: datetime) -> None:
    """Write an outcome onto a queued row (its id, mode and requester stay)."""
    final = audit(ready, result, mode=row.mode, now=now)
    for name in FIELDS:
        setattr(row, name, getattr(final, name))
    if row.mode in ("suggest", "auto"):
        row.sample = final.sample


COSTS: Final[tuple[str, ...]] = (
    "provider",
    "model",
    "input_tokens",
    "output_tokens",
    "cost_inr",
    "usage_ref",
)


def costs(row: LeadAiReply, ready: Prepared, result: Outcome, *, now: datetime) -> None:
    """Only what an answer cost, on a row that keeps its outcome."""
    final = audit(ready, result, mode=row.mode, now=now)
    for name in COSTS:
        setattr(row, name, getattr(final, name))


def in_all(row: LeadAiReply, result: Outcome) -> Outcome:
    """The outcome with everything this row was asked for: an answer to words they changed
    since was paid for too."""
    if row.cost_inr is None and row.input_tokens is None:
        return result
    done = result.completion or Completion("", row.provider or "", row.model or "", 0, 0, None)
    known = [cost for cost in (row.cost_inr, done.cost_inr) if cost is not None]
    whole = replace(
        done,
        input_tokens=done.input_tokens + (row.input_tokens or 0),
        output_tokens=done.output_tokens + (row.output_tokens or 0),
        cost_inr=sum(known, Decimal(0)) if known else None,
        usage_ref=done.usage_ref or row.usage_ref,
    )
    return replace(result, completion=whole)


async def prepare_try(
    db: AsyncSession, tenant_id: UUID, channel: str, sample: str, *, now: datetime | None = None
) -> Prepared:
    """ "Try it": the business's own sample message, as if a person had just sent it."""
    settings, config = await _read(db, tenant_id)
    ready = Prepared(
        tenant_id=tenant_id,
        lead_id=None,
        lead_name="",
        owner_person_id=None,
        channel=channel,
        account_id=None,
        settings=settings,
        turns=[prompt.Turn("in", sample)],
        last_in_text=sample,
        window_open=True,
        talk=booking.company(config, now or datetime.now(UTC)) if settings.leads else None,
    )
    await _founder(db, ready, config)
    return ready


async def prepare_row(db: AsyncSession, row: LeadAiReply, *, now: datetime) -> Prepared | None:
    """The reply a queued row asks for, read again (None: the lead has left)."""
    if row.mode == "try":
        if not row.sample:
            return None
        return await prepare_try(db, row.tenant_id, row.channel, row.sample, now=now)
    if row.lead_id is None:
        return None
    lead = await db.get(Lead, row.lead_id)
    if lead is None:
        return None
    account_id: UUID | None = None
    if row.channel != "whatsapp" and row.message_id is not None:
        message = await db.get(LeadSocialMessage, row.message_id)
        account_id = message.account_id if message is not None else None
    ready = await prepare(db, lead, row.channel, account_id=account_id, now=now)
    ready.auto = row.mode == "auto"
    if row.requested_by_person_id is not None and row.sample is None:
        ready.shelf = None  # asked for by a page that shows words only
    return ready


def by_itself(row: LeadAiReply) -> bool:
    """Nobody asked for it: an automatic answer, or a draft prepared before anybody looked."""
    return row.mode == "auto" or (row.mode == "suggest" and row.requested_by_person_id is None)


def gone_by(row: LeadAiReply, ready: Prepared) -> str | None:
    """Why an answer nobody asked for must no longer go, or be paid for: answered meanwhile, or
    a newer message (which has its own row)."""
    if ready.answered:
        return "answered"
    if ready.last_in_id != row.message_id:
        return "superseded"
    return None


async def record_stop(desk: LeadDesk, lead: Lead, channel: str) -> None:
    """They said STOP: their recorded no, where every automatic message looks (``gate``)."""
    await gate.record_stop(desk, lead, channel, "They asked to stop (AI replies)")


async def drafted_before(
    db: AsyncSession, channel: str, message_id: UUID | None, *, but: UUID | None = None
) -> bool:
    """Somebody asked for a draft for this very message already and got one: now it is another
    one they want."""
    if message_id is None:
        return False
    query = select(LeadAiReply.id).where(
        LeadAiReply.channel == channel,
        LeadAiReply.message_id == message_id,
        LeadAiReply.mode == "suggest",
        LeadAiReply.requested_by_person_id.is_not(None),
        LeadAiReply.outcome == "drafted",
    )
    if but is not None:
        query = query.where(LeadAiReply.id != but)
    return bool(await db.scalar(select(query.exists())))


# What the AI said about a message instead of a draft. "Late" or "budget" is no finding: nobody
# has asked it yet.
FOUND: Final[tuple[str, ...]] = (
    "unsure",
    "off_topic",
    "blocked_reply",
    "complaint",
    "human",
    "price",
    "discount",
)
# Put aside for something else: no news about the message.
ASIDE: Final[tuple[str, ...]] = ("superseded", "answered", "person_turn", "lead_gone", brain.THANKS)


async def _last_row(db: AsyncSession, channel: str, message_id: UUID | None) -> LeadAiReply | None:
    if message_id is None:
        return None
    row: LeadAiReply | None = await db.scalar(
        select(LeadAiReply)
        .where(
            LeadAiReply.channel == channel,
            LeadAiReply.message_id == message_id,
            LeadAiReply.mode.in_(("suggest", "auto")),
        )
        .order_by(LeadAiReply.created_at.desc(), LeadAiReply.id.desc())
        .limit(1)
    )
    return row


async def ended(db: AsyncSession, channel: str, message_id: UUID | None) -> LeadAiReply | None:
    """The AI looked at this message and there is no draft: how it ended."""
    row = await _last_row(db, channel, message_id)
    if row is None or row.draft is not None or row.reason in ASIDE:
        return None
    return row if row.outcome in ("handoff", "paused", "failed") else None


async def found_before(db: AsyncSession, ready: Prepared) -> Outcome | None:
    """What the AI found by itself about these very words, for the first tap: asking again is
    for the second one."""
    row = await ended(db, ready.channel, ready.last_in_id)
    if row is None or not by_itself(row) or (row.outcome, row.reason in FOUND) != ("handoff", True):
        return None
    tapped = select(LeadAiReply.id).where(
        LeadAiReply.channel == ready.channel,
        LeadAiReply.message_id == ready.last_in_id,
        LeadAiReply.mode == "suggest",
        LeadAiReply.requested_by_person_id.is_not(None),
    )
    if await db.scalar(select(tapped.exists())):
        return None
    if ready.channel == "whatsapp":
        message = await db.get(LeadWhatsAppMessage, ready.last_in_id)
        again = counts.again_at(message) if message is not None else None
        if again is not None and again > row.created_at:
            return None  # they changed their words since
    return Outcome("handoff", row.reason)


async def still_told(db: AsyncSession, tenant_id: UUID, sample: str | None) -> bool:
    """Whether the founder's answers a draft was written with may still go to a customer."""
    row = await db.get(LeadDeskSettings, tenant_id)
    return await founder_says.stands(db, tenant_id, (row.config if row else None) or {}, sample)


async def ready_draft(db: AsyncSession, ready: Prepared) -> Outcome | None:
    """The draft the AI already wrote for this very message and left to a person (a price,
    or one that waited too long): no need to ask again. The rules read it once more, and what
    goes along must still be ready."""
    if ready.last_in_id is None:
        return None
    found = await db.execute(
        select(LeadAiReply.draft, LeadAiReply.sample)
        .where(
            LeadAiReply.channel == ready.channel,
            LeadAiReply.message_id == ready.last_in_id,
            or_(
                and_(LeadAiReply.mode == "auto", LeadAiReply.outcome.in_(("handoff", "drafted"))),
                # Prepared by itself before anybody asked.
                and_(
                    LeadAiReply.mode == "suggest",
                    LeadAiReply.outcome == "drafted",
                    LeadAiReply.requested_by_person_id.is_(None),
                ),
            ),
            LeadAiReply.draft.is_not(None),
        )
        .order_by(LeadAiReply.created_at.desc())
        .limit(1)
    )
    draft, kept = (found.first() or (None, None))[:2]
    offer = offers.load(kept)
    if (
        draft is None
        or closing.books(kept)  # it says "Done", and only the program writes the time down
        or offers.shown(offer, ready.shelf, ready.last_in_text) is None
        or not rules.before(ready.last_in_text, ready.settings, window_open=ready.window_open).go
        or not await still_told(db, ready.tenant_id, kept)
    ):
        return None
    checked = rules.after(
        draft, ready.settings, model_handoff=False, model_reason=None, by_person=True
    )
    return Outcome("drafted", draft=checked.reply, offer=offer) if checked.ok else None


# ----- suggest: a draft that is ready before anybody asks -----------------------------------

# Their last word is this old before a draft is written: five quick lines are one question.
BURST: Final[timedelta] = timedelta(seconds=25)
DRAFT_BATCH: Final[int] = 20
_TO_DRAFT = f"""
    SELECT * FROM (
    SELECT m.id, m.lead_id, m.channel, m.account_id, m.again,
           MAX(GREATEST(m.arrived, m.again)) OVER (PARTITION BY m.lead_id, m.channel) AS touched,
           ROW_NUMBER() OVER (PARTITION BY m.lead_id, m.channel ORDER BY m.arrived DESC,
                              m.written DESC, m.id DESC) AS place
    FROM (
      SELECT w.id, w.lead_id, CAST('whatsapp' AS text) AS channel, NULL::uuid AS account_id,
             w.kind, w.created_at AS arrived, COALESCE(w.meta_time, w.created_at) AS written,
             {counts.again("w")} AS again
      FROM lead_desk_whatsapp_messages w
      WHERE w.tenant_id = :tenant AND w.direction = 'in' AND w.lead_id IS NOT NULL
        AND w.erased_at IS NULL AND w.created_at > :oldest
        AND {counts.last_came("w")} >= :since AND {counts.for_ai("w")}
      UNION ALL
      SELECT s.id, s.lead_id, CAST(s.channel AS text), s.account_id, s.kind, s.created_at,
             COALESCE(s.meta_time, s.created_at), CAST(NULL AS timestamptz)
      FROM lead_desk_social_messages s
      WHERE s.tenant_id = :tenant AND s.direction = 'in' AND s.lead_id IS NOT NULL
        AND s.erased_at IS NULL AND s.created_at >= :since
    ) m
    WHERE m.kind NOT IN ('comment', 'reaction')
    ) x WHERE x.place = 1 OR x.again IS NOT NULL
    ORDER BY x.touched, x.lead_id, x.channel, x.place
"""  # noqa: S608 - names from counts.py, nothing from outside


# Enough drafts by itself in this chat for today (the reason of a "paused" row).
CHAT_CAP: Final = "chat_cap"


async def _drafts_today(db: AsyncSession, lead_id: UUID, channel: str, now: datetime) -> int:
    """The drafts of today nobody asked for that the AI was asked for, or still is. What the
    rules settled alone cost nothing and counts for nothing."""
    found = await db.scalar(
        select(func.count())
        .select_from(LeadAiReply)
        .where(
            LeadAiReply.lead_id == lead_id,
            LeadAiReply.channel == channel,
            LeadAiReply.mode == "suggest",
            LeadAiReply.requested_by_person_id.is_(None),
            or_(
                LeadAiReply.outcome.in_(("queued", "waiting")),
                LeadAiReply.input_tokens.is_not(None),
            ),
            LeadAiReply.created_at >= admin_settings.period_start("daily", now),
        )
    )
    return int(found or 0)


async def prepare_drafts(db: AsyncSession, admin: Mapping[str, Any], *, now: datetime) -> int:
    """One draft for each new question of companies that let the AI suggest: written once the
    buyer has stopped typing, for the newest message only, and only where a person would send
    it. Nothing for somebody who is no lead, said stop or no, is in the Bin or whose 24 hours
    are over; nothing while somebody types. The AI is asked at most twelve times a chat a day:
    then the chat says so, and what the rules settle alone still stands. At the cap only what
    costs nothing is written. Words they changed get a new one, and where the AI answers by
    itself that is all this writes: a person sends it."""
    made = 0
    for saved in (await db.scalars(select(LeadDeskSettings))).all():
        config = saved.config or {}
        settings = rules.read(config)
        if settings.mode not in ("suggest", "auto") or not settings.has_profile:
            continue
        only_changed = settings.mode == "auto"
        found = [
            row
            for row in (
                await db.execute(
                    text(_TO_DRAFT),
                    {
                        "tenant": saved.tenant_id,
                        "since": now - AUTO_WITHIN,
                        "oldest": now - AUTO_WITHIN - counts.CHANGED_WITHIN,
                    },
                )
            ).all()
            if row.channel in settings.channels
            and row.touched <= now - BURST
            and (row.again is not None or not only_changed)
        ]
        if not found:
            continue
        had: dict[UUID | None, datetime] = dict(
            (
                await db.execute(
                    select(LeadAiReply.message_id, func.max(LeadAiReply.created_at))
                    .where(
                        LeadAiReply.tenant_id == saved.tenant_id,
                        LeadAiReply.message_id.in_([row.id for row in found]),
                        LeadAiReply.mode == "suggest",
                        # Taken back, for words they changed.
                        func.coalesce(LeadAiReply.reason, "") != "superseded",
                    )
                    .group_by(LeadAiReply.message_id)
                )
            )
            .tuples()
            .all()
        )
        chats: dict[brain.Chat, dict[UUID, Any]] = {}
        for row in found:
            at = had.get(row.id)
            if at is None or (row.again is not None and at < row.again):
                chats.setdefault((row.lead_id, row.channel), {})[row.id] = row
        chats = dict(list(chats.items())[:DRAFT_BATCH])
        if not chats:
            continue
        leads = {
            lead.id: lead
            for lead in (
                await db.scalars(
                    select(Lead).where(
                        Lead.tenant_id == saved.tenant_id,
                        Lead.id.in_({lead_id for lead_id, _ in chats}),
                        Lead.binned_at.is_(None),
                        Lead.merged_into_id.is_(None),
                        Lead.stage != "junk",
                    )
                )
            ).all()
        }
        turns = await brain.read(db, saved.tenant_id, leads.values(), now, config=config)
        paused = await admin_settings.capped(db, admin, now) or await admin_settings.company_capped(
            db, admin, now, saved.tenant_id
        )
        for (lead_id, channel), theirs in chats.items():
            lead = leads.get(lead_id)
            turn = turns.get((lead_id, channel))
            newest = theirs.get(turn.newest_id) if turn and turn.newest_id else None
            if (
                lead is None
                or turn is None
                or newest is None
                or turn.state != "waiting_for_person"
                or (only_changed and turn.why != "changed")
                or turn.writing is not None
                or await gate.standing(db, lead, channel) is not None
            ):
                continue
            ready = await prepare(db, lead, channel, account_id=newest.account_id, now=now)
            if not ready.window_open or ready.last_in_id != newest.id:
                continue
            settled = decide(ready)
            if settled is None and paused:
                continue
            if settled is not None and settled.reason == brain.THANKS:
                continue
            if (
                settled is None
                and await _drafts_today(db, lead.id, channel, now) >= admin_settings.CHAT_DAY
            ):
                settled = Outcome("paused", CHAT_CAP)  # said in the chat; a tap still asks
            made += 1
            draft = audit(ready, settled or Outcome("queued"), mode="suggest", now=now)
            if settled is not None:
                draft.settled_at = now
            db.add(draft)
            await db.flush()
    return made


async def come_back(db: AsyncSession, *, now: datetime) -> int:
    """A person has the chat, the buyer wrote again and nobody took it up: the answer is asked
    for shortly before the AI's time comes, so that it is ready then. It goes only when the
    time is over (``runner.settle``); whoever opens the chat first finds it as a draft."""
    asked = 0
    rows = (
        await db.scalars(
            select(LeadAiReply)
            .where(
                LeadAiReply.mode == "auto",
                LeadAiReply.outcome == "failed",
                LeadAiReply.reason == "person_turn",
                LeadAiReply.created_at >= now - COME_BACK_WITHIN,
                LeadAiReply.lead_id.is_not(None),
            )
            .order_by(LeadAiReply.created_at.desc())
            .limit(200)
        )
    ).all()
    by_tenant: dict[UUID, list[LeadAiReply]] = {}
    for row in rows:
        by_tenant.setdefault(row.tenant_id, []).append(row)
    for tenant_id, theirs in by_tenant.items():
        leads = {
            lead.id: lead
            for lead in (
                await db.scalars(
                    select(Lead).where(
                        Lead.id.in_({row.lead_id for row in theirs}), Lead.binned_at.is_(None)
                    )
                )
            ).all()
        }
        turns = await brain.read(db, tenant_id, leads.values(), now)
        for row in theirs:
            lead = leads.get(row.lead_id) if row.lead_id else None
            turn = turns.get((row.lead_id, row.channel)) if row.lead_id else None
            if lead is None or turn is None or turn.newest_id != row.message_id:
                continue
            soon = turn.back_at is not None and turn.back_at - ASK_BEFORE <= now
            if turn.writing is None and turn.state in ("person", "ai") and soon:
                asked += await gate.ask_again(db, lead, row.channel, now)
    return asked


# Shortly before the AI's time comes its answer is asked for.
ASK_BEFORE: Final[timedelta] = timedelta(minutes=1)
COME_BACK_WITHIN: Final[timedelta] = timedelta(hours=2)


@dataclass(frozen=True, slots=True)
class Ready:
    """The answer that stands ready for the newest message."""

    message_id: UUID
    text: str
    by_ai: bool  # False: one of the plain lines that promise nothing
    # What goes along with the words, as it stands on the shelf now.
    shown: offers.Shown | None = None

    @property
    def alone(self) -> bool:
        """The words say it all: they may go without the thing."""
        return self.shown is None or self.shown.thing is None


async def ready_now(
    db: AsyncSession, lead: Lead, channel: str, turn: brain.Turn, *, now: datetime
) -> Ready | None:
    """What a person could send at once: the AI's draft for this very message, else, for what
    the AI may not answer, a plain line in the buyer's own language."""
    if turn.newest_id is None or turn.why == "opt_out":
        return None
    settings = await _settings(db, lead.tenant_id)
    if settings.mode == "off" or channel not in settings.channels:
        return None
    ready = await prepare(db, lead, channel, now=now)
    if not ready.window_open or ready.last_in_id != turn.newest_id:
        return None
    if ready.wanted is not None:
        return _with(turn.newest_id, ready.wanted)
    found = await ready_draft(db, ready)
    if found is not None and found.draft:
        shown = offers.shown(found.offer, ready.shelf, ready.last_in_text) if found.offer else None
        return Ready(turn.newest_id, found.draft, True, shown)
    rows = (
        await db.execute(
            select(LeadAiReply.reason, LeadAiReply.sent_message_id)
            .where(
                LeadAiReply.channel == channel,
                LeadAiReply.message_id == turn.newest_id,
                LeadAiReply.outcome == "handoff",
            )
            .order_by(LeadAiReply.created_at.desc())
        )
    ).all()
    waits = turn.why if turn.why in brain.ONLY_A_PERSON else rows[0].reason if rows else None
    if intent.acknowledges(turn.said) and (
        turn.why not in brain.ONLY_A_PERSON or turn.why in brain.STAYS
    ):
        return None  # a plain thanks: no "sorry", and nothing to look into
    if waits == brain.TAPPED:
        # Their tap lies behind these words, or its thing is gone: what do the words ask?
        waits = rules.before(turn.said, settings, window_open=True).reason
    if waits == "price" and ready.shelf is not None:
        # The company's own price list answers it, and a person sends it.
        prices = next((one for one in ready.shelf.offered if one.id == "price_list"), None)
        if prices is not None:
            return _with(turn.newest_id, prices)
    if waits != "human" and any(row.sent_message_id is not None for row in rows):
        return None  # they were told already that somebody writes: not the same words again
    words = holding.words(waits, turn.said)
    return Ready(turn.newest_id, words, False) if words else None


def _with(message_id: UUID, thing: things.Thing) -> Ready:
    return Ready(message_id, offers.words(thing), False, offers.Shown(thing, ()))


# ----- suggest: a seller asks for a draft -------------------------------------------------


@dataclass(frozen=True, slots=True)
class Draft:
    reply_id: UUID
    draft: str | None
    handoff: bool
    reason: str | None


async def lead_for(desk: LeadDesk, lead_id: UUID) -> Lead:
    lead = await desk.db.get(Lead, lead_id)
    if lead is None or lead.tenant_id != desk.tenant_id:
        raise DeskError(404, "That lead isn't here.")
    if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
        raise DeskError(403, "Only the lead's owner or a manager can answer them.")
    return lead


# ----- auto: answering by itself -----------------------------------------------------------


_WAITING_WHATSAPP = f"""
    SELECT m.id, m.lead_id, 'whatsapp' AS channel, NULL::uuid AS account_id
    FROM lead_desk_whatsapp_messages m
    WHERE m.tenant_id = :tenant AND m.direction = 'in' AND m.lead_id IS NOT NULL
      AND m.kind <> 'reaction' AND m.created_at >= :since AND m.erased_at IS NULL
      AND {counts.for_ai("m")}
      AND NOT EXISTS (
        SELECT 1 FROM lead_desk_whatsapp_messages o
        WHERE o.tenant_id = m.tenant_id AND o.wa_id = m.wa_id AND o.direction = 'out'
          AND o.kind <> 'reaction' AND o.created_at >= m.created_at
          AND (o.status <> 'failed' OR o.error_code = 'interrupted')
          AND COALESCE(o.auto, '') NOT IN ('drip', 'broadcast'))
      AND NOT EXISTS (
        SELECT 1 FROM lead_desk_ai_replies r
        WHERE r.channel = 'whatsapp' AND r.message_id = m.id)
    ORDER BY m.created_at
    LIMIT :batch
"""  # noqa: S608 - names from counts.py, nothing from outside
_WAITING_SOCIAL = """
    SELECT m.id, m.lead_id, m.channel, m.account_id
    FROM lead_desk_social_messages m
    WHERE m.tenant_id = :tenant AND m.direction = 'in' AND m.lead_id IS NOT NULL
      AND m.kind <> 'comment' AND m.created_at >= :since AND m.erased_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM lead_desk_social_messages o
        WHERE o.account_id = m.account_id AND o.channel = m.channel
          AND o.user_id = m.user_id AND o.direction = 'out' AND o.created_at >= m.created_at
          AND (o.status <> 'failed' OR o.error_code = 'interrupted'))
      AND NOT EXISTS (
        SELECT 1 FROM lead_desk_ai_replies r
        WHERE r.channel = m.channel AND r.message_id = m.id)
    ORDER BY m.created_at
    LIMIT :batch
"""


# A message that came in behind another while a fixed text went out for that one: it still
# has no answer. ``{table}``'s rows ``m``, joined to ``o`` and ``e`` as one chat by ``{{same}}``.
_BEHIND = """
    SELECT m.id, m.lead_id, {channel} AS channel, {account} AS account_id
    FROM {table} m
    WHERE m.tenant_id = :tenant AND m.direction = 'in' AND m.lead_id IS NOT NULL
      AND m.kind NOT IN ('comment', 'reaction') AND m.created_at >= :since
      AND m.erased_at IS NULL{only}
      AND EXISTS (
        SELECT 1 FROM {table} o WHERE {same_o} AND o.direction = 'out'
          AND o.auto IN ('first_reply', 'out_of_hours') AND o.created_at >= m.created_at)
      AND NOT EXISTS (
        SELECT 1 FROM {table} o WHERE {same_o} AND o.direction = 'out' AND o.kind <> 'reaction'
          AND COALESCE(o.auto, '') NOT IN ('first_reply', 'out_of_hours')
          AND o.created_at >= m.created_at)
      AND EXISTS (
        SELECT 1 FROM {table} e WHERE {same_e} AND e.direction = 'in'
          AND e.kind NOT IN ('comment', 'reaction') AND e.created_at < m.created_at
          AND e.created_at >= m.created_at - interval '30 minutes'
          AND NOT EXISTS (
            SELECT 1 FROM {table} o WHERE {same_o} AND o.direction = 'out'
              AND o.created_at >= e.created_at AND o.created_at < m.created_at))
      AND NOT EXISTS (
        SELECT 1 FROM lead_desk_ai_replies r
        WHERE r.channel = {channel} AND r.message_id = m.id AND r.mode = 'auto')
    ORDER BY m.created_at
    LIMIT :batch
"""


def _behind(table: str, channel: str, account: str, *same: str, only: str = "") -> str:
    def join(name: str) -> str:
        return " AND ".join(f"{name}.{column} = m.{column}" for column in same)

    return _BEHIND.format(
        table=table, channel=channel, account=account, same_o=join("o"), same_e=join("e"), only=only
    )


_BEHIND_WHATSAPP = _behind(
    "lead_desk_whatsapp_messages",
    "'whatsapp'",
    "NULL::uuid",
    "tenant_id",
    "wa_id",
    only=f" AND {counts.for_ai('m')}",
)
_BEHIND_SOCIAL = _behind(
    "lead_desk_social_messages", "m.channel", "m.account_id", "account_id", "channel", "user_id"
)
LATE_LOOK_BACK: Final[timedelta] = timedelta(hours=1)


@dataclass(frozen=True, slots=True)
class Waiting:
    tenant_id: UUID
    message_id: UUID
    lead_id: UUID
    channel: str
    account_id: UUID | None
    behind: bool = False  # a fixed text already went out for the message before it


async def _found(
    db: AsyncSession, query: str, tenant_id: UUID, settings: rules.Settings, **params: Any
) -> list[Waiting]:
    rows = (
        await db.execute(text(query), {"tenant": tenant_id, "batch": AUTO_BATCH, **params})
    ).all()
    return [
        Waiting(tenant_id, row.id, row.lead_id, row.channel, row.account_id)
        for row in rows
        if row.channel in settings.channels
    ]


async def waiting(db: AsyncSession, *, now: datetime) -> list[Waiting]:
    """Messages from leads of organisations in auto mode that nobody (and no automation)
    has answered yet, newest ten minutes only."""
    out: list[Waiting] = []
    for row in (await db.scalars(select(LeadDeskSettings))).all():
        settings = rules.read(row.config or {})
        if settings.mode != "auto" or not settings.has_profile:
            continue
        since = now - AUTO_WITHIN
        for query in (_WAITING_WHATSAPP, _WAITING_SOCIAL):
            out += await _found(db, query, row.tenant_id, settings, since=since)
        for query in (_BEHIND_WHATSAPP, _BEHIND_SOCIAL):
            out += [
                replace(item, behind=True)
                for item in await _found(db, query, row.tenant_id, settings, since=since)
            ]
    return out


async def missed(db: AsyncSession, *, now: datetime) -> list[Waiting]:
    """Unanswered messages the AI came too late for: a person is told, nothing goes late."""
    out: list[Waiting] = []
    for row in (await db.scalars(select(LeadDeskSettings))).all():
        settings = rules.read(row.config or {})
        if settings.mode != "auto" or not settings.has_profile:
            continue
        for query in (_WAITING_WHATSAPP, _WAITING_SOCIAL):
            older = query.replace("ORDER BY", "AND m.created_at < :until ORDER BY")
            out += await _found(
                db,
                older,
                row.tenant_id,
                settings,
                since=now - LATE_LOOK_BACK,
                until=now - AUTO_WITHIN,
            )
    return out


async def without_profile(db: AsyncSession, *, now: datetime) -> list[UUID]:
    """Organisations in auto mode with leads waiting and nothing written about themselves."""
    out: list[UUID] = []
    for row in (await db.scalars(select(LeadDeskSettings))).all():
        settings = rules.read(row.config or {})
        if settings.mode != "auto" or settings.has_profile:
            continue
        for query in (_WAITING_WHATSAPP, _WAITING_SOCIAL):
            if await _found(db, query, row.tenant_id, settings, since=now - AUTO_WITHIN):
                out.append(row.tenant_id)
                break
    return out


async def close_stale(db: AsyncSession, *, now: datetime) -> int:
    """Automatic answers still not written after ten minutes go to a person: never a late
    answer, not even once there is budget again."""
    done = await db.execute(
        update(LeadAiReply)
        .where(
            LeadAiReply.mode == "auto",
            LeadAiReply.outcome.in_(("queued", "waiting")),
            LeadAiReply.created_at < now - AUTO_WITHIN,
            # Paid for already: its answer is settled where it was asked.
            func.coalesce(LeadAiReply.reason, "") != "route_reserved",
        )
        .values(
            reason=case((LeadAiReply.outcome == "waiting", "budget"), else_="late"),
            outcome="handoff",
        )
    )
    return int(getattr(done, "rowcount", 0) or 0)


def system_desk(db: AsyncSession, lead: Lead, now: datetime) -> LeadDesk:
    person = lead.owner_person_id or uuid4()
    return LeadDesk(
        db,
        Viewer(person_id=person, tenant_id=lead.tenant_id, role="system", name="AI replies"),
        now=now,
    )


_GONE = """
    UPDATE lead_desk_ai_replies r SET draft = NULL, sample = NULL, erased_at = :now
    WHERE r.id IN (
      SELECT x.id FROM lead_desk_ai_replies x
      WHERE x.erased_at IS NULL AND x.draft IS NOT NULL AND x.mode <> 'try'
        AND NOT EXISTS (
          SELECT 1 FROM lead_desk_leads l WHERE l.tenant_id = x.tenant_id AND l.id = x.lead_id
        )
      LIMIT 500
    )
"""
_TRIED = """
    UPDATE lead_desk_ai_replies r SET draft = NULL, sample = NULL, erased_at = :now
    WHERE r.id IN (
      SELECT x.id FROM lead_desk_ai_replies x
      WHERE x.mode = 'try' AND x.erased_at IS NULL AND x.created_at < :before
      LIMIT 500
    )
"""
TRY_KEPT: Final[timedelta] = timedelta(days=1)


async def erasure_sweep(db: AsyncSession, now: datetime) -> int:
    """A lead that leaves Lead Desk takes the AI's drafts for them with it, and a "Try
    it" sample and its draft are emptied after a day."""
    gone = await db.execute(text(_GONE), {"now": now})
    tried = await db.execute(text(_TRIED), {"now": now, "before": now - TRY_KEPT})
    return int(getattr(gone, "rowcount", 0) or 0) + int(getattr(tried, "rowcount", 0) or 0)


async def recent_handoffs(db: AsyncSession, lead_id: UUID, *, now: datetime) -> list[LeadAiReply]:
    """The last two days' hand-offs on this lead, newest first, one per channel."""
    rows = (
        await db.scalars(
            select(LeadAiReply)
            .where(
                LeadAiReply.lead_id == lead_id,
                LeadAiReply.outcome.in_(("handoff", "opted_out", "paused")),
                func.coalesce(LeadAiReply.reason, "") != brain.THANKS,
                LeadAiReply.created_at >= now - HANDOFF_LOOK_BACK,
            )
            .order_by(LeadAiReply.created_at.desc())
            .limit(20)
        )
    ).all()
    seen: set[str] = set()
    out: list[LeadAiReply] = []
    for row in rows:
        if row.channel in seen:
            continue
        seen.add(row.channel)
        if not await answered_since(db, row):
            out.append(row)
    return out


async def answered_since(db: AsyncSession, row: LeadAiReply) -> bool:
    """A person has written to the lead on this channel since the hand-off."""
    if row.channel == "whatsapp":
        table: Any = LeadWhatsAppMessage
        extra = [LeadWhatsAppMessage.kind != "reaction"]
    else:
        table = LeadSocialMessage
        extra = [LeadSocialMessage.channel == row.channel]
    return bool(
        await db.scalar(
            select(
                exists().where(
                    table.lead_id == row.lead_id,
                    table.direction == "out",
                    # Also from the phone's own WhatsApp or Meta's inbox: no person's id there.
                    table.auto.is_(None),
                    table.created_at > row.created_at,
                    *extra,
                )
            )
        )
    )
