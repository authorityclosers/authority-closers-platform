"""The salesperson's own name and company on PostgreSQL: never filled, never asked, and a
question saved before the rule is hidden from every reader without changing a row.

Disposable loopback PostgreSQL, fictional rows only; a local fake model, no network.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, insert, select, update

from ac_platform.call_data import engine as call_engine
from ac_platform.call_data import facts, policy, profile
from ac_platform.call_data.call_map import call_map
from ac_platform.call_data.models import CallDataRun, CallObject, CallObjectDecision
from ac_platform.identity.models import Person
from ac_platform.lead_desk.models import Lead
from ac_platform.one_pass import analysis
from ac_platform.one_pass.publish import _save_deep
from ac_platform.tenancy.models import Membership, Tenant
from tests.database.conversation_harness import conversation_harness
from tests.database.test_call_data_deep_postgresql import _deep
from tests.database.test_call_data_postgresql import (
    ANSWER,
    ROOT,
    SEGMENTS,
    FakeModel,
    _call,
    _process,
)


@pytest.fixture
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def _heard(name: str, *segments: str) -> dict[str, Any]:
    """The fake model's answer with this as the prospect's name."""
    first = {**ANSWER["facts"][0], "value": {"text": name}, "segments": list(segments or ("s2",))}
    return {**ANSWER, "facts": [first, *ANSWER["facts"][1:]]}


def _member(
    postgres_harness: Engine,
    tenant_id: UUID | None,
    name: str,
    *,
    role: str = "member",
    left: bool = False,
) -> None:
    """A person in this workspace (None: in another one)."""
    person_id, now = uuid4(), datetime.now(UTC)
    with postgres_harness.begin() as connection:
        if tenant_id is None:
            tenant_id = uuid4()
            connection.execute(
                insert(Tenant).values(id=tenant_id, slug=tenant_id.hex, name="Another workspace")
            )
        connection.execute(
            insert(Person).values(
                id=person_id, email=f"{person_id.hex}@example.test", display_name=name
            )
        )
        connection.execute(
            insert(Membership).values(
                tenant_id=tenant_id,
                person_id=person_id,
                role=role,
                status="inactive" if left else "active",
                ended_at=now if left else None,
            )
        )


def _seller(postgres_harness: Engine, seeded: dict[str, Any], name: str) -> None:
    with postgres_harness.begin() as connection:
        connection.execute(
            update(Person).where(Person.id == seeded["owner"].person_id).values(display_name=name)
        )


def _name_decision(postgres_harness: Engine, seeded: dict[str, Any]) -> str | None:
    with postgres_harness.connect() as connection:
        decision: str | None = connection.scalar(
            select(CallObjectDecision.decision)
            .join(CallObject, CallObject.id == CallObjectDecision.object_id)
            .where(
                CallObject.recording_id == seeded["recording_id"],
                CallObject.type_key == "person.name",
            )
            .order_by(CallObjectDecision.created_at.desc())
        )
        return decision


def _read(postgres_harness: Engine, seeded: dict[str, Any]) -> dict[str, Any]:
    """What every reader of the call's name says."""
    tenant_id = seeded["owner"].tenant_id
    with postgres_harness.connect() as connection:
        lead = connection.execute(select(Lead).where(Lead.id == seeded["lead_id"])).one()
        view = facts.lead_facts(
            connection,
            tenant_id,
            lead.id,
            {"name": lead.name, "company": lead.company, "city": None, "interest": None},
        )
        call = facts.prospect_facts(  # also the API's and the MCP connector's call_facts
            connection,
            (CallObject.tenant_id == tenant_id)
            & (CallObject.submission_id == seeded["submission_id"]),
            {"kind": "call", "id": str(seeded["submission_id"])},
        )
        held = profile.lead_profile(connection, tenant_id, lead)
        admin = facts.call_objects(connection, seeded["recording_id"])
        mapped = call_map(connection, seeded["recording_id"])
    assert mapped is not None
    stages = {stage["key"]: stage["counts"] or {} for stage in mapped["stages"]}

    def name_of(items: list[dict[str, Any]]) -> list[str]:
        return [item["display"] for item in items if item["type"] == "person.name"]

    return {
        "lead": lead.name,
        "questions": name_of(view["questions"]),
        "facts": name_of(view["facts"]),
        "prospect": name_of(call["facts"]),
        "heard": next(f for f in held["fields"] if f["key"] == "name").get("heard"),
        "admin": name_of(admin["facts"]),
        "asked": sum(counts.get("asked", 0) for counts in stages.values()),
        "others": len(view["questions"]) - len(name_of(view["questions"])),
        "state": (view["pipelines"]["fast"]["state"], call["pipelines"]["fast"]["state"]),
    }


HIDDEN: dict[str, Any] = {
    "questions": [],
    "facts": [],
    "prospect": [],
    "heard": None,
    "admin": [],
}


def _shown(name: str) -> dict[str, Any]:
    return {
        "questions": [name],
        "facts": [name],
        "prospect": [name],
        "heard": name,
        "admin": [name],
    }


def test_the_sellers_and_a_teammates_name_are_never_filled_or_asked(
    postgres_harness: Engine,
) -> None:
    for lead_name in ("Unnamed lead", "Meera Joshi"):
        seeded = _call(postgres_harness, lead_name=lead_name)
        _seller(postgres_harness, seeded, "Dipak Vishwakarma")
        line = _process(postgres_harness, seeded, FakeModel(_heard("Deepak Vishvakarma")))
        assert (line["outcome"], line["objects"]) == ("succeeded", 5)  # the fact is still kept
        assert _name_decision(postgres_harness, seeded) is None
        seen = _read(postgres_harness, seeded)
        assert seen["lead"] == lead_name and HIDDEN.items() <= seen.items()
        assert seen["others"] == 3 and seen["asked"] == 3

    seeded = _call(postgres_harness, lead_name="Meera Joshi")
    _member(postgres_harness, seeded["owner"].tenant_id, "Puja Rao")
    _process(postgres_harness, seeded, FakeModel(_heard("Pooja")))
    assert _name_decision(postgres_harness, seeded) is None


def test_the_salespersons_introduction_is_not_asked_whoevers_login_it_is(
    postgres_harness: Engine,
) -> None:
    seeded = _call(postgres_harness, lead_name="Meera Joshi")
    _process(postgres_harness, seeded, FakeModel(_heard("Rohan", "s1")))
    assert _name_decision(postgres_harness, seeded) is None


def test_other_workspaces_customers_and_past_members_do_not_matter(
    postgres_harness: Engine,
) -> None:
    seeded = _call(postgres_harness, lead_name="Meera Joshi")
    tenant_id = seeded["owner"].tenant_id
    _member(postgres_harness, None, "Amit Sharma")
    _member(postgres_harness, tenant_id, "Amit Sharma", role="learner")
    _member(postgres_harness, tenant_id, "Amit Sharma", left=True)
    _member(postgres_harness, tenant_id, "Amit Kulkarni")
    _process(postgres_harness, seeded, FakeModel())
    assert _name_decision(postgres_harness, seeded) == "asked"
    seen = _read(postgres_harness, seeded)
    assert _shown("Amit Sharma").items() <= seen.items() and seen["asked"] == 4
    # The same name joining this workspace's team is what counts.
    _member(postgres_harness, tenant_id, "Ameet Sharma")
    assert HIDDEN.items() <= _read(postgres_harness, seeded).items()


def _stored(postgres_harness: Engine, monkeypatch: pytest.MonkeyPatch, heard: str) -> Any:
    """A question saved before the rule: the planner of the time asked it."""
    seeded = _call(postgres_harness, lead_name="Meera Joshi")
    _seller(postgres_harness, seeded, "Dipak Vishwakarma")
    with monkeypatch.context() as before:
        before.setattr(policy, "sellers_own_name", lambda *_, **__: False)
        _process(postgres_harness, seeded, FakeModel(_heard(heard)))
    assert _name_decision(postgres_harness, seeded) == "asked"
    return seeded


def _rows(postgres_harness: Engine) -> list[int]:
    with postgres_harness.connect() as connection:
        return [
            int(connection.scalar(select(func.count()).select_from(table)) or 0)
            for table in (CallObject, CallObjectDecision, CallDataRun)
        ]


def test_a_stored_question_with_our_name_is_hidden_from_every_reader(
    postgres_harness: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    seeded = _stored(postgres_harness, monkeypatch, "Deepak")
    before = _rows(postgres_harness)
    seen = _read(postgres_harness, seeded)
    assert HIDDEN.items() <= seen.items()
    assert seen["others"] == 3 and seen["asked"] == 3  # the other questions stay
    assert seen["state"] == ("done", "done")  # and so does the call they came from
    assert _rows(postgres_harness) == before
    assert _name_decision(postgres_harness, seeded) == "asked"  # nothing stored changed

    customer = _stored(postgres_harness, monkeypatch, "Deepak Sharma")
    assert _shown("Deepak Sharma").items() <= _read(postgres_harness, customer).items()


def test_a_name_a_person_kept_stays(
    postgres_harness: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    seeded = _stored(postgres_harness, monkeypatch, "Deepak")
    with postgres_harness.begin() as connection:
        decided = facts.plan_decision(
            connection,
            tenant_id=seeded["owner"].tenant_id,
            object_id=connection.scalar(
                select(CallObject.id).where(
                    CallObject.recording_id == seeded["recording_id"],
                    CallObject.type_key == "person.name",
                )
            ),
            person_id=seeded["owner"].person_id,
            decision="accepted",
            value=None,
            command_id=uuid4(),
            now=datetime.now(UTC),
        )
        facts.save_decision(connection, decided, lead_written=False)
    seen = _read(postgres_harness, seeded)
    assert (seen["facts"], seen["prospect"]) == (["Deepak"], ["Deepak"])


class _DeepName:
    """The deep read hears this name (or this one fact) and nothing else."""

    def __init__(self, name: str, *, facts: list[dict[str, Any]] | None = None) -> None:
        self.answer = {**ANSWER, "facts": facts or _heard(name)["facts"][:1]}

    def generate_json(self, **kwargs: Any) -> Any:
        labels = "labels" in kwargs["schema"]["properties"]
        return SimpleNamespace(
            value={"labels": []} if labels else self.answer,
            usage={"promptTokenCount": 10, "candidatesTokenCount": 10},
        )


def test_the_deep_read_asks_the_prospects_name_never_ours(postgres_harness: Engine) -> None:
    seeded = _call(postgres_harness, lead_name="Meera Joshi")
    _seller(postgres_harness, seeded, "Dipak Vishwakarma")
    _process(postgres_harness, seeded, FakeModel())
    assert _read(postgres_harness, seeded)["questions"] == ["Amit Sharma"]
    assert _deep(postgres_harness, seeded, _DeepName("Deepak"))["outcome"] == "succeeded"
    assert _read(postgres_harness, seeded)["questions"] == ["Amit Sharma"]


@pytest.mark.parametrize(
    ("name", "segment", "asked"),
    [("Deepak", "s2", []), ("Rohan", "s1", []), ("Amit Sharma", "s2", ["Amit Sharma"])],
)
def test_the_one_pass_read_keeps_the_same_rules(
    postgres_harness: Engine, name: str, segment: str, asked: list[str]
) -> None:
    seeded = _call(postgres_harness, lead_name="Meera Joshi")
    _seller(postgres_harness, seeded, "Dipak Vishwakarma")
    with postgres_harness.begin() as connection:
        connection.execute(
            update(Tenant)
            .where(Tenant.id == seeded["owner"].tenant_id)
            .values(name="Harbour Homes")
        )
    now = datetime.now(UTC)
    with postgres_harness.begin() as connection:
        (call,) = call_engine.candidates(
            connection,
            not_before=now - timedelta(hours=1),
            hours=48,
            limit=1,
            recording_id=seeded["recording_id"],
        )
        call_engine.load(connection, call)
        call.submission_id, call.lead_id = seeded["submission_id"], seeded["lead_id"]
        heard = _heard(name, segment)
        heard["facts"][1] = _company("Harbour Homes", "s2")["facts"][1]  # the workspace's name
        published = analysis.map_publish({"call_data": heard}, {"segments": SEGMENTS})
        _save_deep(
            connection,
            call,
            published,
            voice=[],
            audio="timings",
            one_pass_run=uuid4(),
            trigger="auto",
            now=now,
        )
    assert _read(postgres_harness, seeded)["questions"] == asked
    assert _name_decision(postgres_harness, seeded) == ("asked" if asked else None)
    assert _company_seen(postgres_harness, seeded)["lead"] is None


def _company(name: str, segment: str) -> dict[str, Any]:
    """The fake model's answer with this as the prospect's company."""
    first, company, *rest = ANSWER["facts"]
    heard = {**company, "value": {"text": name}, "segments": [segment]}
    return {**ANSWER, "facts": [first, heard, *rest]}


def _workspace(postgres_harness: Engine, *, lead_company: str | None = None) -> dict[str, Any]:
    """A call of the workspace "Harbour Homes" on a lead with this company typed."""
    seeded = _call(postgres_harness)
    with postgres_harness.begin() as connection:
        connection.execute(
            update(Tenant)
            .where(Tenant.id == seeded["owner"].tenant_id)
            .values(name="Harbour Homes")
        )
        connection.execute(
            update(Lead).where(Lead.id == seeded["lead_id"]).values(company=lead_company)
        )
    return seeded


def _company_seen(postgres_harness: Engine, seeded: dict[str, Any]) -> dict[str, Any]:
    with postgres_harness.connect() as connection:
        lead = connection.execute(select(Lead).where(Lead.id == seeded["lead_id"])).one()
        view = facts.lead_facts(
            connection,
            seeded["owner"].tenant_id,
            lead.id,
            {"name": lead.name, "company": lead.company, "city": None, "interest": None},
        )
        kept = connection.scalar(
            select(func.count())
            .select_from(CallObject)
            .where(
                CallObject.recording_id == seeded["recording_id"],
                CallObject.type_key == "company.name",
            )
        )
    shown = {
        key: [item["display"] for item in view[key] if item["type"] == "company.name"]
        for key in ("questions", "facts")
    }
    return {"lead": lead.company, **shown, "kept": kept}


# The first line of the call is "Namaste, main Rohan, Sales XRay se baat kar raha hoon."
@pytest.mark.parametrize(("heard", "segment"), [("Sales XRay", "s1"), ("Harbour Homes", "s2")])
def test_our_own_company_is_never_the_leads(
    postgres_harness: Engine, heard: str, segment: str
) -> None:
    for typed in (None, "Sharma Traders"):
        seeded = _workspace(postgres_harness, lead_company=typed)
        line = _process(postgres_harness, seeded, FakeModel(_company(heard, segment)))
        assert line["outcome"] == "succeeded"
        assert _company_seen(postgres_harness, seeded) == {
            "lead": typed,
            "questions": [],
            "facts": [],
            "kept": 1,
        }
        # The deep read hears it too, and nothing changes.
        deep = _DeepName("", facts=[_company(heard, segment)["facts"][1]])
        assert _deep(postgres_harness, seeded, deep)["outcome"] == "succeeded"
        seen = _company_seen(postgres_harness, seeded)
        assert (seen["lead"], seen["questions"], seen["facts"]) == (typed, [], [])


def test_a_customers_company_still_fills_or_is_asked(postgres_harness: Engine) -> None:
    seeded = _workspace(postgres_harness)
    _process(postgres_harness, seeded, FakeModel(_company("Harbour Traders", "s2")))
    seen = _company_seen(postgres_harness, seeded)
    assert (seen["lead"], seen["facts"]) == ("Harbour Traders", ["Harbour Traders"])
    typed = _workspace(postgres_harness, lead_company="Sharma Traders")
    _process(postgres_harness, typed, FakeModel(_company("Harbour Traders", "s2")))
    seen = _company_seen(postgres_harness, typed)
    assert (seen["lead"], seen["questions"]) == ("Sharma Traders", ["Harbour Traders"])


@pytest.mark.parametrize(("heard", "segment"), [("Sales XRay", "s1"), ("Harbour Homes", "s2")])
def test_a_stored_question_with_our_company_is_hidden(
    postgres_harness: Engine, monkeypatch: pytest.MonkeyPatch, heard: str, segment: str
) -> None:
    seeded = _workspace(postgres_harness, lead_company="Sharma Traders")
    with monkeypatch.context() as before:
        before.setattr(policy, "sellers_own", lambda *_, **__: False)
        _process(postgres_harness, seeded, FakeModel(_company(heard, segment)))
    with postgres_harness.connect() as connection:
        asked = connection.scalar(
            select(CallObjectDecision.decision)
            .join(CallObject, CallObject.id == CallObjectDecision.object_id)
            .where(
                CallObject.recording_id == seeded["recording_id"],
                CallObject.type_key == "company.name",
            )
        )
    assert asked == "asked"
    seen = _company_seen(postgres_harness, seeded)
    assert (seen["lead"], seen["questions"], seen["facts"]) == ("Sharma Traders", [], [])


def test_team_names_are_this_workspaces(postgres_harness: Engine) -> None:
    seeded = _call(postgres_harness)
    tenant_id, person_id = seeded["owner"].tenant_id, seeded["owner"].person_id
    _seller(postgres_harness, seeded, "Dipak Vishwakarma")
    _member(postgres_harness, tenant_id, "Puja Rao", role="viewer")
    _member(postgres_harness, tenant_id, "A Learner", role="learner")
    _member(postgres_harness, tenant_id, "Left Already", left=True)
    _member(postgres_harness, None, "Somebody Else")
    with postgres_harness.connect() as connection:
        assert call_engine.team_names(connection, tenant_id, {person_id}) == [
            "Dipak Vishwakarma",
            "Puja Rao",
        ]
        assert call_engine.team_names(connection, uuid4(), set()) == []
