"""AI replies in trouble, on PostgreSQL: a key taken away, two runners at once, the caps of the
whole environment, the share at its limit, another draft after a ready one, a lead of Meta's ads.

Made-up chats; both companies are faked and no key is real.
"""

import asyncio
from argparse import Namespace
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import delete, insert, select, text, update

from ac_platform.ai_spend import guard, policy
from ac_platform.ai_spend.models import AiSpendSettings
from ac_platform.http.routes import RouteContext
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.lead_desk.ai_replies import (
    admin_http,
    admin_settings,
    claude_key,
    cli,
    companies,
    runner,
)
from ac_platform.lead_desk.models import Lead, LeadAiReply
from ac_platform.provider_hub.adapters import BASES
from tests.database.test_ai_replies_trust_postgresql import BASE, WITH_PRICES, World, live
from tests.database.test_ai_replies_trust_postgresql import postgres_harness as _harness
from tests.database.test_ai_reply_levels_postgresql import _draft, _two_levels
from tests.database.test_lead_desk_ai_replies_postgresql import ADMIN, WRITE, _Admitted
from tests.database.test_lead_desk_social_postgresql import FakeGraph
from tests.database.test_lead_desk_whatsapp_postgresql import FakeCloud
from tests.unit.lead_desk_ai_replies.businesses import HOMES
from tests.unit.lead_desk_ai_replies.test_ai_reply_levels import BAD, FLASH, GOOD, HAIKU, SONNET
from tests.unit.lead_desk_ai_replies.test_ai_reply_levels import said as claude_said
from tests.unit.lead_desk_ai_replies.test_ai_reply_think import ScriptedModel

postgres_harness = _harness


def _row(world: World, at: datetime, **values: Any) -> dict[str, Any]:
    return {
        "id": uuid4(),
        "tenant_id": world.ids.tenant,
        "lead_id": world.ids.asha,
        "channel": "whatsapp",
        "mode": "suggest",
        "outcome": "drafted",
        "input_tokens": 1,
        "output_tokens": 1,
        "created_at": at,
        **values,
    }


def _by_claude(world: World, at: datetime) -> dict[str, Any]:
    return _row(world, at, provider="anthropic", usage_ref=f"asked:everyday={HAIKU}")


def _stand_in(world: World, at: datetime) -> dict[str, Any]:
    return _row(world, at, provider="gemini", usage_ref=f"asked:everyday={HAIKU};other={FLASH}")


def _alone(world: World, at: datetime) -> dict[str, Any]:
    return _row(world, at, provider="gemini", usage_ref=None)


def test_admin_says_on_only_while_claude_really_answers(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(admin_http, "ConversationProviderAdmin", _Admitted)
    monkeypatch.setattr(admin_http, "require_admin_surface", lambda request, settings: None)
    monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))

    async def story(world: World) -> None:
        setup, tenant = world.setup, world.ids.tenant
        settings = setup.settings.model_copy(update={"operations_tenant_id": tenant})
        admin_http.install_ai_replies_admin_http(
            setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
        )
        saved = datetime.now(UTC) - timedelta(hours=1)
        key = uuid4()

        async def state() -> str:
            got = await cast(Any, world).http.get(ADMIN)
            assert got.status_code == 200, got.text
            return str(got.json()["claude"]["state"])

        async def answers(*rows: dict[str, Any]) -> None:
            async with setup.sessions() as db, db.begin():
                await db.execute(delete(LeadAiReply))
                for row in rows:
                    await db.execute(insert(LeadAiReply).values(**row))

        def later(**by: int) -> datetime:
            return saved + timedelta(**by)

        async with setup.sessions() as db, db.begin():
            await db.execute(
                insert(IntegrationSecret).values(
                    id=key,
                    tenant_id=tenant,
                    purpose="provider_key",
                    sealed="v2.fictional.fictional",
                    seal_key_id="0" * 16,
                    hint="fict",
                    meta={
                        "provider": "anthropic",
                        "kind": "anthropic",
                        "base_url": BASES["anthropic"],
                        "tested": True,
                    },
                    created_at=saved,
                )
            )
        assert await state() == "saved"
        # Google alone just after the save: the runner hadn't seen the key yet.
        await answers(_alone(world, later(minutes=1)))
        assert await state() == "saved"
        # Still alone later: it can't open the key.
        await answers(_alone(world, later(minutes=9)))
        assert await state() == "not_open"
        # A request that got no answer is on the bill, but it doesn't make it "On".
        lost = {**_by_claude(world, later(minutes=9)), "outcome": "failed"}
        await answers(lost)
        assert await state() == "saved"
        await answers(_by_claude(world, later(minutes=9)), _stand_in(world, later(minutes=10)))
        assert await state() == "answers"
        # A key that stopped working: Google has stood in for every one of the last answers.
        await answers(
            _by_claude(world, later(minutes=9)),
            *(_stand_in(world, later(minutes=10 + i)) for i in range(5)),
        )
        assert await state() == "silent"
        # Taken away in Admin: the answers from before don't keep it "On".
        await answers(_by_claude(world, later(minutes=9)))
        assert await state() == "answers"
        async with setup.sessions() as db, db.begin():
            await db.execute(
                update(IntegrationSecret).values(retired_at=later(minutes=20), retired_by="test")
            )
        assert await state() == "no_key"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_key_taken_away_stops_the_runner_before_the_next_chat(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    async def story(world: World) -> None:
        net = _two_levels(world, monkeypatch)
        setup, key = world.setup, uuid4()
        meta = {"provider": "anthropic", "kind": "anthropic", "tested": True}
        async with setup.sessions() as db, db.begin():
            await db.execute(
                insert(IntegrationSecret).values(
                    id=key,
                    tenant_id=world.ids.tenant,
                    purpose="provider_key",
                    sealed="v2.fictional.fictional",
                    seal_key_id="0" * 16,
                    hint="fict",
                    meta={**meta, "base_url": BASES["anthropic"]},
                    created_at=datetime.now(UTC),
                )
            )
        monkeypatch.setenv(claude_key.SEEN, f"{world.ids.tenant}:{key}")
        async with setup.sessions() as db:
            assert not await claude_key.changed(db)
        file = tmp_path / "database-url"
        file.write_text(setup.engine.url.render_as_string(hide_password=False))
        arguments = Namespace(apply=True, loop=True, limit=10, interval=1.0, database_url_file=file)
        running = asyncio.create_task(cli._run(arguments, lambda config: world.model))
        await asyncio.sleep(1.5)
        assert not running.done()
        # A second runner beside it does nothing at all.
        assert await cli._run(arguments, lambda config: world.model) == 0
        assert '"stopped": "another_runner"' in capsys.readouterr().out
        async with setup.sessions() as db, db.begin():
            await db.execute(
                update(IntegrationSecret).values(retired_at=datetime.now(UTC), retired_by="test")
            )
        assert await asyncio.wait_for(running, 20) == 0
        assert '"stopped": "claude_key_changed"' in capsys.readouterr().out
        assert net.asked == []

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_two_passes_at_once_never_answer_a_chat_twice(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        net = _two_levels(world, monkeypatch)
        await world.configure(replace(HOMES, mode="suggest"))
        await world.writes("whatsapp", "Is parking covered?")
        await world.writes("messenger", "Is there a garden?")
        for lead, channel in ((world.ids.asha, "whatsapp"), (world.ids.ravi, "messenger")):
            asked = await cast(Any, world).http.post(
                f"{BASE}/leads/{lead}/ai-draft", json={"channel": channel}, headers=WRITE
            )
            assert asked.json()["status"] == "queued", asked.text
        world.sync()
        passes = await asyncio.gather(
            *(
                cli.thinking_pass(world.setup.sessions, lambda _: world.model, now=world.now)
                for _ in range(2)
            )
        )
        answered = [line["reply"] for lines in passes for line in lines if "reply" in line]
        assert len(answered) == len(set(answered)) == 2 == len(net.asked)
        assert [row.outcome for row in await world.rows()] == ["drafted", "drafted"]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_environments_own_caps_hold_with_the_dearer_model(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        net = _two_levels(world, monkeypatch)
        await world.configure(replace(HOMES, mode="suggest"))
        await world.writes("whatsapp", "What time do you open? And where is the office?")

        async def caps(**config: int) -> None:
            async with world.setup.sessions() as db, db.begin():
                await db.execute(delete(AiSpendSettings))
                await db.execute(
                    insert(AiSpendSettings).values(
                        id=uuid4(),
                        revision=1,
                        config={**policy.defaults("staging"), **config},
                        created_at=datetime.now(UTC),
                    )
                )

        async def ask() -> str:
            asked = await cast(Any, world).http.post(
                f"{BASE}/leads/{world.ids.asha}/ai-draft",
                json={"channel": "whatsapp"},
                headers=WRITE,
            )
            assert asked.json()["status"] == "queued", asked.text
            world.sync()
            await cli.thinking_pass(
                world.setup.sessions,
                lambda _: world.model,
                now=world.now,
                spend_environment="staging",
            )
            return net.models[-1]

        await caps(daily_cap_inr=2, monthly_cap_inr=500)
        assert await ask() == HAIKU  # a hard chat, but two rupees don't hold the dearer model
        await caps(daily_cap_inr=100, monthly_cap_inr=2)
        assert await ask() == HAIKU
        await caps(daily_cap_inr=100, monthly_cap_inr=500)
        assert await ask() == SONNET
        async with world.setup.sessions() as db:
            room = await db.run_sync(
                lambda sync: guard.left(sync.connection(), environment="staging", now=world.now)
            )
        assert 99 < room < 100

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_share_of_the_stronger_model_at_its_limit(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        start = datetime.now(UTC) - timedelta(hours=5)

        async def left(share: int, hard: int, others: int) -> bool:
            """Oldest first: twenty old hard ones, then ``others`` and ``hard``."""
            refs = [f"asked:hard={SONNET}"] * 20 + [f"asked:everyday={HAIKU}"] * others
            refs += [f"asked:everyday={HAIKU};hard={SONNET}"] * hard
            async with world.setup.sessions() as db, db.begin():
                await db.execute(delete(LeadAiReply))
                await db.execute(
                    insert(LeadAiReply),
                    [
                        _row(world, start + timedelta(seconds=i), usage_ref=ref)
                        for i, ref in enumerate(refs)
                    ],
                )
                return await admin_settings.share_left(db, {"hard_share": share})

        # The 99 before this one: with it, never more than the share of a hundred.
        assert await left(15, 14, 85)
        assert not await left(15, 15, 84)
        assert not await left(0, 0, 99)
        assert await left(100, 99, 0)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_another_draft_after_the_ready_one_is_really_another(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        net = _two_levels(world, monkeypatch)
        await world.configure(replace(WITH_PRICES, mode="auto"))
        await world.writes("whatsapp", "What is the price of a 3 BHK?")
        await world.tick()
        assert net.models == [HAIKU]  # left to a person, with its draft

        async def tap() -> Any:
            asked = await cast(Any, world).http.post(
                f"{BASE}/leads/{world.ids.asha}/ai-draft",
                json={"channel": "whatsapp"},
                headers=WRITE,
            )
            return asked.json()

        # The first tap gets the draft that is ready, for nothing.
        first = await tap()
        assert (first["status"], first["draft"]) == ("drafted", GOOD["reply"])
        # The second wants other words: the stronger model writes them.
        assert (await tap())["status"] == "queued"
        world.sync()
        await world.tick()
        assert net.models == [HAIKU, SONNET]

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_lead_of_metas_ads_stays_without_a_name_on_both_calls(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        net = _two_levels(world, monkeypatch, answers=0)
        net.claude_says = [claude_said(BAD), claude_said(GOOD), httpx.ReadTimeout("slow")]
        await world.configure(replace(HOMES, mode="suggest"))
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(Lead).where(Lead.id == world.ids.asha).values(source="meta"))
            lead = await db.scalar(select(Lead).where(Lead.id == world.ids.asha))
            assert lead is not None
            private = [lead.name.split()[0], str(lead.phone)[-10:]]
            assert await db.scalar(text("SELECT 1")) == 1
        await world.writes("whatsapp", "Can I come for a site visit on Sunday?")
        await _draft(world, world.ids.asha, "whatsapp")
        await _draft(world, world.ids.asha, "whatsapp")
        # A refused draft and a second try; then Claude silent and Google in its place.
        assert len(net.asked) == 4 and net.models[-1] == FLASH
        for _, sent in net.asked:
            words = str(sent)
            assert "first name: unknown" in words
            assert not any(part in words for part in private)

    live(postgres_harness, tmp_path, monkeypatch, story)


# ----- while the runner is away, as at a release -----------------------------------------------


async def _api_ticks(world: World) -> None:
    """The minute loop of the API, which goes on while no runner answers."""
    world.later(seconds=1)
    async with httpx.AsyncClient() as client:
        await runner.tick(world.setup.sessions, client, now=world.now)


@pytest.mark.parametrize("api", ["runs", "is away too"])
def test_what_came_while_the_runner_was_away_is_answered_once(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, api: str
) -> None:
    """Six minutes without a runner: one message it had begun with, one that came meanwhile."""

    async def story(world: World) -> None:
        world.model = ScriptedModel(
            {"handoff": False, "reason": "ok", "reply": "Yes, it is.", "step": "none"}
        )
        await world.writes("whatsapp", "Is parking covered?")
        await _api_ticks(world)
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(LeadAiReply).values(reason=cli.THINKING))  # it stops here
        await world.writes("messenger", "Is the parking covered?")
        for _ in range(6):
            world.later(minutes=1)
            if api == "runs":
                await _api_ticks(world)
        assert FakeCloud.sent == [] and FakeGraph.sent == []
        async with world.setup.sessions() as db, db.begin():
            await cli.take_up(db)  # as it starts
        for _ in range(3):
            await world.tick()
            assert len(FakeCloud.sent) == len(FakeGraph.sent) == 1
        assert [row.outcome for row in await world.rows()] == ["sent", "sent"]
        assert await world.bell() == []

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("api", ["runs", "is away too"])
def test_after_too_long_a_person_is_told_and_nothing_is_dropped(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, api: str
) -> None:
    async def story(world: World) -> None:
        for channel in ("whatsapp", "messenger"):
            await world.writes(channel, "Is parking covered?")
        for _ in range(12):
            if api == "runs":
                await _api_ticks(world)
            world.later(minutes=1)
        async with world.setup.sessions() as db, db.begin():
            await cli.take_up(db)
        for _ in range(2):
            await world.tick()
        assert FakeCloud.sent == [] and FakeGraph.sent == []
        rows = await world.rows()
        assert [(row.outcome, row.reason) for row in rows] == [("handoff", "late")] * 2
        assert len(await world.bell(world.ids.seller)) == 2

    live(postgres_harness, tmp_path, monkeypatch, story)
