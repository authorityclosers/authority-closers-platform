"""The training path's rules without a database: which questions make a day's check, when
somebody is ready, what a changed answer asks for, and what a sheet of answers holds. Made-up
answers only."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime
from uuid import uuid4

import pytest

from ac_platform.ask_dipak import founders_brain, founders_brain_import, founders_brain_questions
from ac_platform.ask_dipak import seller_path as way
from ac_platform.practice.models import PracticeResponse

NOW = datetime(2027, 1, 2, 9, tzinfo=UTC)
WHO = uuid4()


def fact(key: str, words: str = "v1", topic: str = "", question: str = "Q") -> way.Fact:
    return way.Fact(key, topic, question, "A", words, WHO, NOW)


def check(key: str, words: str = "v1") -> way.Check:
    return way.Check(key, "Q?", "right", ("wrong", "also wrong"), words, WHO, NOW)


def week_of(days: dict[int, list[str]], *, must: tuple[str, ...] = (), **stale: str) -> way.Week:
    """A path with a question for every step; ``stale`` answers changed after theirs was written."""
    plan = way.Path(
        tuple(way.Day(f"Day {at}", tuple(days.get(at, []))) for at in range(1, 8)), must, "v"
    )
    known = {key: fact(key, stale.get(key, "v1")) for key in plan.steps}
    usable = {key: check(key) for key in plan.steps if key not in stale}
    asked, short = way.rounds([[key for key in day.steps if key in usable] for day in plan.days])
    return way.Week(plan, known, usable, asked, short)


def did(*rows: tuple[str, dict[str, object]]) -> way.Done:
    return way.done_of(
        PracticeResponse(
            id=uuid4(),
            tenant_id=WHO,
            person_id=WHO,
            attempt_id=WHO,
            item_id=key,
            sequence=at,
            selections=[0 if mark.get("right", True) else 1],
            feedback={"words": "v1", **mark},
            created_at=NOW,
        )
        for at, (key, mark) in enumerate(rows, 1)
    )


def read(*keys: str) -> list[tuple[str, dict[str, object]]]:
    return [(key, {"kind": "read"}) for key in keys]


def picked(
    key: str, right: bool = True, day: int = 1, **more: object
) -> tuple[str, dict[str, object]]:
    return key, {"kind": "check", "right": right, "day": day, **more}


def keys(rounds: list[list[list[way.Asked]]]) -> list[list[list[str]]]:
    return [[[one.key for one in part] for part in day] for day in rounds]


def test_every_check_has_three_to_five_questions() -> None:
    for count in range(3, 41):
        rounds, short = way.rounds([[f"k{at}" for at in range(count)]])
        sizes = [len(part) for part in rounds[0]]
        assert sum(sizes) == count and all(3 <= size <= 5 for size in sizes) and short == 0


def test_a_short_day_borrows_from_days_before_or_waits_for_the_next() -> None:
    rounds, short = way.rounds([["a"], ["b", "c"], ["d"], []])
    # Day 1 has too few and nothing before it: its question is asked on day 2.
    assert keys(rounds) == [[], [["a", "b", "c"]], [["c", "b", "d"]], []] and short == 0
    assert [one.again for one in rounds[2][0]] == [True, True, False]
    # Fewer than three in the whole week: no check, and the owner hears how many are missing.
    assert way.rounds([["a"], ["b"]]) == ([[], []], 1)
    assert way.rounds([[], []]) == ([[], []], 3)


def test_a_missed_must_know_keeps_a_seller_from_ready_however_good_the_rest_is() -> None:
    here = week_of({1: ["a", "b", "c"]}, must=("b",))
    rows = [*read("a", "b", "c"), picked("a"), picked("b", False), picked("c")]
    at = way.stand(here, did(*rows))
    assert (at.steps_done, at.questions_done, at.passed, at.ready) == (3, 3, [], False)
    # Right on the second try is right; the first try stays what it was.
    after = did(*rows, picked("b"))
    assert way.stand(here, after).ready and after.first["b"] is False
    # One that is no must-know may be wrong.
    assert way.stand(here, did(*read("a", "b", "c"), picked("a", False), picked("b"), picked("c")))


def test_nobody_is_ready_without_a_check() -> None:
    here = week_of({1: ["a", "b"]})
    assert here.short == 1
    assert way.stand(here, did(*read("a", "b"))).ready is False
    assert way.stand(week_of({}), did()).ready is False


def test_whoever_knows_it_already_goes_straight_to_the_check() -> None:
    here = week_of({1: ["a", "b", "c"]}, must=("a",))
    at = way.stand(here, did(picked("a"), picked("b"), picked("c")))
    assert at.steps_done == 3 and at.ready
    # A wrong first try sends them to the answer.
    assert way.stand(here, did(picked("a", False), picked("b"), picked("c"))).steps_done == 2


def test_a_changed_answer_is_one_step_and_no_day_is_done_again() -> None:
    days = {1: ["a", "b", "c"], 2: ["d", "e", "f"]}
    rows = [
        *read("a", "b", "c", "d", "e", "f"),
        *(picked(key) for key in "abc"),
        *(picked(key, day=2) for key in "def"),
    ]
    assert way.stand(week_of(days, must=("d",)), did(*rows)).ready
    changed = week_of(days, must=("d",), d="v2")
    # The question about it rests; the day is filled from before, and stays done.
    assert keys(changed.rounds)[1] == [["c", "e", "f"]]
    at = way.stand(changed, did(*rows))
    # While it rests nobody must know it, so it holds nobody up.
    assert at.changed == ["d"] and at.must == at.passed == [] and at.ready
    told = did(*rows, ("d", {"kind": "changed", "words": "v2"}))
    assert way.stand(changed, told).changed == []
    # Somebody who never read it gets no "This changed".
    assert way.stand(changed, did(*read("a"))).changed == []


def test_a_path_that_changes_leaves_finished_steps_finished() -> None:
    rows = did(*read("a", "b", "c"), picked("a"), picked("b"), picked("c"))
    moved = week_of({3: ["c", "b"], 5: ["a", "x"]})
    assert way.stand(moved, rows).steps_done == 3
    assert way.stand(moved, rows).day == 5


def test_the_options_are_mixed_the_same_way_every_time_for_one_person() -> None:
    one, two = uuid4(), uuid4()
    assert way.shown(one, check("a")) == way.shown(one, check("a"))
    assert sorted(way.shown(two, check("a"))) == [0, 1, 2]
    firsts = {way.shown(uuid4(), check("a"))[0] for _ in range(60)}
    assert firsts == {0, 1, 2}


def test_the_week_is_proposed_from_the_interview_and_from_plain_words() -> None:
    assert set(way._PARTS) == set(founders_brain_questions.INTROS)
    assert len(way.TITLES) == way.DAYS
    asked = {
        "Price": 3,
        "Delivery dates": 3,
        "Our story": 1,
        "Who buys": 2,
        "Bargaining": 6,
        "Follow-up": 7,
    }
    for topic, day in asked.items():
        assert way.proposed_day(fact("own:x", topic=topic)) == day, topic
    assert way.proposed_day(fact("own:x", question="Is Sunday a holiday?")) is None
    known = {f"own:{at}": fact(f"own:{at}", topic="Price") for at in range(12)}
    plan = way.propose(known)
    assert len(plan.days[2].steps) == way.PROPOSED and plan.version == "" and plan.must == ()
    assert all(not day.steps for at, day in enumerate(plan.days) if at != 2)


def test_days_the_company_numbered_come_as_it_numbered_them() -> None:
    said = {
        5: "Training day five: First real talks",
        1: "Training day one: Know the chair",
        7: "Training day seven: Look back",
        # Our own words would put these two on day 3 and day 6.
        2: "Training day two: Price of a chair",
        4: "Training day four: When they bargain",
        3: "Training day three",
    }
    known = {f"own:{at}": fact(f"own:{at}", topic="Training", question=q) for at, q in said.items()}
    known["own:p"] = fact("own:p", topic="Price", question="What does a chair cost?")
    known["own:a"] = fact("own:a", topic="Training", question="Where do I start?")
    plan = way.propose({"own:p": known["own:p"], **known})
    assert [day.steps for day in plan.days] == [
        ("own:1",),
        ("own:2",),
        ("own:3", "own:p"),
        ("own:4",),
        ("own:5",),
        (),
        ("own:7",),
    ]
    # In its own words where it has some, else in ours.
    assert [day.title for day in plan.days] == [
        "Know the chair",
        "Price of a chair",
        way.TITLES[2],
        "When they bargain",
        "First real talks",
        way.TITLES[5],
        "Look back",
    ]
    # The topic may say it as well; a day the week doesn't have is none.
    assert way.proposed_day(fact("own:x", topic="Day 6", question="Our price")) == 6
    assert way.proposed_day(fact("own:x", topic="Training", question="Day 9: Extra")) is None
    # Two answers on one day under two names: the day keeps our title.
    both = {
        key: fact(key, question=words)
        for key, words in (("own:x", "Day 1: Chairs"), ("own:y", "Day 1: Tables"))
    }
    assert way.propose(both).days[0] == way.Day(way.TITLES[0], ("own:x", "own:y"))


SHEET = (
    "Made-up company,,,,\n"
    "Topic,Question,Answer,Who may see it,Last day\n"
    "Price,What does a chair cost?,Ninety beads.,Team,31/01/2027\n"
    "Price,What is our lowest price?,Seventy beads.,Owner only,\n"
    "Dates,कब तक मिलेगा?,दस दिन में।,,\n"
    "Dates,What about buyers?,Tell them.,May be told to buyers,\n"
    "Dates,Which day?,Monday,Team,someday\n"
    "Price,what does a chair cost,Eighty beads.,Team,\n"
    "Price,No answer here,,Team,\n"
    "Price,Too late?,Yes.,Team,1 January 2027\n"
)


def test_a_simple_sheet_is_read_line_by_line(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(founders_brain, "today", lambda: date(2027, 1, 2))
    items, unread = founders_brain_import.look("made-up.csv", SHEET.encode())
    assert [(one.topic, one.answer, one.owner_only, one.last_day) for one in items] == [
        ("Price", "Ninety beads.", False, date(2027, 1, 31)),
        ("Price", "Seventy beads.", True, None),
        ("Dates", "दस दिन में।", None, None),
    ]
    assert [(one.place, one.why) for one in unread] == [
        (6, "Who may see it: write Team or Owner only."),
        (7, "Last day: write it like 31/01/2027."),
        (8, "This question stands twice in the file."),
        (9, "The answer is empty or longer than 4,000 letters."),
        (10, "Its last day is over."),
    ]
    # No reason repeats a word of the file.
    assert "someday" not in str(unread) and "buyers" not in str(unread)


def test_one_bad_item_of_a_json_file_stops_nothing() -> None:
    good = {"id": "a-1", "question": "What does a chair cost?", "answer": "Ninety beads."}
    rows = [good, {**good, "id": "a-2", "owner_only": "yes"}, {**good, "id": "?"}, 7]
    items, unread = founders_brain_import.look("made-up.json", json.dumps(rows).encode())
    assert [one.id for one in items] == ["a-1"]
    assert [one.place for one in unread] == [2, 3, 4]
    for name, content in (("a.json", b"[]"), ("a.json", b"{"), ("a.csv", b"Name,Phone\nA,1")):
        with pytest.raises(founders_brain_import.ImportFileError):
            founders_brain_import.look(name, content)


@pytest.mark.parametrize(
    "said", ["2027-01-31", "31/01/2027", "31-1-2027", "31 Jan 2027", "31st January 2027", "46418"]
)
def test_a_last_day_is_read_as_people_write_it(said: str) -> None:
    assert founders_brain_import._day(said) == date(2027, 1, 31)


@pytest.mark.parametrize("said", ["soon", "31/13/2027", "31 Foo 2027", "2027"])
def test_a_day_nobody_can_know_is_never_guessed(said: str) -> None:
    with pytest.raises(ValueError):
        founders_brain_import._day(said)
