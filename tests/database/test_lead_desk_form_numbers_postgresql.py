"""Every website lead is kept, or refused with the reason (22 Dec 2026), over HTTP.

A form's own number says which of its leads this is, only for that source and that person:
two forms may both count from 1, and a form may send its own number with every lead. The same
lead sent twice is still one lead. A lead with no name, phone or email is refused in words.
Disposable PostgreSQL, fictional rows only.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from sqlalchemy import func, select, update

from ac_platform.lead_desk.models import Lead, LeadEvent
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _organisation

BASE = "/v1/lead-desk"
WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def test_every_website_lead_is_kept_or_refused_in_words(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            transport = httpx.ASGITransport(app=setup.app)
            async with (
                httpx.AsyncClient(transport=transport, base_url=ORIGIN) as admin,
                httpx.AsyncClient(transport=transport, base_url=ORIGIN) as site,
            ):
                admin.cookies.set(setup.settings.session_cookie_name, setup.token)

                async def form(label: str) -> tuple[str, dict[str, str]]:
                    made = await admin.post(
                        f"{BASE}/sources", headers=WRITE, json={"kind": "webhook", "label": label}
                    )
                    assert made.status_code == 201, made.text
                    source = made.json()
                    return (
                        f"{BASE}/capture/{source['source_id']}",
                        {"X-Lead-Desk-Key": source["token"]},
                    )

                contact, course = await form("Contact form"), await form("Course form")

                async def send(form: tuple[str, dict[str, str]], **lead: Any) -> dict[str, Any]:
                    answer = await site.post(form[0], headers=form[1], json=lead)
                    assert answer.status_code == 202, answer.text
                    body: dict[str, Any] = answer.json()
                    return body

                one = {"id": 1, "name": "Fictional One", "phone": "98000 00401"}
                two = {"id": 1, "name": "Fictional Two", "phone": "98000 00402"}
                # Both forms count from 1: two people, two leads.
                first, second = await send(contact, **one), await send(course, **two)
                assert (first["outcome"], second["outcome"]) == ("created", "created")
                assert first["lead_id"] != second["lead_id"]
                # The same lead sent again is the same lead.
                assert (await send(contact, **one))["outcome"] == "known"
                assert (await send(course, **two))["outcome"] == "known"

                # A form that sends its own number with every lead: each person is kept, and a
                # person who writes again has asked again, once per message.
                three = {"id": 1, "name": "Fictional Three", "phone": "98000 00403"}
                assert (await send(contact, **three))["outcome"] == "created"
                assert (await send(contact, **three))["outcome"] == "known"
                for outcome in ("repeat", "known"):
                    assert (await send(contact, **one, message="Call me back"))[
                        "outcome"
                    ] == outcome

                # A lead kept under the bare number, before numbers carried their source.
                four = {"id": 77, "name": "Fictional Four", "phone": "98000 00404"}
                kept = await send(contact, **four)
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Lead).where(Lead.id == kept["lead_id"]).values(source_ref="77")
                    )
                assert (await send(contact, **four))["outcome"] == "known"
                five = {"id": 77, "name": "Fictional Five", "email": "five@example.test"}
                assert (await send(course, **five))["outcome"] == "created"

                # One left only a phone, the next only an email, under the same number: two
                # people, with no names and with the same first name. Each sent again is known.
                short = await form("Short form")
                for number, name in ((5, {}), (6, {"name": "Asha"})):
                    phone = {"id": number, **name, "phone": f"98000 0041{number}"}
                    email = {"id": number, **name, "email": f"short{number}@example.test"}
                    assert (await send(short, **phone))["outcome"] == "created"
                    assert (await send(short, **phone))["outcome"] == "known"
                    for outcome in ("created", "known"):
                        assert (await send(short, **email))["outcome"] == outcome

                empty = await site.post(contact[0], headers=contact[1], json={"message": "Hello"})
                assert empty.status_code == 422
                assert "no name, phone number or email" in empty.json()["detail"]

            async with setup.sessions() as db:
                tenant = setup.state.tenant_id
                assert (
                    await db.scalar(select(func.count()).where(Lead.tenant_id == tenant)),
                    await db.scalar(
                        select(func.count()).where(
                            LeadEvent.tenant_id == tenant, LeadEvent.kind == "repeat"
                        )
                    ),
                ) == (9, 1)
        finally:
            await setup.engine.dispose()

    run(exercise())
