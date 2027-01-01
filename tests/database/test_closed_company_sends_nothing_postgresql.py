"""A company that was deleted writes to nobody: what was asked, queued or planned before stays,
and what fell due meanwhile does not go late once it is back. Meta and the model are faked; every
name and number is made up.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.lead_desk import company_marks as marks
from ac_platform.lead_desk.ai_replies import cli, runner
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import (
    LeadDeskSettings,
    LeadSocialAccount,
    LeadSocialMessage,
    LeadWhatsAppCampaign,
    LeadWhatsAppCampaignLead,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.social import graph
from ac_platform.lead_desk.social import inbox as social
from ac_platform.lead_desk.whatsapp import campaigns, cloud, dispatch
from ac_platform.lead_desk.whatsapp import inbox as whatsapp
from ac_platform.organisations import closing
from ac_platform.partner_events import delivery, lead_events
from ac_platform.partner_events.models import PartnerLeadEvent, PartnerWebhookEndpoint
from ac_platform.tenancy.models import Membership, Tenant
from tests.database.test_ai_replies_trust_postgresql import FakeCloud, FakeGraph, live
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414
)

Story = Callable[[Any], Awaitable[None]]


async def status(world: Any, value: str) -> None:
    async with world.setup.sessions() as db, db.begin():
        await db.execute(update(Tenant).where(Tenant.id == world.ids.tenant).values(status=value))


async def shut(world: Any, at: datetime) -> None:
    async with world.setup.sessions() as db, db.begin():
        await db.execute(
            update(Membership)
            .where(Membership.tenant_id == world.ids.tenant, Membership.person_id == world.ids.me)
            .values(role="owner")
        )
        await closing.close(db, world.ids.tenant, person_id=world.ids.me, session_id=None, now=at)


async def back(world: Any, at: datetime) -> None:
    async with world.setup.sessions() as db, db.begin():
        await closing.take_back(
            db, world.ids.tenant, person_id=world.ids.me, session_id=None, now=at
        )


@pytest.mark.parametrize("when", ["queued", "drafted"])
def test_an_answer_of_the_ai_stays_in_a_closed_company(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, when: str
) -> None:
    async def story(world: Any) -> None:
        await world.writes("messenger", "Is parking covered?")
        await world.writes("whatsapp", "Is parking covered?")
        world.later(seconds=1)
        sessions = world.setup.sessions
        async with httpx.AsyncClient() as client:
            await runner.tick(sessions, client, now=world.now)
            if when == "queued":
                await status(world, "suspended")
            answered = await cli.thinking_pass(sessions, lambda _: world.model, now=world.now)
            assert len(answered) == (0 if when == "queued" else 2)  # no model is asked either
            if when == "drafted":
                await status(world, "suspended")
            await runner.tick(sessions, client, now=world.now)
            assert not FakeGraph.sent and not FakeCloud.sent

            # Back at once: what was only asked for goes on, what was written is a person's now.
            await status(world, "active")
            await cli.thinking_pass(sessions, lambda _: world.model, now=world.now)
            await runner.tick(sessions, client, now=world.now)
        rows = await world.rows()
        assert len(FakeGraph.sent) + len(FakeCloud.sent) == (2 if when == "queued" else 0)
        assert {row.outcome for row in rows} == {"sent" if when == "queued" else "failed"}
        # A person is told of each that did not go; nothing else is said.
        assert len(await world.bell()) == (0 if when == "queued" else 2)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_last_look_before_meta_is_whether_it_is_open(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await world.writes("whatsapp", "Is parking covered?")
        await world.writes("messenger", "Is parking covered?")
        wa, fb = cloud.config(), graph.config()
        assert wa is not None and fb is not None
        async with world.setup.sessions() as db:
            number = await db.scalar(select(LeadWhatsAppNumber))
            account = await db.scalar(select(LeadSocialAccount))
        assert number is not None and account is not None

        async def leaves(channel: str, lead: UUID, before: Any = None) -> Any:
            async with world.setup.sessions() as db, httpx.AsyncClient() as client:
                row = await db.get(runner.Lead, lead)
                return await runner.send_on_channel(
                    db,
                    client,
                    row,
                    channel,
                    account.id,
                    "Yes, it is.",
                    now=world.now,
                    before=before or _nothing,
                )

        async def close_now(_: Any) -> None:
            await status(world, "suspended")

        # Closed in the very moment between the last word on record and Meta.
        said = await leaves("whatsapp", world.ids.asha, close_now)
        assert (said.status, said.error_title) == ("failed", dispatch.CLOSED_WORDS)
        await status(world, "active")
        said = await leaves("messenger", world.ids.ravi, close_now)
        assert (said.status, said.error_code) == ("failed", "closed")
        # Closed already: nothing is even begun.
        for channel, lead in (("whatsapp", world.ids.asha), ("messenger", world.ids.ravi)):
            with pytest.raises(DeskError):
                await leaves(channel, lead)

        # What a person wrote just before, and a comment that waits for its private answer.
        await status(world, "active")
        async with world.setup.sessions() as db, db.begin():
            desk = world.desk(db, world.ids.me, "admin")
            await social.send(
                desk,
                fb,
                cast(Any, FakeGraph(fb)),
                world.ids.ravi,
                command_id=uuid4(),
                channel="messenger",
                account_id=account.id,
                body="See you at four.",
                queue=True,
            )
            row = await db.get(LeadSocialAccount, account.id)
            row.config = {
                "comments": [
                    {"on": True, "word": "price", "reply": "Hello", "channel": "messenger"}
                ]
            }
            comment = LeadSocialMessage(
                id=uuid4(),
                tenant_id=world.ids.tenant,
                account_id=account.id,
                lead_id=None,
                channel="messenger",
                user_id="77",
                direction="in",
                kind="comment",
                body="price",
                status="received",
                comment_id="c1",
                rule=0,
                reply_state="pending",
                created_at=world.now,
            )
            db.add(comment)
        await status(world, "suspended")
        async with world.setup.sessions() as db, db.begin():
            api = cast(Any, FakeGraph(fb))
            assert await social.queued_sends(db, fb, api, now=world.now) == 1
            assert await social.comment_replies(db, fb, api, now=world.now) == 0
        async with world.setup.sessions() as db:
            kept = await db.scalar(
                select(LeadSocialMessage).where(LeadSocialMessage.body == "See you at four.")
            )
            answered = await db.get(LeadSocialMessage, comment.id)
            assert (kept.status, kept.error_code) == ("failed", "closed")
            assert (answered.reply_state, answered.error_code) == ("skipped", "closed")
        assert not FakeGraph.sent and not FakeCloud.sent

    live(postgres_harness, tmp_path, monkeypatch, story)


async def _nothing(_: Any) -> None:
    return None


async def _campaign(world: Any, kind: str, due: datetime, steps: int = 2) -> UUID:
    campaign = uuid4()
    async with world.setup.sessions() as db, db.begin():
        number = await db.scalar(select(LeadWhatsAppNumber.id))
        db.add(
            LeadWhatsAppCampaign(
                id=campaign,
                tenant_id=world.ids.tenant,
                number_id=number,
                kind=kind,
                name=f"Fictional {kind}",
                status="live",
                steps=[
                    {"template": "nudge", "language": "en", "after_minutes": 1440 * step}
                    for step in range(steps)
                ],
                audience={"agreed_at": due.isoformat()},
                per_minute=60,
                command_id=uuid4(),
                created_by_person_id=world.ids.me,
                created_at=due,
                updated_at=due,
            )
        )
        await db.flush()
        db.add(
            LeadWhatsAppCampaignLead(
                id=uuid4(),
                tenant_id=world.ids.tenant,
                campaign_id=campaign,
                lead_id=world.ids.asha,
                step=0,
                status="waiting",
                next_at=due,
                stage_at_start="new",
                created_at=due,
                updated_at=due,
            )
        )
    return campaign


async def _state(world: Any, campaign: UUID) -> tuple[str, str, int, datetime | None]:
    async with world.setup.sessions() as db:
        kept = await db.get(LeadWhatsAppCampaign, campaign)
        row = await db.scalar(
            select(LeadWhatsAppCampaignLead).where(LeadWhatsAppCampaignLead.campaign_id == campaign)
        )
        return kept.status, row.status, row.step, row.next_at


async def _send_due(world: Any, at: datetime) -> dict[str, int]:
    cfg = cloud.config()
    assert cfg is not None
    return await campaigns.send_due(world.setup.sessions, cfg, cast(Any, FakeCloud(cfg)), now=at)


@pytest.mark.parametrize("opened_by", ["owner", "staff"])
def test_nothing_planned_goes_late_after_the_company_is_back(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, opened_by: str
) -> None:
    async def story(world: Any) -> None:
        now = world.now
        await shut(world, now - timedelta(days=2))
        due = now - timedelta(days=1)
        steps = await _campaign(world, "sequence", due)
        last = await _campaign(world, "sequence", due, steps=1)
        everyone = await _campaign(world, "broadcast", due, steps=1)
        nothing = {"sent": 0, "failed": 0, "stopped": 0, "ended": 0}
        assert await _send_due(world, now) == nothing
        if opened_by == "owner":
            await back(world, now)
        else:
            await status(world, "active")
            # Open again, but nobody has looked yet at what fell due meanwhile.
            assert await _send_due(world, now) == nothing
            assert await closing.settle_reopened(world.setup.sessions, now) == 1
            assert await closing.settle_reopened(world.setup.sessions, now) == 0
        assert await _send_due(world, now) == nothing and not FakeCloud.sent
        # The next step comes at its own distance; the broadcast waits for a person.
        assert await _state(world, steps) == ("live", "waiting", 1, now + timedelta(days=1))
        assert await _state(world, last) == ("live", "skipped", 0, None)
        assert await _state(world, everyone) == ("paused", "waiting", 0, due)
        async with world.setup.sessions() as db:
            settings = await db.get(LeadDeskSettings, world.ids.tenant)
            assert marks.closed_mark(settings.config) is None
            told = await db.scalar(
                select(AuditEvent.id).where(AuditEvent.action == closing.REOPENED_ACTION)
            )
            assert (told is not None) == (opened_by == "staff")

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_moment_closed_changes_no_campaign(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        now = world.now
        due = now - timedelta(hours=5)
        everyone = await _campaign(world, "broadcast", due, steps=1)
        await shut(world, now - timedelta(minutes=5))
        await back(world, now)
        assert await _state(world, everyone) == ("live", "waiting", 0, due)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_first_reply_waits_for_nobody_in_a_closed_company(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await world.page(first_reply={"on": True, "text": "Hello from Fictional Homes"})
        await world.writes("messenger", "Hello")
        await status(world, "suspended")
        assert await world.fixed() == 0
        assert not FakeGraph.sent and not FakeCloud.sent
        # Back later than a first reply makes sense: it stays unsaid.
        world.later(seconds=whatsapp.FIRST_REPLY_WITHIN.total_seconds() + 60)
        await status(world, "active")
        assert await world.fixed() == 0
        assert not FakeGraph.sent and not FakeCloud.sent

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_partner_is_told_nothing_while_the_company_is_closed(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        now, endpoint, event = world.now, uuid4(), uuid4()
        async with world.setup.sessions() as db, db.begin():
            db.add(
                PartnerWebhookEndpoint(
                    id=endpoint,
                    tenant_id=world.ids.tenant,
                    url="https://partner.example/hook",
                    secret_ref="AC_PARTNER_WEBHOOK_SECRET__FICTIONAL",  # noqa: S106
                    events=["lead.created"],
                    status="active",
                    events_since=now,
                    created_by="fictional",
                    reason="fictional",
                    created_at=now,
                )
            )
            await db.flush()
            db.add(
                PartnerLeadEvent(
                    id=event,
                    endpoint_id=endpoint,
                    tenant_id=world.ids.tenant,
                    lead_id=world.ids.asha,
                    source_event_id=uuid4(),
                    event_type="lead.created",
                    payload={"made": "up"},
                    payload_sha256="0" * 64,
                    status="pending",
                    attempts=0,
                    replayed_attempts=0,
                    next_attempt_at=now,
                    occurred_at=now,
                    created_at=now,
                )
            )

        async def due() -> Any:
            async with world.setup.sessions() as db, db.begin():
                # The reports' own queue asks the same; it holds nothing here.
                assert await delivery.claim_next(db, now) is None
                return await lead_events.claim_next(db, now)

        await status(world, "suspended")
        assert await due() is None
        await status(world, "active")
        assert (await due()).event_id == event

    live(postgres_harness, tmp_path, monkeypatch, story)
