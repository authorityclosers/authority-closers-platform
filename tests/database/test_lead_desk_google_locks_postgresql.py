"""No lead source is locked while Google Ads answers a pull (on disposable PostgreSQL with
Google faked): a website form keeps its leads coming in, a manager can switch the account off
at once, each account is filed by itself, and only one pull runs at a time.
"""

from __future__ import annotations

import asyncio
import base64
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk.connectors import google_ads_api as api
from ac_platform.lead_desk.connectors import google_pull
from ac_platform.lead_desk.models import Lead, LeadSource
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import _setup
from tests.database.test_lead_desk_postgresql import _organisation

NOW = 2_000_000_000


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class SlowAds:
    """Google takes its time answering for the first account; the second one goes wrong."""

    def __init__(self) -> None:
        self.asked, self.answer = asyncio.Event(), asyncio.Event()

    async def access_token(self, refresh_token: str) -> str:
        return "fictional"

    async def submissions(
        self, account: api.Account, access: str, *, since: int
    ) -> list[dict[str, Any]]:
        if account.customer_id == "101":
            self.asked.set()
            await self.answer.wait()
        if account.customer_id == "102":
            raise RuntimeError("made up")
        answers = {
            "FULL_NAME": f"Fictional {account.customer_id}",
            "PHONE_NUMBER": f"+919800000{account.customer_id}",
        }
        return [
            {
                "lead_id": f"sub-{account.customer_id}",
                "user_column_data": [
                    {"column_id": column, "string_value": value}
                    for column, value in answers.items()
                ],
            }
        ]


def test_no_source_is_locked_while_google_answers(postgres_harness: Any, tmp_path: Path) -> None:
    cfg = api.config(
        {
            "AC_GOOGLE_ADS_CLIENT_ID": "client-1",
            "AC_GOOGLE_ADS_CLIENT_SECRET": "client-secret",
            "AC_GOOGLE_ADS_DEVELOPER_TOKEN": "dev-token",
            "AC_LEAD_DESK_TOKEN_KEY": base64.urlsafe_b64encode(b"k" * 32).decode(),
        }
    )
    assert cfg is not None

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            made = datetime.now(UTC)
            ids: dict[str, UUID] = {}
            async with setup.sessions() as db, db.begin():
                for number, customer in enumerate(("form", "101", "102", "103")):
                    ids[customer] = uuid4()
                    sealed = {
                        what: api.seal(cfg.token_key, "made-up", customer_id=customer, what=what)
                        for what in ("token", "key")
                    }
                    db.add(
                        LeadSource(
                            id=ids[customer],
                            tenant_id=setup.state.tenant_id,
                            kind="webhook",
                            label=f"Fictional {customer}",
                            token_sha256=None,
                            config={}
                            if customer == "form"
                            else {
                                "connector": "google_ads",
                                "customer_id": customer,
                                "account_name": f"Fictional {customer}",
                                "login_customer_id": "100",
                                "forms": "all",
                                **sealed,
                            },
                            active=True,
                            received=0,
                            created_by_person_id=setup.state.person_id,
                            created_at=made + timedelta(seconds=number),
                            updated_at=made,
                        )
                    )
            ads = SlowAds()
            pull = asyncio.create_task(
                google_pull.pull_due(setup.sessions, cfg, cast(Any, ads), now=NOW)
            )
            await asyncio.wait_for(ads.asked.wait(), timeout=10)
            # Google is still answering: every source is free, and the account goes off at once.
            async with setup.sessions() as db, db.begin():
                free = (await db.scalars(select(LeadSource).with_for_update(nowait=True))).all()
                assert {source.id for source in free} == set(ids.values())
                for source in free:
                    if source.id == ids["101"]:
                        source.active = False
            # A second API process leaves this pull to the first.
            assert (
                await google_pull.pull_due(setup.sessions, cfg, cast(Any, SlowAds()), now=NOW) == 0
            )
            ads.answer.set()
            assert await asyncio.wait_for(pull, timeout=10) == 1
            async with setup.sessions() as db:
                # The account switched off took nothing; the last one was read all the same.
                assert (await db.scalars(select(Lead.name))).all() == ["Fictional 103"]
                pulled = {
                    source.id: (source.config or {}).get("last_pulled_at")
                    for source in (await db.scalars(select(LeadSource))).all()
                }
                assert pulled == {
                    ids[customer]: NOW if customer == "103" else None for customer in ids
                }
            # The account read isn't due again until ten minutes have passed.
            assert (
                await google_pull.pull_due(setup.sessions, cfg, cast(Any, SlowAds()), now=NOW + 60)
                == 0
            )
        finally:
            await setup.engine.dispose()

    run(exercise())
