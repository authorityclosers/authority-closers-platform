"""Claude's two levels on PostgreSQL: the share, the caps, another draft, and Admin's words.

Made-up chats; both companies are faked and no key is real.
"""

from argparse import Namespace
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest
from sqlalchemy import insert, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.http.routes import RouteContext
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.lead_desk.ai_replies import (
    admin_http,
    admin_settings,
    claude,
    claude_key,
    cli,
    companies,
    registry,
)
from ac_platform.lead_desk.models import LeadAiReply
from ac_platform.provider_hub.adapters import BASES
from tests.database.test_ai_replies_trust_postgresql import BASE, World, live
from tests.database.test_ai_replies_trust_postgresql import postgres_harness as _harness
from tests.database.test_lead_desk_ai_replies_postgresql import ADMIN, WRITE, _Admitted
from tests.unit.lead_desk_ai_replies.businesses import HOMES
from tests.unit.lead_desk_ai_replies.test_ai_reply_levels import (
    FAKE_KEY,
    GOOD,
    HAIKU,
    SONNET,
    TWO,
    Net,
    said,
)

postgres_harness = _harness


def _two_levels(world: World, monkeypatch: pytest.MonkeyPatch, answers: int = 12) -> Net:
    monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))
    net = Net(*(said(GOOD) for _ in range(answers)))
    monkeypatch.setattr(claude.httpx, "post", net.post)
    world.model = cast(
        Any,
        registry.ProviderModel(
            {}, client=lambda: net, claude_client=lambda: claude.Claude(FAKE_KEY)
        ),
    )
    return net


async def _draft(world: World, lead: Any, channel: str) -> None:
    asked = await cast(Any, world).http.post(
        f"{BASE}/leads/{lead}/ai-draft", json={"channel": channel}, headers=WRITE
    )
    assert asked.json()["status"] == "queued", asked.text
    world.sync()
    await world.tick()


def test_the_share_the_caps_and_another_draft(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        net = _two_levels(world, monkeypatch)
        await world.configure(replace(HOMES, mode="suggest"))
        await world.admin(hard_share=1)
        await world.writes("whatsapp", TWO)
        # A hard chat goes to the stronger model, and with its cost onto the row.
        await _draft(world, world.ids.asha, "whatsapp")
        assert net.models == [SONNET]
        [row] = await world.rows()
        assert (row.outcome, row.provider, row.model) == ("drafted", "anthropic", SONNET)
        assert row.usage_ref == f"asked:hard={SONNET}" and row.cost_inr
        assert (row.input_tokens, row.output_tokens) == (2100, 300)
        # One in a hundred was allowed: the next hard one is the everyday model's.
        await _draft(world, world.ids.asha, "whatsapp")
        assert net.models[-1] == HAIKU
        # With share left, a plain question is the everyday model's, and the seller's second
        # tap for the same message the stronger one's.
        await world.admin(hard_share=50)
        await world.writes("messenger", "Is parking covered?")
        await _draft(world, world.ids.ravi, "messenger")
        assert net.models[-1] == HAIKU
        await _draft(world, world.ids.ravi, "messenger")
        assert net.models[-1] == SONNET
        # Hardly any rupees left for this company: not the dearer model.
        await world.admin(cap_inr=100, company_cap_inr=2)
        await _draft(world, world.ids.ravi, "messenger")
        assert net.models[-1] == HAIKU and len(net.models) == 5

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_admin_says_what_is_missing_and_an_old_page_resets_nothing(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(admin_http, "ConversationProviderAdmin", _Admitted)
    monkeypatch.setattr(admin_http, "require_admin_surface", lambda request, settings: None)

    async def story(world: World) -> None:
        setup, tenant = world.setup, world.ids.tenant
        settings = setup.settings.model_copy(update={"operations_tenant_id": tenant})
        admin_http.install_ai_replies_admin_http(
            setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
        )
        http = cast(Any, world).http

        async def view() -> dict[str, Any]:
            got = await http.get(ADMIN)
            assert got.status_code == 200, got.text
            return dict(got.json())

        monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini",))
        assert (await view())["claude"]["state"] == "not_named"
        monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))
        first = await view()
        assert first["claude"]["state"] == "no_key"
        assert first["claude"]["words"].startswith("Add the Claude key")
        assert first["claude"]["href"] == "/sales-xray/providers"
        assert first["provider_label"] == "Google Gemini"
        assert [item["model"] for item in first["reply_models"]][:2] == [HAIKU, SONNET]

        async with setup.sessions() as db, db.begin():
            await db.execute(
                insert(IntegrationSecret).values(
                    id=uuid4(),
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
                        "models": [HAIKU, SONNET],
                    },
                    created_at=datetime.now(UTC),
                )
            )
        assert (await view())["claude"]["state"] == "saved"
        _two_levels(world, monkeypatch)
        world.sync()
        await world.writes("whatsapp", "Is parking covered?")
        await world.tick()
        done = await view()
        assert done["claude"]["state"] == "answers"
        assert done["provider_label"] == "Anthropic Claude"

        # A page of before today sends the settings it knows; the levels stay as saved.
        await world.admin(hard_share=7, hard_thinking="high")
        now = await view()
        old = {key: now["config"][key] for key in ("enabled", "provider", "model", "period")}
        saved = await http.put(
            f"{ADMIN}/settings",
            json={"expected_revision": now["revision"], "config": {**old, "cap_inr": 300}},
            headers=WRITE,
        )
        assert saved.status_code == 200, saved.text
        config = saved.json()["config"]
        assert (config["hard_share"], config["hard_thinking"], config["cap_inr"]) == (
            7,
            "high",
            300,
        )
        async with setup.sessions() as db:
            assert await db.scalar(
                select(AuditEvent.id).where(AuditEvent.action == "lead_desk_ai.settings_saved")
            )
            # Only answers that asked a level count for the share.
            await db.execute(update(LeadAiReply).values(usage_ref=None))
            assert await admin_settings.share_left(db, {"hard_share": 1})

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_runner_starts_again_when_another_key_is_saved(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    async def story(world: World) -> None:
        net = _two_levels(world, monkeypatch)
        await world.writes("whatsapp", "Is parking covered?")
        file = tmp_path / "database-url"
        file.write_text(world.setup.engine.url.render_as_string(hide_password=False))
        # It was started with a saved key that isn't there any more.
        monkeypatch.setenv(claude_key.SEEN, f"{world.ids.tenant}:{uuid4()}")
        arguments = Namespace(apply=True, loop=True, limit=10, interval=1.0, database_url_file=file)
        assert await cli._run(arguments, lambda config: world.model) == 0
        assert '"stopped": "claude_key_changed"' in capsys.readouterr().out
        assert net.asked == []

    live(postgres_harness, tmp_path, monkeypatch, story)
