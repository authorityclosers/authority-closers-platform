"""Lead payments for the platform's own admin (owner, 19 Dec 2026). Reading is open to an
organisation's key; confirming money, matching it to a lead and changing the rule are not,
so no organisation's key can unlock Won for itself. The Razorpay webhook is connected in the
app, where its secret is shown once."""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from pydantic import Field

from ac_platform.admin_actions.core import ActionError, Ctx, Input, Outcome, TenantInput, action
from ac_platform.admin_actions.leads import EXAMPLE_LEAD, desk, lead_desk_call
from ac_platform.admin_actions.people import EXAMPLE_TENANT

AREA = "Payments from leads"
EXAMPLE_PAYMENT = "88888888-8888-4888-8888-888888888888"


class PaymentsInput(TenantInput):
    lead_id: UUID | None = Field(default=None, description="One lead's payments, or all.")
    view: Literal["all", "waiting", "no_lead"] = "all"
    offset: int = Field(default=0, ge=0, le=100_000)


@action(
    "payments.list",
    area=AREA,
    title="List the payments leads made: confirmed, waiting, or with no lead yet",
    input=PaymentsInput,
    writes=False,
    tier="org_admin",
    org_scope="leads:read",
    covers=("payments.list",),
    example={"tenant_id": EXAMPLE_TENANT, "view": "waiting"},
)
async def payments_list(ctx: Ctx, data: PaymentsInput) -> Outcome:
    from ac_platform.lead_desk.payments import service

    book = desk(ctx)
    if data.lead_id is not None:
        lead = await lead_desk_call(book._lead(data.lead_id))
        found: Any = await lead_desk_call(service.for_lead(book, lead))
    else:
        found = await lead_desk_call(service.page(book, data.view, data.offset))
    return Outcome(after=found.model_dump(mode="json", by_alias=True))


async def _settings(ctx: Ctx) -> Any:
    from ac_platform.lead_desk.payments import service
    from ac_platform.lead_desk.payments.http import seal_key

    return await lead_desk_call(
        service.settings(
            desk(ctx),
            app_url=str(getattr(ctx.settings, "sales_xray_app_url", None) or ""),
            can_connect=seal_key() is not None,
        )
    )


@action(
    "payments.settings",
    area=AREA,
    title="See when a lead may be marked Won, and whether Razorpay is connected",
    input=TenantInput,
    writes=False,
    tier="org_admin",
    org_scope="leads:read",
    covers=("payments.settings",),
    example={"tenant_id": EXAMPLE_TENANT},
)
async def payments_settings(ctx: Ctx, data: TenantInput) -> Outcome:
    return Outcome(after=(await _settings(ctx)).model_dump(mode="json", by_alias=True))


class RulesInput(Input):
    tenant_id: UUID
    won_needs: Literal["nothing", "apps", "everyone"] | None = None
    auto_won: bool | None = None
    min_amount: int | None = Field(default=None, ge=1, description="Whole rupees.")


@action(
    "payments.set_rules",
    area=AREA,
    title="Choose who needs a confirmed payment for Won, and if a payment marks Won by itself",
    input=RulesInput,
    writes=True,
    tier="operator",
    covers=("payments.set_rules",),
    example={"tenant_id": EXAMPLE_TENANT, "won_needs": "apps", "auto_won": True},
)
async def payments_set_rules(ctx: Ctx, data: RulesInput) -> Outcome:
    from ac_platform.lead_desk.payments import service
    from ac_platform.lead_desk.payments.contracts import SaveRules

    now = await _settings(ctx)
    before = {key: getattr(now, key) for key in ("won_needs", "auto_won", "min_amount")}
    chosen = data.model_dump(include=set(before), exclude_none=True)
    if not chosen:
        raise ActionError(422, "nothing", "Say what to change.")
    after = {**before, **chosen}
    if after != before:
        await lead_desk_call(
            service.save_rules(desk(ctx), SaveRules(expected_revision=now.revision, **after))
        )
    return Outcome(
        before=before,
        after=after,
        summary="Payment rules saved." if after != before else "Nothing changed.",
        undo={"action": "payments.set_rules", "input": {"tenant_id": str(data.tenant_id), **before}}
        if after != before
        else None,
        changed=after != before,
    )


class DecideInput(Input):
    tenant_id: UUID
    payment_id: UUID
    decision: Literal["confirm", "reject"]
    note: str | None = Field(default=None, max_length=500)


@action(
    "payments.decide",
    area=AREA,
    title="Confirm that a payment someone reported has arrived, or that it has not",
    input=DecideInput,
    writes=True,
    tier="operator",
    covers=("payments.decide",),
    example={"tenant_id": EXAMPLE_TENANT, "payment_id": EXAMPLE_PAYMENT, "decision": "confirm"},
    notes="Check the bank first. Razorpay's own payments are confirmed by Razorpay.",
)
async def payments_decide(ctx: Ctx, data: DecideInput) -> Outcome:
    from ac_platform.lead_desk.payments import service
    from ac_platform.lead_desk.payments.contracts import DecidePayment

    book = desk(ctx)
    row = await lead_desk_call(
        service.decide(book, data.payment_id, DecidePayment(decision=data.decision, note=data.note))
    )
    [view] = await service.views(book, [row])
    return Outcome(after=view.model_dump(mode="json"), summary=f"Payment {view.status}.")


class LinkInput(Input):
    tenant_id: UUID
    payment_id: UUID
    lead_id: UUID


@action(
    "payments.link",
    area=AREA,
    title="Say which lead a payment belongs to",
    input=LinkInput,
    writes=True,
    tier="operator",
    covers=("payments.link",),
    example={
        "tenant_id": EXAMPLE_TENANT,
        "payment_id": EXAMPLE_PAYMENT,
        "lead_id": EXAMPLE_LEAD,
    },
)
async def payments_link(ctx: Ctx, data: LinkInput) -> Outcome:
    from ac_platform.lead_desk.payments import service

    book = desk(ctx)
    row = await lead_desk_call(service.link(book, data.payment_id, data.lead_id))
    [view] = await service.views(book, [row])
    return Outcome(after=view.model_dump(mode="json"), summary="Payment matched to the lead.")
