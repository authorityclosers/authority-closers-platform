"""A made-up company with sales leads and people who are not sales, for the purpose tests
(test_purpose_*_postgresql.py). The same moment every time, so its figures can be compared
with the ones kept from before lists had a purpose. Fictional names and numbers only."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4, uuid5

import pytest
from sqlalchemy import update

from ac_platform.identity.models import Person
from ac_platform.lead_desk import store
from ac_platform.lead_desk.models import (
    Lead,
    LeadDealAmount,
    LeadDeskSettings,
    LeadEvent,
    LeadMeeting,
    LeadPipeline,
    LeadTask,
)
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import seed
from tests.database.test_lead_os_acceptance_postgresql import WRITE, World, world

# A Wednesday, noon in India: the same day whenever the tests run.
NOW = datetime(2026, 12, 16, 6, 30, tzinfo=UTC)
PEOPLE = UUID("2f0d1b52-6a55-4c0b-9d0e-3b7c1a9f4e10")
_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
CITIES = ("Pune", "Nashik", "Mumbai", None)
SOURCES = ("manual", "webhook", "meta", "csv")
PRODUCTS = ("Starter plan", "Yearly plan", None)
# (desk stage, the stage's own key) in turn: every kind a number reads.
STAGES = (
    ("new", None),
    ("follow_up", "discussion_incomplete"),
    ("interested", "interested"),
    ("won", "won"),
    ("not_connected", "not_connected"),
    ("interested", "meeting_scheduled"),
    ("lost", "lost"),
    ("interested", "demo_completed"),
)


class Company:
    """The company under test: its sellers, and people added to it a group at a time."""

    def __init__(self, here: World, second: UUID, second_token: str, people: UUID = PEOPLE) -> None:
        self.here = here
        self.people_of = people
        self.tenant_id = here.tenant_id
        self.admin: UUID = here.setup.state.person_id
        self.seller: UUID = here.seller.person_id
        self.second = second
        self.second_token = second_token
        self.names: dict[str, str] = {
            str(self.tenant_id): "tenant",
            str(self.admin): "admin",
            str(self.seller): "seller",
            str(self.second): "second",
        }

    def lead_id(self, group: str, number: int) -> UUID:
        return uuid5(self.people_of, f"{group}-{number}")

    def viewer(self, who: str = "admin") -> store.Viewer:
        person, role = {
            "admin": (self.admin, "admin"),
            "seller": (self.seller, "member"),
            "second": (self.second, "member"),
        }[who]
        return store.Viewer(person_id=person, tenant_id=self.tenant_id, role=role, name=who)

    @asynccontextmanager
    async def desk(self, who: str = "admin") -> AsyncIterator[store.LeadDesk]:
        async with self.here.setup.sessions() as db, db.begin():
            yield store.LeadDesk(db, self.viewer(who), call_mode="phone", now=NOW)

    async def lists(self, *keys: str) -> None:
        """The company's lists, with no purpose said."""
        async with self.here.setup.sessions() as db, db.begin():
            for position, key in enumerate(("main", *keys)):
                db.add(
                    LeadPipeline(
                        tenant_id=self.tenant_id,
                        key=key,
                        name="Leads" if key == "main" else key.capitalize(),
                        position=position,
                        sources=[],
                        created_at=NOW,
                        updated_at=NOW,
                    )
                )

    async def config(self, **changes: Any) -> None:
        async with self.here.setup.sessions() as db, db.begin():
            row = await db.get(LeadDeskSettings, self.tenant_id)
            if row is None:
                db.add(
                    LeadDeskSettings(
                        tenant_id=self.tenant_id, revision=1, config=changes, updated_at=NOW
                    )
                )
            else:
                row.config = {**row.config, **changes}
                row.revision += 1  # As every save does.

    async def purposes(self, **lists: Any) -> None:
        """``creators="partners"``, or the whole entry as it is stored."""
        await self.config(
            lists={
                key: {"purpose": value, "word": None, "people": []}
                if isinstance(value, str)
                else value
                for key, value in lists.items()
            }
        )

    async def people(
        self, group: str, pipeline: str | None, count: int, *, first: int, apart: int = 0
    ) -> None:
        """``count`` people in one list, each with a history: calls that were answered and
        missed, notes, messages, moves, a meeting, a task and what a sale was worth. ``apart``:
        seconds after another group, so that no two of them share a moment."""
        rows: list[Any] = []
        later: list[Any] = []
        for number in range(count):
            stage, step = STAGES[number % len(STAGES)]
            owner = (self.seller, self.second, self.admin, None)[number % 4 if number % 8 else 0]
            made = NOW - timedelta(days=number % 9, hours=number % 5, minutes=3 * number)
            made += timedelta(seconds=apart)
            lead_id = self.lead_id(group, number)
            self.names[str(lead_id)] = f"{group}-{number}"
            due = (
                None
                if stage in ("new", "won", "lost")
                else NOW + timedelta(hours=(-30, -2, 4, 40)[number % 4], seconds=apart)
            )
            called = owner is not None and stage != "new"
            rows.append(
                Lead(
                    id=lead_id,
                    tenant_id=self.tenant_id,
                    revision=1,
                    pipeline_key=pipeline,
                    pipeline="cold" if number % 7 == 6 else "live",
                    source=SOURCES[number % 4],
                    source_label=f"{group} list" if number % 4 == 3 else None,
                    payload={},
                    name=f"Fictional {group} {number:03d}",
                    phone=f"+9198{first + number:08d}",
                    email=f"{group}-{number}@example.test" if number % 2 else None,
                    city=CITIES[number % 4],
                    language="Marathi" if number % 2 else "Hindi",
                    interest=PRODUCTS[number % 3],
                    stage=stage,
                    step=step,
                    stage_at=made + timedelta(minutes=50),
                    owner_person_id=owner,
                    assigned_at=made if owner else None,
                    next_action_at=due,
                    first_contact_at=made + timedelta(minutes=9) if called else None,
                    last_contact_at=made + timedelta(minutes=9) if called else None,
                    attempts=int(called),
                    calls=int(called),
                    repeats=0,
                    test_data=False,
                    created_at=made,
                    updated_at=made,
                    archived_at=NOW if number % 13 == 12 else None,
                )
            )
            tell = _Teller(self.tenant_id, lead_id, later, group, number)
            tell("captured", made, None, source=SOURCES[number % 4])
            if not called:
                continue
            tell(
                "call",
                made + timedelta(minutes=9),
                owner,
                direction="outgoing",
                via="phone",
                duration_seconds=60 + number if number % 3 else 0,
                connected=bool(number % 3),
            )
            tell("note", made + timedelta(minutes=12), owner, text=f"Spoke about {group}")
            if number % 2:
                tell("message", made + timedelta(minutes=14), owner, channel="whatsapp")
            if number % 5 == 1:
                tell(
                    "call",
                    NOW - timedelta(minutes=20 + number, seconds=-apart),
                    owner,
                    direction="missed",
                    via="phone",
                    duration_seconds=0,
                )
            tell(
                "stage",
                made + timedelta(minutes=50),
                owner,
                v=2,
                source="seller",
                stage=stage,
                from_stage="new",
                step=step,
                from_step="new",
            )
            if stage == "won":
                later.append(
                    LeadDealAmount(
                        id=uuid5(lead_id, "deal"),
                        tenant_id=self.tenant_id,
                        lead_id=lead_id,
                        amount=1000 + number,
                        currency="INR",
                        won_at=made + timedelta(minutes=50),
                        credited_person_id=owner,
                        side="inbound",
                        created_at=made,
                    )
                )
            if step == "meeting_scheduled":
                later.append(
                    LeadMeeting(
                        id=uuid5(lead_id, "meeting"),
                        tenant_id=self.tenant_id,
                        lead_id=lead_id,
                        revision=1,
                        status="scheduled",
                        starts_at=NOW + timedelta(hours=3 + number),
                        duration_minutes=30,
                        mode="phone",
                        host_person_id=owner,
                        created_by_person_id=owner,
                        created_at=made,
                        updated_at=made,
                    )
                )
                tell("meeting", made + timedelta(minutes=51), owner, action="scheduled")
        async with self.here.setup.sessions() as db, db.begin():
            db.add_all(rows)
            await db.flush()
            db.add_all(later)

    async def task(self, lead: UUID, owner: UUID, at: datetime) -> None:
        async with self.here.setup.sessions() as db, db.begin():
            db.add(
                LeadTask(
                    id=uuid4(),
                    tenant_id=self.tenant_id,
                    lead_id=lead,
                    owner_person_id=owner,
                    command_id=uuid4(),
                    revision=1,
                    kind="other",
                    title="Send the file",
                    starts_at=at,
                    status="open",
                    original_due_at=at,
                    snoozes=0,
                    rollovers=0,
                    source="seller",
                    created_at=NOW,
                    updated_at=NOW,
                )
            )

    def sign_in(self, who: str) -> None:
        if who == "admin":
            self.here.as_admin()
        elif who == "seller":
            self.here.as_seller()
        else:
            name = self.here.setup.settings.session_cookie_name
            self.here.client.cookies.set(name, self.second_token)

    async def ask(self, who: str, path: str, **params: Any) -> Any:
        self.sign_in(who)
        return await self.here.client.get(f"/v1/lead-desk{path}", params=params)

    async def tell(self, who: str, path: str, **body: Any) -> Any:
        self.sign_in(who)
        return await self.here.client.post(f"/v1/lead-desk{path}", json=body, headers=WRITE)

    async def get(self, who: str, path: str, **params: Any) -> Any:
        """One answer, with each id read as who or what it is."""
        found = await self.ask(who, path, **params)
        assert found.status_code == 200, f"{who} {path}: {found.status_code} {found.text[:300]}"
        return self.plain(found.json())

    def plain(self, body: Any) -> Any:
        text = json.dumps(body, sort_keys=True, default=str)
        for long, short in self.names.items():
            text = text.replace(long, short)
        # Every other id is a new one each time.
        return json.loads(_ID.sub("id", text))


class _Teller:
    def __init__(self, tenant: UUID, lead: UUID, into: list[Any], group: str, number: int) -> None:
        self.tenant, self.lead, self.into = tenant, lead, into
        self.count = 0

    def __call__(self, kind: str, at: datetime, actor: UUID | None, **data: Any) -> None:
        self.count += 1
        self.into.append(
            LeadEvent(
                id=uuid5(self.lead, f"event-{self.count}"),
                tenant_id=self.tenant,
                lead_id=self.lead,
                kind=kind,
                actor_person_id=actor,
                data=data,
                created_at=at,
            )
        )


@asynccontextmanager
async def company(
    harness: Any, tmp_path: Path, patch: pytest.MonkeyPatch, people: UUID | None = None
) -> AsyncIterator[Company]:
    """``people``: other ids than the kept figures', for a test beside others."""
    async with world(harness, tmp_path) as here:
        second = await seed(here.setup.engine, tenant_id=here.tenant_id, role="member")
        token = await _session(here.setup, second)
        async with here.setup.sessions() as db, db.begin():
            for person, name in (
                (here.setup.state.person_id, "Anil Admin"),
                (here.seller.person_id, "Bina Seller"),
                (second.person_id, "Chetan Seller"),
            ):
                await db.execute(
                    update(Person).where(Person.id == person).values(display_name=name)
                )
        patch.setattr(store, "utcnow", lambda: NOW)
        yield Company(here, second.person_id, token, people or PEOPLE)


# Every answer that holds a sales number, a sales list or a work list, by who asks for it.
FIGURES: tuple[tuple[str, str, Mapping[str, Any]], ...] = (
    *((who, "", {}) for who in ("admin", "seller", "second")),
    *((who, "", {"fresh": "1"}) for who in ("admin", "seller")),
    *((who, "/badge", {}) for who in ("admin", "seller", "second")),
    *((who, "/next", {}) for who in ("seller", "second")),
    *((who, "/sides", {"scope": "mine"}) for who in ("admin", "seller")),
    ("admin", "/sides", {"scope": "team"}),
    ("admin", "/sides", {"scope": "team", "fresh": "1"}),
    *(
        ("admin", "/leads", {"scope": "team", **more})
        for more in (
            {},
            {"side": "inbound"},
            {"side": "cold"},
            {"side": "inbound", "view": "to_call"},
            {"side": "inbound", "view": "follow_ups", "fresh": "1"},
            {"side": "inbound", "view": "interested"},
            {"view": "interested"},
            {"due": "late", "test": "none"},
            {"stage": "won"},
            {"created": "this_month"},
            {"moved": "interested", "moved_from": "2026-12-01", "moved_to": "2026-12-16"},
            {"moved": "won", "moved_from": "2026-12-01", "moved_to": "2026-12-16"},
            {"view": "older"},
        )
    ),
    ("admin", "/leads", {"scope": "unassigned"}),
    *(("seller", "/leads", more) for more in ({}, {"side": "inbound", "view": "to_call"})),
    ("admin", "/leads/per-day", {"since": "2026-12-01", "until": "2026-12-16"}),
    ("admin", "/leads/interests", {}),
    ("admin", "/leads/source-options", {}),
    ("admin", "/team", {}),
    ("admin", "/team/load", {}),
    ("admin", "/team/load", {"side": "cold"}),
    ("admin", "/team/choices", {}),
    ("admin", "/reports/performance", {"days": "7"}),
    ("admin", "/reports/performance", {"days": "30"}),
    ("admin", "/reports/calls", {"start": "2026-12-10", "end": "2026-12-16"}),
    ("admin", "/reports/visits", {}),
    ("admin", "/reports/pipeline", {"days": "30"}),
    ("seller", "/reports/pipeline", {"days": "30"}),
    *((who, "/performance/months", {}) for who in ("admin", "seller")),
    *(
        (who, "/performance/sellers", {"days": days})
        for who in ("admin", "seller")
        for days in ("1", "7", "30")
    ),
    ("admin", "/activity/summary", {"days": "30", "team": "1"}),
    ("seller", "/activity/summary", {"days": "7"}),
    *((who, "/revenue", {}) for who in ("admin", "seller")),
    ("admin", "/revenue/targets", {}),
    ("admin", "/leakage", {}),
    ("admin", "/targets/team", {}),
    ("admin", "/board", {}),
    ("admin", "/tags", {}),
    *((who, "/work-queue", {}) for who in ("admin", "seller")),
    *((who, "/alert", {}) for who in ("admin", "seller")),
)


async def figures(here: Company) -> dict[str, Any]:
    found: dict[str, Any] = {}
    for who, path, params in FIGURES:
        name = " ".join([who, path or "/", *(f"{key}={value}" for key, value in params.items())])
        found[name] = await here.get(who, path, **params)
    return found


# Lists whose rows the server may give in either order where two of them tie (it asks for no
# order between them, so the database's plan decides): the rows are compared, not that order.
TIED = frozenset({"call_back", "queue", "sources", "people"})


def _settled(body: Any, name: str = "") -> Any:
    if isinstance(body, dict):
        return {key: _settled(value, key) for key, value in body.items()}
    if isinstance(body, list):
        rows = [_settled(value) for value in body]
        return (
            sorted(rows, key=lambda row: json.dumps(row, sort_keys=True)) if name in TIED else rows
        )
    return body


def digests(found: Mapping[str, Any]) -> dict[str, str]:
    """Each answer's own mark: the same mark, the same answer to the letter."""
    return {
        name: hashlib.sha256(json.dumps(_settled(body), sort_keys=True).encode()).hexdigest()[:24]
        for name, body in found.items()
    }
