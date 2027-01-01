"""Account-scoped call choices and replay on disposable PostgreSQL."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, update

from ac_platform.identity.models import Person, Session
from ac_platform.lead_desk.models import Lead
from ac_platform.tenancy.models import OrganisationDomainSetting
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def _phone_sessions(here: Any) -> None:
    """Both sides of the account switch use the same verified company domain."""
    async with here.setup.sessions() as db, db.begin():
        db.add(
            OrganisationDomainSetting(
                tenant_id=here.tenant_id,
                version=1,
                verified_domains=["example.test"],
                proof={},
                auto_join=False,
                command_id=uuid4(),
            )
        )
        for state in (here.seller, here.setup.state):
            person = await db.get(Person, state.person_id)
            session = await db.get(Session, state.session_id)
            assert person and person.email_verified_at and person.email
            assert session and session.person_id == person.id
            session.company_platform = "android"
            session.company_email = person.email


def test_choose_once_replay_and_recheck_account(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            number = str(9 * 10**9 + uuid4().int % 10**9)
            other = str(8 * 10**9 + uuid4().int % 10**9)
            first = await here.add("Lead A", number)
            second = await here.add("Lead B", other)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(second))
                    .values(payload={"alternate_phone": number})
                )
            await _phone_sessions(here)
            person = here.seller.person_id
            tenant = here.tenant_id
            headers = WRITE | {
                "X-Auto-Capture-Identity": f"{tenant}:{person}",
                "X-Lead-Desk-Sender": f"{person}:{tenant}",
                "User-Agent": "SalesXrayApp/1.0 SalesXrayCompany/1",
            }
            phone = f"{BASE}/phone-log"
            waiting = f"{BASE}/waiting-calls"
            now = datetime.now(UTC) - timedelta(minutes=2)
            call = {"number": number, "direction": "incoming", "duration_seconds": 20}
            body = {
                "device_id": str(uuid4()),
                "calls": [
                    dict(call, log_id=str(i), started_at=(now + timedelta(seconds=i)).isoformat())
                    for i in range(2)
                ],
            }
            for _ in range(2):
                sent = await here.client.post(phone, json=body, headers=headers)
                assert sent.status_code == 200 and sent.json()["logged"] == 0
            result = await here.client.get(waiting, headers=headers)
            assert number not in result.text
            (group,) = result.json()["groups"]
            assert {lead["id"] for lead in group["leads"]} == {first, second}
            assert len(group["calls"]) == 2
            url = waiting + "/" + group["ref"]
            assert (
                await here.client.post(url + "/" + str(uuid4()), headers=headers)
            ).status_code == 404

            async def assign(owner: UUID) -> None:
                async with here.setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Lead).where(Lead.id == UUID(first)).values(owner_person_id=owner)
                    )

            await assign(here.setup.state.person_id)
            changed = (await here.client.get(waiting, headers=headers)).json()["groups"]
            assert len(changed[0]["calls"]) == 2
            assert [item["id"] for item in changed[0]["leads"]] == [second]
            assert (await here.client.post(url + "/" + first, headers=headers)).status_code == 404
            await assign(person)
            here.as_admin()
            assert (await here.client.get(waiting, headers=headers)).status_code == 409
            assert (await here.client.post(url + "/" + first, headers=headers)).status_code == 425
            here.as_seller()
            for _ in range(2):
                saved = await here.client.post(url + "/" + second, headers=headers)
                assert saved.status_code == 200
            assert not (await here.client.get(waiting, headers=headers)).json()["groups"]
            again = await here.client.post(phone, json=body, headers=headers)
            assert again.json()["already"] == 2
            fresh = dict(
                body,
                calls=[
                    dict(
                        call,
                        log_id="next",
                        started_at=now.replace(second=0).isoformat(),
                        duration_seconds=18,
                    )
                ],
            )
            receipt = await here.client.post(phone, json=fresh, headers=headers)
            assert receipt.json()["calls"][0]["lead_id"] == second
            assert len([e for e in await here.events(second) if e.kind == "call"]) == 3
            assert not [e for e in await here.events(first) if e.kind == "call"]

    run(exercise())


def test_company_calls_include_saved_calls_and_bind_the_selected_company(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            number = str(9 * 10**9 + uuid4().int % 10**9)
            lead = await here.add("Lead", number)
            person = here.seller.person_id
            tenant = here.tenant_id
            url = BASE + "/company-calls"
            sender = {"X-Lead-Desk-Sender": f"{person}:{tenant}"}
            posted = await here.client.post(
                BASE + "/phone-log",
                json={
                    "device_id": str(uuid4()),
                    "calls": [
                        {
                            "log_id": "a",
                            "number": number,
                            "started_at": datetime.now(UTC).isoformat(),
                            "direction": "incoming",
                            "duration_seconds": 18,
                        }
                    ],
                },
                headers=WRITE,
            )
            assert posted.json()["logged"] == 1
            headers = sender | {"X-Call-History": "on"}
            reply = await here.client.get(url, headers=headers)
            assert reply.headers["cache-control"] == "private, no-store"
            day = reply.json()
            assert day["team"] is False and day["tenantId"] == str(tenant)
            (call,) = day["calls"]
            assert call["leadId"] == lead and call["seconds"] == 18
            assert call["outcome"] == "connected" and call["direction"] == "incoming"
            assert number not in reply.text
            for period in ("today", "week"):
                for extra in ({}, {"X-Call-History": "off"}):
                    saved = await here.client.get(
                        url, headers=sender | extra | {"X-Call-Period": period}
                    )
                    assert saved.json()["calls"] == [call]
            wrong = headers | {"X-Lead-Desk-Sender": f"{person}:{uuid4()}"}
            assert (await here.client.get(url, headers=wrong)).status_code == 409
            here.as_admin()
            assert (await here.client.get(url, headers=headers)).status_code == 409
            admin = {"X-Lead-Desk-Sender": f"{here.setup.state.person_id}:{tenant}"}
            team = (await here.client.get(url, headers=admin)).json()
            assert team["team"] is True and not team["calls"][0]["attach"]

    run(exercise())


def test_disclosed_team_call_readers_match_the_server() -> None:
    from ac_platform.lead_desk.store import SEERS

    assert {"owner", "admin", "manager", "viewer"} == SEERS


def test_two_phones_repeating_a_hundred_calls_count_each_once(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            number = str(9 * 10**9 + uuid4().int % 10**9)
            lead = await here.add("Lead", number)
            await _phone_sessions(here)
            person, tenant = here.seller.person_id, here.tenant_id
            headers = WRITE | {
                "User-Agent": "SalesXrayApp/1.0 SalesXrayCompany/1",
                "X-Auto-Capture-Identity": f"{tenant}:{person}",
                "X-Lead-Desk-Sender": f"{person}:{tenant}",
            }
            start = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=30)
            events: set[str] = set()
            for device in range(2):
                body = {
                    "device_id": str(uuid4()),
                    "calls": [
                        {
                            "log_id": f"{device}-{i}",
                            "number": number,
                            "started_at": (start + timedelta(seconds=15 * i)).isoformat(),
                            "direction": "incoming",
                            "duration_seconds": 10,
                        }
                        for i in range(100)
                    ],
                }
                for attempt in range(2):
                    response = await here.client.post(
                        BASE + "/phone-log", json=body, headers=headers
                    )
                    assert response.status_code == 200
                    receipt = response.json()
                    totals = receipt["logged"], receipt["already"], receipt["skipped"]
                    ids = {item["event_id"] for item in receipt["calls"]}
                    if device == 0 and attempt == 0:
                        assert totals == (100, 0, 0)
                        assert len(ids) == 100
                        events = ids
                    else:
                        assert totals == (0, 100, 0)
                        assert ids == events
            assert (await here.stored(lead)).calls == 100
            assert {str(e.id) for e in await here.events(lead) if e.kind == "call"} == events
            result = await here.client.get(
                BASE + "/company-calls",
                headers=headers | {"X-Call-History": "on", "X-Call-Period": "week"},
            )
            assert result.status_code == 200
            calls = [row for row in result.json()["calls"] if row["leadId"] == lead]
            assert len(calls) == 100
            assert {row["id"] for row in calls} == events
            assert sum(row["seconds"] for row in calls) == 1000

    run(exercise())
