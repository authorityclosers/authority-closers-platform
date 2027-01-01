"""Whose turn a chat is, without a database. Every name and message is made up."""

from dataclasses import replace
from datetime import UTC, datetime, time, timedelta
from uuid import UUID, uuid4

import pytest

from ac_platform.lead_desk.ai_replies import brain, holding, rules
from ac_platform.lead_desk.ai_replies.brain import Company, Facts, Message, Row, decide
from ac_platform.lead_desk.hours import WorkHours

NOW = datetime(2026, 12, 25, 5, 30, tzinfo=UTC)  # Friday, 11:00 in India
SELLER, OTHER = uuid4(), uuid4()
AUTO = Company(on=True, people=frozenset((SELLER, OTHER)))
SUGGEST = Company(on=False, people=frozenset((SELLER, OTHER)))


def ago(**by: float) -> datetime:
    return NOW - timedelta(**by)


def says(
    text: str, at: datetime, *, arrived: datetime | None = None, kind: str = "text"
) -> Message:
    return Message(uuid4(), at, arrived or at, text, kind)


def wrote(at: datetime, by: UUID | None = SELLER) -> tuple[datetime, str, str, UUID | None, bool]:
    return (at, "person", "wrote", by, False)


def test_nothing_waits() -> None:
    turn = decide(Facts(), AUTO, NOW)
    assert (turn.state, turn.who, turn.waiting_since) == ("quiet", "ai", None)
    mine = decide(Facts(holds=[wrote(ago(hours=1))]), AUTO, NOW)  # type: ignore[list-item]
    assert (mine.state, mine.who, mine.by) == ("quiet", "person", SELLER)


def test_the_ai_answers_by_itself_only_where_the_company_chose_it() -> None:
    waits = Facts(waiting=[says("Is parking covered?", ago(seconds=20))])
    assert decide(waits, AUTO, NOW).state == "ai"
    turn = decide(waits, SUGGEST, NOW)
    assert (turn.state, turn.why) == ("waiting_for_person", "reply")


def test_the_ai_writes_nobody_who_is_no_buyer() -> None:
    """Somebody in a list that is not Sales waits for a person, also once a person has left."""
    asks = [says("Is parking covered?", ago(minutes=9))]
    for holds in ([], [wrote(ago(hours=2))]):
        assert decide(Facts(waiting=asks, holds=holds), AUTO, NOW).state == "ai"  # type: ignore[arg-type]
        turn = decide(Facts(waiting=asks, holds=holds, buys=False), AUTO, NOW)  # type: ignore[arg-type]
        assert (turn.state, turn.why, turn.back_at) == ("waiting_for_person", "reply", None)


def test_a_person_keeps_the_chat_for_the_companys_time_and_then_the_ai_answers() -> None:
    facts = Facts(
        waiting=[says("Is there a gym?", ago(minutes=3))],
        holds=[wrote(ago(hours=2))],  # type: ignore[list-item]
        row=Row("failed", "person_turn", ago(minutes=3)),
    )
    turn = decide(facts, AUTO, NOW)
    assert (turn.state, turn.back_at) == ("person", ago(minutes=3) + timedelta(minutes=5))
    later = decide(facts, AUTO, NOW + timedelta(minutes=2))
    assert (later.state, later.who, later.why) == ("ai", "ai", "back")
    assert later.ai_may


def test_outside_the_hours_the_ai_comes_back_sooner() -> None:
    hours = WorkHours((0, 1, 2, 3, 4, 5, 6), time(12), time(19), False)
    company = Company(on=True, hours=hours)
    facts = Facts(
        waiting=[says("Hello, is there a gym?", ago(minutes=2))], holds=[wrote(ago(days=1))]
    )  # type: ignore[list-item]
    assert decide(facts, company, NOW).state == "ai"


def test_opening_the_chat_moves_the_time_and_looking_takes_nothing() -> None:
    looked = Facts(
        waiting=[says("Is there a gym?", ago(minutes=6))],
        holds=[wrote(ago(hours=2))],  # type: ignore[list-item]
        opened_at=ago(minutes=1),
    )
    turn = decide(looked, AUTO, NOW)
    assert (turn.state, turn.back_at) == ("person", ago(minutes=1) + timedelta(minutes=5))
    # The AI had the chat: a look changes nothing.
    ai = Facts(waiting=[says("Is there a gym?", ago(minutes=1))], opened_at=ago(seconds=5))
    assert decide(ai, AUTO, NOW).state == "ai"


def test_while_somebody_types_the_ai_waits() -> None:
    facts = Facts(waiting=[says("Is there a gym?", ago(minutes=1))], writing=SELLER)
    turn = decide(facts, AUTO, NOW)
    assert turn.writing == SELLER and not turn.ai_may
    held = Facts(
        waiting=[says("Is there a gym?", ago(minutes=30))],
        holds=[wrote(ago(hours=2))],  # type: ignore[list-item]
        writing=SELLER,
        touched_at=ago(seconds=10),
    )
    assert decide(held, AUTO, NOW).state == "person"


def test_the_ais_own_answer_keeps_the_chat_with_it_until_a_person_acts() -> None:
    facts = Facts(
        waiting=[says("And a pool?", ago(seconds=30))],
        holds=[wrote(ago(hours=2)), (ago(hours=1), "ai", None, None, False)],  # type: ignore[list-item]
    )
    assert decide(facts, AUTO, NOW).state == "ai"
    facts.holds.append(wrote(ago(minutes=30)))  # type: ignore[arg-type]
    assert decide(facts, AUTO, NOW).state == "person"


@pytest.mark.parametrize(
    ("said", "why"),
    [
        ("I want my money back, this is a fraud", "complaint"),
        ("kya bakwas hai, kitni baar bola", "complaint"),
        ("Can I talk to a person?", "human"),
        ("I have paid the token amount", "payment"),
        ("Send me your account number", "payment"),
        ("I am 14 years old, can I book?", "child"),
        ("There is a court case on this land", "private"),
        ("Here is my aadhaar", "papers"),
    ],
)
def test_what_only_a_person_may_answer_never_goes_back_by_itself(said: str, why: str) -> None:
    facts = Facts(
        waiting=[says(said, ago(minutes=50)), says("hello?", ago(minutes=40))],
        holds=[wrote(ago(hours=2))],  # type: ignore[list-item]
    )
    turn = decide(facts, AUTO, NOW)
    assert (turn.state, turn.why, turn.back_at) == ("waiting_for_person", why, None)
    assert not turn.ai_may
    line = holding.words(why, said)
    assert line and "%" not in line
    assert rules.after(
        line, rules.Settings(about="Homes"), model_handoff=False, model_reason=None
    ).ok


@pytest.mark.parametrize(
    "said",
    [
        "My son is 14 years old, which class is right?",
        "I am 15 years in this business",
        "Is there a tennis court?",
        "Do you have a passport size photo booth?",
        "What time do you open?",
    ],
)
def test_ordinary_questions_stay_with_the_ai(said: str) -> None:
    assert rules.for_a_person(said) is None


def test_after_a_complaint_the_chat_stays_with_people_until_it_is_given_back() -> None:
    holds = [(ago(hours=5), "person", "complaint", None, True), wrote(ago(hours=4))]
    waits = [says("Is parking covered?", ago(minutes=30))]
    turn = decide(Facts(waiting=waits, holds=holds), AUTO, NOW)  # type: ignore[arg-type]
    assert (turn.state, turn.back_at) == ("waiting_for_person", None)
    given = [*holds, (ago(hours=1), "ai", "given", SELLER, False)]
    waits = [says("Is parking covered?", ago(seconds=30))]
    assert decide(Facts(waiting=waits, holds=given), AUTO, NOW).state == "ai"  # type: ignore[arg-type]


def test_keep_it_with_me() -> None:
    kept = (ago(hours=1), "person", "took_over", SELLER, True)
    waits = [says("Is parking covered?", ago(minutes=30))]
    turn = decide(Facts(waiting=waits, holds=[kept]), AUTO, NOW)  # type: ignore[list-item]
    assert (turn.state, turn.why, turn.back_at) == ("waiting_for_person", "keep", None)
    # The one who kept it left the company: the AI may answer again.
    without = Company(on=True, people=frozenset((OTHER,)))
    fresh = [says("Is parking covered?", ago(seconds=30))]
    assert decide(Facts(waiting=fresh, holds=[kept]), without, NOW).state == "ai"  # type: ignore[list-item]


def test_the_waiting_time_is_this_conversations() -> None:
    old, first = says("Hi", ago(days=10)), says("Hello again", ago(minutes=4))
    newest = says("Is it free?", ago(minutes=1))
    turn = decide(Facts(waiting=[old, first, newest]), SUGGEST, NOW)
    assert (turn.waiting_since, turn.first_id, turn.newest_id) == (first.at, first.id, newest.id)
    assert turn.count == 2


def test_no_reply_needed_until_they_write_again() -> None:
    before = says("Ok thanks", ago(days=3))
    assert decide(Facts(waiting=[before], done_at=ago(days=1)), SUGGEST, NOW).state == "quiet"
    again = says("One more thing", ago(minutes=1))
    turn = decide(Facts(waiting=[before, again], done_at=ago(days=1)), SUGGEST, NOW)
    assert (turn.state, turn.first_id) == ("waiting_for_person", again.id)


def test_a_message_meta_brings_late_waits_all_the_same() -> None:
    late = says("Is parking covered?", ago(minutes=30), arrived=ago(seconds=5))
    turn = decide(Facts(waiting=[late], done_at=ago(minutes=10)), AUTO, NOW)
    assert (turn.state, turn.waiting_since) == ("ai", late.at)


def test_a_stop_waits_for_nobody() -> None:
    assert decide(Facts(waiting=[says("STOP", ago(minutes=1))]), SUGGEST, NOW).state == "quiet"


@pytest.mark.parametrize(
    ("row", "state", "why"),
    [
        (Row("queued", None, NOW), "ai", None),
        (Row("drafted", None, NOW), "ai", None),
        (Row("handoff", "price", NOW), "waiting_for_person", "price"),
        (Row("waiting", "budget", NOW), "waiting_for_person", "budget"),
        (Row("failed", "window", NOW), "waiting_for_person", "window"),
        (None, "waiting_for_person", "late"),
    ],
)
def test_what_the_ai_did_with_it(row: Row | None, state: str, why: str | None) -> None:
    facts = Facts(waiting=[says("What about parking?", ago(minutes=20))], row=row)
    turn = decide(facts, AUTO, NOW)
    assert (turn.state, turn.why) == (state, why)


@pytest.mark.parametrize(
    ("said", "tongue"),
    [
        ("Price?", "en"),
        ("2 bhk ka price kya hai", "hinglish"),
        ("Price sangta ka?", "minglish"),
        ("किंमत किती आहे?", "mr"),
        ("कीमत क्या है?", "hi"),
    ],
)
def test_the_plain_line_speaks_as_they_do(said: str, tongue: str) -> None:
    assert holding.tongue(said) == tongue
    assert holding.words("price", said)


def test_the_ais_time_starts_from_the_last_sign_of_a_person() -> None:
    facts = Facts(
        waiting=[says("Is there a gym?", ago(minutes=9))],
        holds=[wrote(ago(hours=2))],  # type: ignore[list-item]
        opened_at=ago(minutes=8),
        touched_at=ago(minutes=2),
    )
    assert decide(facts, AUTO, NOW).back_at == ago(minutes=2) + timedelta(minutes=5)
    assert brain.AI_TURN.ai_may


def test_kept_with_a_person_until_it_is_given_back() -> None:
    kept = (ago(hours=2), "person", "took_over", SELLER, True)
    facts = Facts(
        waiting=[says("Is there a gym?", ago(minutes=9))],
        holds=[kept, wrote(ago(hours=1))],  # type: ignore[list-item]
    )
    turn = decide(facts, AUTO, NOW)
    assert (turn.state, turn.keep, turn.back_at) == ("waiting_for_person", True, None)
    facts.holds.append((ago(minutes=30), "ai", "given", SELLER, False))
    assert decide(facts, AUTO, NOW).state == "ai"
    # It ends with that person's last day too.
    gone = Company(on=True, people=frozenset((OTHER,)))
    facts.holds.pop()
    assert decide(facts, gone, NOW).state == "ai"


@pytest.mark.parametrize(
    ("row", "state", "why"),
    [
        (Row("sent", None, ago(minutes=2)), "waiting_for_person", "failed"),
        (Row("failed", "answered", ago(minutes=2)), "ai", None),
        (Row("failed", "answered", ago(minutes=12)), "waiting_for_person", "late"),
        (Row("failed", "superseded", ago(minutes=12)), "waiting_for_person", "late"),
    ],
)
def test_no_answer_that_never_came_leaves_the_chat_with_the_ai(
    row: Row, state: str, why: str | None
) -> None:
    turn = decide(Facts(waiting=[says("Is there a gym?", ago(minutes=2))], row=row), AUTO, NOW)
    assert (turn.state, turn.why) == (state, why)


def test_what_only_a_person_answers_outlives_a_night_but_not_a_month() -> None:
    hello = says("Is there a gym?", ago(seconds=20))
    paid = says("I made the payment, please confirm", ago(days=2))
    turn = decide(Facts(waiting=[paid, hello]), AUTO, NOW)
    assert (turn.state, turn.why, turn.count) == ("waiting_for_person", "payment", 1)
    old = says("I made the payment, please confirm", ago(days=40))
    assert decide(Facts(waiting=[old, hello]), AUTO, NOW).state == "ai"


@pytest.mark.parametrize(
    ("said", "topic"),
    [
        ("I made the payment, please confirm", "payment"),
        ("Did you receive my payment?", "payment"),
        ("maine pay kar diya", "payment"),
        ("Payment failed but money deducted", "payment"),
        ("I have transferred 50000", "payment"),
        ("receipt nahi mili", "payment"),
        ("पैसे पाठवले", "payment"),
        ("Not happy with your service", "complaint"),
        ("Nobody called me back", "complaint"),
        ("This is the third time I am asking", "complaint"),
        ("बहुत खराब सर्विस", "complaint"),
        ("i am 17", "child"),
        ("I'm in class 9", "child"),
        ("I have diabetes, can I do this?", "private"),
        ("I had a heart surgery", "private"),
        ("my pan is ABCDE1234F", "papers"),
        ("Can I get a payment plan?", None),
        ("What is the token amount?", None),
        ("I am 17 km away", None),
        ("My daughter is in class 9, is a school nearby?", None),
        ("Not happy with 1 BHK, show 2 BHK", None),
        ("Is there a cancer hospital nearby?", None),
        ("Do I have to make the payment before the visit?", None),
        ("Did you get my message?", None),
    ],
)
def test_what_only_a_person_answers_in_other_words(said: str, topic: str | None) -> None:
    assert rules.for_a_person(said) == topic


def test_what_they_tapped_waits_for_a_person_where_the_ai_answers_by_itself() -> None:
    tap = replace(says("Brochure", ago(minutes=9), kind="interactive"), tapped=True)
    facts = Facts(
        waiting=[tap],
        holds=[wrote(ago(hours=2))],  # type: ignore[list-item]
        row=Row("failed", "person_turn", ago(minutes=9)),
    )
    turn = decide(facts, AUTO, NOW)
    assert (turn.state, turn.why, turn.ai_may) == ("waiting_for_person", "tapped", False)
    # Also when they wrote on: the brochure still didn't come.
    behind = Facts(waiting=[tap, says("Is there a gym?", ago(seconds=20))])
    assert decide(behind, AUTO, NOW).why == "tapped"
    # What the words themselves ask of a person comes first; a stop is a stop.
    call = replace(says("Call me", ago(minutes=1)), tapped=True)
    assert decide(Facts(waiting=[call]), AUTO, NOW).why == "human"
    stop = replace(says("Not for me", ago(minutes=1)), tapped=True, stop=True)
    assert decide(Facts(waiting=[stop]), AUTO, NOW).state == "quiet"
    # Where a person sends everything anyway it reads as any other message.
    assert decide(Facts(waiting=[tap]), SUGGEST, NOW).why == "reply"


@pytest.mark.parametrize(
    ("said", "why"),
    [
        ("Ok, book a demo", "time"),
        ("Can I visit on Sunday?", "time"),
        ("Udya sakali 11 vajta call kara", "time"),
        ("Demo price kitna hai?", "price"),
        ("Do you have a brochure?", "reply"),
    ],
)
def test_a_wish_for_a_call_a_visit_or_a_demo_waits_for_a_time(said: str, why: str) -> None:
    turn = decide(Facts(waiting=[says(said, ago(minutes=1))]), SUGGEST, NOW)
    assert (turn.state, turn.why) == ("waiting_for_person", why)
