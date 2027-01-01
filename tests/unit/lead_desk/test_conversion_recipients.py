"""Run the actual dispatch loops and recipient predicate with no network requests."""

from __future__ import annotations

import asyncio
import hashlib
import re
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from sqlalchemy import Connection, create_engine

from ac_platform.lead_desk.connectors import meta_capi
from ac_platform.lead_desk.conversion_recipients import has_account
from ac_platform.lead_desk.journey import engine, mapping
from ac_platform.lead_desk.journey.providers import Answer, digest, hashed_e164, hashed_phone
from ac_platform.lead_desk.models import Lead

NATIONAL = "8" + "0" * 9
NUMBER = "+91" + NATIONAL
ADDRESS = "sample@example.invalid"
NOW = datetime.now(UTC)


@pytest.fixture
def directory() -> Iterator[Connection]:
    # Minimal in-memory projection of the directory and PostgreSQL string functions.
    with create_engine("sqlite://").connect() as db:
        raw = db.connection.driver_connection
        raw.create_function("regexp_replace", 4, lambda s, p, r, flags: re.sub(p, r, s))
        raw.create_function("convert_to", 2, lambda s, charset: s.encode() if s else None)
        raw.create_function("sha256", 1, lambda b: hashlib.sha256(b).digest() if b else None)
        raw.create_function("encode", 2, lambda b, fmt: b.hex() if b else None)
        raw.executescript("""
            CREATE TABLE persons (email, whatsapp_number);
            CREATE TABLE person_emails (email);
            CREATE TABLE provider_identities (email);
            CREATE TABLE sales_xray_profiles (phone_number_e164);
            CREATE TABLE organisation_invites (
                tenant_id, accepted_person_id, email_normalized, status
            );
            CREATE TABLE memberships (tenant_id, person_id);
        """)
        yield db


# Include every registered destination, even ones not yet visible in the UI.
@pytest.mark.parametrize("provider", [*mapping.MODULES, "legacy"])
@pytest.mark.parametrize("match", ["email", "phone", "waiting", "member", "other"])
def test_delivery(
    monkeypatch: pytest.MonkeyPatch, directory: Connection, provider: str, match: str
) -> None:
    tenant, seller = uuid4(), uuid4()
    lead = Lead(
        id=uuid4(),
        tenant_id=tenant,
        email="  " + ADDRESS.upper() + " ",
        phone=NUMBER,
        source="meta",
        source_ref="1" * 15,
        payload={},
        owner_person_id=seller,
    )
    at = NOW - timedelta(days=5)
    destination = "1" * 6
    send = AsyncMock(return_value=Answer(200, None, 1))
    config: dict[str, Any]
    if provider == "legacy":
        send.return_value = meta_capi.Answer(200, None, 1, events_received=1)
        config = {meta_capi.KEY: {"dataset_id": destination, "on": True}}
        body = meta_capi.event_body(
            meta_lead_id=lead.source_ref,
            email=lead.email,
            phone=lead.phone,
            event_name="Lead",
            at=at,
        )
        monkeypatch.setattr(meta_capi, "connection_token", Mock(return_value=object()))
        monkeypatch.setattr(meta_capi, "post_event", send)
    else:
        adapter = mapping.module(provider)
        config = mapping.destination_saved(
            {},
            provider,
            destination_id=destination,
            destination_name="Events",
            on=True,
            test_code=None,
            now=int(at.timestamp()),
        )
        body = adapter.body(adapter.identity(lead), event_name="Lead", at=at)
        monkeypatch.setattr(adapter, "send", send)
        monkeypatch.setattr(engine, "no_by_merge", AsyncMock(return_value=frozenset()))
    assert body
    attempts = 2 if match in {"waiting", "phone"} else 0
    row = SimpleNamespace(
        id=uuid4(),
        tenant_id=tenant,
        lead_id=lead.id,
        event_time=at,
        provider=provider,
        destination=destination,
        dataset_id=destination,
        stage="new",
        stage_key="new",
        event_name="Lead",
        delivered_at=None,
        test=False,
        payload=body,
        payload_sha256=digest(body),
        status="pending",
        attempts=attempts,
        trace_id=None,
        fbtrace_id=None,
    )
    directory.exec_driver_sql("INSERT INTO memberships VALUES (?, ?)", (tenant.hex, seller.hex))
    if match in {"email", "waiting"}:
        directory.exec_driver_sql("INSERT INTO person_emails VALUES (?)", (ADDRESS,))
        if match == "waiting":
            lead.email = None  # The old address is now present only in the frozen event.
    elif match == "phone":
        directory.exec_driver_sql("INSERT INTO sales_xray_profiles VALUES (?)", (NUMBER,))
    elif match == "member":
        directory.exec_driver_sql(
            "INSERT INTO organisation_invites VALUES (?, ?, ?, 'accepted')",
            (tenant.hex, seller.hex, ADDRESS),
        )
    else:
        # The assigned seller, a similar address and the same local digits abroad are fine.
        directory.exec_driver_sql(
            "INSERT INTO persons VALUES (?, ?)", ("x" + ADDRESS, "+44" + NATIONAL)
        )
    db = Mock()
    db.scalars = AsyncMock(return_value=Mock(all=lambda: [row]))
    db.scalar = AsyncMock(side_effect=directory.scalar)
    db.get = AsyncMock(side_effect=[SimpleNamespace(config=config), lead])
    db.execute = AsyncMock()
    if provider == "legacy":
        lines = asyncio.run(meta_capi.deliver(db, Mock(), Mock(), now=NOW))
    else:
        lines = asyncio.run(engine.deliver(db, Mock(), now=NOW))
    db.scalar.assert_awaited_once()
    if match == "other":
        send.assert_awaited_once()
        assert row.status == "delivered"
    else:
        send.assert_not_awaited()
        assert row.status == "dropped"
        assert row.last_error_code == lines[0]["dropped"] == "has_account"
        assert row.payload is None and row.erased_at == NOW and row.attempts == attempts
        db.execute.assert_not_awaited()
        # Show the same delivery status in both recent-event lists.
        empty, recent = Mock(), Mock()
        empty.tuples.return_value = []
        recent.tuples.return_value = [(row, "Sample")]
        legacy = provider == "legacy"
        db.execute = AsyncMock(side_effect=[empty] * (1 if legacy else 3) + [recent])
        db.scalar = AsyncMock(return_value=None)
        summary = meta_capi.summary if legacy else engine.summary
        (item,) = asyncio.run(summary(db, tenant, NOW))["recent"]
        assert item["status"] == "dropped" and item["error"] is None


def test_contacts_are_checked_again_including_previous_numbers(directory: Connection) -> None:
    lead = Lead(id=uuid4(), tenant_id=uuid4(), phone=None, email=None, payload={})
    db = Mock(scalar=AsyncMock(side_effect=directory.scalar))

    def blocked(**payload: Any) -> bool:
        return asyncio.run(has_account(db, lead, payload, {}))

    assert not blocked()
    account = uuid4()
    directory.exec_driver_sql("INSERT INTO memberships VALUES (?, ?)", (uuid4().hex, account.hex))
    directory.exec_driver_sql(
        "INSERT INTO persons VALUES (?, ?)", (ADDRESS, "0 " + NATIONAL[:4] + "-" + NATIONAL[4:])
    )
    assert not blocked()
    assert blocked(old=[{"recipient": hashed_e164(NUMBER)}])
    assert blocked(old={"phone": hashed_phone(NUMBER)})
    lead.phone = "00" + NUMBER[1:]
    assert blocked()
    lead.phone = None
    lead.payload = {"phone_numbers": [NATIONAL]}
    assert blocked()
    lead.payload = {}
    lead.email = ADDRESS
    assert blocked()
    lead.email = "linked@example.invalid"
    assert not blocked()
    directory.exec_driver_sql("INSERT INTO provider_identities VALUES (?)", (lead.email,))
    assert blocked()
    lead.email = None
    directory.exec_driver_sql(
        "INSERT INTO memberships VALUES (?, ?)", (lead.tenant_id.hex, lead.id.hex)
    )
    assert blocked()
