"""The prospect profile and after-call commitment rules (owner, 11 Dec 2026), pure parts.

"Prospect profiles aren't being created. Updating isn't happening." and "What we
promised doesn't get updated." Shapes are the ones Dipak's 10 Dec calls produced.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4
from zoneinfo import ZoneInfo

from ac_platform.call_data import commitments, engine, policy
from ac_platform.call_data.extraction import Draft
from ac_platform.lead_desk import commitments as promises

IST = ZoneInfo("Asia/Kolkata")


def draft(
    type_key: str,
    value: dict[str, object],
    *,
    confidence: float = 0.95,
    basis: str = "observed",
    mentions: int = 1,
    display: str | None = None,
) -> Draft:
    return Draft(
        type_key=type_key,
        category=type_key.split(".", 1)[0] if not type_key.startswith("person") else "people",
        value=value,
        display=display or str(value.get("text") or value.get("enum") or ""),
        confidence=confidence,
        basis=basis,
        mentions=mentions,
        evidence=[{"segment_id": "s1", "quote": "q", "start_ms": 0, "end_ms": 1, "speaker": "a"}],
    )


LEAD = {"name": "Mandeep Paswan", "company": None, "city": None, "interest": None}
PRODUCT = "Sales system building; sales hiring, sales training and sales management support."


def test_interest_fills_from_what_was_discussed_when_said_plainly() -> None:
    drafts = [
        draft("offer.product_mentioned", {"text": PRODUCT}, confidence=0.99, mentions=2),
        draft("need.goal", {"text": "Grow the team"}, confidence=0.9),
    ]
    plans = policy.plan(drafts, lead=LEAD, auto_filled={})
    assert (plans[0].action, plans[0].lead_field, plans[0].lead_value) == (
        "auto_fill",
        "interest",
        PRODUCT,
    )
    assert plans[1].action != "auto_fill" or plans[1].lead_field is None


def test_interest_falls_back_to_their_goal_and_a_weak_product_is_still_asked() -> None:
    goal = draft("need.goal", {"text": "A CRM that tracks the sales team"}, confidence=0.85)
    weak = draft("offer.product_mentioned", {"text": "Training"}, confidence=0.6)
    plans = policy.plan([weak, goal], lead=LEAD, auto_filled={})
    assert plans[1].lead_field == "interest" and plans[1].action == "auto_fill"
    assert plans[0].action == "keep"  # the column is the goal's now
    only_weak = policy.plan([weak], lead=LEAD, auto_filled={})
    assert (only_weak[0].action, only_weak[0].question) == ("ask", "fill")
    # A guess never fills.
    guessed = draft("need.goal", {"text": "Maybe growth"}, confidence=0.95, basis="inferred")
    assert policy.plan([guessed], lead=LEAD, auto_filled={})[0].action != "auto_fill"


def test_a_typed_interest_is_never_overwritten() -> None:
    typed = {**LEAD, "interest": "CRM"}
    plans = policy.plan(
        [draft("offer.product_mentioned", {"text": PRODUCT})], lead=typed, auto_filled={}
    )
    assert (plans[0].action, plans[0].question) == ("ask", "replace")


def test_a_shorter_heard_name_is_not_a_downgrade_question() -> None:
    heard = draft("person.name", {"text": "Mandeep"}, confidence=0.96, mentions=2)
    assert policy.plan([heard], lead=LEAD, auto_filled={})[0].action == "keep"
    other = draft("person.name", {"text": "Mandeep Singh"}, confidence=0.96, mentions=2)
    assert policy.plan([other], lead=LEAD, auto_filled={})[0].question == "replace"
    assert policy.name_within("Mandeep", "Mandeep Paswan")
    assert policy.name_within("mandeep  paswan", "Mandeep Paswan")
    assert not policy.name_within("", "Mandeep")
    assert not policy.name_within("Deepak", "Dipak")
    # A placeholder name still fills at 0.8.
    empty = {**LEAD, "name": None}
    sure = draft("person.name", {"text": "Mandeep"}, confidence=0.8)
    assert policy.plan([sure], lead=empty, auto_filled={})[0].lead_field == "name"


def test_budget_timeline_objections_and_next_step_fill_the_profile() -> None:
    drafts = [
        draft("money.budget", {"text": "2 lakh", "amount": "200000", "currency": "INR"}),
        draft("decision.timeline", {"text": "After his trip"}, confidence=0.85),
        draft(
            "friction.objection",
            {"text": "Too costly now", "kind": "price", "resolved": False},
            confidence=0.9,
        ),
        draft(
            "commitment.next_step", {"text": "Deepak will call Mandeep at 7 PM."}, confidence=0.99
        ),
        draft("decision.timeline", {"text": "Soon"}, confidence=0.7),
        draft("person.personal_context", {"text": "Daughter's exam next week"}, confidence=0.85),
        draft(
            "person.personal_context", {"text": "Maybe unwell"}, confidence=0.9, basis="inferred"
        ),
    ]
    plans = policy.plan(drafts, lead=LEAD, auto_filled={})
    assert [(p.action, p.profile_field) for p in plans[:4]] == [
        ("auto_fill", "budget"),
        ("auto_fill", "timeline"),
        ("auto_fill", "objections"),
        ("auto_fill", "next_step"),
    ]
    assert plans[4].profile_field is None  # under 0.8: asked or kept as before
    # Family and personal notes: said plainly, never a guess.
    assert (plans[5].action, plans[5].profile_field) == ("auto_fill", "family")
    assert plans[6].profile_field is None
    # No lead: nothing to fill.
    assert all(p.profile_field is None for p in policy.plan(drafts, lead=None, auto_filled={}))


def test_a_persons_profile_value_turns_a_fill_into_a_question() -> None:
    budget = draft("money.budget", {"text": "2 lakh"})
    plan = policy.plan([budget], lead=LEAD, auto_filled={})[0]
    state = engine.LeadState(
        id=uuid4(),
        revision=1,
        columns=dict(LEAD),
        phone=None,
        auto_filled={},
        rejected=frozenset(),
        person_held=frozenset({"money.budget"}),
    )
    assert engine.profile_plan(plan, budget, state).action == "ask"
    free = engine.LeadState(
        id=uuid4(), revision=1, columns=dict(LEAD), phone=None, auto_filled={}, rejected=frozenset()
    )
    assert engine.profile_plan(plan, budget, free) is plan
    assert engine.profile_plan(plan, budget, None).action in ("ask", "keep")


# ----- after-call commitments ------------------------------------------------------------


def test_what_each_commitment_becomes() -> None:
    follow = {"text": "7 PM", "purpose": "Follow-up call about sales management needs."}
    assert commitments._kind(commitments.FOLLOW_UP, follow) == "call_back"
    assert commitments._kind(commitments.FOLLOW_UP, {"text": "Site visit Friday"}) == "meeting"
    assert commitments._kind(commitments.SELLER_PROMISE, {"text": "Call Mandeep at 7 PM."}) == (
        "call_back"
    )
    assert commitments._kind(commitments.SELLER_PROMISE, {"text": "Send a case study"}) == (
        "send_file"
    )
    assert commitments._kind(commitments.SELLER_PROMISE, {"text": "Think about it"}) == "other"
    assert commitments._kind(commitments.PROSPECT_PROMISE, {"text": "Will call back"}) == "other"


def test_due_times_read_as_india_time() -> None:
    call_at = datetime(2026, 12, 10, 11, 12, tzinfo=UTC)  # 16:42 IST
    mandeep = {"text": "7 PM", "date": "2026-12-10", "time": "19:00"}
    assert commitments._moment(mandeep, call_at) == datetime(2026, 12, 10, 19, 0, tzinfo=IST)
    swaroop = {"text": "Tomorrow at 10:00 AM", "date": "2026-12-11"}
    assert commitments._moment(swaroop, call_at) == datetime(2026, 12, 11, 10, 0, tzinfo=IST)
    # No date: the words, read from the call's moment.
    assert commitments._moment({"text": "kal 10 baje"}, call_at) == datetime(
        2026, 12, 11, 10, 0, tzinfo=IST
    )
    assert commitments._moment({"text": "before Friday"}, call_at) is not None
    assert commitments._moment({"text": "soon"}, call_at) is None
    assert commitments._moment(None, call_at) is None
    assert commitments._moment({"text": "x", "date": "not a date"}, call_at) is None
    assert promises.when_said("7 PM", call_at) == datetime(2026, 12, 10, 19, 0, tzinfo=IST)


def test_times_in_words() -> None:
    now = datetime(2026, 12, 10, 11, 12, tzinfo=UTC)
    assert commitments.day_text(datetime(2026, 12, 10, 19, 0, tzinfo=IST), now) == "Today 7:00 PM"
    assert commitments.day_text(datetime(2026, 12, 11, 10, 0, tzinfo=IST), now) == (
        "Tomorrow 10:00 AM"
    )
    assert commitments.day_text(datetime(2026, 12, 14, 10, 0, tzinfo=IST), now) == (
        "Mon 14 Dec, 10:00 AM"
    )
    assert commitments.when_text(datetime(2026, 12, 10, 19, 0, tzinfo=IST)) == (
        "Thu 10 Dec, 7:00 PM"
    )


def test_the_workspace_minutes_setting() -> None:
    assert commitments.auto_minutes({}) == 15
    assert commitments.auto_minutes({commitments.SETTINGS_KEY: 0}) == 0
    assert commitments.auto_minutes({commitments.SETTINGS_KEY: 30}) == 30
    for bad in (3, 241, "15", True, None):
        assert commitments.auto_minutes({commitments.SETTINGS_KEY: bad}) == 15


def _card(type_key: str, kind: str, due: datetime | None, recording: object) -> commitments.Card:
    row = SimpleNamespace(recording_id=recording, type_key=type_key, id=uuid4())
    item = SimpleNamespace(row=row)
    at = datetime(2026, 12, 10, 11, 15, tzinfo=UTC)
    return commitments.Card(
        item=item,  # type: ignore[arg-type]
        root_id=row.id,
        root_at=at,
        chain=(row.id,),
        kind=kind,  # type: ignore[arg-type]
        who="we",
        text="t",
        purpose=None,
        due_at=due,
        answer=None,
    )


def test_a_promise_that_is_the_follow_up_is_one_card() -> None:
    seven = datetime(2026, 12, 10, 19, 0, tzinfo=IST)
    call = uuid4()
    follow = _card(commitments.FOLLOW_UP, "call_back", seven, call)
    same = _card(commitments.SELLER_PROMISE, "call_back", seven + timedelta(minutes=10), call)
    other = _card(commitments.SELLER_PROMISE, "send_file", None, call)
    later = _card(commitments.SELLER_PROMISE, "call_back", seven + timedelta(days=2), call)
    elsewhere = _card(commitments.SELLER_PROMISE, "call_back", seven, uuid4())
    cards = commitments._fold([follow, same, other, later, elsewhere])
    assert follow in cards and same not in cards and follow.folded == [same]
    assert {id(c) for c in cards} == {id(follow), id(other), id(later), id(elsewhere)}
    assert follow.state == "pending"


def test_answers_name_the_state() -> None:
    card = _card(commitments.FOLLOW_UP, "call_back", None, uuid4())
    card.answer = SimpleNamespace(actor="engine", decision="auto_filled")
    assert card.state == "auto"
    for decision, state in (
        ("accepted", "confirmed"),
        ("edited", "edited"),
        ("rejected", "dismissed"),
    ):
        card.answer = SimpleNamespace(actor="person", decision=decision)
        assert card.state == state
    root = uuid4()
    assert commitments.task_command(root) == commitments.task_command(root)
    assert commitments.task_command(root) != commitments.task_command(uuid4())


def test_quotes_carry_the_moment_they_were_said() -> None:
    from ac_platform.call_data import facts

    row = SimpleNamespace(
        evidence=[
            {
                "segment_id": "s4",
                "quote": "kal 10 baje",
                "start_ms": 15100,
                "end_ms": 20000,
                "speaker": "speaker_1",
            },
            {"segment_id": "s5", "quote": "theek hai", "speaker": "speaker_0"},
            {"segment_id": "s6", "quote": "third", "start_ms": 1, "speaker": "speaker_0"},
            {"segment_id": "s7", "start_ms": 1},
        ]
    )
    item = SimpleNamespace(row=row, roles={"speaker_1": "prospect", "speaker_0": "salesperson"})
    assert facts.quotes(item) == [  # type: ignore[arg-type]
        {"quote": "kal 10 baje", "role": "prospect", "start_ms": 15100, "end_ms": 20000},
        {"quote": "theek hai", "role": "salesperson"},
    ]
    assert len(facts.quotes(item, limit=5)) == 3  # type: ignore[arg-type]


def test_call_fills_carry_the_desks_call_revision_marker() -> None:
    from ac_platform.lead_desk.store import CALL_REVISION

    assert engine.CALL_REVISION == CALL_REVISION == "call_revision"
