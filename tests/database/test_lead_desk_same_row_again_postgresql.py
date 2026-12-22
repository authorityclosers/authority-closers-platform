"""A row that is here already changes nothing when its source sends it again (22 Dec 2026).

Meta and Google Ads are read again with an hour's overlap and a Google Sheet is read whole
every ten minutes. A record that joined a lead already here counts as one enquiry, once: the
follow-up and the stage set after it stay. In a sheet a row is told by its person, so a
corrected cell, a new column or another order changes nothing, and a second row from the same
person is one new enquiry. A long sheet comes in over several passes until every row is here.
Disposable PostgreSQL, fictional rows only, no network.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from ac_platform.lead_desk import bell, sheet_rows, sheet_sync
from ac_platform.lead_desk.connectors import google_pull, meta_backfill
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.intake import Intake
from ac_platform.lead_desk.models import Lead, LeadEvent, LeadSource
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.product_updates.models import Notification
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import _setup
from tests.database.test_lead_desk_postgresql import _organisation

HERE = "+919800000201"


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class Desk:
    """One organisation with one lead already here, and the steps the tests repeat."""

    def __init__(self, setup: Any) -> None:
        self.setup, self.tenant = setup, setup.state.tenant_id
        self.lead_id: UUID | None = None

    def viewer(self) -> Viewer:
        return Viewer(
            person_id=self.setup.state.person_id, tenant_id=self.tenant, role="system", name="Desk"
        )

    async def add(self) -> None:
        async with self.setup.sessions() as db, db.begin():
            lead, outcome = await LeadDesk(db, self.viewer()).ingest(
                {"name": "Fictional Asker", "phone": HERE}, source="manual"
            )
            assert outcome == "created" and lead is not None
            lead.created_at = datetime.now(UTC) - timedelta(days=9)
            self.lead_id = lead.id

    async def source(self, kind: str, **config: Any) -> UUID:
        now = datetime.now(UTC)
        async with self.setup.sessions() as db, db.begin():
            row = LeadSource(
                id=uuid4(),
                tenant_id=self.tenant,
                kind=kind,
                label=f"Fictional {kind}",
                token_sha256=None if kind != "webhook" else "0" * 64,
                config=config,
                active=True,
                received=0,
                created_by_person_id=self.setup.state.person_id,
                created_at=now,
                updated_at=now,
            )
            db.add(row)
        return row.id

    async def close(self) -> tuple[int, int]:
        """A seller marks the lead Lost; returns its revision and repeats after that."""
        async with self.setup.sessions() as db, db.begin():
            lead = await db.get(Lead, self.lead_id)
            lead.stage, lead.next_action_at = "lost", None
            lead.revision += 1
            return lead.revision, lead.repeats

    async def state(self) -> tuple[str, int, int, int]:
        async with self.setup.sessions() as db:
            lead = await db.get(Lead, self.lead_id)
            asked = await db.scalar(
                select(func.count()).where(
                    LeadEvent.tenant_id == self.tenant,
                    LeadEvent.lead_id == self.lead_id,
                    LeadEvent.kind == "repeat",
                )
            )
            return lead.stage, lead.revision, lead.repeats, int(asked or 0)

    async def rung(self) -> set[str | None]:
        """The leads the bell has a line for."""
        async with self.setup.sessions() as db:
            lines = select(Notification.href).where(
                Notification.tenant_id == self.tenant, Notification.kind.in_(bell.KINDS)
            )
            return set((await db.scalars(lines)).all())

    async def people(self) -> int:
        async with self.setup.sessions() as db:
            return int(
                await db.scalar(select(func.count()).where(Lead.tenant_id == self.tenant)) or 0
            )


async def _desk(postgres_harness: Any, tmp_path: Path) -> Desk:
    setup = await _setup(postgres_harness, tmp_path)
    await _organisation(setup)
    desk = Desk(setup)
    await desk.add()
    return desk


def test_a_meta_lead_read_again_in_its_hour_leaves_the_lead_as_it_was_set(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        desk = await _desk(postgres_harness, tmp_path)
        try:
            source_id = await desk.source("meta", page_id="1", page_name="Fictional Page")

            async def pull(lead_id: str) -> str:
                async with desk.setup.sessions() as db, db.begin():
                    return await meta_backfill.file_lead(
                        LeadDesk(db, desk.viewer()),
                        await db.get(LeadSource, source_id),
                        {
                            "id": lead_id,
                            "created_time": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S+0000"),
                            "form_id": "f1",
                            "field_data": [
                                {"name": "full_name", "values": ["Fictional Asker"]},
                                {"name": "phone_number", "values": [HERE]},
                            ],
                        },
                        page_name="Fictional Page",
                    )

            assert await pull("900000000000001") == "repeat"
            assert (await desk.state())[2:] == (1, 1)
            revision, _ = await desk.close()
            for _ in range(6):
                assert await pull("900000000000001") == "known"
            assert await desk.state() == ("lost", revision, 1, 1)
            # Another form from the same person is a new enquiry: a Lost lead is back to work.
            assert await pull("900000000000002") == "repeat"
            stage, _, repeats, asked = await desk.state()
            assert (stage, repeats, asked) == ("new", 2, 2)
        finally:
            await desk.setup.engine.dispose()

    run(exercise())


def test_a_google_ads_lead_read_again_in_its_hour_changes_nothing(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Ads:
        async def access_token(self, refresh_token: str) -> str:
            return "fictional"

        async def submissions(
            self, account: Any, access: str, *, since: int
        ) -> list[dict[str, Any]]:
            return [{"lead_id": "g-1", "name": "Fictional Asker", "phone": HERE}]

    monkeypatch.setattr(google_pull, "_secrets", lambda source, cfg: (None, "refresh", "key"))
    monkeypatch.setattr(google_pull.google_ads, "to_record", dict)

    async def exercise() -> None:
        desk = await _desk(postgres_harness, tmp_path)
        try:
            source_id = await desk.source("webhook", connector="google_ads")
            now = int(datetime.now(UTC).timestamp())

            async def pull(at: int) -> Any:
                async with desk.setup.sessions() as db, db.begin():
                    source = await db.get(LeadSource, source_id)
                    return await google_pull.pull_source(
                        LeadDesk(db, desk.viewer()),
                        source,
                        cast(Any, Ads()),
                        cast(Any, SimpleNamespace()),
                        now=at,
                    )

            assert (await pull(now)).repeat == 1
            revision, _ = await desk.close()
            for step in range(1, 6):
                again = await pull(now + step * 600)
                assert (again.repeat, again.known) == (0, 1)
            assert await desk.state() == ("lost", revision, 1, 1)
        finally:
            await desk.setup.engine.dispose()

    run(exercise())


def test_a_sheet_row_is_its_person_and_only_a_new_row_is_a_new_enquiry(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        desk = await _desk(postgres_harness, tmp_path)
        try:
            source_id = await desk.source("sheet", url="https://docs.google.com/x", sheet_id="x")

            async def sync(*rows: str) -> Any:
                async with desk.setup.sessions() as db, db.begin():
                    source = await db.get(LeadSource, source_id)
                    return await Intake(LeadDesk(db, desk.viewer()), app_url="").file_sheet(
                        source, "\n".join(rows).encode()
                    )

            asker, other = "Fictional Asker,98000 00201,Pune", "Fictional Other,98000 00202,Nashik"
            first = await sync("name,phone,city", asker, other)
            assert (first.created, first.repeats) == (1, 1)
            assert (await desk.state())[2:] == (1, 1)
            revision, _ = await desk.close()
            unchanged = ("lost", revision, 1, 1)
            # The same sheet, a corrected cell, another order, a new column: nothing changes.
            await sync("name,phone,city", asker, other)
            await sync("name,phone,city", asker.replace("Pune", "Mumbai"), other)
            await sync("name,phone,city", other, asker)
            await sync("name,phone,city,status", f"{asker},called", f"{other},new")
            assert await desk.state() == unchanged
            assert await desk.people() == 2
            # Their second row at the bottom is a new enquiry, once.
            for _ in range(3):
                await sync("name,phone,city", asker, other, asker.replace("Pune", "Thane"))
            stage, _, repeats, asked = await desk.state()
            assert (stage, repeats, asked) == ("new", 2, 2)
            # Rows cut out and put back are the same rows.
            revision, _ = await desk.close()
            await sync("name,phone,city", other)
            await sync("name,phone,city", asker, other, asker.replace("Pune", "Thane"))
            assert await desk.state() == ("lost", revision, 2, 2)
            assert await desk.people() == 2
        finally:
            await desk.setup.engine.dispose()

    run(exercise())


def test_a_sheet_connected_before_its_rows_were_remembered_only_learns_them(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        desk = await _desk(postgres_harness, tmp_path)
        try:
            source_id = await desk.source("sheet", url="https://docs.google.com/x", sheet_id="x")
            async with desk.setup.sessions() as db, db.begin():
                source = await db.get(LeadSource, source_id)
                source.last_received_at = datetime.now(UTC) - timedelta(minutes=10)
            revision, repeats = await desk.close()
            async with desk.setup.sessions() as db, db.begin():
                source = await db.get(LeadSource, source_id)
                done = await Intake(LeadDesk(db, desk.viewer()), app_url="").file_sheet(
                    source, b"name,phone\nFictional Asker,98000 00201\nFictional New,98000 00203"
                )
            # The person here stays as they are; a person who is not here is still added.
            assert (done.created, done.repeats) == (1, 1)
            assert await desk.state() == ("lost", revision, repeats, 0)
        finally:
            await desk.setup.engine.dispose()

    run(exercise())


def test_a_long_sheet_connected_before_is_learned_to_its_last_row(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Its first reading takes several passes: whoever is a lead here stays as they are in
    each of them, and a row added afterwards is a new enquiry."""
    monkeypatch.setattr(sheet_rows, "PASS_ROWS", 2)

    async def exercise() -> None:
        desk = await _desk(postgres_harness, tmp_path)
        try:
            source_id = await desk.source("sheet", url="https://docs.google.com/x", sheet_id="x")
            async with desk.setup.sessions() as db, db.begin():
                source = await db.get(LeadSource, source_id)
                source.last_received_at = datetime.now(UTC) - timedelta(minutes=10)
            revision, repeats = await desk.close()
            rows = ["name,phone", *(f"Fictional {n},98000 0040{n}" for n in range(3))]
            rows.append("Fictional Asker,98000 00201")

            async def sync() -> tuple[int, bool]:
                async with desk.setup.sessions() as db, db.begin():
                    source = await db.get(LeadSource, source_id)
                    done = await Intake(LeadDesk(db, desk.viewer()), app_url="").file_sheet(
                        source, "\n".join(rows).encode()
                    )
                    return done.created, source.config[sheet_rows.MORE]

            assert [await sync() for _ in range(3)] == [(2, True), (1, False), (0, False)]
            assert await desk.state() == ("lost", revision, repeats, 0)
            rows.append("Fictional Asker,98000 00201")
            await sync()
            assert (await desk.state())[::3] == ("new", 1)
        finally:
            await desk.setup.engine.dispose()

    run(exercise())


def test_every_row_of_a_long_sheet_comes_in(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sheet_rows, "PASS_ROWS", 3)
    rows = ["name,phone", *(f"Fictional {n},98000 003{n:02d}" for n in range(8))]
    reads = iter([True, False, True, True, True, True])

    async def fetch(_: str) -> bytes:
        if not next(reads):
            raise DeskError(502, "Google Sheets is not answering. Try again in a minute.")
        return "\n".join(rows).encode()

    async def exercise() -> None:
        desk = await _desk(postgres_harness, tmp_path)
        try:
            source_id = await desk.source(
                "sheet", url="https://docs.google.com/x", sheet_id="x", gid="0"
            )
            before = await desk.rung()
            start = datetime.now(UTC)
            made = [
                await sheet_sync.sync_due(
                    desk.setup.sessions, start + timedelta(minutes=minute), fetch=fetch
                )
                for minute in (0, 1, 2, 11, 12, 13)
            ]
            # Three rows a pass, a minute apart, until the last row is here; then it rests.
            # Google doesn't answer the second time: ten minutes later the rest comes in.
            assert made == [3, 0, 0, 3, 2, 0]
            assert await desk.people() == 9
            async with desk.setup.sessions() as db:
                config = (await db.get(LeadSource, source_id)).config
            assert config[sheet_rows.MORE] is False and config["problem"] is None
            assert config["synced_at"] == (start + timedelta(minutes=12)).timestamp()
            # The first rows ring as leads that just came in, the rest of the list does not,
            # and a row added after it does again.
            assert len(await desk.rung() - before) == 3
            rows.append("Fictional 8,98000 00308")
            later = start + timedelta(minutes=23)
            assert await sheet_sync.sync_due(desk.setup.sessions, later, fetch=fetch) == 1
            assert len(await desk.rung() - before) == 4
        finally:
            await desk.setup.engine.dispose()

    run(exercise())
