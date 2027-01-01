"""Money given back on a sale, a part of it or all.

Nothing is deleted and nothing is written over. A part lowers what the sale brought: a newer
amount stands, as when somebody corrects it, dated and credited as the sale was. The whole of
it undoes the sale: the lead leaves Won for an open stage, so it leaves revenue, the target
and every average with it, while its history and its amounts stay. Both are one line of the
lead's history that says how much went back. The customer's payments, what is left to collect
and the seller's commission follow (money/given.py), as with a refund that Razorpay tells of.
One that Razorpay may have told of already is asked about first (razorpay/twice.py). So is a
part that is all that came in while the rest is still to pay (``RestOpen``): only a person knows
whether the sale is off or they still pay.

The request's own id is that line's, so the same message sent twice counts once.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from sqlalchemy import ColumnElement, DateTime, cast, exists, select

from ac_platform.lead_desk.contracts import LeadDetail, RefundCommand, RefundView, SaleRest
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import transitions
from ac_platform.lead_desk.models import Lead, LeadDealAmount, LeadEvent
from ac_platform.lead_desk.money.amounts import PAISE, rupees
from ac_platform.lead_desk.vocabulary import OPEN_STAGES

if TYPE_CHECKING:
    from ac_platform.lead_desk.money.given import Sale
    from ac_platform.lead_desk.store import LeadDesk

# In an event's data, and what a line says it changed.
REFUND: Final = "refund"
# A lead whose sale was undone is somebody's to call the day after.
NEXT_CALL: Final = timedelta(days=1)


class RestOpen(DeskError):
    """All that came in went back, and a part of the sale is still to pay: is it off?"""

    def __init__(self, sale: Sale) -> None:
        self.came, self.left = sale.came, sale.left
        super().__init__(
            409,
            f"{rupees(self.came)} is all that came in, and {rupees(self.left)} is still to pay. "
            "Is the sale off, or do they still pay the rest?",
        )

    def said(self) -> dict[str, float]:
        """In rupees."""
        return {"came_in": self.came / PAISE, "still_to_pay": self.left / PAISE}


def read(data: Any) -> RefundView | None:
    """The refund a history line carries, or None."""
    found = data.get(REFUND) if isinstance(data, Mapping) else None
    if not isinstance(found, Mapping):
        return None
    amount, left = found.get("amount"), found.get("left")
    return RefundView(
        amount=amount if isinstance(amount, int) else None,
        left=left if isinstance(left, int) else 0,
    )


def kept() -> ColumnElement[bool]:
    """Amounts of a sale that was not taken back whole. One that was, is known by when it was
    won: a lead won again says anew what it brought, and until then its amount is not set."""
    return ~exists().where(
        LeadEvent.tenant_id == LeadDealAmount.tenant_id,
        LeadEvent.lead_id == LeadDealAmount.lead_id,
        LeadEvent.kind == "stage",
        cast(LeadEvent.data[(REFUND, "won_at")].as_string(), DateTime(timezone=True))
        == LeadDealAmount.won_at,
    )


async def sale_of(desk: LeadDesk, lead: Lead) -> LeadDealAmount | None:
    """What this sale brought, as it stands."""
    found: LeadDealAmount | None = await desk.db.scalar(
        select(LeadDealAmount)
        .where(
            LeadDealAmount.tenant_id == desk.tenant_id,
            LeadDealAmount.lead_id == lead.id,
            kept(),
        )
        .order_by(LeadDealAmount.created_at.desc(), LeadDealAmount.id.desc())
        .limit(1)
    )
    return found


@dataclass(frozen=True, slots=True)
class Checked:
    stood: Sale
    leads: list[Lead]  # whose payments were looked at, this one first
    whole: bool  # the sale is undone


async def check(
    desk: LeadDesk,
    lead: Lead,
    amount: int | None,
    brought: int | None,
    known: Collection[str],
    rest: SaleRest | None,
) -> Checked:
    """What only a person can say, asked before anything is written.

    - Money came back through Razorpay in the last days: is this another refund?
    - All that came in goes back, and a part of the sale is still to pay: is the sale off? Who
      gives back more than is written down here was paid more: nobody knows how much is all."""
    from ac_platform.lead_desk.money import given
    from ac_platform.lead_desk.razorpay import links, twice

    stood = await given.before(desk, lead, brought)
    whole = amount in (None, brought)
    all_of_it = stood.came > 0 and abs(stood.came - (amount or 0) * PAISE) < PAISE
    asks = not whole and stood.left > 0 and all_of_it
    off = whole or (asks and rest == "off")
    leads = [lead, *await links.joined(desk, lead)]
    went = amount or brought
    if went:
        came = await twice.arrived(
            desk, leads, went, stood.run, whole=whole or all_of_it, said=known
        )
        if came:
            raise twice.CameBack(came)
    if asks and rest is None:
        raise RestOpen(stood)
    if rest == "off" and not off:
        raise DeskError(
            409,
            "This is not all that came in. Give all of it back to take the sale off.",
        )
    if off and not desk.viewer.can_manage:
        raise DeskError(403, "Only a manager can take a sale back.")
    return Checked(stood, leads, off)


async def refund(
    desk: LeadDesk,
    lead_id: UUID,
    command: RefundCommand,
    *,
    by_app: Mapping[str, Any] | None = None,
) -> LeadDetail:
    """A part: the lead's owner or a manager, as for its amount. All of it takes the lead out
    of Won, which only a manager may do."""
    from ac_platform.lead_desk.money import given
    from ac_platform.lead_desk.razorpay import twice

    seen = await desk._command_seen(command.command_id)
    if seen is None:
        # Their money lies with the leads merged into it too: all of them, in one order.
        await desk.hold({lead_id, *await desk.joined(lead_id)})
        lead = await desk._lead(lead_id, lock=True)
        # Sent twice at once: the other one was saved while this one waited for the lead.
        seen = await desk._command_seen(command.command_id)
    if seen is not None:
        if seen.lead_id != lead_id:
            raise DeskError(409, "That request was already used for another lead.")
        return await desk.detail(lead_id)
    if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
        raise DeskError(403, "Only the lead's owner or a manager can give money back.")
    if lead.stage != "won":
        raise DeskError(409, "Only a Won lead has money to give back.")
    sale = await sale_of(desk, lead)
    brought = sale.amount if sale is not None else None
    if command.amount is not None and brought is None:
        raise DeskError(409, "Add what this sale brought first, or give all of it back.")
    if command.amount is not None and brought is not None and command.amount > brought:
        raise DeskError(422, "That is more than this sale brought.")
    if command.amount in (None, brought) and not desk.viewer.can_manage:
        raise DeskError(403, "Only a manager can take a sale back.")
    checked = await check(desk, lead, command.amount, brought, command.another_than, command.rest)
    note = (command.note or "").strip() or None
    app = {"by_app": dict(by_app)} if by_app else {}
    if sale is not None and brought is not None and not checked.whole:
        assert command.amount is not None
        left = brought - command.amount
        event = desk._event(
            lead,
            "edited",
            {
                "changed": [REFUND],
                REFUND: {
                    "amount": command.amount,
                    "left": left,
                    twice.RUN: checked.stood.run,
                    twice.KNOWN: twice.known(checked.leads),
                },
                **({"remark": note} if note else {}),
                **app,
            },
            actor=desk.viewer.person_id,
            command_id=command.command_id,
        )
        row = desk._deal_amount(lead, left, at=sale.won_at, event=event, by=desk.viewer.person_id)
        row.credited_person_id, row.side = sale.credited_person_id, sale.side
        lead.updated_at = desk.now
        lead.revision += 1
        back: int | None = command.amount * PAISE
    else:
        left, back = 0, None
        journey = await desk._labels(journeys.pipeline_of(lead))
        key = command.step or await desk._closed_from(lead, journey)
        target = journey.stage_for(key) if key else journey.resolve("new", None)
        if target is None or target.kind not in OPEN_STAGES:
            raise DeskError(422, "Pick an open stage for this lead.")
        event = desk._move(
            lead,
            journey,
            transitions.forced(journey, journey.resolve(lead.stage, lead.step), target),
            source="seller",
            command_id=command.command_id,
            note=note,
            next_action_at=desk.now + NEXT_CALL,
        )
        sold_at: datetime | None = sale.won_at if sale is not None else None
        event.data = {
            **event.data,
            REFUND: {
                "amount": command.amount or brought,
                "left": 0,
                **({"won_at": sold_at.isoformat()} if sold_at else {}),
            },
            **app,
        }
    await desk.db.flush()
    on = await given.given_back(desk, lead, checked.stood, back, left, command.command_id, event.id)
    if back is not None:
        event.data = {**event.data, REFUND: {**event.data[REFUND], twice.ON: on}}
    await desk.db.flush()
    return await desk.detail(lead.id)


__all__ = ["REFUND", "RestOpen", "check", "kept", "read", "refund", "sale_of"]
