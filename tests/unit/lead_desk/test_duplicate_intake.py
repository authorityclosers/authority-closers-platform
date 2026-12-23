"""New leads through the duplicate engine as they arrive: a certain pair is merged by the desk,
any other pair waits for review, and nothing runs while another scan holds the organisation."""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.lead_desk import dupes, duplicate_intake, duplicate_scan, merging
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.store import LeadDesk, Viewer

NEW, OLD, OTHER, THIRD = uuid4(), uuid4(), uuid4(), uuid4()


@dataclass
class Db:
    pairs: list[Any] = field(default_factory=list)
    savepoints: int = 0

    async def scalars(self, statement: Any) -> Any:
        return SimpleNamespace(all=lambda: self.pairs)

    @asynccontextmanager
    async def begin_nested(self) -> Any:
        self.savepoints += 1
        yield


def pair(first: UUID, second: UUID, band: str, against: tuple[str, ...] = ()) -> SimpleNamespace:
    return SimpleNamespace(
        first_lead_id=first, second_lead_id=second, band=band, against=list(against)
    )


def desk(db: Db, person: UUID | None = None) -> LeadDesk:
    viewer = Viewer(person_id=person or uuid4(), tenant_id=uuid4(), role="system", name="Meta")
    return LeadDesk(db, viewer, now=datetime(2027, 1, 15, tzinfo=UTC))  # type: ignore[arg-type]


@pytest.fixture
def engine(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    seen: dict[str, Any] = {"locked": True, "scans": 0, "merges": [], "refuse": set()}

    async def lock(db: Any, tenant_id: UUID) -> bool:
        return bool(seen["locked"])

    async def scan(
        db: Any, tenant_id: UUID, now: datetime, *, only: set[UUID] | None = None
    ) -> dict[str, Any]:
        # A new lead asks for its own pairs, never for the whole organisation's again.
        assert only
        seen["scans"] += 1
        return {}

    async def merge(manager: LeadDesk, command: Any) -> None:
        assert manager.viewer.can_manage and manager.viewer.role == "admin"
        if set(command.lead_ids) & seen["refuse"]:
            raise DeskError(409, "One of these leads was merged already.")
        seen["merges"].append(command)

    monkeypatch.setattr(duplicate_scan, "lock", lock)
    monkeypatch.setattr(duplicate_scan, "scan", scan)
    monkeypatch.setattr(merging, "merge", merge)
    return seen


def test_a_certain_pair_with_a_new_lead_is_merged_and_the_rest_wait_for_review(
    engine: dict[str, Any],
) -> None:
    db = Db(pairs=[pair(OLD, NEW, "certain"), pair(NEW, OTHER, "probable")])
    done = asyncio.run(duplicate_intake.after_intake(desk(db), [NEW]))
    assert done == duplicate_intake.Checked(merged=1, queued=1)
    [command] = engine["merges"]
    assert command.lead_ids == (OLD, NEW) and db.savepoints == 1 and engine["scans"] == 1


def test_a_certain_pair_with_different_phones_waits_for_a_person(engine: dict[str, Any]) -> None:
    """The same email with another phone number: two people at one address, until someone who
    knows them says otherwise."""
    one, two = uuid4(), uuid4()
    found = dupes.score(
        dupes.Card(one, name="Fictional One", phones=("+919800000501",), emails=("a@b.test",)),
        dupes.Card(two, name="Fictional Two", phones=("+919800000502",), emails=("a@b.test",)),
    )
    assert found.band == "certain" and "same email" in found.reasons
    db = Db(pairs=[pair(OLD, NEW, found.band, found.against)])
    done = asyncio.run(duplicate_intake.after_intake(desk(db), [NEW]))
    assert done == duplicate_intake.Checked(merged=0, queued=1)
    assert engine["merges"] == []


def test_one_email_under_two_names_waits_for_a_person(engine: dict[str, Any]) -> None:
    """An address a family shares, and one lead has no number yet: two people as well. The same
    name written another way is one person, and so is a lead without a name."""
    without = dupes.Card(uuid4(), name="Fictional Meera Rao", emails=("home@example.test",))

    def arrives(name: str) -> duplicate_intake.Checked:
        new = dupes.Card(
            uuid4(), name=name, phones=("+919800000512",), emails=("home@example.test",)
        )
        found = dupes.score(without, new)
        assert found.band == "certain" and "same email" in found.reasons
        db = Db(pairs=[pair(OLD, NEW, found.band, found.against)])
        return asyncio.run(duplicate_intake.after_intake(desk(db), [NEW]))

    assert arrives("Suresh Kulkarni") == duplicate_intake.Checked(merged=0, queued=1)
    assert engine["merges"] == []
    for same in ("Fictional Meera Rao", "Meera Rao", "Fictional Mira Rao", "home@example.test"):
        assert arrives(same) == duplicate_intake.Checked(merged=1, queued=0), same


def test_a_merge_that_cannot_go_ahead_leaves_the_pair_for_review(engine: dict[str, Any]) -> None:
    engine["refuse"] = {THIRD}
    db = Db(pairs=[pair(THIRD, NEW, "certain")])
    assert asyncio.run(duplicate_intake.after_intake(desk(db), [NEW])) == duplicate_intake.Checked(
        merged=0, queued=1
    )


def test_nothing_runs_without_new_leads_or_while_another_scan_holds_the_organisation(
    engine: dict[str, Any],
) -> None:
    db = Db(pairs=[pair(OLD, NEW, "certain")])
    assert asyncio.run(duplicate_intake.after_intake(desk(db), [])) == duplicate_intake.Checked()
    engine["locked"] = False
    assert asyncio.run(duplicate_intake.after_intake(desk(db), [NEW])) == duplicate_intake.Checked()
    assert engine["scans"] == 0 and engine["merges"] == []


def test_the_merge_command_is_the_same_for_the_same_pair(engine: dict[str, Any]) -> None:
    db = Db(pairs=[pair(OLD, NEW, "certain")])
    one = desk(db)
    asyncio.run(duplicate_intake.after_intake(one, [NEW]))
    asyncio.run(duplicate_intake.after_intake(one, [NEW]))
    first, second = engine["merges"]
    assert first.command_id == second.command_id
