"""Slice 5 (first part): plan, seats and usage. Reads for operators and an organisation's own
key; money changes stay the owner's: ``billing.grant_seats`` runs only for the owner's
accounts, and its name keeps it behind the staff-key BLOCKED rule (billing words stay in the
browser) until the owner decides otherwise."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID

from pydantic import Field

from ac_platform.admin_actions.core import ActionError, Ctx, Outcome, TenantInput, action
from ac_platform.admin_actions.people import EXAMPLE_TENANT

AREA = "Billing, plan & quotas"


@action(
    "seats.show",
    area=AREA,
    title="An organisation's plan, seats (paid, complimentary, used), grants and 30-day usage",
    input=TenantInput,
    writes=False,
    tier="org_admin",
    org_scope="team:read",
    covers=("billing.read_plan", "billing.read_seats", "billing.read_usage", "org.read_seats"),
    example={"tenant_id": EXAMPLE_TENANT},
)
async def seats_show(ctx: Ctx, data: TenantInput) -> Outcome:
    from ac_platform.organisations.seat_grants import grant_history
    from ac_platform.organisations.usage import (
        current_plan,
        organisation_seats,
        organisation_usage,
    )

    assert ctx.tenant_id is not None
    now = datetime.now(UTC)
    usage = await organisation_usage(ctx.db, now - timedelta(days=30))
    seconds, calls = usage.get(ctx.tenant_id, (0, 0))
    shown: dict[str, Any] = {
        "plan": await current_plan(ctx.db, ctx.tenant_id, now),
        "seats": await organisation_seats(ctx.db, ctx.tenant_id),
        "minutes_30d": round(seconds / 60, 1),
        "calls_30d": calls,
    }
    if ctx.caller.tier != "org_admin":
        shown["grants"] = await grant_history(ctx.db, ctx.tenant_id)
    return Outcome(after=shown)


class GrantInput(TenantInput):
    seats: int = Field(ge=0, le=500, description="0 ends the grant.")
    until: date | None = Field(default=None, description="Last day, India time; None = open.")
    supersedes_grant_id: UUID | None = None


@action(
    "billing.grant_seats",
    area=AREA,
    title="Give, change or end complimentary seats (no payment; the owner's decision)",
    input=GrantInput,
    writes=True,
    tier="superadmin",
    covers=("billing.grant_complimentary_seats", "platform.grant_seats"),
    example={"tenant_id": EXAMPLE_TENANT, "seats": 3, "until": "2027-01-31"},
    notes="Owner's accounts only, as in Admin. Staff keys cannot reach billing actions: run it "
    "from a signed-in Admin session (or ask the owner to unblock billing for keys).",
)
async def billing_grant_seats(ctx: Ctx, data: GrantInput) -> Outcome:
    from ac_platform.organisations.seat_grants import (
        GrantCommand,
        SeatGrantRefused,
        is_seat_owner,
        record_grant,
    )
    from ac_platform.organisations.usage import organisation_seats

    assert ctx.tenant_id is not None
    if not await is_seat_owner(ctx.db, ctx.caller.person_id):
        raise ActionError(403, "owner_only", "Only the owner can give complimentary seats.")
    before = await organisation_seats(ctx.db, ctx.tenant_id)
    try:
        grant, _replaced = await record_grant(
            ctx.db,
            tenant_id=ctx.tenant_id,
            command=GrantCommand(
                seats=data.seats,
                until=data.until,
                reason=ctx.reason,
                supersedes_grant_id=data.supersedes_grant_id,
            ),
            person_id=ctx.caller.person_id,
            now=datetime.now(UTC),
        )
    except SeatGrantRefused as error:
        raise ActionError(422, "refused", str(error)) from None
    after = await organisation_seats(ctx.db, ctx.tenant_id)
    counted = ("complimentary_seats", "total_seats")
    return Outcome(
        before={k: before.get(k) for k in counted},
        after={**{k: after.get(k) for k in counted}, "grant_id": str(grant.id)},
        summary=f"Complimentary seats: {before.get('complimentary_seats')} -> "
        f"{after.get('complimentary_seats')}",
        undo={
            "action": "billing.grant_seats",
            "input": {
                "tenant_id": str(ctx.tenant_id),
                "seats": 0,
                "supersedes_grant_id": str(grant.id),
            },
        },
        undo_note="Undo ends this grant (0 seats).",
    )
