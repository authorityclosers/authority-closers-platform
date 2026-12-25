"""A plain thanks, a holding answer, and when we write back. Every line is made up."""

import asyncio
from datetime import UTC, date, datetime, time

import pytest

from ac_platform.lead_desk.ai_replies import brain, holding, intent, prompt, rules, service, when
from ac_platform.lead_desk.ai_replies.brain import Company, Facts, Row, decide
from ac_platform.lead_desk.hours import IST, WorkHours
from tests.unit.lead_desk_ai_replies.businesses import HOMES, Case
from tests.unit.lead_desk_ai_replies.test_ai_reply_brain import NOW, ago, says
from tests.unit.lead_desk_ai_replies.test_ai_reply_think import ScriptedModel, ready

HOURS = WorkHours((0, 1, 2, 3, 4, 5), time(10), time(20), False)


@pytest.mark.parametrize(
    ("said", "kind"),
    [
        ("Ok thanks", "thanks"),
        ("ok thank you so much sir!", "thanks"),
        ("Thanks for the details", "thanks"),
        ("Mahitibaddal dhanyavad", "thanks"),
        ("theek hai, thank you", "thanks"),
        ("Dhanyavaad ji", "thanks"),
        ("bahut bahut shukriya", "thanks"),
        ("धन्यवाद", "thanks"),
        ("ठीक है, धन्यवाद जी", "thanks"),
        ("ठीक आहे, खूप खूप आभार", "thanks"),
        ("Thik aahe, dhanyawad", "thanks"),
        ("khup aabhari aahe", "thanks"),
        ("Thank you 🙏", "thanks"),
        ("🙏🏽", "thanks"),
        ("OK.", "ok"),
        ("okay 👍", "ok"),
        ("theek hai", "ok"),
        ("ठीक है", "ok"),
        ("बरं, चालेल", "ok"),
        ("👍", "ok"),
    ],
)
def test_a_plain_thanks_asks_nothing(said: str, kind: str) -> None:
    assert intent.acknowledges(said) == kind
    model = ScriptedModel()
    result = asyncio.run(service.think(model, ready(Case(HOMES, said, "reply"))))
    assert (result.outcome, result.reason, model.asked) == ("handoff", "thanks", [])


@pytest.mark.parametrize(
    "said",
    [
        "ok, price?",
        "Ok details",
        "Thanks, and the address?",
        "No thanks",
        "Yes",
        "haan ji",
        "ok call me",
        "ok 5",
        "ok 😡",
        "thanks for nothing",
        "ok send brochure",
        "ok, book it",
        "ha chalel",
        "haan theek hai",
        "हो चालेल",
        "ठीक है भेज दो",
        "🙏 details",
        "🙏 help",
        "thanks details",
        "धन्यवाद माहिती",
        "is it ok",
        "थैंक यू, कीमत क्या है",
        "Good morning",
        "",
        None,
    ],
)
def test_more_than_a_thanks_is_read(said: str | None) -> None:
    assert intent.acknowledges(said) is None


def _talk(*turns: prompt.Turn, auto: bool = False) -> service.Outcome | None:
    asked = ready(Case(HOMES, turns[-1].text, "reply"))
    asked.turns, asked.auto = list(turns), auto
    return service.decide(asked)


def test_a_thanks_behind_an_open_question_leaves_the_question_open() -> None:
    them, us = "in", "out"
    price = _talk(prompt.Turn(them, "What is the price?"), prompt.Turn(them, "Ok thanks"))
    assert price is not None and price.reason == "price"
    assert _talk(prompt.Turn(them, "Is parking covered?"), prompt.Turn(them, "ok thanks")) is None
    # "Ok" to a question of ours is an answer.
    ours = prompt.Turn(us, "Shall we show you the flat on Sunday?")
    assert _talk(ours, prompt.Turn(them, "ok")) is None
    assert _talk(ours, prompt.Turn(them, "ok thanks")) is None
    assert _talk(ours, prompt.Turn(them, "ok thanks"), auto=True) is None
    thanks = _talk(ours, prompt.Turn(them, "Thank you"))
    assert thanks is not None and thanks.reason == "thanks"
    told = prompt.Turn(us, "Parking is covered.")
    quiet = _talk(told, prompt.Turn(them, "ok"), auto=True)
    assert quiet is not None and (quiet.outcome, quiet.reason) == ("handoff", "thanks")


OFFERS = [
    "Shall we show you the flat on Sunday",
    "We can hold it for you till Friday.",
    "Kal 5 baje call karu",
    "Demo kal 11 baje rakhte hain",
    "Udya 5 la call karu ka",
    "कल दिखा दें",
    "उद्या ५ वाजता फोन करू का",
    "उद्या भेटूया",
]
NO_OFFERS = [
    "Parking is covered.",
    "Let me know if you have questions.",
    "When you come, bring an ID.",
    "We will call you tomorrow at 5.",
    "Kuch bhi chahiye to batana",
    "काही लागलं तर सांगा",
    "फ्लैट का काम जून में होगा।",
]


def test_ok_to_an_offer_is_a_yes_with_or_without_a_question_mark() -> None:
    assert [line for line in OFFERS if not intent.leaves_open(line)] == []
    assert [line for line in NO_OFFERS if intent.leaves_open(line)] == []
    held = [line for sort, by in holding._WORDS.items() if sort != "person" for line in by.values()]
    assert [line for line in held if intent.leaves_open(line)] == []
    for auto in (False, True):
        for said in ("ok", "👍", "theek hai", "चालेल", "ok thank you"):
            yes = _talk(prompt.Turn("out", OFFERS[2]), prompt.Turn("in", said), auto=auto)
            assert yes is None, said
        # The offer stands behind another line of ours.
        more = prompt.Turn("out", "It takes half an hour.")
        assert (
            _talk(prompt.Turn("out", OFFERS[0]), more, prompt.Turn("in", "ok"), auto=auto) is None
        )


def test_ok_to_a_template_is_read_by_what_the_template_says() -> None:
    for before, plain_thanks in (
        (["Would you like to see it on Sunday?"], False),
        ([None], False),  # its words were not kept
        (["Thank you for your visit."], True),
        ([], True),
    ):
        asked = ready(Case(HOMES, "ok", "reply"))
        asked.auto, asked.ours = True, list(before)
        found = service.decide(asked)
        assert (found is not None and found.reason == "thanks") is plain_thanks


def test_nobody_is_called_for_a_thanks_and_a_photo_before_it_still_waits() -> None:
    company, row = Company(on=True), Row("handoff", brain.THANKS, NOW)
    thanks = says("Ok thanks", ago(minutes=1))
    turn = decide(Facts(waiting=[thanks], row=row), company, NOW)
    assert (turn.state, turn.why) == ("quiet", "thanks")
    photo = brain.replace(says("", ago(minutes=2)), text=None, kind="image")
    turn = decide(Facts(waiting=[photo, thanks], row=row), company, NOW)
    assert (turn.state, turn.why) == ("waiting_for_person", "reply")


ASKED = {
    "en": "How long does set-up take?",
    "hi": "सेटअप में कितना समय लगता है?",
    "mr": "सेटअपला किती वेळ लागतो, सांगा?",
    "hinglish": "Setup mein kitna time lagta hai?",
    "minglish": "Setup la kiti vel lagto?",
}


@pytest.mark.parametrize("how", list(ASKED))
def test_a_question_the_ai_cannot_answer_gets_fitting_words(how: str) -> None:
    line = holding.words("unsure", ASKED[how])
    assert line == holding._WORDS["question"][how]  # type: ignore[index]
    told = ("telling", "बताने", "सांगितल्या", "Batane", "Sangitlya", "thank", "धन्यवाद")
    assert not any(word in line for word in told)
    assert rules.after(line, HOMES, model_handoff=False, model_reason=None).ok
    assert (
        holding.words("unsure", "We have three shops") == "I'll check this and write to you here."
    )


def test_every_fixed_line_that_puts_them_off_is_heard_as_one() -> None:
    lines = [
        line for sort, by in holding._WORDS.items() if sort != "person" for line in by.values()
    ]
    lines += [line.format(team="Our team") for by in holding._TOLD.values() for line in by.values()]
    assert [line for line in lines if not intent.comes_back(line)] == []
    assert not any(intent.comes_back(line) for line in holding._WORDS["person"].values())


@pytest.mark.parametrize(
    ("said", "holds"),
    [
        ("Let me check and get back to you.", True),
        ("We'll let you know by evening", True),
        ("One moment please", True),
        ("Main check karke batata hoon", True),
        ("Thoda time dijiye, pata karke bata dunga", True),
        ("Vicharun sangto", True),
        ("मी पाहून सांगतो", True),
        ("मैं पता करके बताता हूं", True),
        ("The price is Rs 4,500 a month.", False),
        ("Set-up takes two days.", False),
        ("We'll send the brochure.", True),
        ("Will share the price shortly", True),
        ("I'll call you back", True),
        ("Our team will contact you shortly.", True),
        ("Please wait, checking", True),
        ("5 min ruko", True),
        ("Price bhejta hu", True),
        ("confirm krke btata hu", True),
        ("किंमत पाठवतो", True),
        ("कल कॉल करते हैं", True),
        ("उद्या फोन करतो", True),
        ("10 minutes", False),
        ("Brochure bheja hai", False),
        ("Udya call karu ka", False),
        ("Aap humein call karen", False),
        ("Will you tell me your budget", False),
        ("We will not call you again.", False),
        ("The app will tell you when it is ready.", False),
        ("Will you tell me your budget?", False),
        ("If you share the size, we'll check the price.", False),
        ("Give us a call any time.", False),
        ("The station is a minute away.", False),
        ("Aap kab aa sakte hain", False),
        ("", False),
        (None, False),
    ],
)
def test_a_holding_answer(said: str | None, holds: bool) -> None:
    assert intent.comes_back(said) is holds


def at(day: int, hour: int, minute: int = 0) -> datetime:
    """December 2026 in India; the 25th is a Friday."""
    return datetime(2026, 12, day, hour, minute, tzinfo=IST).astimezone(UTC)


@pytest.mark.parametrize(
    ("now", "then"),
    [
        (at(25, 13), at(25, 18)),
        (at(25, 17, 40), at(25, 19)),
        (at(25, 18, 20), at(25, 19, 30)),
        (at(25, 19), at(26, 10)),  # too late today
        (at(25, 7), at(25, 10)),
        (at(26, 21), at(28, 10)),  # Sunday is off
        (at(27, 12), at(28, 10)),
    ],
)
def test_when_we_write_back(now: datetime, then: datetime) -> None:
    assert when.write_back(HOURS, now) == then
    assert when.promised("I'll check and write to you here.", now, HOURS, now) == then


def test_breaks_days_off_short_days_and_a_day_we_named() -> None:
    lunch = WorkHours((0, 1, 2, 3, 4), time(9), time(14), False, ((time(12), time(13)),))
    assert when.write_back(lunch, at(25, 10, 30)) == at(25, 13, 30)
    tea = WorkHours((0, 1, 2, 3, 4), time(9), time(21), False, ((time(17, 30), time(19)),))
    assert when.write_back(tea, at(25, 11)) == at(25, 19)
    assert when.write_back(lunch, at(25, 13)) == at(28, 9)
    closed = WorkHours((0, 1, 2, 3, 4), time(9), time(18), False, (), (date(2026, 12, 28),))
    assert when.write_back(closed, at(25, 17)) == at(29, 9)
    assert when.write_back(closed, at(25, 11)) == at(25, 17, 30)
    said = "I'll check and tell you tomorrow."
    assert when.promised(said, at(25, 11), HOURS, at(25, 12)) == at(26, 10)
    assert when.promised(said, at(25, 11), HOURS, at(26, 12)) == at(26, 18)
    said = "I'll check and tell you tomorrow at 4 pm."
    assert when.promised(said, at(25, 11), HOURS, at(25, 12)) == at(26, 16)


def test_only_a_person_repeats_the_time_they_named() -> None:
    turns = [prompt.Turn("in", "Call me tomorrow at 5")]
    alone, _ = prompt.build(HOMES, channel="whatsapp", lead_name="", turns=turns)
    person, _ = prompt.build(HOMES, channel="whatsapp", lead_name="", turns=turns, by_person=True)
    assert prompt.TIMES_LEFT in alone and prompt.TIMES_SAID not in alone
    assert prompt.TIMES_SAID in person and "will confirm the time" not in person
    assert alone.replace(prompt.TIMES_LEFT, "") == person.replace(prompt.TIMES_SAID, "")
    for said in ("Call me tomorrow at 5", "kal 5 baje call karo", "उद्या ५ वाजता फोन करा"):
        for auto, rule in ((False, prompt.TIMES_SAID), (True, prompt.TIMES_LEFT)):
            model, asked = ScriptedModel(), ready(Case(HOMES, said, "reply"))
            asked.auto = auto
            asyncio.run(service.think(model, asked))
            assert rule in model.asked[0][0]
    # The words such a draft is made of pass the check.
    line = "Sure, we'll call you tomorrow at 5."
    assert rules.after(line, HOMES, model_handoff=False, model_reason=None).ok
