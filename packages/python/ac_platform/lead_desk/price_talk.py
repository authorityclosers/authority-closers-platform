"""A price that came up with a lead: the budget they said, or the price we quoted.

It is talk about money, never money: nothing here is a deal amount, and Won revenue
(``LeadDealAmount``, revenue.py) never reads it. It is kept where it was said, in the lead's
own history: on the after-call answer (a ``result`` event), or as an ``edited`` event when
someone adds or corrects it later. So who said it and when are the event's own, an earlier
price stays readable, the answer's Undo takes its price back too, and a merge moves it with
the rest of the story.

The newest one stands. "No" after a call says only that no price came up in that call: what
was quoted before stays, as it does when the amount was skipped.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.contracts import (
    DEAL_AMOUNT_MAX,
    LeadDetail,
    PriceCommand,
    PriceSaid,
    PriceView,
)
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.journey.transitions import UNDONE_RESULT
from ac_platform.lead_desk.models import LeadEvent

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

# In an event's data, and what a later change says it changed.
PRICE: Final = "price"
SAID: Final = ("none", "budget", "quoted", "removed")


def stored(price: PriceSaid | PriceCommand) -> dict[str, Any]:
    """What the event keeps: what was said, and its amount or the words typed for it."""
    return {
        "said": price.said,
        **({"amount": price.amount} if price.amount is not None else {}),
        **({"words": price.words} if price.words else {}),
    }


def read(data: Any) -> PriceView | None:
    """The price an event carries, or None; anything malformed is no price."""
    found = data.get(PRICE) if isinstance(data, Mapping) else None
    if not isinstance(found, Mapping) or found.get("said") not in SAID:
        return None
    amount, words = found.get("amount"), found.get("words")
    whole = amount if isinstance(amount, int) and not isinstance(amount, bool) else 0
    return PriceView(
        said=found["said"],
        amount=whole if 1 <= whole <= DEAL_AMOUNT_MAX else None,
        words=words if isinstance(words, str) and words else None,
    )


def standing(newest_first: Sequence[LeadEvent]) -> LeadEvent | None:
    """The event whose price stands: the newest budget or quote with something to show, past
    every "No", every one whose amount was skipped and every answer its seller undid; none
    once it was taken off the lead."""
    undone = {
        event.data[UNDONE_RESULT]
        for event in newest_first
        if event.kind == "edited" and isinstance(event.data.get(UNDONE_RESULT), str)
    }
    for event in newest_first:
        price = read(event.data)
        if price is None or str(event.id) in undone:
            continue
        if price.said == "removed":
            return None
        if price.amount is not None or price.words is not None:
            return event
    return None


async def current(db: AsyncSession, tenant_id: UUID, lead_id: UUID) -> LeadEvent | None:
    """The lead's price as it stands, from its whole history (a lead's page reads only the
    newest lines of it)."""
    return standing(
        (
            await db.scalars(
                select(LeadEvent)
                .where(
                    LeadEvent.tenant_id == tenant_id,
                    LeadEvent.lead_id == lead_id,
                    LeadEvent.kind.in_(("result", "edited")),
                    or_(
                        LeadEvent.data[(PRICE, "said")].as_string().is_not(None),
                        LeadEvent.data[UNDONE_RESULT].as_string().is_not(None),
                    ),
                )
                .order_by(LeadEvent.created_at.desc(), LeadEvent.id.desc())
            )
        ).all()
    )


async def save(desk: LeadDesk, lead_id: UUID, command: PriceCommand) -> LeadDetail:
    """Add a price, correct it or take it off, as whoever may change the lead. A new line in
    its history: the earlier one stays there. The lead's revision stays (as for a note), so
    an answer half filled in on another screen is never refused for it."""
    seen = await desk._command_seen(command.command_id)
    if seen is not None:
        if seen.lead_id != lead_id:
            raise DeskError(409, "That request was already used for another lead.")
        return await desk.detail(lead_id)
    lead = await desk._lead(lead_id, lock=True)
    if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
        raise DeskError(403, "Only the lead's owner or a manager can change its price.")
    lead.updated_at = desk.now
    desk._event(
        lead,
        "edited",
        {"changed": [PRICE], PRICE: stored(command)},
        actor=desk.viewer.person_id,
        command_id=command.command_id,
    )
    await desk.db.flush()
    return await desk.detail(lead.id)
