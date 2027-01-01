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
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from functools import partial
from itertools import takewhile
from typing import Any, Final, Protocol
from uuid import UUID, uuid4

from sqlalchemy import and_, case, exists, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import purposes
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
    plain_time,
    practice,
    price,
    prompt,
    rules,
    stops,
    wants,
    when,
)
from ac_platform.lead_desk.company_marks import open_company
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.products import catalogue
from ac_platform.lead_desk.products import wants as product_wants
from ac_platform.lead_desk.social import graph as social_graph
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud, counts, things
from ac_platform.lead_desk.whatsapp import inbox as whatsapp_inbox

log = logging.getLogger(__name__)

AUTO_WITHIN: Final[timedelta] = timedelta(minutes=10)
BUDGET_WITHIN: Final[timedelta] = timedelta(minutes=8)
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
    # A model read a wish for no more messages in what the rules read as none, and then did not.
    doubted: bool = False
    stopped: bool = False  # their last message is a tap on a button that says stop
    # A person read a message that may be a stop, or they wrote again since: it is none.
    eased: bool = False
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
    # What the program answers by itself about a time they named; the model answers the rest.
    booked: Outcome | None = None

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


def settings_for(config: Mapping[str, Any], lead: Lead) -> rules.Settings:
    """How the company set the AI up, for this chat: off with somebody who is no buyer."""
    settings = rules.read(config)
    return settings if purposes.buys(config, lead) else replace(settings, mode="off")


async def _read(
    db: AsyncSession, tenant_id: UUID, lead: Lead | None = None
) -> tuple[rules.Settings, Mapping[str, Any]]:
    row = await db.get(LeadDeskSettings, tenant_id)
    config = (row.config if row else None) or {}
    return rules.read(config) if lead is None else settings_for(config, lead), config


async def prepare(
    db: AsyncSession,
    lead: Lead,
    channel: str,
    *,
    account_id: UUID | None = None,
    now: datetime,
) -> Prepared:
    """What the reply needs, read in one go."""
    settings, config = await _read(db, lead.tenant_id, lead)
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
    await _products(db, out, lead, config)
    if rules.may_stop(_asked(out)):
        # Such words left their mark when they came in: without it a person has answered them since.
        out.eased = await gate.standing(db, lead, channel) not in ("stop", "firm", "rests")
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


async def _products(db: AsyncSession, out: Prepared, lead: Lead, config: Mapping[str, Any]) -> None:
    """The company's products this chat is about: what the reply may say of them, and what may
    go along with it. Prices only where the company lets the AI say prices."""
    products = catalogue.read(config)
    if not products:
        return
    theirs = [turn.text for turn in out.turns if turn.direction == "in"][-4:]
    found = catalogue.fitting(
        products, " ".join(theirs), first=product_wants.product_ids(lead.payload)
    )
    if not found:
        return
    prices = out.settings.quote_prices
    out.settings = replace(out.settings, products=catalogue.facts(found, prices=prices))
    if out.shelf is not None:
        out.shelf = await things.with_products(
            db, lead.tenant_id, out.shelf, found, prices=prices, put=True
        )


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


async def in_short(db: AsyncSession, lead: Lead) -> str:
    """What this lead is after, for the person who takes the chat over: only where the company
    lets the AI remember it."""
    _, config = await _read(db, lead.tenant_id)
    if not knows.uses(config, "chats"):
        return ""
    return memory.in_short(await memory_store.load(db, lead))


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
    rests: bool = False  # one reading took it for a stop: what is automatic rests until they write


def decide(ready: Prepared) -> Outcome | None:
    """What the rules settle without any model: a stop or a hand-off (None: ask it)."""
    asked = _asked(ready)
    told = _tells_a_story(ready)
    # Who asks for a draft reads it first; where the AI leads, the model reads it, twice, unless
    # the words speak too plainly for that.
    plain = rules.call_only(asked) or intent.plainly_against(asked)
    read = ready.eased or not ready.auto or (_alone(ready) and not plain)
    before = partial(rules.before, window_open=ready.window_open, read=read)
    decided = before(asked, ready.settings, told=told)
    if decided.reason == "human" and _named_time(ready) is not None:
        # "Call me on Tuesday, 11", "have a person ring me at 11": with the time it is no wish for
        # a person in this chat, unless they say that beside it.
        beside = [
            one
            for one in closing.pieces(asked or "")
            if not intent.wants_call(one) and not when.holds_a_time(one)
        ]
        if not any(map(intent.asks_person, beside)):
            decided = before(asked, ready.settings, named=True)
    elif (
        decided.reason == "human"
        and _may_offer(ready)
        and intent.only_a_call(asked)
        and not intent.call_at_once(asked)
    ):
        # "Ok, call me": they get the times, as after every other yes to a talk.
        decided = before(asked, ready.settings, named=True)
    if decided.stop or ready.stopped:
        return Outcome("opted_out", decided.reason if decided.stop else "opt_out")
    if holding.asked_to_keep_writing(_last_ours(ready) or "") and _says_no(asked):
        return Outcome("opted_out", "opt_out")  # we asked whether to go on, and they say no
    if ready.window_open and (wanted := ready.wanted) is not None:
        # They tapped it: what they want is clear, and nobody needs to be asked.
        return Outcome("drafted", draft=offers.words(wanted), offer=offers.Offer(wanted.id))
    if (
        decided.reason in (None, "payment", "price")
        and not _doubt(ready)
        and (way := _way_to_pay(ready)) is not None
    ):
        return way
    if decided.reason in brain.DOUBTS:
        return Outcome("handoff", decided.reason)
    if _doubt(ready) and (decided.go or decided.reason in (*_GOES_ON, "not_interested")):
        return None  # first of all somebody reads whether it is a stop
    if decided.go and _alone(ready) and (bye := _not_them(ready)) is not None:
        return bye
    if not decided.go and not (_alone(ready) and decided.reason in _GOES_ON):
        return Outcome("handoff", decided.reason)
    if ready.talk is not None and (led := _led(ready, ready.talk)) is not None:
        return led
    if _only_thanks(ready):
        return Outcome("handoff", brain.THANKS)
    if ready.auto and _repeated(ready):
        return Outcome("handoff", "repeated")
    return None


# What the AI answers itself where it leads and nobody reads it first: honestly that it isn't
# written here or can't be promised, a person is called for that part, and the chat goes on.
_GOES_ON: Final = frozenset(("price", "discount", "contract", "guarantee"))
# A model that hands these over is asked once more to answer; then the program's words go.
_ITS_OWN: Final = frozenset(("unsure", "price", "discount"))


_A_NO: Final = re.compile(
    r"(?:no|nope|na|nahi|nahin|nhi|nai|nako|naka|mat|nahi chahiye|nako aahe|nahi mat|not needed|"
    r"no need|don't|dont|नहीं|नही|नाही|नको|नका|मत|ना|नहीं चाहिए|नको आहे)"
)
_BESIDE_IT: Final = re.compile(
    r"(?<!\S)(?:ji|sir|madam|bhai|bhau|please|plz|thanks|thank you|जी|धन्यवाद)(?!\S)"
)


def _says_no(said: str | None) -> bool:
    """No to "shall we keep writing to you here?", in one or two words or as a no to all of it."""
    words = " ".join(_BESIDE_IT.sub(" ", " ".join(intent.clauses(said or ""))).split())
    return _A_NO.fullmatch(words) is not None or intent.not_interested(said)


def _alone(ready: Prepared) -> bool:
    return ready.auto and ready.talk is not None


def _doubt(ready: Prepared) -> bool:
    """Our word lists hear a wish for no more messages in it, and it is no plain command. Where the
    AI leads the model reads that; everywhere else a person does."""
    return _alone(ready) and not ready.eased and rules.may_stop(_asked(ready))


def _not_them(ready: Prepared) -> Outcome | None:
    """A wrong number, and they ask nothing: sorry and goodbye in the program's own words. Said
    once; what comes behind it needs no answer."""
    said = ready.last_in_text or ""
    whose = intent.wrong_number(said)
    if whose is None or closing.asks(said) or intent.asks_something(said):
        return None
    how = fits.read(ready.turns, said).tongue
    words = holding.wrong_number(how, whose)
    if any(turn.direction == "out" and words in turn.text for turn in ready.turns):
        return Outcome("handoff", brain.THANKS)
    return Outcome("drafted", draft=words)


def calls_now(ready: Prepared) -> bool:
    """They have no time, want a call or ask for the price again: the two times stand under this
    very answer. Not where they asked for no call, or left two offers alone."""
    talk = ready.talk
    if talk is None or not _may_offer(ready) or ready.booked is not None:
        return False
    if len(talk.offered) >= MOST_OFFERS or closing.is_offer(_last_ours(ready)):
        return False
    if no_calls(ready) or _let_go(ready) or later(_theirs(ready)) or _busy(ready):
        return False
    now = _theirs(ready)
    if any(map(intent.call_at_once, now)) or intent.wrong_number(ready.last_in_text) is not None:
        return False
    return (
        any(map(intent.in_a_hurry, now))
        or intent.only_a_call(ready.last_in_text)
        or any(map(intent.wants_call, now))
        or (_of_a_call(ready) and any(map(closing.lets_talk, now)))
        or (any(map(price.asks, now)) and price.times(ready.turns) > 0)
    )


def _busy(ready: Prepared) -> bool:
    """They can't talk now: what they asked is answered, and no time for a call stands under it."""
    return intent.busy_now(ready.last_in_text)


def no_calls(ready: Prepared) -> bool:
    """They said no to calls in this chat, and have not asked for one since."""
    for turn in reversed(ready.turns):
        if turn.direction == "in" and closing.no_call(turn.text):
            return True
        if turn.direction == "in" and (
            intent.wants_call(turn.text) or closing.lets_talk(turn.text)
        ):
            return False
    return False


def _may_offer(ready: Prepared) -> bool:
    """The AI leads, somebody can take a call, and none is set."""
    talk = ready.talk
    return _alone(ready) and talk is not None and bool(talk.host) and talk.planned is None


def _tells_a_story(ready: Prepared) -> bool:
    """They told of a bad time with somebody else right before, and we asked about it: what they
    write now is still that story. Only where the AI leads."""
    theirs = [turn.text for turn in ready.turns if turn.direction == "in"]
    return _alone(ready) and any(map(intent.tells_of_another, theirs[-4:-1]))


def _last_ours(ready: Prepared) -> str | None:
    """Our words they answer now."""
    if ready.ours is not None:
        return ready.ours[0] if ready.ours else None
    theirs = len(_unanswered(ready))
    before = ready.turns[: len(ready.turns) - theirs]
    return before[-1].text if before else None


def _way_to_pay(ready: Prepared) -> Outcome | None:
    """They want to pay: a buyer. The company's own words for it go to them as they stand, and a
    person is called; with none on its shelf, or with an amount in them that may not be said, the
    person alone. Nothing here is made up."""
    said = _asked(ready)
    if ready.talk is None or not ready.auto or not closing.wants_to_pay(said):
        return None
    thing = ready.shelf.get("pay") if ready.shelf is not None else None
    way = "\n\n".join(part for part in (thing.words, thing.fixed) if part) if thing else ""
    told = any(turn.direction == "out" and way and way in turn.text for turn in ready.turns)
    if thing is None or not thing.ready or told or not _may_say_amounts(way, ready.settings):
        if _named_time(ready) is not None:
            return None  # "Call me at 4, how do I pay?": the call they name is where it is told
        return Outcome("handoff", brain.CLOSE)
    return Outcome("drafted", draft=closing.pay_words(way, voice(ready)))


# "Token 5000": an amount without its "Rs".
_SUM: Final = re.compile(r"(?<![\w@.-])(?:\d{1,3}(?:,\d{2,3})+|\d{3,6})(?![\w@-])")


def _may_say_amounts(words: str, settings: rules.Settings) -> bool:
    if not intent.money(words) and not _SUM.search(words):
        return True
    figures = re.sub(r"\d{7,}", " ", words)  # the number of an account is no amount
    return settings.quote_prices and not intent.unknown_amounts(figures, settings.knowledge())


def _led(ready: Prepared, talk: closing.Talk) -> Outcome | None:
    """What the program settles by itself where the AI leads: what only a person may promise,
    the yes to a read-back, and the time they picked or named."""
    said = ready.last_in_text
    why = closing.for_a_person(said)
    if why is not None and not (ready.auto and why in _GOES_ON):
        return Outcome("handoff", why)
    ours = _last_ours(ready)
    if closing.is_read_back(ours):
        if closing.says_yes(said):
            return Outcome("handoff", brain.CLOSE)
        if not ready.auto or _named_time(ready) is None:
            return None if intent.asks_something(said) else Outcome("handoff", "unsure")
    if not ready.auto:
        return None  # a person reads it, and books with the button of the chat
    named = _named_time(ready)
    if talk.planned is not None and talk.planned[1] in (
        named[1] if named is not None else None,
        None if intent.asks_something(said) else when.clear(said, talk.now),
    ):
        if closing.wants_beside(said):
            return None  # "Eleven is fine. Please check if my brother can join": it is answered
        if not _plainly(ready, talk.planned[0]):
            return Outcome("handoff", "time")  # "Friday 11 is difficult now"
        return _stands(ready, talk.planned)
    if talk.planned is not None and (
        rules.wants_time(said) or any(map(closing.changes_plan, _unanswered(ready) or [said or ""]))
    ):
        return Outcome("handoff", "time")  # another time than the one that stands
    own = _own_time(ready, talk)
    return None if own is not None and _asks_beside(ready, talk) else own


def _own_time(ready: Prepared, talk: closing.Talk) -> Outcome | None:
    """The answer to the time they picked from our offer, or named by themselves."""
    picked = _picked(ready, talk, _last_ours(ready))
    if picked is not None or (named := _time_said(ready)) is None:
        return picked
    what, at = named
    if not _plainly(ready, what):
        return Outcome("handoff", "time")  # one doubt beside it, and a person sets it
    if talk.planned is not None and talk.planned[1] == at:
        return None  # that one stands already
    if closing.for_somebody_else("\n".join(_theirs(ready))):
        return Outcome("handoff", "time")  # who is rung, and where, a person asks
    return _at_their_time(talk, what, at, voice(ready))


def _asks_beside(ready: Prepared, talk: closing.Talk) -> bool:
    return closing.asks_beside(_theirs(ready), talk.now)


def _theirs(ready: Prepared) -> list[str]:
    return _unanswered(ready) or [ready.last_in_text or ""]


def _plainly(ready: Prepared, what: closing.What, *, offered: bool = False) -> bool:
    """All they wrote since our last message is plain, so that the time in it may be written down
    with nobody reading it first; so is the message before that when the day stands there. It
    names one time only, and this step (``what``) with who comes to whom."""
    talk, said = ready.talk, _theirs(ready)
    if talk is None:
        return False
    if not offered and not when.names_day("\n".join(said), talk.now):
        said += [text for text in _earlier(ready) if when.names_day(text, talk.now)]
    before = next(iter(_earlier(ready)), None)
    return (
        plain_time.settles(said, offered=offered)
        and plain_time.one_time(said, talk.now)
        and closing.right_way(said, what, before=before)
    )


def _earlier(ready: Prepared) -> list[str]:
    """Their last message before our last one."""
    theirs = [turn.text for turn in ready.turns if turn.direction == "in"]
    return theirs[: len(theirs) - len(_theirs(ready))][-1:]


def still_plain(ready: Prepared) -> bool:
    """Right before the words go: they tapped a time, or say one as plainly as before."""
    talk = ready.talk
    if talk is None:
        return False
    if talk.tapped is not None:
        return True
    ours = _last_ours(ready)
    if (
        closing.is_offer(ours)
        and talk.offered
        and _plainly(ready, _wanted(ready, talk.offered[0].what), offered=True)
        and _one_pick(ready, talk, talk.offered[0].times)
    ):
        pick = closing.pick(ready.last_in_text, talk.offered[0].times, talk.now)
        if pick is not None and (pick.at is not None or pick.sure):
            return True
    return _named_time(ready) is not None


def _named_time(ready: Prepared) -> tuple[closing.What, datetime] | None:
    """The time they name, when nothing they wrote leaves it open."""
    found = _time_said(ready)
    return found if found is not None and _plainly(ready, found[0]) else None


def _time_said(ready: Prepared) -> tuple[closing.What, datetime] | None:
    """A call or a visit they ask for with a clear day and hour, in their last words or in the
    ones right before them ("Call me" "tomorrow 11"). A vague wish names none."""
    talk = ready.talk
    if talk is None or not ready.auto:
        return None
    last, whole = ready.last_in_text or "", "\n".join(reversed(_theirs(ready)))
    # "I said next week, Tuesday at 4", after we offered other times: that one is meant.
    answers = closing.names_a_call(f"{whole}\ncall") and (
        bool(talk.offered) or closing.asks_when_to_call(_last_ours(ready))
    )
    if closing.puts_off(whole) or closing.asks_about_time(whole, talk.now):
        return None
    if later(_theirs(ready)) and not answers:
        return None
    at = _moment(ready, last, whole, talk.now)
    if at is None:
        return None
    what = closing.step_named(whole, talk.what, _last_ours(ready))
    if what is None and answers:
        # "Is Wednesday at two fixed?": of the step we offered, or of the call we asked about.
        rung = closing.asks_when_to_call(_last_ours(ready)) or not talk.offered
        what = "call" if rung else talk.offered[0].what
    if what is None and talk.what == "call" and _of_a_call(ready):
        # "Let us talk about it on a call." "Tomorrow at 11, all right?"
        what = "call" if any(closing.suits(text, talk.now) for text in _theirs(ready)) else None
    return (what, at) if what is not None else None


def _of_a_call(ready: Prepared) -> bool:
    """A call with us was spoken of right before: by them in their last messages, or by us in
    the words they answer."""
    theirs = [turn.text for turn in ready.turns if turn.direction == "in"]
    return closing.speaks_of_a_call(_last_ours(ready)) or any(
        map(closing.speaks_of_a_call, theirs[-4:])
    )


def _moment(ready: Prepared, last: str, whole: str, now: datetime) -> datetime | None:
    """The day may stand in the message before the one with the hour: "Monday 4 January", then
    "12, please". An hour alone never moves to another day than the one they spoke of."""
    if when.names_day(last, now):
        found = when.clear(last, now)
        return found or (None if closing.takes_back(last) else when.clear(whole, now))
    if when.names_day(whole, now):
        return None if closing.takes_back(last) else when.clear(whole, now)
    earlier = _earlier(ready)
    if earlier and when.names_day(earlier[0], now) and when.timed(last, now):
        return when.clear(f"{earlier[0]}\n{last}", now)
    found = when.clear(last, now)
    return found or (None if closing.takes_back(last) else when.clear(whole, now))


def _at_their_time(
    talk: closing.Talk, what: closing.What, at: datetime, said: str | None
) -> Outcome:
    """The time they named: booked while it is free, else the two nearest are offered."""
    if talk.planned is not None or not talk.host:
        return Outcome("handoff", "time")
    if not talk.now + closing.STILL <= at <= talk.now + timedelta(days=closing.DAYS):
        return Outcome("handoff", "time")
    if talk.free(at, what):
        step = closing.Step("book", what, (at,))
        return Outcome("drafted", draft=closing.set_words(what, at, said), step=step)
    times = talk.near(at, what)
    if len(times) < 2:
        return Outcome("handoff", "time")
    words = closing.not_then_words(what, times, said)
    return Outcome("drafted", draft=words, step=closing.Step("offer", what, times))


def _stands(ready: Prepared, planned: tuple[closing.What, datetime]) -> Outcome:
    """They name the time that stands already: it is said once more, and only once."""
    words = closing.set_words(*planned, voice(ready))
    ours = _last_ours(ready) or ""
    if closing.names(ours, planned[1]):
        return Outcome("handoff", brain.THANKS)
    return Outcome("drafted", draft=words)


def agreed(ready: Prepared) -> list[str]:
    """What they said yes to, from the read-back they answered."""
    return closing.agreed_in(_last_ours(ready))


def voice(ready: Prepared) -> str | None:
    """What to read their tongue from: all their words, else our own offer when they answer it."""
    theirs = [turn.text for turn in reversed(ready.turns) if turn.direction == "in"]
    told = holding.chat_tongue([ready.last_in_text, *theirs])
    if told is not None:
        return holding.SAMPLE[told]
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
    if pick is None or (pick == closing.Pick() and closing.no_time_in(said, talk.now)):
        return None
    if found is None or talk.planned is not None or not talk.host:
        return Outcome("handoff", "time")
    what = found.what if talk.tapped is not None else _wanted(ready, found.what)
    if talk.tapped is None and not (
        _plainly(ready, what, offered=True) and _one_pick(ready, talk, found.times)
    ):
        return Outcome("handoff", "time")  # "Not sure yet" stands right before "Friday 11"
    said = voice(ready)
    if pick.at is not None:
        if pick.at >= talk.now + closing.STILL and talk.free(pick.at, what):
            step = closing.Step("book", what, (pick.at,))
            return Outcome("drafted", draft=closing.set_words(what, pick.at, said), step=step)
        return _offer_again(talk, what, None, said)
    if pick.other is not None and pick.sure:
        return _at_their_time(talk, what, pick.other, said)
    if pick.other is not None:
        return _offer_again(talk, what, pick.other, said)
    return Outcome("handoff", "time")


def _wanted(ready: Prepared, offered: closing.What) -> closing.What:
    """The step their time is for: the one we offered, or the call they ask for instead."""
    return "call" if closing.rather_a_call(_theirs(ready)) else offered


def _one_pick(ready: Prepared, talk: closing.Talk, times: tuple[datetime, ...]) -> bool:
    """ "The first one", then "the second one": which of them, they tell a person."""
    picks = [closing.pick(text, times, talk.now) for text in _theirs(ready)]
    return len({one.at or one.other for one in picks if one is not None} - {None}) <= 1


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


NOT_US: Final = (
    "hands off as a complaint what somebody else did to them before; nothing of it is about this "
    "business, so answer it: a few words that you are sorry, never against the others, and one "
    "fact of this business that they can check"
)
LETTERS: Final = "isn't in {tongue}, as they write"
HALF: Final = "sends something and leaves their other question open"
# Their question about the thing itself: the thing answers it.
_FOR_A_THING: Final = re.compile(
    r"(?<!\S)(?:brochure|catalog\S*|pdf|photos?|pics?|pictures?|images?|videos?|files?|link|"
    r"address|"
    r"location|map|price ?list|rate ?card|website|details?|info\w*|mahiti|jankari|pata|patta|"
    r"फोटो\S*|व्हिडिओ|वीडियो|ब्रोशर|पत्ता|पता|लिंक|माहिती|जानकारी)(?!\S)"
)


def _half_open(ready: Prepared, reply: str) -> bool:
    """They asked two things, one of them to be sent, and the words answer nothing: the other
    half comes first, then the file, the address or the link."""
    asks = [
        part
        for text in _theirs(ready)
        for part in closing.pieces(text)
        if "?" in part or intent.asks_something(part) or wants.kinds(part)
    ]
    rest = [part for part in asks if not _FOR_A_THING.search(when.flat(part))]
    if not rest or len(rest) == len(asks):
        return False
    said = [
        one
        for one in intent.sentences(reply)
        if "?" not in one and not _FOR_A_THING.search(when.flat(one))
    ]
    return len(re.findall(r"[^\W_]+", " ".join(said))) < 3


async def think(model: Model, ready: Prepared) -> Outcome:
    """The rules, then (only if they allow) the model, then the rules on its draft. What the
    model heard in the chat comes along also where a person answers."""
    heard: list[tuple[str, ...]] = [()]
    result = await _thought(model, ready, heard)
    if _alone(ready):
        result = _in_short(ready, _shall_we_go_on(ready, result))
    return replace(result, heard=heard[0]) if heard[0] else result


async def _thought(model: Model, ready: Prepared, heard: list[tuple[str, ...]]) -> Outcome:
    settled = decide(ready)
    if settled is not None:
        return settled
    if ready.auto and ready.talk is not None:
        # A time and a question in one: the question goes to the model, the time does not.
        ready.booked = _own_time(ready, ready.talk)
    if _price_again(ready) and _after_a_call(ready) is None and not _asks_more_too(ready):
        return Outcome("handoff", "price")
    result = await _asked_model(model, ready, heard)
    if result.outcome == "drafted" and _doubt(ready) and intent.not_interested(_asked(ready)):
        # No stop then, but a plain no all the same: it gets no answer.
        return Outcome("handoff", "not_interested", completion=result.completion)
    return result if ready.booked is None else _with_the_time(ready, ready.booked, result)


# Such a chat is a person's, whatever time they named in it.
_FIRST_A_PERSON: Final[frozenset[str | None]] = frozenset({"complaint", "human"})


def _with_the_time(ready: Prepared, own: Outcome, result: Outcome) -> Outcome:
    """The answer to the rest, and under it what the program says about the time. Without such an
    answer the time stands all the same, and the rest is left for then."""
    if result.outcome == "opted_out" or result.reason in brain.DOUBTS:
        return result  # they want no more messages: no time of ours stands against that
    if result.outcome == "handoff" and result.reason in _FIRST_A_PERSON:
        return result
    words = ""
    # Nothing is sent along with a booking, so what they want sent is left for then too.
    left = any(wants.kinds(text) - {"details", "hours"} for text in _theirs(ready))
    if result.outcome == "drafted" and result.draft and result.draft != OPEN:
        # What a person should do later is done at that time.
        parts = intent.sentences(result.draft)
        kept = [part for part in parts if not intent.promises(part)]
        words, left = closing.no_question("".join(kept)), left or len(kept) < len(parts)
        words = closing.for_a_set_time(words)
    draft = closing.under(words, own.draft or "")
    if own.outcome != "drafted":  # a person sets the time: nothing is "for then" yet
        return replace(own, draft=draft or None, completion=result.completion, notes=result.notes)
    if left or not words:
        draft = f"{draft} {closing.the_rest(voice(ready))}"
    return replace(own, draft=draft, completion=result.completion, notes=result.notes)


async def _asked_model(model: Model, ready: Prepared, heard: list[tuple[str, ...]]) -> Outcome:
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
        calls=calls_now(ready),
        no_calls=no_calls(ready),
    )
    soft_no = _alone(ready) and _let_go(ready)
    steps: list[closing.Step | None] = [None]
    links = [one.url for one in shelf.offered if one.url] if shelf is not None else []

    twice, again, said_so = [False], [False], [False]
    once_read = ["opt_out"]
    doubt, looked, longer = _doubt(ready), [False], [False]
    waits = _price_again(ready)  # the program says about the price what is left to say

    def check(said: str) -> rules.After:
        answer = prompt.read_answer(said)
        theirs = intent.clauses(ready.last_in_text or "")
        if answer.reason in rules.STOPS:
            if stops.goes_on(theirs) or (
                answer.reason == "call_only" and not stops.against(theirs)
            ):
                if _alone(ready) and not twice[0]:
                    twice[0] = True
                    return rules.After(False, reason="blocked_reply", notes=[NO_STOP])
                answer = replace(answer, handoff=True, reason="unsure")  # a person reads it
            elif _alone(ready) and not ready.doubted and not doubt:
                # Our word lists hear no stop in it, so it is read twice. Where the readings
                # differ they are asked once (``_shall_we_go_on``).
                ready.doubted, once_read[0] = True, rules.STOPS[answer.reason or "stop"]
                return rules.After(False, reason="blocked_reply", notes=[READ_AGAIN])
        elif waits and answer.handoff and answer.reason in _ITS_OWN:
            answer = replace(answer, handoff=False, reply=OPEN)  # that part is the program's
        if doubt and not answer.handoff and not looked[0]:
            # The word lists hear a stop, this reading none. It is read once more.
            looked[0] = True
            return rules.After(False, reason="blocked_reply", notes=[OUR_LIST])
        if ready.auto and not answer.handoff and stops.promised(intent.clauses(answer.reply)):
            # Our own words are never their stop. Whether they want none, the model says with its
            # reason; without it nothing is promised that nobody keeps.
            if _alone(ready) and not said_so[0]:
                said_so[0] = True
                return rules.After(False, reason="blocked_reply", notes=[SAID_SO])
            parts = intent.sentences(answer.reply)
            left = "".join(one for one in parts if not stops.promised(intent.clauses(one))).strip()
            answer = (
                replace(answer, reply=left)
                if left
                else replace(answer, handoff=True, reason="unsure")
            )
        steps[0], heard[0] = None, answer.heard if ready.card is not None else ()
        if ready.auto and not _alone(ready) and answer.reason == "unsure" and not answer.handoff:
            # "A person will write the answer here" is only true where a person is told. Where the
            # AI leads the runner tells one, and the chat goes on.
            answer = replace(answer, handoff=True)
        if (
            answer.handoff
            and answer.reason == "complaint"
            and not twice[0]
            and intent.of_before_us(ready.last_in_text or "")
        ):
            twice[0] = True
            return rules.After(False, reason="blocked_reply", notes=[NOT_US])
        offer = offers.Offer()
        if answer.handoff and _alone(ready) and (why := _stays(ready, answer.reason)):
            return rules.After(False, reason="blocked_reply", notes=[why])
        if soft_no and not answer.handoff:
            answer = replace(answer, reply=_lets_go(answer.reply, asked), send=None, step="none")
        if waits and not answer.handoff:
            left = price.without(answer.reply, but=ready.last_in_text or "")
            answer = replace(answer, reply=left or OPEN)
        if _alone(ready) and not answer.handoff and (ours := _ours_for_theirs(ready, answer.reply)):
            left = "".join(one for one in intent.sentences(answer.reply) if one not in ours).strip()
            if not again[0] or len(re.findall(r"[^\W_]+", left)) < 4:
                again[0] = True
                return rules.After(False, reason="blocked_reply", notes=[THEIR_OWN])
            answer = replace(answer, reply=left)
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
            if ready.auto and offer.thing and _half_open(ready, answer.reply):
                return rules.After(False, reason="blocked_reply", notes=[HALF])
            fitted = fits.fit(
                answer.reply,
                asked,
                thing=shelf.get(offer.thing) if shelf is not None and offer.thing else None,
                names=[one.name for one in shelf.offered] if shelf is not None else (),
                alone=ready.auto,
            )
            if fitted.notes:
                return rules.After(False, reason="blocked_reply", notes=list(fitted.notes))
            answer = replace(answer, reply=holding.one_script(fitted.words, asked.how))
            # Where a person reads it first (also each answer with an amount), that person sees it.
            known = f"{ready.settings.knowledge()} {ready.lead_name}"
            if (
                ready.auto
                and not intent.money(fitted.words)
                and not (
                    holding.in_their_letters(fitted.words, asked.how, known)
                    and holding.in_their_tongue(fitted.words, asked.how)
                )
            ):
                return rules.After(
                    False,
                    reason="blocked_reply",
                    notes=[LETTERS.format(tongue=prompt.TONGUES[asked.how or "en"])],
                )
            if _alone(ready) and _where_from(ready) and intent.says_where_from(fitted.words):
                return rules.After(False, reason="blocked_reply", notes=[NOT_KNOWN])
            if _alone(ready) and price.speaks_of_facts(fitted.words):
                return rules.After(False, reason="blocked_reply", notes=[price.FACTS])
            if _alone(ready) and price.said_again(fitted.words, ready.turns):
                left = price.without_again(fitted.words, ready.turns)
                if not again[0] or len(re.findall(r"[^\W_]+", left)) < 4:
                    again[0] = True
                    return rules.After(False, reason="blocked_reply", notes=[price.SAME])
                answer = replace(answer, reply=left)  # the second draft, without that sentence
            if _alone(ready) and _only_a_promise(fitted.words):
                return rules.After(False, reason="blocked_reply", notes=[ONLY_LATER])
        if (
            _alone(ready)
            and not answer.handoff
            and not longer[0]
            and _one_long(ready, answer.reply)
        ):
            longer[0] = True
            return rules.After(False, reason="blocked_reply", notes=[TOO_LONG])
        if not answer.handoff and no_calls(ready):
            parts = intent.sentences(answer.reply)
            kept = "".join(one for one in parts if not closing.offers_a_call(one)).strip()
            if not kept:
                return rules.After(False, reason="blocked_reply", notes=[HERE_ONLY])
            answer = replace(answer, reply=kept)
        words = answer.reply
        if ready.talk is not None and not answer.handoff:
            words = _led_words(ready, ready.talk, answer, asked)
            if ready.auto:
                words = closing.once(
                    words, [turn.text for turn in ready.turns if turn.direction == "out"]
                )
        elif not answer.handoff and later(_theirs(ready)):
            # Who says later or goodbye is not asked one more thing.
            words = closing.no_question(words) or words
        checked = rules.after(
            closing.laid_out(words),
            ready.settings,
            model_handoff=answer.handoff,
            model_reason=answer.reason,
            by_person=not ready.auto,
            links=links,
        )
        if checked.ok and ready.talk is not None:
            known = ready.settings.known()
            if (over := closing.overstated(checked.reply, known)) is not None:
                note = f'{over[0]} ("{over[1]}")'
                return rules.After(False, reason="blocked_reply", notes=[note])
            if (free := closing.free_unsaid(checked.reply, known)) is not None:
                return rules.After(False, reason="blocked_reply", notes=[free])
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
        if ready.auto and ready.lead_id is not None and error.reason != "off":
            # They wait for an answer and none comes: a person is called, and they hear it.
            return Outcome("handoff", "budget", completion=error.completion)
        outcome = "paused" if error.reason in ("budget", "off") else "failed"
        return Outcome(outcome, error.reason, completion=error.completion)
    if checked.reason in rules.STOPS.values() or READ_AGAIN in checked.notes:
        # However often a model reads a stop, that ends no chat: it also reads one in "no more
        # photos, this one is final". What is automatic rests, and a person reads it. Only a plain
        # command of theirs, a tap, or their no to our question ends it (``decide``).
        why = once_read[0] if READ_AGAIN in checked.notes else checked.reason
        why = "call_only" if why == "call_only" else brain.MAY_STOP
        return Outcome("handoff", why, completion=completion, rests=True)
    if doubt and not checked.ok and checked.reason not in _FIRST_A_PERSON:
        # Nothing of ours goes out on words that may be a stop unless both readings found none.
        return Outcome("handoff", brain.MAY_STOP, completion=completion, notes=checked.notes)
    if waits and (checked.ok or checked.reason in ("blocked_reply", *_ITS_OWN)):
        ended = _price_told(ready, asked, checked.reply if checked.ok else "", steps[0])
        along = checked.offer if ended.outcome == "drafted" and ended.step is None else None
        return replace(ended, completion=completion, notes=checked.notes, offer=along)
    if not checked.ok:
        given = _from_facts(ready, asked, shelf, checked)
        if given is None and _alone(ready):
            given = _by_itself(ready, asked, checked)
        if given is not None:
            return replace(given, completion=completion, notes=checked.notes)
        return Outcome("handoff", checked.reason, completion=completion, notes=checked.notes)
    offer = checked.offer
    if ready.auto and not intent.money(checked.reply):
        thing = shelf.get(offer.thing) if shelf is not None and offer and offer.thing else None
        if (thing is not None and offers.priced(thing)) or _leaves_only_the_price(ready, checked):
            # The company's own price list answers it, or a person is told to write the price
            # and the rest is answered: no amount stands in our words.
            # The times beside it go as buttons, and stay on record as offered.
            return Outcome(
                "drafted",
                draft=checked.reply,
                completion=completion,
                offer=offer,
                step=steps[0],
            )
    said = ready.last_in_text or ""
    # "Too costly" asks for no amount: an answer without one may go.
    priced = intent.money(checked.reply) or (
        intent.asks_price(said) and not intent.only_costly(said)
    )
    if _alone(ready) and priced and not intent.money(checked.reply):
        # No amount in it: the price is said to be missing, and a person is called for it.
        reply = checked.reply
        if not (intent.promises(reply) or asked.promised or price.OF_PRICE.search(reply)):
            reply = f"{_no_price(ready, asked)}\n\n{reply}"
        if _owes_less(ready, reply):
            # Where the answer names the talk as the way to it, nobody has to write as well.
            told = asked.told or closing.speaks_of_a_call(reply)
            reply = f"{holding.no_discount(asked.tongue, told=told)}\n\n{reply}"
        return Outcome(
            "drafted", draft=reply, completion=completion, offer=checked.offer, step=steps[0]
        )
    if _alone(ready) and _owes_less(ready, checked.reply):
        reply = f"{holding.no_discount(asked.tongue, told=asked.told)}\n\n{checked.reply}"
        return Outcome(
            "drafted", draft=reply, completion=completion, offer=checked.offer, step=steps[0]
        )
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


_OF_LESS: Final = re.compile(
    r"discount|\bless\b|cheaper|lower|\bkami?\b|sasta|svasta|savlat|sawalat|chhoot|डिस्काउंट|छूट|"
    r"छुट|"
    r"सवलत|कम|कमी|सस्त|स्वस्त",
    re.IGNORECASE,
)


def _owes_less(ready: Prepared, reply: str) -> bool:
    """They asked us for less, and neither this reply nor one since then says a word about it."""
    since = [reply]
    for turn in reversed(ready.turns[-8:]):
        if turn.direction == "out":
            if price.OF_PRICE.search(turn.text):
                return False  # that was about the price: what they wrote before it had its answer
            since.append(turn.text)
        elif intent.bargains(turn.text):
            # "Whether 15 thousand will do I can't say here": the amount they named is answered.
            theirs = set(re.findall(r"\d{2,}", turn.text))
            if theirs & set(re.findall(r"\d{2,}", reply)):
                return False
            return not any(map(_OF_LESS.search, since))
    return False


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
    if ready.booked is not None:
        return offers.Offer()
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


def _where_from(ready: Prepared) -> bool:
    """They ask in this chat how we have their number, or say that they never wrote."""
    return any(intent.asks_where_from(one.text) for one in ready.turns if one.direction == "in")


def _stays(ready: Prepared, reason: str | None) -> str | None:
    """The model wants to leave the chat over something it can answer itself: what it is told."""
    if reason in rules.STOPS:
        return None  # no more messages: nothing of ours comes before that
    said = ready.last_in_text or ""
    if reason == "complaint" and (
        intent.bad_time(said)
        or intent.asks_money_back(said)
        or closing.soft_no(said)
        or (_tells_a_story(ready) and not intent.names_us(said))
    ):
        return ITS_NOT_US
    if reason == "complaint" and not intent.complains(said) and not intent.angry(said):
        # What they say about our words, or what their own customers do, is no complaint.
        if intent.same_again(said):
            return SAID_BEFORE
        if intent.corrects(said):
            return PUT_RIGHT
        if intent.of_their_customers(said) and not intent.names_us(said):
            return THEIR_WORK
    if reason == "off_topic" and not closing.gives_orders(said) and intent.asks_who_we_are(said):
        return WHO_WE_ARE
    if reason in ("complaint", "human", "off_topic"):
        return None
    return ANSWER_IT


HERE_ONLY: Final = "offers a call, and they want none. Answer what they ask here, in words"
ANSWER_IT: Final = (
    "leaves the chat. Answer it yourself: what the facts say about it, then plainly that the "
    "rest "
    "isn't with you here and a person of the team will write it here, then go on with the chat"
)
ONLY_LATER: Final = (
    "only says that a person will write. Say first what the facts do say about it and what isn't "
    "written here, and go on with the chat"
)
SAID_BEFORE: Final = (
    "leaves the chat, but they only say that you repeat yourself. One word of sorry, then "
    "something new that fits what they told, or one question you have not asked yet"
)
PUT_RIGHT: Final = (
    "leaves the chat, but they only put right what you misread. One word of sorry, take their "
    "words as they stand, and answer what they told or asked before that"
)
THEIR_WORK: Final = (
    "leaves the chat, but they tell what their own customers do, and nothing of it is against "
    "you. Answer what they ask about it, or give one small tip, and go on"
)
WHO_WE_ARE: Final = (
    "leaves the chat, but they only ask who this is. Say it in one sentence, and plainly when it "
    "is not what they look for; then a kind word, and nothing is sold"
)
NOT_KNOWN: Final = (
    "tells how their number came here or who wrote first. Nobody wrote that down for you: say "
    "plainly that it isn't written here and that a person of the team will write it here"
)
ITS_NOT_US: Final = (
    "leaves the chat, but they don't complain about this business. Understand it in a few words, "
    "say one true fact from the business facts, and ask one question"
)


TOO_LONG: Final = (
    "is one sentence of a whole screen. Say the same in two short sentences, together at most 200 "
    "letters, and leave out what they did not ask"
)
OUR_LIST: Final = (
    "comes after words that may be a wish to get no more messages from this business. Read their "
    "last message once more and settle only this. Do they want no more messages from us, however "
    'they say it? Then hand off with the reason "stop". Is it about something else (an offer they '
    "ask for, a payment, a drawing, their own ads, somebody else, one thing or one time only)? "
    "Then give the same answer again"
)
SAID_SO: Final = (
    "tells them that we will write no more. Only they can want that. If their own words ask for no "
    'more messages, hand off with the reason "stop". If not, answer what they wrote and promise '
    "nothing about our messages"
)
READ_AGAIN: Final = (
    "takes their last message for a wish to get no more messages here. Read it once more "
    "and ask only this: is it plainly about something else? That is so when it is about a "
    "service, a delivery, a class or their own work that stops, about messages between "
    "other people, about one thing or one time only, about messages that did not come, or "
    "when it only asks for a call. Then it is an ordinary message: answer it kindly. In "
    "every other case give the same hand-off again: cross or tired words about what they "
    'keep getting (photos, offers, reminders, forwards, the daily fuss) and "I want '
    'nothing more" are that wish, also when they name a thing this business never sent'
)
NO_STOP: Final = (
    "takes their last message for a wish to get no more messages. It is none: they want something "
    "sent or want to be phoned, or tell of somebody else. Answer it kindly"
)
THEIR_OWN: Final = (
    "speaks of our own price or free trial, but the rate, quotation or trial in their words is "
    "their own, for their own customers. Answer about theirs, and say nothing of ours"
)


def _shall_we_go_on(ready: Prepared, result: Outcome) -> Outcome:
    """One reading said that they want no more messages, the other did not: the kind answer goes,
    and once in a chat one short line asks them. Only a plain stop ends the chat."""
    if not ready.doubted or result.outcome not in ("drafted", "handoff"):
        return result
    if result.outcome == "handoff" and result.reason not in ("blocked_reply", "unsure"):
        return result
    ours = [turn.text for turn in ready.turns if turn.direction == "out"]
    if any(map(holding.asked_to_keep_writing, ours)):
        return result
    how = fits.read(ready.turns, _asked(ready)).tongue
    draft = result.draft if result.outcome == "drafted" and result.draft else holding.heard(how)
    words, _ = _apart(ready, draft, result.step)
    words = closing.no_question(words) or holding.heard(how)
    asks = holding.keep_writing(how)
    return replace(
        result, outcome="drafted", reason=None, draft=f"{words}\n\n{asks}", step=None, rests=True
    )


def _apart(ready: Prepared, draft: str, step: closing.Step | None) -> tuple[str, str]:
    """The words, and the offer of times that stands under them."""
    if step is None or step.does != "offer":
        return draft, ""
    offer = closing.offer_words(step.what, step.times, voice(ready))
    if offer not in draft:
        return draft, ""
    return draft.replace(offer, "").strip(), offer


# No answer is longer, with the offer and the line that says who writes, unless they want details.
LONGEST: Final = 300


def _who_writes(ready: Prepared) -> int:
    """So long is the line ``runner`` puts under the first words, and under the first ones after
    a person's."""
    ours = [turn for turn in ready.turns if turn.direction == "out"]
    if ours and not ours[-1].person and any(not turn.person for turn in ours):
        return 0
    said = voice(ready) or ready.last_in_text
    who = len(holding.i_am(said, ready.settings.business_name)) + 2
    if any(not turn.person for turn in ours):
        return who
    return who + 1 + len(closing.person_words(said))


# Where a long sentence may end: in front of the next part of it.
_PARTS_AT: Final = re.compile(
    r"[;:]\s|\s[\u2013\u2014-]\s|,\s|\s(?=(?:and|so|which|while|aur|isliye|ani|aani|mhanun|और|"
    r"इसलिए|आणि|म्हणून)\s)"
)
# What would tell something else without its end: "free, but only the first week".
_HANGS_ON: Final = re.compile(
    r"(?<!\S)(?:but|only|if|unless|except|until|till|not|no|plus|extra|gst|tax\S*|after|before|from|"
    r"lekin|magar|sirf|agar|nahi|bina|pan|fakt|phakt|jar|shivay|लेकिन|मगर|सिर्फ|अगर|नहीं|बिना|पण|"
    r"फक्त|जर|नाही|शिवाय)(?!\w)|\d",
    re.IGNORECASE,
)


def _ended_early(sentence: str, room: int) -> str:
    """This sentence, ended behind the last whole part of it that fits. It stays as it is where no
    part does: half a thought is worse than a long one."""
    said = sentence.rstrip()
    tail, stop = sentence[len(said) :], "।" if said.endswith("।") else "."
    ends = [at.start() for at in _PARTS_AT.finditer(said) if at.start() < room - len(tail)]
    for end in reversed(ends):
        kept = said[:end].rstrip(" ,;:-\u2013\u2014")
        if _HANGS_ON.search(said[end:]):
            return sentence
        whole = kept.count("(") == kept.count(")") and not intent.open_quote(kept)
        if whole and len(re.findall(r"[^\W_]+", kept)) >= 5:
            return f"{kept}{stop}{tail}"
    return sentence


def _one_long(ready: Prepared, reply: str) -> bool:
    """One sentence of it alone is longer than a whole answer may be, and they asked for no
    details."""
    if "details" in fits.read(ready.turns, _asked(ready)).wants or closing.is_read_back(reply):
        return False
    room = LONGEST - _who_writes(ready)
    return any(len(one.strip()) > room for one in intent.sentences(reply))


def _in_short(ready: Prepared, result: Outcome) -> Outcome:
    """What the model wrote, no longer than people read: the last plain sentences go first. The
    first one stays, and so does a question, the offer, and what the program says itself. One long
    sentence ends where a part of it ends (``_ended_early``)."""
    if result.outcome != "drafted" or not result.draft or result.completion is None:
        return result
    if result.step is not None and result.step.does != "offer":
        return result
    asked = fits.read(ready.turns, _asked(ready))
    if "details" in asked.wants or closing.is_read_back(result.draft):
        return result
    words, offer = _apart(ready, result.draft, result.step)
    if result.step is not None and not offer:
        return result
    parts = [
        piece
        for one in intent.sentences(words)
        for piece in re.split(r"(?<=[.?!][\"\u201d])(?=\s)", one)
    ]
    quoted = any("?" in one and not closing.questions(one) for one in parts)
    if quoted and not offer:
        # A line to say ends with a question already: ours beside it would be a second one.
        said = [one for one in parts if not closing.questions(one)]
        parts = said if len(re.findall(r"[^\W_]+", "".join(said))) > 5 else parts
    room = LONGEST - _who_writes(ready) - (len(offer) + 2 if offer else 0)
    first = next((n for n, one in enumerate(parts) if len(one.split()) > 3), 0)
    fixed = [  # our own question stays, a line for them to say may go
        n <= first or bool(closing.questions(one)) or holding.fixed(one.strip())
        for n, one in enumerate(parts)
    ]
    for n in reversed(range(len(parts))):
        if len("".join(parts).strip()) <= room:
            break
        if not fixed[n] and parts[n].strip():
            parts[n] = "\n" if parts[n].endswith("\n\n") and n else ""
    for n in reversed(range(len(parts))):
        over = len("".join(parts).strip()) - room
        if over <= 0:
            break
        if not holding.fixed(parts[n].strip()) and not closing.questions(parts[n]):
            parts[n] = _ended_early(parts[n], len(parts[n]) - over)
    kept = re.sub(r"\n{3,}", "\n\n", "".join(parts)).strip()
    if any(len(one.strip()) > room and not holding.fixed(one.strip()) for one in parts):
        # One sentence of a whole screen that cannot end sooner without saying something else, a
        # condition at its end for one: a person shortens it.
        return replace(
            result, outcome="handoff", reason="blocked_reply", draft=kept, offer=None, step=None
        )
    if kept == words.strip() and not offer:
        return replace(result, draft=kept)
    return replace(result, draft=closing.under(kept, offer) if offer else kept)


def _ours_for_theirs(ready: Prepared, reply: str) -> list[str]:
    """Sentences about our price or our trial, where the only price or trial in what waits for an
    answer is their own or one that others ask them for."""
    theirs = _theirs(ready)
    told = " ".join(one for text in theirs for one in intent.said_of_others(text))
    to_us = " ".join(one for text in theirs for one in intent.said_to_us(text))
    if any(map(price.asks, theirs)) or intent.only_costly(to_us):
        return []
    heard = " ".join(theirs)
    out = []
    for one in intent.sentences(reply):
        named = price.OF_PRICE.search(told) or intent.own_price(heard)
        of_price = named and price.of_ours(one)
        trial = _TRIAL.search(told) and _TRIAL.search(one) and _FREE_OURS.search(one)
        if of_price or trial:
            out.append(one)
    return out


_TRIAL: Final = re.compile(r"\btrials?\b|\bdemos?\b|ट्रायल|डेमो", re.IGNORECASE)
_FREE_OURS: Final = re.compile(r"\b(?:free|our|hamara|amcha|aamcha)\b|फ्री|मोफत|मुफ्त", re.IGNORECASE)


def _price_again(ready: Prepared) -> bool:
    """They ask what it costs once more, the AI leads, and no amount may be said."""
    if not _alone(ready) or ready.booked is not None:
        return False
    if ready.settings.quote_prices and ready.settings.priced():
        return False
    # Where our answer said no word about it, they still wait for the first one.
    heard = price.times(ready.turns) > 0 and bool(price.told(ready.turns))
    return heard and any(map(price.asks, _theirs(ready)))


def _asks_more_too(ready: Prepared) -> bool:
    theirs = _theirs(ready)
    return any(map(intent.asks_more, theirs)) or any(
        intent.asks_something(one) and not price.asks(one) for one in theirs
    )


def _after_a_call(ready: Prepared) -> str | None:
    """The line for the second time, in their tongue: only where the company's own facts bear it,
    and once in a chat."""
    goes_by = price.goes_by(ready.settings.known())
    ours = (turn.text for turn in ready.turns if turn.direction == "out")
    if goes_by is None or no_calls(ready) or any(map(holding.said_after_a_call, ours)):
        return None
    how = fits.read(ready.turns, _asked(ready)).tongue
    return holding.after_a_call(how, team=goes_by == "team")


def _price_told(
    ready: Prepared, asked: fits.Asked, reply: str, step: closing.Step | None
) -> Outcome:
    """The second time they hear when and why the price is told, and two free times; behind that,
    or where the facts say nothing about it, a person answers."""
    words, _ = _apart(ready, reply, step)
    words = closing.no_question("" if words == OPEN else words)
    line = _after_a_call(ready)
    if line is None:
        return Outcome("handoff", "price", draft=words or None)
    return _and_a_call(ready, f"{words}\n\n{line}".strip())


def _no_price(ready: Prepared, asked: fits.Asked) -> str:
    """That no price stands here, the first time and each time after it."""
    written, count = bool(ready.settings.priced()), price.times(ready.turns)
    if count or asked.told:
        return holding.price_again(asked.tongue, max(count, 1), written=written)
    return holding.no_price(asked.tongue, written=written)


def _and_a_call(ready: Prepared, words: str) -> Outcome:
    """The program's own words, and two free times for a call under them where that fits."""
    talk = ready.talk
    if talk is None or not _may_offer(ready) or len(talk.offered) >= MOST_OFFERS:
        return Outcome("drafted", draft=words)
    if no_calls(ready):
        return Outcome("drafted", draft=words)
    times = talk.times("call", refused=_refused(ready, talk))
    if len(times) < 2:
        return Outcome("drafted", draft=words)
    offer = closing.offer_words("call", times, voice(ready))
    return Outcome(
        "drafted", draft=closing.under(words, offer), step=closing.Step("offer", "call", times)
    )


def _only_a_promise(reply: str) -> bool:
    """ "The team will write to you" and nothing else: no answer to anybody."""
    said = intent.sentences(reply)
    rest = " ".join(one for one in said if not intent.promises(one))
    return len(re.findall(r"[^\W_]+", rest)) < 2 and any(map(intent.promises, said))


def _lets_go(reply: str, asked: fits.Asked) -> str:
    """After a soft no: one or two kind sentences, no list, no question, no figure."""
    words = closing.no_question(reply)
    said = [one for one in intent.sentences(words) if one.strip()]
    if not said or len(said) > 2 or "- " in words or intent.promises(words):
        return holding.let_go(asked.tongue)
    return words


def _by_itself(ready: Prepared, asked: fits.Asked, checked: rules.After) -> Outcome | None:
    """No words of the model may go, and the AI leads: the program's own honest line, so the chat
    goes on. None: a person takes over."""
    said, how = ready.last_in_text or "", asked.tongue
    if checked.reason == "off_topic" or closing.gives_orders(said):
        words = holding.only_here(ready.settings.business_name, how)
        if any(turn.direction == "out" and words in turn.text for turn in ready.turns):
            # "Listen": they go on, and so do we. Anything else is a person's now.
            short = len(said.split()) <= 3 and not intent.asks_something(said)
            return Outcome("drafted", draft=holding.listening(how)) if short else None
        return Outcome("drafted", draft=words)
    if checked.reason != "blocked_reply" and checked.reason not in _ITS_OWN:
        return None
    if HALF in checked.notes:
        return None
    if intent.asks_where_from(said):
        words = holding.number_from(how)
        again = any(words in turn.text for turn in ready.turns if turn.direction == "out")
        return None if again else Outcome("drafted", draft=words)
    if closing.soft_no(said):
        return Outcome("drafted", draft=holding.let_go(how))
    if intent.bad_time(said) and not intent.asks_price(said) and not asked.before:
        return Outcome("drafted", draft=holding.their_story(how))
    ours = [turn.text for turn in ready.turns if turn.direction == "out"]
    if intent.same_again(said) and not any(holding.said_twice(how) in text for text in ours):
        return _and_a_call(ready, holding.said_twice(how))
    if calls_now(ready) and not any(map(price.asks, _theirs(ready))):
        return _and_a_call(ready, holding.at_once(how))
    if _price_again(ready):
        return _price_told(ready, asked, "", None)
    if price.asks(said) and asked.told:
        words = _no_price(ready, asked)
        return None if any(words in text for text in ours) else _and_a_call(ready, words)
    if intent.bargains(said) or _owes_less(ready, ""):
        words = f"{holding.no_discount(how, told=asked.told)} {holding.till_then(how)}"
    elif intent.asks_price(said) and not intent.only_costly(said):
        words = f"{_no_price(ready, asked)} {holding.till_then(how)}"
    elif intent.bad_time(said) and not intent.asks_something(said):
        words = holding.their_story(how)
    elif intent.asks_something(said) or _OR_NOT.search(said):
        if asked.told:
            words = holding.not_here_either(how)
            return None if any(words in text for text in ours) else _and_a_call(ready, words)
        words = holding.not_written(how, again=asked.promised)
    elif closing.asks(said) or rules.wants_time(said) or intent.asks_person(said):
        return None
    else:
        words = holding.heard(how)
    if any(words in text for text in ours):
        return None  # said once already: a person takes over
    return Outcome("drafted", draft=words)


_OR_NOT: Final = re.compile(  # "milega ya nahi"
    r"(?<!\S)(?:or not|(?:ya|ki|ka|kinva) (?:nahi|nhi|nahin)|(?:या|की|का|किंवा) (?:नहीं|"
    r"नाही))(?!\w)",
    re.IGNORECASE,
)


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
    if HALF in checked.notes:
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


def _hesitates(ready: Prepared) -> bool:
    """Not now, first somebody at home, after the wedding, or too costly: no yes and no no."""
    if later(_theirs(ready)):
        return True
    said = ready.last_in_text or ""
    return intent.only_costly(said) and not closing.asks(said) and not ready.auto


def _let_go(ready: Prepared) -> bool:
    """A soft no now, or one just before with nothing asked since: "not now" "when the flats are
    sold"."""
    theirs = [turn.text for turn in ready.turns if turn.direction == "in"]
    return closing.let_go(ready.last_in_text, theirs)


def _small_step(ready: Prepared, talk: closing.Talk) -> bool:
    """Who puts it off gets one small step with a day, once in a chat, where nobody reads it. A
    soft no and "too costly for me" are let go: no day."""
    before = (turn.text for turn in ready.turns if turn.direction == "out")
    return (
        ready.auto
        and talk.may_offer
        and ready.booked is None
        and _hesitates(ready)
        and not _busy(ready)
        and not closing.leaves_it(ready.last_in_text)
        and not _let_go(ready)
        and not no_calls(ready)
        and not talk.offered
        and not any(map(closing.is_small_step, before))
    )


# So often the next step is offered without a sign that they want one.
MOST_OFFERS: Final = 2


def _goal(
    ready: Prepared, talk: closing.Talk, answer: prompt.Answer, asked: fits.Asked
) -> closing.Goal:
    """What this message is for. The model says it; the rules have the last word."""
    if ready.booked is not None or later(_theirs(ready)) or _busy(ready):
        return "none"
    if _small_step(ready, talk):
        return "none"
    if closing.leaves_it(ready.last_in_text) or _let_go(ready):
        return "none"  # "Too costly, leave it"
    if not ready.auto and closing.is_offer(_last_ours(ready)):
        return "none"  # they answer the times: the person who reads it books
    read = any(turn.direction == "out" and closing.is_read_back(turn.text) for turn in ready.turns)
    if answer.step == "agree" and answer.agreed and not read:
        return "agree"
    wants = rules.wants_time(ready.last_in_text) or calls_now(ready)
    points = ready.auto and answer.step == "offer" and closing.points_below(answer.reply)
    if not wants and not points and (asked.gives or asked.pushed):
        # They asked to be given something, or left the last offer alone: no next step now.
        return "ask" if closing.questions(answer.reply) else "none"
    asks = answer.step == "ask" or bool(closing.questions(answer.reply))
    if ready.auto and not wants and len(talk.offered) >= MOST_OFFERS:
        # Twice they left it alone: it is not pushed a third time.
        return "ask" if asks else "none"
    if talk.what == "call" and no_calls(ready):
        return "ask" if asks else "none"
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
        return closing.read_back(answer.agreed, voice(ready))
    if goal == "offer" and talk.may_offer:
        words = closing.no_question(closing.without_own_times(answer.reply, known, talk.now))
        if calls_now(ready):
            # The call is the way to it: nobody "will write" beside two free times.
            said = intent.sentences(words)
            words = "".join(one for one in said if not intent.promises(one)).strip()
        return words or OPEN
    words = answer.reply
    if ready.auto:
        # The time that stands may be said; any other one is the program's to name.
        if talk.planned is not None:
            at = talk.planned[1]
            known = f"{known}\n{when.clock(at)}\n{closing.button(at, 'en')}"
        words = closing.without_own_times(words, known, talk.now, days=False)
    left = later(_theirs(ready)) or _busy(ready)
    if ready.booked is not None or left or _small_step(ready, talk):
        return closing.no_question(words) or OPEN
    return closing.one_question(words)


# Stands for "nothing to say before the offer" until the offer is there.
OPEN: Final = "-"


def _day(at: datetime) -> date:
    return at.astimezone(work_hours.IST).date()


def _refused(ready: Prepared, talk: closing.Talk) -> list[when.Unsuited]:
    """What they said does not suit them, since our last message: it is not offered again."""
    return [one for text in _theirs(ready) for one in when.hear(text, talk.now).refused]


def _with_offer(
    ready: Prepared,
    talk: closing.Talk,
    answer: prompt.Answer,
    checked: rules.After,
    asked: fits.Asked,
) -> tuple[rules.After, closing.Step | None]:
    """The two times, or the one small step, under the words the rules let through."""
    refused = _refused(ready, talk)
    if _small_step(ready, talk):
        theirs = "\n".join(_theirs(ready))
        times = talk.small(closing.back_on(theirs, talk.now), refused)
        if times:
            said = voice(ready)
            words = "" if checked.reply == OPEN else checked.reply
            step = closing.small_words(times[0], said, together=closing.together(theirs))
            return (
                replace(checked, reply=closing.under(words, step)),
                closing.Step("offer", "call", times),
            )
    if _goal(ready, talk, answer, asked) != "offer" or not talk.may_offer:
        words = closing.without_empty_offer(checked.reply)
        checked = replace(checked, reply=words or OPEN)
    if checked.reply == OPEN and _goal(ready, talk, answer, asked) != "offer":
        waits = ready.booked is not None or _price_again(ready)
        return (checked, None) if waits else (rules.After(False, reason="unsure"), None)
    if _goal(ready, talk, answer, asked) != "offer" or not talk.may_offer:
        return checked, None
    said = ready.last_in_text
    heard = when.hear(said, talk.now)
    named = heard.asked
    first = named.at if named is not None and named.exact else None
    day = _day(named.at) if named is not None else None
    at_once = calls_now(ready)
    what: closing.What = "call" if at_once or intent.wants_call(said or "") else talk.what
    seen = [at for one in talk.offered for at in one.times] if named is None else []
    # "Friday is difficult", and then "Friday evening?": that day may be offered again.
    refused = [one for one in refused if one.by_hour or _day(one.at) != day]
    # "5 January 2028" is no day to offer times on: a person writes back.
    far = named is not None and named.at > talk.now + timedelta(days=closing.DAYS)
    times = () if far else talk.times(what, first, day, but=seen, refused=refused)
    if len(times) < 2 and not far:
        times = talk.times(what, first, day, refused=refused)
    words = "" if checked.reply == OPEN else checked.reply
    if len(times) < 2 and refused and not far:
        ask = closing.which_day_words(what, voice(ready))
        if ask not in (_last_ours(ready) or ""):
            return replace(checked, reply=closing.under(words, ask)), None
    if len(times) < 2:
        return (checked, None) if words else (rules.After(False, reason="unsure"), None)
    offer = closing.offer_words(what, times, voice(ready))
    return replace(checked, reply=closing.under(words, offer)), closing.Step("offer", what, times)


def company_used_up(ready: Prepared) -> Outcome:
    """This company's part of the cap is used: a person answers, or the suggestion pauses."""
    settled = decide(ready)
    if settled is not None:
        return settled
    out = Outcome("handoff" if ready.auto else "paused", "budget")
    own = _own_time(ready, ready.talk) if ready.auto and ready.talk is not None else None
    return out if own is None else _with_the_time(ready, own, out)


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


async def prepare_practice(
    db: AsyncSession, row: LeadAiReply, *, now: datetime | None = None
) -> Prepared:
    """One turn of a training chat (``practice``): the talk so far is read from its own rows, and
    the AI answers as it does when nobody reads it first."""
    at = now or datetime.now(UTC)
    ready = await prepare_try(db, row.tenant_id, row.channel, row.sample or "", now=at)
    ready.auto = True
    if row.message_id is None:
        return ready
    before = await practice.rows_of(db, row.tenant_id, row.message_id, before=row.created_at)
    ready.turns = [*practice.turns_of(before, ready.settings), *ready.turns]
    if ready.talk is not None:
        last = before[-1] if before else None
        offered = practice.offered(before, ready.talk)
        if not offered and last is not None and last.outcome == "drafted":
            # Times they named, or the small step: they stand in our words.
            read = closing.read_offer(last.draft, last.created_at)
            offered = (read,) if read is not None else ()
        ready.talk = replace(ready.talk, asked=_questions_asked(ready.turns), offered=offered)
    return ready


async def prepare_row(db: AsyncSession, row: LeadAiReply, *, now: datetime) -> Prepared | None:
    """The reply a queued row asks for, read again (None: the lead has left)."""
    if row.mode == "try":
        if not row.sample:
            return None
        if row.message_id is not None:
            return await prepare_practice(db, row, now=now)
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


def asked_to_stop(channel: str) -> str:
    """As their history keeps it: a stop said on Instagram is kept for WhatsApp too."""
    return f"They asked to stop on {gate.CHANNEL_WORDS.get(channel, channel)} (AI replies)"


async def record_stop(db: AsyncSession, lead: Lead, row: LeadAiReply, now: datetime) -> bool:
    """They said STOP in this message: their recorded no, where every automatic message looks
    (``gate``). False: they said yes since, or it was none, or nobody can say which came first,
    and the row says no stop any more."""
    desk = system_desk(db, lead, now)
    if await gate.settle_stop(desk, lead, row.channel, asked_to_stop(row.channel), row.message_id):
        return True
    calls = row.reason == "call_only"
    row.outcome = "handoff"  # while it says a stop, it is one for whoever looks
    await db.flush()
    waits = (await gate.turn(db, lead, row.channel, now)).newest_id == row.message_id
    if calls:
        row.outcome, row.reason = "handoff", "human"  # the call is still wanted
    elif waits or await gate.holds(db, lead, row.message_id):
        row.outcome, row.reason = "handoff", brain.MAY_STOP
    else:
        row.outcome, row.reason = "failed", "superseded"
    return False


async def record_word(db: AsyncSession, row: LeadAiReply, result: Outcome, now: datetime) -> None:
    """What the reading of this message says about writing to them, kept on the lead at once: a
    stop, or that nobody is sure and what is automatic rests."""
    if row.lead_id is None or not (result.outcome == "opted_out" or result.rests):
        return
    lead = await db.get(Lead, row.lead_id, with_for_update=True)
    if lead is None:
        return
    if result.outcome == "opted_out":
        await record_stop(db, lead, row, now)
    elif (await gate.turn(db, lead, row.channel, now)).newest_id == row.message_id:
        # Had they written something else meanwhile, that would have lifted it.
        await gate.rest(db, lead, row.channel, row.message_id, now=now)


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
    for saved in (
        await db.scalars(select(LeadDeskSettings).where(open_company(LeadDeskSettings.tenant_id)))
    ).all():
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
                        purposes.sales(saved.tenant_id),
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
    if turn.newest_id is None or turn.why == "opt_out" or turn.rests:
        return None
    settings, _ = await _read(db, lead.tenant_id, lead)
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
    if lead is None or lead.tenant_id != desk.tenant_id or not await desk.may_open(lead):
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
    for row in (
        await db.scalars(select(LeadDeskSettings).where(open_company(LeadDeskSettings.tenant_id)))
    ).all():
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
    for row in (
        await db.scalars(select(LeadDeskSettings).where(open_company(LeadDeskSettings.tenant_id)))
    ).all():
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
    for row in (
        await db.scalars(select(LeadDeskSettings).where(open_company(LeadDeskSettings.tenant_id)))
    ).all():
        settings = rules.read(row.config or {})
        if settings.mode != "auto" or settings.has_profile:
            continue
        for query in (_WAITING_WHATSAPP, _WAITING_SOCIAL):
            if await _found(db, query, row.tenant_id, settings, since=now - AUTO_WITHIN):
                out.append(row.tenant_id)
                break
    return out


async def close_stale(db: AsyncSession, *, now: datetime) -> int:
    """Automatic answers still not written after ten minutes go to a person, those without
    budget a little earlier: never a late answer, not even once there is budget again."""
    done = await db.execute(
        update(LeadAiReply)
        .where(
            LeadAiReply.mode == "auto",
            or_(
                and_(
                    LeadAiReply.outcome.in_(("queued", "waiting")),
                    LeadAiReply.created_at < now - AUTO_WITHIN,
                ),
                # Early enough for the line that tells them a person will write.
                and_(
                    LeadAiReply.outcome == "waiting",
                    LeadAiReply.created_at < now - BUDGET_WITHIN,
                ),
            ),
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
