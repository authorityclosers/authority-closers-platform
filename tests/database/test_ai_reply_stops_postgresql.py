"""A stop is a stop, on PostgreSQL, with Meta and the model faked: after every way to ask for no
more messages nothing automatic leaves, whichever part of the program would send it.

Every name and number is made up."""

from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, update

from ac_platform.lead_desk.ai_replies import gate
from ac_platform.lead_desk.models import (
    Lead,
    LeadWhatsAppCampaign,
    LeadWhatsAppCampaignLead,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.whatsapp import campaigns, cloud
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from tests.database.test_ai_replies_closing_postgresql import _model, _offer, _start
from tests.database.test_ai_replies_closing_postgresql import buttons as buttons
from tests.database.test_ai_replies_trust_postgresql import World, live
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)
from tests.database.test_lead_desk_social_postgresql import FakeGraph
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud

Fixture = Any
WORDS = "Hi, shall we talk this week?"


def _sent(channel: str) -> list[dict[str, Any]]:
    return FakeCloud.sent if channel == "whatsapp" else FakeGraph.sent


def _always_closed(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """The after-hours text is due at any hour."""
    hours = whatsapp.work_hours
    week = hours.parse(
        {hours.KEY: {"days": [0, 1, 2, 3, 4, 5, 6], "start": "10:00", "end": "19:00"}}
    )
    monkeypatch.setattr(hours, "parse", lambda _: week)
    monkeypatch.setattr(hours, "inside", lambda *_: False)
    return {"on": True, "text": "We are closed. We answer at 10."}


def reads_twice(world: World) -> None:
    """The model is asked once more where our check wants that, as ``registry`` does it."""
    model = world.model

    async def checked_draft(ready: Any, *, system: str, user: str, check: Any) -> Any:
        for _ in range(2):
            said = await model.complete(tenant_id=ready.tenant_id, system=system, user=user)
            checked = check(said.text)
            if checked.reason != "blocked_reply":
                break
        return said, checked

    cast(Any, model).checked_draft = checked_draft


async def _campaigns(world: World, lead: UUID) -> dict[str, int]:
    """A sequence and a broadcast that this lead is put into now, and what they send."""
    async with world.setup.sessions() as db, db.begin():
        number = await db.scalar(select(LeadWhatsAppNumber))
        stage = await db.scalar(select(Lead.stage).where(Lead.id == lead))
        assert number is not None
        common = {"tenant_id": world.ids.tenant, "created_at": world.now, "updated_at": world.now}
        db.add(
            LeadWhatsAppTemplate(
                id=uuid4(),
                tenant_id=world.ids.tenant,
                number_id=number.id,
                waba_id=number.waba_id,
                name="visit_nudge",
                language="en",
                category="UTILITY",
                status="APPROVED",
                components=[{"type": "BODY", "text": WORDS}],
                synced_at=world.now,
                created_at=world.now,
                updated_at=world.now,
            )
        )
        for kind in ("sequence", "broadcast"):
            made = LeadWhatsAppCampaign(
                id=uuid4(),
                number_id=number.id,
                kind=kind,
                name=kind,
                status="live",
                steps=[{"template": "visit_nudge", "language": "en"}],
                audience={
                    "trigger": {"on": "stage"},
                    "agreed_at": world.now.isoformat(),
                    "agreed_by": "Admin",
                },
                per_minute=60,
                command_id=uuid4(),
                **common,
            )
            db.add(made)
            await db.flush()
            db.add(
                LeadWhatsAppCampaignLead(
                    id=uuid4(),
                    campaign_id=made.id,
                    lead_id=lead,
                    step=0,
                    status="waiting",
                    next_at=world.now,
                    stage_at_start=stage,
                    **common,
                )
            )
    cfg = cloud.config()
    assert cfg is not None
    return await campaigns.send_due(
        world.setup.sessions, cfg, cast(Any, FakeCloud(cfg)), now=world.now
    )


async def _standing(world: World, lead_id: UUID, channel: str) -> str | None:
    async with world.setup.sessions() as db:
        lead = await db.get(Lead, lead_id)
        assert lead is not None
        if channel == "whatsapp":
            stands = await gate.standing(db, lead, channel)
            assert await whatsapp.said_no(db, lead) == (stands in ("stop", "firm"))
            assert await whatsapp.said_no(db, lead, by_hand=True) == (stands == "stop")
        return await gate.standing(db, lead, channel)


@pytest.mark.parametrize("channel", ["whatsapp", "messenger"])
@pytest.mark.parametrize(
    "text",
    [
        "STOP",
        "Stop promotions",
        "pls dont msg me agian",
        "Mujhe ab koi message nahi chahiye",
        "मुझे मैसेज मत भेजो",
        "Mala parat message pathvu naka",
        "मला मेसेज करू नका",
    ],
)
def test_after_a_stop_nothing_automatic_leaves(
    postgres_harness: Fixture,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    channel: str,
    text: str,
) -> None:
    async def story(world: World) -> None:
        closed = _always_closed(monkeypatch)
        await _start(world)
        lead = world.ids.asha if channel == "whatsapp" else world.ids.ravi
        # A chat the AI leads: its question stands, so its own follow-up would be next.
        if channel == "whatsapp":
            await _offer(world)
        else:
            _model(world, reply="Yes, covered. Do you have one car?", step="ask")
            await world.writes(channel, "Is there parking?")
            await world.tick()
        sent = len(_sent(channel))
        assert sent == 1

        thought = len(world.model.asked)
        world.later(minutes=5)
        await world.writes(channel, text)
        await world.tick()
        assert len(world.model.asked) == thought  # no model has a word in it
        last = (await world.rows())[-1]
        assert (last.outcome, last.reason) == ("opted_out", "opt_out")
        assert await _standing(world, lead, channel) == "stop"
        assert len(_sent(channel)) == sent  # nothing is sent, also no goodbye

        # Now everything that could write to them by itself is switched on.
        _model(world, reply="Yes, every day.", step="ask")
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(LeadWhatsAppNumber).values(config={"out_of_hours": closed}))
        await world.page(out_of_hours=closed, first_reply={"on": True, "text": "Welcome."})
        for hours in (0, 2, 3, 20):
            world.later(hours=hours, minutes=5)
            await world.tick()
            assert await world.fixed() == 0
        if channel == "whatsapp":
            assert (await _campaigns(world, lead))["sent"] == 0
        # They write again: a stop once more, a hello, a question. Still nothing by itself.
        for again in (text, "Hello", "Is parking covered?"):
            await world.writes(channel, again)
            await world.tick()
            assert await world.fixed() == 0
            world.later(hours=2, minutes=5)
            await world.tick()
        assert len(_sent(channel)) == sent
        assert await _standing(world, lead, channel) == "stop"

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize(
    "text", ["Don't stop, tell me more", "Mera message mila nahi kya?", "Please call me today"]
)
def test_what_only_looks_like_a_stop_keeps_the_lead(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, text: str
) -> None:
    async def story(world: World) -> None:
        await _start(world)
        await _offer(world)
        await world.writes("whatsapp", text)
        await world.tick()
        assert (await world.rows())[-1].outcome != "opted_out"
        assert await _standing(world, world.ids.asha, "whatsapp") != "stop"
        world.later(hours=25)
        assert (await _campaigns(world, world.ids.asha))["sent"] == 2

    live(postgres_harness, tmp_path, monkeypatch, story)
