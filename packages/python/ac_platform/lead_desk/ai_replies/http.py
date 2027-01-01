"""AI reply routes for the Sales XRay CRM (/v1/lead-desk).

- ``/ai-replies/training...``: teaching the AI, question by question (``training_http``), and
  in a training chat (``practice_http``);
- ``/ai-replies/settings``: off, suggest or auto, the channels, price answers, and the
  business profile the AI answers from (owners and admins).
- ``/leads/{id}/ai``: this lead's AI state (mode, channels, recent hand-offs, and whose chat
  it is on each channel); ``/leads/{id}/ai-turn``: "Take over" and "Give to AI";
  ``/leads/{id}/chat-answer``: one tap on what waits, checked again here.
- ``/chats/here``: where a person is in the app, and which chats need them.
- ``/leads/{id}/ai-draft``: ask for a draft (suggest). What the rules settle comes back
  at once; anything else is queued for the AI replies runner, and
  ``/leads/{id}/ai-draft/{reply_id}`` says when the draft is ready, or why a person
  should answer instead.
- ``/ai-replies/try``: "Try it" (owners and admins): a draft for a sample message the
  business types, from its profile, never sent; ``/ai-replies/try/{reply_id}`` says
  when it is ready.

Nothing is drafted while Admin has AI replies switched off for this environment, or
while its cap is reached (suggestions pause). Same workspace rule as the CRM's own
routes. No price or cost is shown to anyone here; each reply's model, tokens and cost
are kept for Admin (``lead_desk_ai_replies``).
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.conversation_intelligence.sales_xray_tenants import SALES_XRAY_MEMBER_ROLES
from ac_platform.http.auth import require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import chat_push
from ac_platform.lead_desk.ai_replies import (
    admin_settings,
    answers,
    brain,
    closing,
    gate,
    here,
    intent,
    memory_http,
    offers,
    practice,
    practice_http,
    rules,
    runner,
    service,
    training,
    training_http,
    turns,
    wake,
)
from ac_platform.lead_desk.ai_replies.turns import (
    EndedView,
    FollowUpView,
    MeanwhileView,
    OfferView,
    OwedView,
    ReadyView,
    TurnView,
)
from ac_platform.lead_desk.chats import typing
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.say import switch as say_switch
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer, person_name
from ac_platform.lead_desk.whatsapp import things
from ac_platform.tenancy.models import Membership, Organisation
from ac_platform.tenancy.roles import can

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
NO_STORE = {"Cache-Control": "no-store"}
WORDS: dict[str, str] = {
    "not_interested": "They said they don't need this.",
    "human": "They asked for a person.",
    "complaint": "It sounds like a complaint.",
    "payment": "They wrote about a payment.",
    "price": "They're asking about price.",
    "discount": "They want a better price.",
    "unsure": "The answer isn't in your business profile.",
    "off_topic": "It isn't about your business.",
    "opt_out": "They asked to stop messages. Nothing automatic goes to them now.",
    "call_only": "They want a call, not messages. Nothing automatic goes to them now.",
    "may_stop": "They may want no more messages. Read it first.",
    "not_text": "They sent something other than words.",
    "window": "It's more than 24 hours since their last message.",
    "no_profile": "Teach the AI first: Settings → AI replies.",
    "blocked_reply": "The draft said something your profile doesn't, so it wasn't used.",
    "repeated": "They sent the same words three times.",
    "late": "Their message waited too long for AI.",
    "chat_cap": "AI wrote enough in this chat today.",
    "budget": "AI replies are paused for now.",
    "off": "AI replies are switched off for now.",
    "failed": "The AI couldn't answer just now.",
    "child": "They may be under eighteen.",
    "private": "It's about health or the law.",
    "papers": "It's about ID papers.",
    "close": "Ready to close: they said yes to what they want.",
    "time": "They want to agree on a time.",
    "contract": "They ask about a contract or an agreement.",
    "guarantee": "They want a promise. Only you can give one.",
    "switched": "AI answers were switched off.",
    brain.THANKS: "They only said thanks or ok. No reply is needed.",
}
DraftStatus = Literal["queued", "drafted", "handoff", "paused", "failed"]
_STATUS: dict[str, DraftStatus] = {
    "queued": "queued",
    "waiting": "queued",
    "drafted": "drafted",
    "sent": "drafted",
    "handoff": "handoff",
    "opted_out": "handoff",
    "paused": "paused",
    "failed": "failed",
}


class _Command(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True, str_strip_whitespace=True)


Channel = Literal["whatsapp", "messenger", "instagram"]
_ALL_CHANNELS: list[Channel] = ["whatsapp", "messenger", "instagram"]


class Faq(_Command):
    question: str = Field(max_length=300)
    answer: str = Field(max_length=1000)


class AiSettingsCommand(_Command):
    mode: Literal["off", "suggest", "auto"] = "suggest"
    channels: list[Channel] = Field(default_factory=lambda: _ALL_CHANNELS.copy())
    quote_prices: bool = Field(default=False, alias="quotePrices")
    business_name: str = Field(default="", alias="businessName", max_length=200)
    about: str = Field(default="", max_length=rules.MAX_TEXT)
    offerings: str = Field(default="", max_length=rules.MAX_TEXT)
    faqs: list[Faq] = Field(default_factory=list, max_length=rules.MAX_FAQS)
    # The questions this page opened with: an answer added from the shelf (``things.answer``)
    # since then stays.
    faqs_were: list[Faq] | None = Field(default=None, alias="faqsWere", max_length=rules.MAX_FAQS)
    notes: str = Field(default="", max_length=rules.MAX_TEXT)
    # After how many minutes the AI answers again when nobody does: in work hours, and
    # outside them. An older page sends none, and they stay as they are.
    back_in: int | None = Field(default=None, alias="backIn", ge=1, le=60)
    back_out: int | None = Field(default=None, alias="backOut", ge=1, le=60)
    # How far the AI may go. An older page sends none, and it stays as it is.
    reach: rules.Reach | None = None


class AiSettingsView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    mode: str
    channels: list[str]
    quote_prices: bool = Field(alias="quotePrices")
    business_name: str = Field(alias="businessName")
    about: str
    offerings: str
    faqs: list[Faq]
    notes: str
    back_in: int = Field(alias="backIn")
    back_out: int = Field(alias="backOut")
    reach: rules.Reach
    ready: bool
    available: bool  # switched on in Admin for this environment
    paused: bool  # at Admin's cap: no suggestions until it is raised


class HandoffView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    channel: str
    reason: str
    at: datetime


class LeadAiView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    turns: dict[str, TurnView] = Field(default_factory=dict)
    # The answer that stands ready, by channel; a follow-up they asked for; what the AI did
    # since this person was last here.
    ready_now: dict[str, ReadyView] = Field(default_factory=dict, alias="readyNow")
    # The same with what goes along (a thing, buttons). An answer that says little without its
    # thing stands here only, so that no older page sends the words alone.
    offers: dict[str, OfferView] = Field(default_factory=dict)
    follow_up: dict[str, FollowUpView] = Field(default_factory=dict, alias="followUp")
    # An answer we promised, beside a follow-up that stays.
    owed: dict[str, OwedView] = Field(default_factory=dict)
    meanwhile: dict[str, MeanwhileView] = Field(default_factory=dict)
    # Where the AI looked at the newest message and wrote no draft.
    ended: dict[str, EndedView] = Field(default_factory=dict)
    mode: str
    channels: list[str]
    ready: bool
    available: bool
    paused: bool
    handoffs: list[HandoffView]
    # This person may teach the AI what it did not know here (``training``).
    can_teach: bool = Field(default=False, alias="canTeach")
    # Only where the owner switched "What do I say?" on (say/switch.py).
    say: bool | None = Field(default=None, exclude_if=lambda v: v is None)


class DraftCommand(_Command):
    channel: Channel
    account_id: UUID | None = Field(default=None, alias="accountId")
    # This page shows what goes along with a draft.
    things: bool = False


class TurnCommand(_Command):
    """ "Take over" (person) and "Give to AI" (ai); ``keep``: the AI never comes back here by
    itself."""

    channel: Channel
    who: Literal["ai", "person"]
    keep: bool = False
    # The newest message on their screen; without it nothing that rests is lifted.
    message_id: UUID | None = Field(default=None, alias="messageId")


class AnswerCommand(_Command):
    """One tap on what waits, from the chat, the list or a notice. ``messageId`` is the newest
    message it was shown for: when they wrote again since, nothing is done. For "put_away" it is
    our own message that promised an answer."""

    channel: Channel
    # "go_on": they may be written to all the same, so what is automatic goes again.
    what: Literal["send_ready", "let_ai", "mine", "keep", "done", "put_away", "go_on"]
    message_id: UUID | None = Field(default=None, alias="messageId")
    # Which wish for no more messages the screen showed, for "go_on" (``TurnView.held``).
    held: datetime | None = None
    # The answer that was read, for "send_ready": another one may stand there by now.
    text: str | None = Field(default=None, max_length=4096)


class HereCommand(_Command):
    """Where this person is in the app now; said while it is open, never kept for long."""

    front: bool
    lead_id: UUID | None = Field(default=None, alias="leadId")
    channel: Channel | None = None
    doing: here.Doing | None = None
    on_call: bool | None = Field(default=None, alias="onCall")
    # Which of their screens says it: one that only stands open never ends the typing on another.
    device: str | None = Field(default=None, min_length=1, max_length=40)


class HereView(BaseModel):
    """``turn`` changes when the open chat's line has something new; ``alerts``: the chats
    that need this person, for the line on top while they are elsewhere in the app."""

    turn: str | None = None
    alerts: list[chat_push.InApp] = Field(default_factory=list)


class TryCommand(_Command):
    message: str = Field(min_length=1, max_length=500)
    channel: Channel = "whatsapp"


class DraftView(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    reply_id: UUID = Field(alias="replyId")
    status: DraftStatus
    draft: str | None = None
    handoff: bool  # a person should answer (or no draft is coming)
    reason: str | None = None
    words: str
    offer: OfferView | None = None
    # Nothing was asked now: this is what the AI found about the message before.
    earlier: bool = False
    # "Try it" only: in Auto this answer would go by itself; False: a person would send it.
    alone: bool | None = None
    # The training chat only: what the customer reads where a person has to answer.
    told: str | None = None


def _alone(row: LeadAiReply, value: rules.Settings) -> bool | None:
    """The same check as ``service.think`` makes in Auto: a price goes only as it is written."""
    if row.mode != "try" or row.outcome != "drafted" or not row.draft:
        return None
    asked = row.sample or ""
    if not intent.asks_price(asked) and not intent.money(row.draft):
        return True
    return (
        value.leads
        and value.quote_prices
        and bool(intent.money(row.draft))
        and closing.price_as_written(row.draft, value.priced(), [asked])
    )


def _why(status: DraftStatus, reason: str | None) -> str:
    if status == "failed":
        return WORDS["failed"]
    if status == "paused":
        if reason == service.CHAT_CAP:
            return f"{WORDS[service.CHAT_CAP]} Tap Suggest for one more."
        return WORDS["off" if reason == "off" else "budget"]
    return WORDS.get(reason or "", WORDS["unsure"]) if status == "handoff" else ""


def ended_view(row: LeadAiReply | None) -> EndedView | None:
    status = _STATUS.get(row.outcome) if row is not None else None
    if row is None or row.message_id is None or status in (None, "queued", "drafted"):
        return None
    return EndedView(
        message_id=row.message_id, status=status, reason=row.reason, words=_why(status, row.reason)
    )


def draft_view(
    row: LeadAiReply,
    *,
    enabled: bool,
    shown: offers.Shown | None = None,
    gone: bool = False,
    earlier: bool = False,
) -> DraftView:
    """``shown``: what goes along with it; ``gone``: that isn't ready any more, and the words
    speak of it."""
    status = _STATUS.get(row.outcome, "failed")
    reason = row.reason
    if gone and status == "drafted":
        status, reason = "handoff", "blocked_reply"
    if status == "queued" and not enabled:
        status, reason = "paused", "off"
    return DraftView(
        reply_id=row.id,
        status=status,
        draft=row.draft if status == "drafted" else None,
        handoff=status not in ("queued", "drafted"),
        reason=None if status in ("queued", "drafted") else reason,
        words=_why(status, reason),
        earlier=earlier,
        offer=turns.offer_view(row.message_id, row.draft, True, shown)
        if status == "drafted"
        and row.message_id is not None
        and row.draft
        and shown is not None
        and (shown.thing or shown.buttons)
        else None,
    )


async def along(desk: LeadDesk, row: LeadAiReply) -> tuple[offers.Shown | None, bool]:
    """What goes along with this draft as the shelf has it now; True: it is gone, or the draft
    was written with an answer of the founder that may not be told any more."""
    if row.outcome == "drafted" and not await service.still_told(
        desk.db, desk.tenant_id, row.sample
    ):
        return None, True
    offer = offers.load(row.sample)
    if not offer or row.outcome != "drafted" or row.channel != "whatsapp":
        return None, False
    asked = await desk.db.get(LeadWhatsAppMessage, row.message_id) if row.message_id else None
    shown = offers.shown(
        offer, await things.shelf(desk, offer.thing), asked.body if asked else None
    )
    return shown, shown is None


def install_ai_replies_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk", tags=["lead-desk"])
    settings = ctx.settings
    read_actor = getattr(ctx.require_actor, "read_only", ctx.require_actor)

    def same_host(request: Request) -> None:
        if not settings.is_sales_xray_host(request.url.hostname):
            raise HTTPException(404, "Leads are unavailable here.", headers=NO_STORE)

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[LeadDesk]:
        response.headers.update(PRIVATE)
        same_host(request)
        if write:
            try:
                require_safe_origin(request, settings)
            except DomainError:
                raise HTTPException(
                    403, "Use this Sales XRay page to continue.", headers=PRIVATE
                ) from None
        try:
            async with asynccontextmanager(ctx.require_actor if write else read_actor)(
                request
            ) as auth:
                actor = auth.resolved.actor
                tenant_id = actor.tenant_id
                if (
                    tenant_id is None
                    or tenant_id == settings.operations_tenant_id
                    or tenant_id == settings.public_learner_tenant_id
                ):
                    raise HTTPException(
                        403, "Leads work inside an organisation workspace.", headers=PRIVATE
                    )
                row = (
                    await auth.database.execute(
                        select(Membership.role, Person)
                        .join(Person, Person.id == Membership.person_id)
                        .where(
                            Membership.tenant_id == tenant_id,
                            Membership.person_id == actor.person_id,
                            Membership.status == "active",
                            Membership.ended_at.is_(None),
                            Membership.role.in_(SALES_XRAY_MEMBER_ROLES),
                        )
                    )
                ).first()
                organisation = await auth.database.scalar(
                    select(Organisation.tenant_id).where(Organisation.tenant_id == tenant_id)
                )
                if row is None or organisation is None:
                    raise HTTPException(
                        403, "Leads work inside an organisation workspace.", headers=PRIVATE
                    )
                yield LeadDesk(
                    auth.database,
                    Viewer(
                        person_id=actor.person_id,
                        tenant_id=tenant_id,
                        role=row[0],
                        name=person_name(row[1]),
                    ),
                )
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None
        except DomainError:
            raise HTTPException(401, "Sign in to see your leads.", headers=PRIVATE) from None

    async def switch(db: AsyncSession, tenant_id: UUID) -> tuple[bool, bool]:
        """Admin's switch for this environment, and whether its cap, or this company's part
        of it, is reached."""
        config, _ = await admin_settings.read(db)
        if not config["enabled"]:
            return False, False
        now = datetime.now(UTC)
        return True, await admin_settings.capped(
            db, config, now
        ) or await admin_settings.company_capped(db, config, now, tenant_id)

    def settings_view(value: rules.Settings, available: bool, paused: bool) -> AiSettingsView:
        return AiSettingsView(
            mode=value.mode,
            channels=list(value.channels),
            quote_prices=value.quote_prices,
            business_name=value.business_name,
            about=value.about,
            offerings=value.offerings,
            faqs=[Faq(question=q, answer=a) for q, a in value.faqs],
            notes=value.notes,
            back_in=value.back_in,
            back_out=value.back_out,
            reach=value.reach,
            ready=value.has_profile,
            available=available,
            paused=paused,
        )

    @router.get("/ai-replies/settings", response_model=AiSettingsView, response_model_by_alias=True)
    async def ai_settings(request: Request, response: Response) -> AiSettingsView:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
            return settings_view(
                rules.read((row.config if row else None) or {}),
                *await switch(desk.db, desk.tenant_id),
            )

    @router.put("/ai-replies/settings", response_model=AiSettingsView, response_model_by_alias=True)
    async def save_ai_settings(
        command: AiSettingsCommand, request: Request, response: Response
    ) -> AiSettingsView:
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
            before = rules.read((row.config if row else None) or {})
            faqs = tuple((faq.question, faq.answer) for faq in command.faqs)
            faqs = tuple(one for one in faqs if all(one))
            if command.faqs_were is not None:
                were = tuple((faq.question, faq.answer) for faq in command.faqs_were)
                faqs = things.merged(before.faqs, were, faqs)
            value = replace(
                before,
                mode=command.mode,
                channels=tuple(dict.fromkeys(command.channels)),
                quote_prices=command.quote_prices,
                business_name=command.business_name,
                about=command.about,
                offerings=command.offerings,
                faqs=faqs,
                notes=command.notes,
                back_in=command.back_in or before.back_in,
                back_out=command.back_out or before.back_out,
                reach=command.reach or before.reach,
            )
            if row is None:
                row = LeadDeskSettings(
                    tenant_id=desk.tenant_id,
                    revision=1,
                    config={},
                    updated_by_person_id=None,
                    updated_at=desk.now,
                )
                desk.db.add(row)
            # Its own part of the settings: the team settings form's revision stays.
            row.config = training.moved(
                row.config or {}, {**(row.config or {}), rules.KEY: rules.as_config(value)}
            )
            await desk.db.flush()
            return settings_view(value, *await switch(desk.db, desk.tenant_id))

    async def lead_view(desk: LeadDesk, lead: Lead) -> LeadAiView:
        row = await desk.db.get(LeadDeskSettings, desk.tenant_id)
        value = service.settings_for((row.config if row else None) or {}, lead)
        handoffs = await service.recent_handoffs(desk.db, lead.id, now=desk.now)
        available, paused = await switch(desk.db, desk.tenant_id)
        now = desk.now
        stands = await brain.read(desk.db, desk.tenant_id, [lead], now)
        for channel in value.channels:
            if (lead.id, channel) not in stands:
                stands[(lead.id, channel)] = await gate.turn(desk.db, lead, channel, now)
        seen = await turns.views(desk.db, stands, desk.viewer.person_id)
        ready: dict[str, ReadyView] = {}
        along_with: dict[str, OfferView] = {}
        plans: dict[str, FollowUpView] = {}
        owed: dict[str, OwedView] = {}
        away: dict[str, MeanwhileView] = {}
        over: dict[str, EndedView] = {}
        for (_, channel), turn in stands.items():
            if available and turn.state in ("person", "waiting_for_person"):
                found = await service.ready_now(desk.db, lead, channel, turn, now=now)
                if found is not None and found.shown is not None:
                    along_with[channel] = turns.offer_view(
                        found.message_id, found.text, found.by_ai, found.shown
                    )
                if found is not None and found.alone:
                    ready[channel] = ReadyView(
                        message_id=found.message_id, text=found.text, by_ai=found.by_ai
                    )
                last = ended_view(await service.ended(desk.db, channel, turn.newest_id))
                if last is not None:
                    over[channel] = last
            plan, promise = await turns.follow_ups(desk.db, lead, channel, now)
            if plan is not None:
                plans[channel] = plan
            if promise is not None:
                owed[channel] = promise
            did = await turns.meanwhile(desk.db, lead, channel, desk.viewer.person_id, now)
            if did is not None:
                away[channel] = did
        return LeadAiView(
            turns={channel: shown for (_, channel), shown in seen.items()},
            ready_now=ready,
            offers=along_with,
            follow_up=plans,
            owed=owed,
            meanwhile=away,
            ended=over,
            mode=value.mode,
            channels=list(value.channels),
            ready=value.has_profile,
            available=available,
            paused=paused,
            can_teach=available and can(desk.viewer.role, "org.manage"),
            say=True if (await say_switch.rule(desk)).on else None,
            handoffs=[
                HandoffView(
                    channel=item.channel, reason=item.reason or "unsure", at=item.created_at
                )
                for item in handoffs
            ],
        )

    @router.get("/leads/{lead_id}/ai", response_model=LeadAiView, response_model_by_alias=True)
    async def lead_ai(lead_id: UUID, request: Request, response: Response) -> LeadAiView:
        async with desk_for(request, response) as desk:
            return await lead_view(desk, await service.lead_for(desk, lead_id))

    @router.post(
        "/leads/{lead_id}/ai-turn", response_model=LeadAiView, response_model_by_alias=True
    )
    async def lead_ai_turn(
        lead_id: UUID, command: TurnCommand, request: Request, response: Response
    ) -> LeadAiView:
        """Take the chat over from the AI, or give it to the AI: a line in the history."""
        async with desk_for(request, response, write=True) as desk:
            lead = await service.lead_for(desk, lead_id)
            await gate.hand(
                desk,
                lead,
                command.channel,
                command.who,
                keep=command.keep,
                seen_id=command.message_id,
            )
            shown = await lead_view(desk, lead)
        if command.who == "ai":
            wake.nudge(new=False)  # an answer put aside is asked for now
        return shown

    @router.post(
        "/leads/{lead_id}/chat-answer", response_model=LeadAiView, response_model_by_alias=True
    )
    async def chat_answer(
        lead_id: UUID, command: AnswerCommand, request: Request, response: Response
    ) -> LeadAiView | JSONResponse:
        """One tap on what waits. Checked again here, under the lead's lock: a tap that comes
        late, twice or from a second phone never sends something old or a second answer."""
        async with desk_for(request, response, write=True) as desk:
            lead = await service.lead_for(desk, lead_id)
            channel = command.channel
            if command.what == "put_away":
                if command.message_id is None:
                    raise DeskError(409, "Open the chat and look again.")
                await turns.put_away(desk, lead, channel, command.message_id)
                return await lead_view(desk, lead)
            if command.what == "go_on":
                await gate.go_on(
                    desk, lead, channel, message_id=command.message_id, held=command.held
                )
                return await lead_view(desk, lead)
            turn = await gate.fresh(desk, lead, channel)
            named = command.message_id is not None or command.what == "done"
            if named and turn.newest_id != command.message_id:
                raise DeskError(
                    409,
                    gate.WROTE_AGAIN
                    if turn.newest_id is not None
                    else "Somebody answered them already.",
                )
            if command.what == "done":
                await gate.done(desk, lead, channel)
            elif command.what == "keep":
                await gate.hand(desk, lead, channel, "person", keep=True)
            elif command.what == "mine":
                await gate.mine(desk, lead, channel)
            elif command.what == "let_ai":
                if turn.newest_id is not None and turn.why in brain.ONLY_A_PERSON:
                    raise DeskError(409, "Only a person can answer this one.")
                await gate.hand(desk, lead, channel, "ai", seen_id=command.message_id)
            else:
                if command.message_id is None or command.text is None:
                    raise DeskError(409, "Open the chat and read the answer first.")
                refused = await answers.send_ready(desk, lead, channel, turn, read=command.text)
                if refused is not None:
                    # It stays in the chat as not sent; the tap hears why.
                    return JSONResponse({"detail": refused}, 409, headers=PRIVATE)
            shown = await lead_view(desk, lead)
        if command.what == "let_ai":
            wake.nudge(new=False)
        return shown

    @router.post("/chats/here", response_model=HereView, response_model_by_alias=True)
    async def chats_here(
        command: HereCommand, request: Request, response: Response, tasks: BackgroundTasks
    ) -> HereView:
        """The app says every twenty seconds while it is in front (and once when it goes away)
        where this person is; the answer says what needs them."""
        async with desk_for(request, response, write=True) as desk:
            me, now = desk.viewer.person_id, desk.now
            _, config = await desk.settings()
            lead = await desk.db.get(Lead, command.lead_id) if command.lead_id else None
            own = lead is not None and (desk.viewer.can_manage or lead.owner_person_id == me)
            if lead is not None and (
                lead.tenant_id != desk.tenant_id or not own or not await desk.may_open(lead)
            ):
                lead = None
            channel = command.channel if lead is not None else None
            stood = None
            if lead is not None and channel is not None and command.front:
                stood = await turns.stamp(
                    desk.db, await gate.turn(desk.db, lead, channel, now), channel
                )
            alerts = await chat_push.in_app(desk, config, now) if command.front else []
            signs = here.read(config)
            seen = None
            if (
                lead is not None
                and channel == "whatsapp"
                and command.front
                and command.doing == "typing"
                and typing.due(here.shown(signs, lead.id, channel), now)
            ):
                seen = await typing.by_person(desk.db, lead, now)
            await here.say(
                desk.db,
                desk.tenant_id,
                me,
                signs.get(me),
                now,
                front=command.front,
                lead_id=lead.id if lead is not None else None,
                channel=channel,
                doing=command.doing,
                call=command.on_call,
                device=command.device,
                shown=now if seen is not None else None,
            )
        if seen is not None:
            # After the answer and the database: Meta may be slow.
            tasks.add_task(typing.show, seen)
        return HereView(turn=stood, alerts=alerts)

    @router.post(
        "/leads/{lead_id}/ai-draft", response_model=DraftView, response_model_by_alias=True
    )
    async def lead_ai_draft(
        lead_id: UUID, command: DraftCommand, request: Request, response: Response
    ) -> DraftView:
        """Ask for a draft: settled by the rules at once, or queued for the runner."""
        async with desk_for(request, response, write=True) as desk:
            lead = await service.lead_for(desk, lead_id)
            available, paused = await switch(desk.db, desk.tenant_id)
            if not available:
                raise DeskError(409, "AI replies are switched off for now.")
            ready = await service.prepare(
                desk.db, lead, command.channel, account_id=command.account_id, now=desk.now
            )
            if ready.settings.mode == "off":
                raise DeskError(409, "AI replies are off. A manager turns them on in Settings.")
            if command.channel not in ready.settings.channels:
                raise DeskError(409, "AI replies are off for this channel.")
            if not command.things:
                ready.shelf = None
            again = await service.drafted_before(desk.db, ready.channel, ready.last_in_id)
            settled = None if again else await service.ready_draft(desk.db, ready)
            settled = settled or service.decide(ready)
            earlier = None if settled else await service.found_before(desk.db, ready)
            settled = settled or earlier
            if settled is None and paused:
                settled = service.Outcome("paused", "budget")
            row = service.audit(
                ready,
                settled or service.Outcome("queued"),
                mode="suggest",
                now=desk.now,
                by=desk.viewer.person_id,
            )
            if settled is not None:
                row.settled_at = desk.now
            elif command.things:
                row.sample = "{}"  # the runner may put something along with it
            desk.db.add(row)
            if row.outcome == "opted_out":
                await service.record_stop(desk.db, lead, row, desk.now)
            await desk.db.flush()
            shown, gone = await along(desk, row)
            return draft_view(
                row, enabled=True, shown=shown, gone=gone, earlier=earlier is not None
            )

    @router.get(
        "/leads/{lead_id}/ai-draft/{reply_id}",
        response_model=DraftView,
        response_model_by_alias=True,
    )
    async def lead_ai_draft_status(
        lead_id: UUID, reply_id: UUID, request: Request, response: Response
    ) -> DraftView:
        """Whether the draft is ready yet (the web asks every couple of seconds)."""
        async with desk_for(request, response) as desk:
            lead = await service.lead_for(desk, lead_id)
            row = await desk.db.get(LeadAiReply, reply_id)
            if (
                row is None
                or row.tenant_id != desk.tenant_id
                or row.lead_id != lead.id
                or row.mode != "suggest"
            ):
                raise DeskError(404, "That draft isn't here.")
            available, _ = await switch(desk.db, desk.tenant_id)
            shown, gone = await along(desk, row)
            return draft_view(row, enabled=available, shown=shown, gone=gone)

    @router.post("/ai-replies/try", response_model=DraftView, response_model_by_alias=True)
    async def ai_try(command: TryCommand, request: Request, response: Response) -> DraftView:
        """Try it: the reply the AI would draft for this message. Nothing is sent."""
        async with desk_for(request, response, write=True) as desk:
            desk._require_manager()
            available, paused = await switch(desk.db, desk.tenant_id)
            if not available:
                raise DeskError(409, "AI replies are switched off for now.")
            ready = await service.prepare_try(
                desk.db, desk.tenant_id, command.channel, command.message
            )
            settled = service.decide(ready)
            if settled is not None and settled.outcome == "opted_out":
                settled = service.Outcome("handoff", settled.reason)  # a sample records no stop
            if settled is None and paused:
                settled = service.Outcome("paused", "budget")
            row = service.audit(
                ready,
                settled or service.Outcome("queued"),
                mode="try",
                now=desk.now,
                by=desk.viewer.person_id,
            )
            row.sample = command.message
            if settled is not None:
                row.settled_at = desk.now
            desk.db.add(row)
            await desk.db.flush()
            return draft_view(row, enabled=True)

    @router.get(
        "/ai-replies/try/{reply_id}", response_model=DraftView, response_model_by_alias=True
    )
    async def ai_try_status(reply_id: UUID, request: Request, response: Response) -> DraftView:
        async with desk_for(request, response) as desk:
            desk._require_manager()
            row = await desk.db.get(LeadAiReply, reply_id)
            if row is None or row.tenant_id != desk.tenant_id or row.mode != "try":
                raise DeskError(404, "That try isn't here.")
            available, _ = await switch(desk.db, desk.tenant_id)
            value = rules.read((await desk.settings())[1])
            shown = draft_view(row, enabled=available)
            if row.message_id is not None:  # a turn of the training chat
                told = (
                    practice.told(row, value) if row.outcome in ("handoff", "opted_out") else None
                )
                return shown.model_copy(update={"told": told})
            return shown.model_copy(update={"alone": _alone(row, value)})

    training_http.add_training_routes(router, desk_for, switch)
    practice_http.add_practice_routes(router, desk_for, switch)
    memory_http.add_memory_routes(router, desk_for)
    application.include_router(router)
    runner.attach(
        application,
        ctx.sessions,
        settings.environment,
        storage_root=settings.sales_xray_storage_root,
    )
