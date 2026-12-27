"""The weekly test's key and choice, what a report can hear, and a role play's score."""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.ask_dipak import (
    catalogue,
    chat,
    heard,
    how_to_improve,
    library,
    role_play,
    training,
    weekly_test,
)
from ac_platform.ask_dipak.practice_store import week_of
from ac_platform.conversation_intelligence.org_insights import SKILL_LABELS
from ac_platform.provider_hub import mentor_claude

LESSONS = library.bundled().lessons
AT = datetime(2026, 12, 23, 10, 0, tzinfo=UTC)


# ---------- The weekly test ----------


TURN = re.compile(r"(?:^|[\s/।])(लेकिन|पर|मगर|फिर भी|But|but)[\s,]")


def _but(why: str) -> int:
    """How much his word on an answer turns against it ("good, but ..."): most of all when
    its second line starts with it."""
    lines = why.split("छोटा example")[0].strip().split("\n")
    second = lines[1].strip() if len(lines) > 1 else ""
    opens = second.startswith(("लेकिन", "पर ", "मगर", "फिर भी"))
    return 3 * opens + len(TURN.findall(" / ".join(lines)))


def test_every_lesson_has_one_answer_that_fits_and_his_word_agrees() -> None:
    assert set(weekly_test.key()) == set(LESSONS)
    for code, lesson in LESSONS.items():
        right = weekly_test.right_answer(code, LESSONS)
        assert right is not None, code
        turns = [_but(option[1]) for option in lesson["options"]]
        assert turns[right] < min(turns[:right] + turns[right + 1 :]), (code, turns)


def test_a_lesson_whose_text_changed_is_not_asked() -> None:
    lesson = dict(LESSONS["PB03"])
    lesson["options"] = [
        [*lesson["options"][0][:1], "Another reason.", "x"],
        *lesson["options"][1:],
    ]
    changed = {**LESSONS, "PB03": lesson}
    assert weekly_test.right_answer("PB03", changed) is None
    assert "PB03" not in weekly_test.pick([["PB03"]], [["OB02", "OB03"]], changed, seed="s")


def test_five_of_the_sellers_own_lessons_first_and_last_weeks_make_room() -> None:
    own = [["PB03", "OB03"], ["PB03", "RP01"], ["CL01", "CL02", "CL03"]]
    filler = [["PG01", "PG02", "PG03", "PG04", "PG05", "CS01"]]
    first = weekly_test.pick(own, filler, LESSONS, seed="week one")
    assert len(first) == len(set(first)) == 5
    assert set(first[:2]) == {"PB03", "OB03"} and first[2] == "RP01"
    assert set(first) <= {"PB03", "OB03", "RP01", "CL01", "CL02", "CL03"}
    again = weekly_test.pick(
        [["PB03", "OB03", "RP01"]],
        filler,
        LESSONS,
        recent=["PB03", "OB03", "RP01"],
        seed="week two",
    )
    assert len(again) == 5 and len(set(again) & {"PB03", "OB03", "RP01"}) == 2
    assert weekly_test.pick([[]], filler, LESSONS, seed="x") != []


def test_the_answer_is_not_in_a_question_before_it_is_answered() -> None:
    attempt = uuid4()
    shown = weekly_test.item(attempt, "PB03", LESSONS, None)
    assert shown is not None and shown["result"] is None
    assert [answer["id"] for answer in shown["answers"]] == ["a", "b", "c"]
    assert {answer["text"] for answer in shown["answers"]} == {
        option[0] for option in LESSONS["PB03"]["options"]
    }
    assert set(shown["answers"][0]) == {"id", "text"}
    # Different tests show the answers in different places.
    assert len({tuple(weekly_test.order(uuid4(), "PB03")) for _ in range(40)}) > 1
    assert LESSONS["PB03"]["options"][0][1] not in json.dumps(shown, ensure_ascii=False)


def test_a_week_starts_on_monday_in_india() -> None:
    sunday_night = datetime(2026, 12, 27, 18, 29, tzinfo=UTC)  # 23:59 in India
    assert week_of(sunday_night).isoformat() == "2026-12-21"
    assert week_of(sunday_night + timedelta(minutes=1)).isoformat() == "2026-12-28"


# ---------- Heard in real calls ----------


def _ref(start: int, quote: str = "Fictional words") -> dict[str, Any]:
    return {"segment_id": "s1", "quote": quote, "start_ms": start, "end_ms": start + 900}


def _objection(kind: str, handling: str, *, reply: bool = True) -> dict[str, Any]:
    return {
        "kind": kind,
        "text": "It costs too much.",
        "handling": handling,
        "evidence": [_ref(1000, "too costly")],
        "reply": [_ref(4000, "compared with what?")] if reply else [],
    }


def _call(report: dict[str, Any], days: int = 1) -> heard.Call:
    return heard.Call(str(uuid4()), "Fictional call", AT - timedelta(days=days), report)


def test_every_offered_lesson_has_an_ear_and_the_table_is_read_backwards() -> None:
    for part, codes in how_to_improve.SKILLS.items():
        for code in codes:
            assert heard.ear(code).label is not None, code
            assert heard.ear(code).kinds or heard.ear(code).part == part
    assert heard.ear("PB03").kinds[0] == "price_concern"
    assert heard.ear("OB04").label == "your answer when they already have someone"
    assert heard.ear("CL02").part == "closing_decision_management"
    for code in ("CF01", "AG01", "FU02", "SC01", "LE01", "CO01", "PB01"):
        assert heard.ear(code).label is None, code
    assert all(heard.ear(code) for code in catalogue.LESSON_IDS)
    assert set(heard.PARTS) == set(SKILL_LABELS)


def test_heard_not_yet_no_moment_no_calls_and_a_part_nobody_listens_for() -> None:
    own = {"PB03": {"yes": 2}}

    def one(code: str, *calls: heard.Call) -> dict[str, Any]:
        return heard.fold([code], calls, own)["lessons"][0]

    answered = _call({"call_map": {"objections": [_objection("price_concern", "question_back")]}})
    ignored = _call({"call_map": {"objections": [_objection("price_concern", "ignored")]}}, 2)
    other = _call({"call_map": {"objections": [_objection("stall", "answered")]}}, 3)

    row = one("PB03", answered, ignored, other)
    assert (row["state"], row["calls_heard"], row["calls_with_moment"]) == ("heard", 1, 2)
    # The second it was heard is the seller's reply, not the buyer's objection.
    assert row["moments"][0]["start_ms"] == 4000
    assert row["moments"][0]["end_ms"] == 4900
    assert row["moments"][0]["quote"] == "compared with what?"
    assert row["own"] == {"yes": 2, "partly": 0, "not_yet": 0, "no_opportunity": 0}

    row = one("PB03", ignored, other)
    assert row["state"] == "not_heard" and row["moments"][0]["start_ms"] == 1000
    assert one("PB03", other)["state"] == "no_moment"
    assert one("PB03")["state"] == "no_calls"
    assert one("LE01", answered)["state"] == "cannot_hear"

    def part(state: str, evidence: list[Any]) -> heard.Call:
        return _call(
            {
                "dimensions": [
                    {
                        "dimension_id": "closing_decision_management",
                        "call_state": state,
                        "observation": "Asked for Friday.",
                        "evidence": evidence,
                    }
                ]
            }
        )

    assert one("CL02", part("observed", [_ref(7000)]))["moments"][0]["start_ms"] == 7000
    assert one("CL02", part("needs_attention", [_ref(7000)]))["state"] == "not_heard"
    assert one("CL02", part("insufficient_evidence", [_ref(7000)]))["state"] == "no_moment"
    # Nothing is said without a place in the call to show for it.
    assert one("CL02", part("observed", []))["state"] == "no_moment"


def test_a_call_at_night_is_of_its_day_in_india() -> None:
    report = {"call_map": {"objections": [_objection("price_concern", "answered")]}}
    night = datetime(2026, 12, 31, 20, 0, tzinfo=UTC)  # 1:30 on 1 January in India
    call = heard.Call(str(uuid4()), "Fictional call", night, report)
    row = heard.fold(["PB03"], [call], {})["lessons"][0]
    assert row["moments"][0]["at"] == "2027-01-01T01:30:00+05:30"


def test_a_team_reader_gets_where_and_never_the_words() -> None:
    call = _call({"call_map": {"objections": [_objection("price_concern", "answered")]}})
    row = heard.fold(["PB03"], [call], {}, with_words=False)["lessons"][0]
    assert row["moments"][0]["start_ms"] == 4000
    assert row["moments"][0]["quote"] is None and row["moments"][0]["said"] is None


def test_withheld_words_are_never_shown() -> None:
    from ac_platform.conversation_intelligence.sensitive_segments import WITHHELD_MARKER

    row = _objection("price_concern", "answered")
    row["reply"] = [_ref(4000, WITHHELD_MARKER)]
    row["evidence"] = [_ref(1000, WITHHELD_MARKER)]
    call = _call({"call_map": {"objections": [row]}})
    assert heard.fold(["PB03"], [call], {})["lessons"][0]["state"] == "no_moment"


# ---------- Role play ----------


def _messages(*said: str, ask: str | None = None, source: str = "ai") -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for at, text in enumerate([ask or role_play.BUYERS[1].ask, *said]):
        out.append({"id": f"u{at}", "role": "user", "text": text})
        out.append(
            {
                "id": f"a{at}",
                "role": "assistant",
                "text": f"Buyer line {at}",
                "practice": True,
                "source": source,
            }
        )
    return out


SAID = (
    "I hear you. What are you comparing the price with?",
    "That makes sense. How many enquiries do you get in a week?",
    "It saves your team the follow up work every day.",
    "Shall we talk on Friday at 11 with your partner?",
)


def _marks(**changes: Any) -> dict[str, Any]:
    quotes = {
        "listened": "I hear you",
        "asked": "How many enquiries do you get in a week?",
        "clear": "It saves your team the follow up work",
        "honest": "That makes sense.",
        "next": "Friday at 11",
    }
    data: dict[str, Any] = {
        "things": [
            {"id": name, "level": 2, "line": "You did this well.", "quote": quote}
            for name, quote in quotes.items()
        ],
        "try_next": "Ask who else decides before you give the price.",
    }
    data.update(changes)
    return data


def test_each_buyer_starts_a_role_play_with_the_ai_and_none_reads_like_a_call() -> None:
    assert [buyer.id for buyer in role_play.BUYERS] == ["busy", "price", "doubt", "taken", "angry"]
    for buyer in role_play.BUYERS:
        assert chat.practice_requested(buyer.ask), buyer.id
        answer = chat.plan(buyer.ask, library.bundled(), [], ai_first=True)
        assert answer["practice"] is True and answer["needs_ai"] is True, buyer.id
        assert not mentor_claude.about_a_call(buyer.ask), buyer.id
        assert buyer.lesson_id in catalogue.LESSON_IDS
        talk = role_play.talk_in(_messages(*SAID, ask=buyer.ask))
        assert talk is not None and talk.buyer == buyer


def test_only_turns_the_buyer_answered_count_and_a_short_talk_is_not_marked() -> None:
    assert role_play.talk_in([]) is None
    assert role_play.talk_in(_messages(ask="How do I handle price?")) is None
    talk = role_play.talk_in(_messages(*SAID))
    assert talk is not None and talk.seller_turns == 4 and talk.enough and talk.last_id == "a4"
    short = role_play.talk_in(_messages(*SAID[:3]))
    assert short is not None and not short.enough
    # Four taps of "ok" are four turns and still no talk.
    empty = role_play.talk_in(_messages("ok", "ok", "ok", "ok"))
    assert empty is not None and not empty.enough
    # With the AI off the chat answers with a lesson: there was no buyer.
    lesson = role_play.talk_in(_messages(*SAID, source="fallback"))
    assert lesson is not None and lesson.seller_turns == 0 and not lesson.enough
    # A second role play in the same chat is a talk of its own.
    second = role_play.talk_in([*_messages(*SAID), *_messages("Hello")])
    assert second is not None and second.seller_turns == 1


def test_marks_stand_on_the_sellers_own_words() -> None:
    talk = role_play.talk_in(_messages(*SAID))
    assert talk is not None
    score = role_play.read_marks(f"```json\n{json.dumps(_marks())}\n```", talk)
    assert (score["right"], score["total"], len(score["things"])) == (10, 10, 5)
    assert "quote" not in score["things"][0]

    def bad(match: str, change: Any) -> None:
        data = _marks()
        change(data)
        with pytest.raises(role_play.Unusable, match=match):
            role_play.read_marks(json.dumps(data), talk)

    bad("quote", lambda data: data["things"][0].update(quote="We guarantee results"))
    # The buyer's words are not the seller's.
    bad("quote", lambda data: data["things"][0].update(quote="Buyer line 1"))
    bad("quote", lambda data: data["things"][0].update(quote=""))
    bad("number", lambda data: data.update(try_next="Offer it for 4999 today."))
    bad("level", lambda data: data["things"][0].update(level=3))
    bad("level", lambda data: data["things"][0].update(level=True))
    bad("things", lambda data: data["things"].pop())
    bad("line", lambda data: data["things"][0].update(line=" "))
    with pytest.raises(role_play.Unusable, match="json"):
        role_play.read_marks("Great job! 9/10", talk)
    # A number from the talk may be in a line, and a thing that is not there needs no quote.
    data = _marks(try_next="Say it again: Friday at 11.")
    data["things"][4].update(level=0, quote="")
    assert role_play.read_marks(json.dumps(data), talk)["right"] == 8


def test_hindi_words_are_found_too() -> None:
    talk = role_play.talk_in(
        _messages(
            "आपकी बात सही है। आप किससे compare कर रहे हैं?",
            "हर हफ्ते कितनी enquiries आती हैं आपके पास?",
            "इससे आपकी team का follow up का काम कम होगा।",
            "क्या हम शुक्रवार को ग्यारह बजे बात करें?",
        )
    )
    assert talk is not None and talk.enough
    data = _marks()
    for row, quote in zip(
        data["things"],
        (
            "आपकी बात सही है",
            "कितनी enquiries आती हैं",
            "काम कम होगा",
            "आपकी बात",
            "शुक्रवार को ग्यारह बजे",
        ),
        strict=True,
    ):
        row["quote"] = quote
    assert role_play.read_marks(json.dumps(data, ensure_ascii=False), talk)["right"] == 10


def test_the_request_holds_the_talk_as_data_and_asks_for_no_verdict_on_a_person() -> None:
    talk = role_play.talk_in(_messages(*SAID))
    assert talk is not None
    request = role_play.request_for(talk, "hinglish")
    sent = json.loads(request.messages[0]["content"])
    assert [turn["who"] for turn in sent["talk"]] == ["buyer", *["seller", "buyer"] * 4]
    assert "never the person" in request.system and "Hinglish" in request.system


# ---------- Training ----------


def test_why_somebody_needs_help_first() -> None:
    def why(**changes: Any) -> str | None:
        facts: dict[str, Any] = {
            "test": None,
            "late": 0,
            "last": AT,
            "joined": AT - timedelta(days=90),
            "now": AT,
        }
        return training.why_help(**{**facts, **changes})

    low = {"done": True, "right": 2, "total": 5}
    assert why() is None
    assert why(late=1) == "A given lesson is late"
    assert why(test=low) == "2 of 5 in this week’s test"
    assert why(test={**low, "right": 3}) is None
    assert why(test={**low, "done": False}) is None
    assert why(last=AT - timedelta(days=15)) == "No practice for two weeks"
    assert why(last=None) == "No practice yet"
    assert why(last=None, joined=AT - timedelta(days=3)) is None


def test_only_a_given_lessons_note_is_a_lesson() -> None:
    assert training.lesson_of(training.note_for("PB03")) == "PB03"
    assert training.lesson_url(training.note_for("NEW-030")) == "/ask-dipak?lesson=NEW-030"
    for note in (None, "", "PB03", "Dipak's lesson ZZ99", "Dipak's lesson PB03 and more"):
        assert training.lesson_of(note) is None
        assert training.lesson_url(note) is None


def test_a_due_lesson_opens_the_lesson_and_never_says_its_code() -> None:
    from ac_platform.lead_desk import task_push
    from ac_platform.lead_desk.models import LeadTask

    def due(note: str) -> Any:
        return task_push.reminder(
            LeadTask(
                title="Lesson: Price question",
                note=note,
                starts_at=datetime(2026, 12, 28, 12, 30, tzinfo=UTC),
                owner_person_id=uuid4(),
                created_by_person_id=uuid4(),
            )
        )

    lesson = due("Dipak's lesson PB03")
    assert lesson.url == "/ask-dipak?lesson=PB03" and lesson.body == "From your manager"
    task = due("Bring the papers")
    assert task.url == task_push.TASKS_URL and task.body.startswith("Bring the papers")
