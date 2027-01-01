"""People a company deals with who will not buy from it stand in lists of their own
(lead_desk/purposes.py, 26 Dec 2026): they change no sales number, only the people of a list
see it, and whatever can't be read is Sales. Fictional names and numbers only."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, text, update
from sqlalchemy.dialects import postgresql

from ac_platform.lead_desk import digest_push, owner_alerts, purposes, sla
from ac_platform.lead_desk.ai_replies import service as replies
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.social import inbox as social_inbox
from ac_platform.lead_desk.team import my_day_for
from ac_platform.lead_desk.whatsapp import inbox as whatsapp_inbox
from tests.database.conversation_harness import conversation_harness
from tests.database.purpose_world import NOW, Company, company, figures
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import ROOT


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def _less_lists(found: dict[str, Any]) -> dict[str, Any]:
    """Each answer without the line that names the lists, the one thing that is new, and
    without how often the settings were saved."""
    plain = json.loads(json.dumps(found))
    for body in plain.values():
        if isinstance(body, dict):
            body.pop("lists", None)
            body.pop("revision", None)
            for tied in ("sources", "campaigns"):  # Rows with the same count, in any order.
                if isinstance(body.get(tied), list):
                    body[tied].sort(key=str)
            if isinstance(body.get("settings"), dict):
                body["settings"].pop("revision", None)
    return plain


async def _others(here: Company) -> None:
    await here.people("creator", "creators", 18, first=12_000, apart=20)
    await here.people("printer", "printers", 9, first=13_000, apart=30)


def test_people_outside_sales_change_no_number(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, monkeypatch, uuid4()) as here:
            await here.lists("enquiries", "creators", "printers")
            await here.people("sales", "main", 26, first=10_000)
            await here.people("asked", "enquiries", 9, first=11_000, apart=10)
            await here.config()
            before = await figures(here)
            await _others(here)
            mixed = await figures(here)
            wrong = [name for name in before if mixed[name] == before[name]]
            # The world would show it: with no purpose said they count nearly everywhere.
            assert len(wrong) < len(before) / 3, wrong

            total = mixed["admin /leads scope=team"]["total"]
            assert total > before["admin /leads scope=team"]["total"]
            await here.purposes(creators="partners", printers="suppliers")
            after = await figures(here)
            plain, now = _less_lists(before), _less_lists(after)
            other = {name: _parts(plain[name], now[name]) for name in plain}
            assert not {name: parts for name, parts in other.items() if parts}
            assert all("lists" not in body for body in before.values() if isinstance(body, dict))

            named = after["admin /"]["lists"]
            assert [(one["key"], one["name"], one["purpose"], one["word"]) for one in named] == [
                (None, "Sales", "sales", "lead"),
                ("creators", "Creators", "partners", "creator"),
                ("printers", "Printers", "suppliers", "supplier"),
            ]
            assert named[1]["leads"] == 17 and named[2]["leads"] == 9  # one is archived
            assert named[1]["late"] > 0 and named[1]["waiting"] == 0
            assert after["admin /sides scope=team"]["lists"] == named
            # Somebody who may open none of them sees no switch at all.
            assert "lists" not in after["seller /"]

            # Whatever can't be read is Sales, and never an error.
            few = ("", "/leads", "/revenue", "/sides")
            await here.config(lists={})
            plainly = {path: await here.get("admin", path) for path in few}
            for broken in (
                "partners",
                ["creators"],
                7,
                None,
                {"creators": "partners", "printers": ["suppliers"]},
                {"creators": {"purpose": "friends"}, "printers": {"purpose": None}},
                {"main": {"purpose": "partners"}, "gone": {"purpose": "partners"}},
            ):
                await here.config(lists=broken)
                for path in few:
                    assert await here.get("admin", path) == plainly[path], (broken, path)
                assert (await here.ask("admin", "/leads", scope="team")).json()["total"] == total

    run(exercise())


def _parts(one: Any, two: Any, at: str = "") -> list[str]:
    """Where two answers differ, to read in a failure."""
    if isinstance(one, dict) and isinstance(two, dict):
        return [
            part
            for key in sorted({*one, *two})
            for part in _parts(one.get(key), two.get(key), f"{at}/{key}")
        ][:6]
    if isinstance(one, list) and isinstance(two, list) and len(one) == len(two):
        return [
            part
            for number, (a, b) in enumerate(zip(one, two, strict=True))
            for part in _parts(a, b, f"{at}[{number}]")
        ][:6]
    return [] if one == two else [f"{at}: {str(one)[:120]} | {str(two)[:120]}"]


def test_a_list_is_seen_by_its_own_people(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, monkeypatch, uuid4()) as here:
            await here.lists("creators", "printers")
            await here.people("sales", "main", 9, first=10_000)
            await _others(here)
            # Bina keeps talking to creators; printers are the owner's alone.
            await here.purposes(
                creators={"purpose": "partners", "word": "maker", "people": [str(here.seller)]},
                printers="suppliers",
            )
            mine = here.lead_id("printer", 8)  # hers by name, in a list she may not open
            open_ = here.lead_id("creator", 8)
            async with here.here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id.in_((mine, open_)))
                    .values(
                        owner_person_id=here.seller,
                        stage="follow_up",
                        step="discussion_incomplete",
                        next_action_at=NOW - timedelta(hours=3),
                        archived_at=None,
                    )
                )
            for lead in (mine, open_):
                await here.task(lead, here.seller, NOW + timedelta(minutes=20))

            gone = await here.ask("seller", f"/leads/{mine}")
            strange = await here.ask("seller", f"/leads/{uuid4()}")
            assert gone.status_code == strange.status_code == 404
            assert gone.json() == strange.json()
            seen = (await here.ask("seller", f"/leads/{open_}")).json()["lead"]
            assert seen["list"] == {
                "key": "creators",
                "name": "Creators",
                "purpose": "partners",
                "word": "maker",
            }

            found = await here.get("seller", "/search", q="Fictional")
            names = {row["name"] for row in found["leads"]}
            assert any("creator" in name for name in names)
            assert not any("printer" in name for name in names)
            assert "printer" not in str(found)
            for path, more in (
                ("/activity", {"day": "recent"}),
                ("/notes", {}),
                ("/tasks", {"view": "today"}),
                ("/my-day", {}),
                ("", {}),
                ("/leads", {"search": "printer"}),
            ):
                answer = await here.ask("seller", path, **more)
                assert answer.status_code == 200, (path, answer.text)
                assert "printer" not in answer.text.lower(), path
            assert "creator" in str(await here.get("seller", "/my-day"))

            async with here.desk("seller") as desk:
                for reader in (whatsapp_inbox._lead, social_inbox._lead, replies.lead_for):
                    assert (await reader(desk, open_)).id == open_
                    with pytest.raises(DeskError) as closed:
                        await reader(desk, mine)
                    assert closed.value.status == 404

            shut = await here.ask("seller", "/leads", pipeline="printers")
            none = await here.ask("seller", "/leads", pipeline="nowhere")
            assert shut.status_code == none.status_code == 422
            assert shut.json() == none.json()
            assert (await here.ask("seller", "/next", pipeline="printers")).status_code == 422
            in_it = await here.get("seller", "/leads", pipeline="creators")
            assert in_it["total"] and all(row["list"] for row in in_it["leads"])
            # With no list named she calls sales leads only.
            assert "sales" in str(await here.get("seller", "/next"))
            lists = (await here.get("seller", ""))["lists"]
            assert [one["key"] for one in lists] == [None, "creators"]
            assert (await here.get("admin", "/leads", scope="team", search="printer"))["total"] == 9

            # Given by hand only to who may open it.
            lead = (await here.ask("admin", f"/leads/{here.lead_id('printer', 0)}")).json()["lead"]
            refused = await here.tell(
                "admin",
                f"/leads/{lead['lead_id']}/assign",
                command_id=str(uuid4()),
                expected_revision=lead["revision"],
                person_id=str(here.second),
            )
            assert refused.status_code == 422, refused.text
            assert "Chetan Seller can't open Printers. Give access first." in refused.text
            async with here.desk() as desk:
                row = await desk._lead(here.lead_id("printer", 3), lock=True)
                chosen = await desk._allocate(row)
                assert chosen.person_id in (None, here.admin)
                assert await desk.closed_list(here.admin, (row,)) is None

    run(exercise())


def test_reminders_and_alerts_name_the_list(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, monkeypatch, uuid4()) as here:
            await here.lists("printers")
            await here.people("sales", "main", 16, first=10_000)

            async def said(who: str) -> tuple[dict[str, int], str, str]:
                async with here.desk(who) as desk:
                    late = await digest_push.elsewhere(desk)
                    counts = await digest_push.counts(desk)
                    words = await digest_push.words(desk, "digest")
                    return counts, words.title + " " + words.body, str(late)

            async def over() -> list[tuple[str, int]]:
                async with here.desk() as desk:
                    config = (await desk.settings())[1]
                    return [
                        (
                            kind,
                            len(
                                await owner_alerts.over_limit(
                                    desk.db, desk.tenant_id, kind, config, now=NOW
                                )
                            ),
                        )
                        for kind in ("first_call", "missed_call", "no_follow_up")
                    ] + [("late_now", len(await sla.late_now(desk.db, desk.tenant_id, now=NOW)))]

            before, limits = {who: await said(who) for who in ("admin", "seller")}, await over()
            await here.people("printer", "printers", 16, first=13_000)
            await here.purposes(printers="suppliers")
            async with here.here.setup.sessions() as db, db.begin():
                # Two of them are the owner's own, and late.
                await db.execute(
                    update(Lead)
                    .where(Lead.id.in_([here.lead_id("printer", number) for number in (1, 2)]))
                    .values(
                        owner_person_id=here.admin,
                        stage="follow_up",
                        step="discussion_incomplete",
                        next_action_at=NOW - timedelta(hours=3),
                    )
                )
            assert await over() == limits
            counts, words, _ = await said("admin")
            assert counts == before["admin"][0]
            assert "And 2 in Printers" in words, words
            # Nobody is reminded of a list that is closed to them.
            assert await said("seller") == before["seller"]
            async with here.desk("admin") as desk:
                day = await my_day_for(desk)
                names = {item.list_.name for item in day.do_now if item.list_ is not None}
                assert names <= {"Printers"}

    run(exercise())


def test_two_companies_with_the_same_key(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for place in ("one", "two"):
        (tmp_path / place).mkdir()

    async def exercise() -> None:
        async with (
            company(postgres_harness, tmp_path / "one", monkeypatch, uuid4()) as one,
            company(postgres_harness, tmp_path / "two", monkeypatch, uuid4()) as two,
        ):
            for here in (one, two):
                await here.lists("creators")
                await here.people("sales", "main", 4, first=10_000)
                await here.people("creator", "creators", 4, first=12_000)
            await one.purposes(creators="partners")
            assert (await one.get("admin", "/leads", scope="team"))["total"] == 4
            assert (await two.get("admin", "/leads", scope="team"))["total"] == 8
            async with one.desk() as desk:
                everywhere = await desk.db.execute(
                    select(Lead.tenant_id, func.count())
                    .where(
                        purposes.sales_everywhere(),
                        Lead.tenant_id.in_((one.tenant_id, two.tenant_id)),
                    )
                    .group_by(Lead.tenant_id)
                )
                assert dict(everywhere.tuples().all()) == {one.tenant_id: 4, two.tenant_id: 8}

    run(exercise())


def _count_sql(clause: Any, tenant: UUID) -> str:
    query = select(func.count()).select_from(Lead).where(Lead.tenant_id == tenant, clause)
    return str(query.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))


def test_the_lists_are_read_once_for_a_query(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, monkeypatch, uuid4()) as here:
            await here.lists("creators")
            await here.people("sales", None, 40, first=10_000)
            await here.people("creator", "creators", 24, first=12_000)
            await here.purposes(
                creators={"purpose": "partners", "people": [str(here.seller), 5, "x"]}
            )
            seller, other = here.viewer("seller"), here.viewer("second")
            async with here.desk() as desk:
                for clause, count in (
                    (purposes.sales(here.tenant_id), 40),
                    (purposes.sales_everywhere(), 40),
                    (purposes.open_to(seller), 64),
                    (purposes.open_to(other), 40),
                    (purposes.open_to(here.viewer("admin")), 64),
                    (purposes.shown(here.tenant_id, "creators"), 24),
                ):
                    sql = _count_sql(clause, here.tenant_id)
                    assert int(await desk.db.scalar(text(sql)) or 0) == count, sql
                    plan = "\n".join(
                        row[0] for row in (await desk.db.execute(text("EXPLAIN " + sql))).all()
                    )
                    if "SubPlan" in plan:
                        # Never once for each lead.
                        assert "hashed SubPlan" in plan, plan
                for written, count, more in (
                    (purposes.sales_sql(), 40, {}),
                    (purposes.sales_sql("l", None), 40, {}),
                    (purposes.open_sql(), 64, {"person": str(here.seller)}),
                    (purposes.open_sql(), 40, {"person": str(here.second)}),
                ):
                    found = await desk.db.scalar(
                        text(
                            "SELECT count(*) FROM lead_desk_leads l "  # noqa: S608
                            f"WHERE l.tenant_id = :tenant AND {written}"
                        ),
                        {"tenant": here.tenant_id, **more},
                    )
                    assert found == count, written

    run(exercise())
