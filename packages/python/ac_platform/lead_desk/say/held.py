"""A message a person wrote waits before it goes when it names a price, a day or a promise
that differs from the founder's approved answer. By rule alone, never by AI: what can't be
read is let go, and a price the founder allowed for this lead passes.

The words of a hold name what the seller wrote and what is approved, nothing else. The founder's
own-only answers never come in here (``known``), so a hold can't say one or hint at one: a price
just under the approved one and one far below it are held in the same words.

Messages that go by themselves (replies, campaigns, reminders) aren't a person's and stay as
they are. Only the owner sends one as it is."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from fastapi import HTTPException
from pydantic import Field
from sqlalchemy import select

from ac_platform.audit.service import AuditRepository
from ac_platform.identity.models import Person
from ac_platform.lead_desk.contracts import Command, Model
from ac_platform.lead_desk.models import (
    Lead,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.products import catalogue, wants
from ac_platform.lead_desk.say import known as facts
from ac_platform.lead_desk.say import prices, switch
from ac_platform.lead_desk.say.check import MOST, Mark, check, rupees, wrong
from ac_platform.lead_desk.say.say import last_words

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

HEADERS: Final = {
    "Cache-Control": "private, no-store",
    "Vary": "Cookie",
    "X-Message-Held": "1",
}
#: Reads what goes beside the typed words, only where a hold is on.
Beside = Callable[[], Awaitable[Sequence[str | None]]]
SAID_MOST: Final = 90
ANSWER_MOST: Final = 220


class Offer(Model):
    """What a message offers beside its words: so many of a product, at this price for one."""

    product_id: str = Field(max_length=40)
    version_id: str | None = Field(default=None, max_length=40)
    pieces: int = Field(ge=1)
    each: int | None = None


class CheckWords(Command):
    words: str = Field(min_length=1, max_length=MOST)


class Checked(Model):
    #: Why it waits, or nothing.
    held: str | None = None
    #: The owner may send it as it is.
    can_go: bool = False


def _short(text: str, most: int) -> str:
    line = " ".join(text.split())
    return line if len(line) <= most else f"{line[: most - 1].rstrip()}…"


def words_of(marks: Sequence[Mark]) -> str:
    """ "You wrote “₹175 each”. Approved: ₹199 each." for the first two of them."""
    said = []
    for mark in marks[:2]:
        right = mark.should or (mark.sources[0].answer if mark.sources else "")
        line = f"You wrote “{_short(mark.said, SAID_MOST)}”."
        said.append(
            f"{line} Approved: {_short(right, ANSWER_MOST).rstrip('.')}." if right else line
        )
    return " ".join(said)


def _without_links(lead: Lead, text: str) -> str:
    """The words the app writes over a payment link of this lead's are the app's own."""
    from ac_platform.lead_desk.razorpay.links import message

    for one in wants.links(lead.payload):
        if url := str(one.get("url") or ""):
            text = text.replace(message(str(one.get("words") or ""), one["amount"], url), "\n")
    return text


async def marks_of(
    desk: LeadDesk,
    lead: Lead,
    words: Sequence[str | None],
    offer: Offer | None = None,
    beside: Sequence[str | None] = (),
) -> tuple[Mark, ...]:
    """What is wrong in a message to this lead. ``beside`` goes with the words but answers no
    question: a template, the answers to tap."""
    _, config = await desk.settings()
    allowed = await prices.allowed(desk, lead.id)
    people = [lead.name, lead.company, desk.viewer.name]
    if lead.owner_person_id is not None:
        people.append(
            await desk.db.scalar(
                select(Person.display_name).where(Person.id == lead.owner_person_id)
            )
        )
    asked = await last_words(desk, lead.id) or ""
    texts = [
        (_without_links(lead, text), before)
        for group, before in ((words, asked), (beside, ""))
        for text in group
        if text and text.strip()
    ]
    found: list[Mark] = []
    if texts:
        learn = await facts.known(
            desk.db,
            desk.tenant_id,
            config,
            specials=allowed,
            people=[name for name in people if name],
        )
        day = prices.today(desk)

        def read() -> list[Mark]:
            known = learn()
            return [
                mark
                for text, before in texts
                for mark in wrong(check(text, known, asked=before, today=day))
            ]

        # A long text takes a while: the server goes on answering meanwhile.
        found = await asyncio.to_thread(read)
    if offer is not None and offer.each is not None:
        product = next(
            (one for one in catalogue.read(config) if one.selling and one.id == offer.product_id),
            None,
        )
        usual = product.each(offer.pieces, offer.version_id) if product else None
        if (
            usual is not None
            and offer.each != usual
            and not any(
                one.each == offer.each * 100
                and offer.pieces >= one.pieces
                and one.product == f"product:{offer.product_id}"
                for one in allowed
            )
        ):
            found.append(
                Mark(
                    "price",
                    "wrong",
                    f"{rupees(offer.each * 100)} each",
                    should=f"{rupees(usual * 100)} each",
                )
            )
    return tuple(dict.fromkeys(found))


async def look(desk: LeadDesk, lead_id: UUID, command: CheckWords) -> Checked:
    """For a message that goes from the seller's own WhatsApp: the app asks first."""
    rule = await switch.required(desk)
    lead = await desk._lead(lead_id)
    marks = await marks_of(desk, lead, [command.words]) if rule.hold else ()
    return Checked(
        held=words_of(marks) if marks else None,
        can_go=bool(marks) and desk.viewer.role == "owner",
    )


async def hold(
    desk: LeadDesk,
    lead_id: UUID,
    words: Sequence[str | None],
    *,
    command_id: UUID,
    offer: Offer | None = None,
    beside: Beside | None = None,
    sent: Callable[[], Awaitable[bool]] | None = None,
    as_it_is: bool = False,
) -> None:
    """Stops the message here, before anything of it is kept or sent, when it is wrong.
    ``sent`` tells whether this very send went before, where the lead's history doesn't."""
    rule = await switch.rule(desk)
    if not rule.on or not rule.hold:
        return
    # The same send once more: what came of it is already known.
    if await sent() if sent else await desk._command_seen(command_id) is not None:
        return
    lead = await desk._lead(lead_id)
    marks = await marks_of(desk, lead, words, offer, await beside() if beside else ())
    if not marks:
        return
    if not (as_it_is and desk.viewer.role == "owner"):
        raise HTTPException(409, words_of(marks), headers=HEADERS)
    await AuditRepository(desk.db).append(
        tenant_id=desk.tenant_id,
        actor_person_id=desk.viewer.person_id,
        actor_type="person",
        action="lead_desk.say.sent_as_it_is",
        resource_type="lead",
        resource_id=lead.id,
        payload={"kinds": sorted({mark.kind for mark in marks})},
        now=desk.now,
    )


async def template_words(
    desk: LeadDesk, name: str, language: str | None, values: Sequence[str], number_id: UUID | None
) -> list[str]:
    """A template as the customer reads it, filled. Two accounts may have one of this name."""
    from ac_platform.lead_desk.whatsapp import cloud

    asked = select(LeadWhatsAppTemplate.components).where(
        LeadWhatsAppTemplate.tenant_id == desk.tenant_id,
        LeadWhatsAppTemplate.name == name,
        LeadWhatsAppTemplate.language == (language or ""),
    )
    number = await desk.db.get(LeadWhatsAppNumber, number_id) if number_id else None
    if number is not None and number.tenant_id == desk.tenant_id:
        asked = asked.where(LeadWhatsAppTemplate.waba_id == number.waba_id)
    found = (await desk.db.scalars(asked)).all()
    return list(
        dict.fromkeys(cloud.template_words(parts or [], list(values)) for parts in found)
    ) or list(values)


def to_tap(options: Any) -> list[str]:
    """The words of the answers to tap, as a sent message keeps them."""
    items = options.get("items") if isinstance(options, Mapping) else None
    return [
        str(one[part])
        for one in (items if isinstance(items, list) else [])
        if isinstance(one, Mapping)
        for part in ("title", "line")
        if one.get(part)
    ]


async def words_again(desk: LeadDesk, lead_id: UUID, message_id: UUID) -> list[str | None]:
    """All the words of a failed message that goes once more."""
    old = await desk.db.scalar(
        select(LeadWhatsAppMessage).where(
            LeadWhatsAppMessage.tenant_id == desk.tenant_id,
            LeadWhatsAppMessage.lead_id == lead_id,
            LeadWhatsAppMessage.id == message_id,
        )
    )
    if old is None:
        return []
    kept = old.media or {}
    if old.template_name:
        values = [str(value) for value in kept.get("values") or []]
        return [
            old.body,
            *await template_words(
                desk, old.template_name, old.template_language, values, old.number_id
            ),
        ]
    return [old.body, *to_tap(kept.get("options"))]
