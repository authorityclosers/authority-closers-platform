"""A company that says nothing about its lists sees the very figures it saw before lists
could have a purpose: every answer beside the one kept from then
(tests/fixtures/purpose_base.json, written by the release before)."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import Engine

from tests.database.conversation_harness import conversation_harness
from tests.database.purpose_world import company, digests, figures
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT

KEPT = ROOT / "tests" / "fixtures" / "purpose_base.json"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_a_company_without_purposes_reads_as_before(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, monkeypatch) as here:
            await here.lists("enquiries", "creators", "printers")
            await here.people("sales", "main", 26, first=10_000)
            await here.people("asked", "enquiries", 9, first=11_000)
            await here.people("creator", "creators", 18, first=12_000)
            await here.people("printer", "printers", 9, first=13_000)
            now = await figures(here)
            # What a lead may bring came later (27 Dec 2026): the next lead's row has it, and here
            # nothing is known of any lead.
            for name in ("seller /next", "second /next"):
                assert now[name].pop("takes_worth") is True
                assert not any(now[name].pop("worth").values())
            before = json.loads(KEPT.read_text())
            marks = digests(now)
            assert sorted(marks) == sorted(before)
            other = [name for name in marks if marks[name] != before[name]]
            assert not other, other

    run(exercise())
