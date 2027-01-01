"""The time a buyer asks for, read from their words. Every line is made up."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from ac_platform.lead_desk.ai_replies import holding, turns, when
from ac_platform.lead_desk.hours import IST

# A Friday, eleven in the morning in India.
NOW = datetime(2026, 12, 25, 5, 30, tzinfo=UTC)


@pytest.mark.parametrize(
    ("said", "heard"),
    [
        ("Call me tomorrow at 5", "tomorrow 5:00 pm"),
        ("kal shaam 5 baje call karna", "tomorrow 5:00 pm"),
        ("उद्या ५ वाजता फोन करा", "tomorrow 5:00 pm"),
        ("Can we visit on Sunday?", "Sunday 11:00 am"),
        ("Sunday 11 am visit", "Sunday 11:00 am"),
        ("Call me in 10 minutes", "today 11:10 am"),
        ("ek ghante baad call karo", "today 12:00 pm"),
        ("Call at 9", "tomorrow 9:00 am"),
        ("Call me at 9 pm", "today 9:00 pm"),
        ("Day after tomorrow 4:30 pm", "Sunday 4:30 pm"),
        ("Can I come today evening?", "today 6:00 pm"),
        ("Ok, tomorrow 5pm", "tomorrow 5:00 pm"),
        ("परसों सुबह 10 बजे मिलना है", "Sunday 10:00 am"),
        ("aaj raat 12 baje call karo", "tomorrow 12:00 am"),
        ("Call me tonight at 9", "today 9:00 pm"),
        ("aaj dopahar 12 baje call karo", "today 12:00 pm"),
    ],
)
def test_a_time_they_ask_for(said: str, heard: str) -> None:
    asked = when.asked(said, NOW)
    assert asked is not None and asked.words == heard


@pytest.mark.parametrize(
    "said",
    [
        "2 BHK price?",
        "I want 3 BHK at 80 lakh",
        "kal call kiya tha",
        "Call me later",
        "tomorrow",
        "We called you at 5",
        "Is it free this weekend?",
        "Call me at 10:30 am today",  # over already
        "We are 5 people",
        "Don't call me in 2 hours",
        "don't call me tomorrow at 5",
        "kal 5 baje call mat karna",
        None,
    ],
)
def test_no_time_is_made_up(said: str | None) -> None:
    assert when.asked(said, NOW) is None


@pytest.mark.parametrize(
    ("minutes", "heard"),
    [(-1, "tomorrow 5:00 pm"), (0, "tomorrow 5:00 pm"), (1, "tomorrow 5:00 pm")],
)
def test_tomorrow_is_indias_tomorrow_around_midnight(minutes: int, heard: str) -> None:
    midnight = datetime(2026, 12, 25, 18, 30, tzinfo=UTC) + timedelta(minutes=minutes)
    asked = when.asked("Call me tomorrow at 5", midnight)
    assert asked is not None and asked.words == heard
    assert asked.at.astimezone(IST).day == (26 if minutes < 0 else 27)


@pytest.mark.parametrize(
    ("said", "at"),
    [
        ("tomorrow 11, call me", "Sat 26 Dec 11:00"),
        ("udya 12 la call kara", "Sat 26 Dec 12:00"),
        ("udya akra vajta", "Sat 26 Dec 11:00"),
        ("kal sade 5 baje", "Sat 26 Dec 17:30"),
        ("paune 5 vajta udya", "Sat 26 Dec 16:45"),
        ("kal 11 baje theek hai", "Sat 26 Dec 11:00"),
        ("रविवारी सकाळी ११ वाजता", "Sun 27 Dec 11:00"),
        ("28 dec 11 am", "Mon 28 Dec 11:00"),
        ("Monday 28 December at 4 pm", "Mon 28 Dec 16:00"),
        ("Jan 5th at 11 am", "Tue 05 Jan 11:00"),
        ("5 tarikh la 11 baje", "Tue 05 Jan 11:00"),
        ("Not today, tomorrow at 11", "Sat 26 Dec 11:00"),
        ("We are 4, tomorrow 11 is ok", "Sat 26 Dec 11:00"),
        ("3 BHK, budget 80 lakh, Tuesday 11", "Tue 29 Dec 11:00"),
        ("Call me in 2 hours", "Fri 25 Dec 13:00"),
        ("Not now, call me in 2 hours", "Fri 25 Dec 13:00"),
        ("Call me in 2 hours. What is the price?", "Fri 25 Dec 13:00"),
        ("2 tasane phone kara", "Fri 25 Dec 13:00"),
        ("Tomorrow at 5 pm. Tell me if you can give a discount", "Sat 26 Dec 17:00"),
        ("Call me at 5", "Fri 25 Dec 17:00"),
        # A maybe about something else, before the time.
        ("Let me see, call me tomorrow at 4 pm", "Sat 26 Dec 16:00"),
        ("dekhte hai, kal 4 baje call karo", "Sat 26 Dec 16:00"),
        ("probably 3 BHK, call me tomorrow at 4 pm", "Sat 26 Dec 16:00"),
        ("Not sure about the budget. Call me tomorrow at 4 pm", "Sat 26 Dec 16:00"),
        ("Let me see, call me in 2 hours", "Fri 25 Dec 13:00"),
    ],
)
def test_a_clear_day_and_hour(said: str, at: str) -> None:
    found = when.clear(said, NOW)
    assert found is not None and f"{found.astimezone(IST):%a %d %b %H:%M}" == at


@pytest.mark.parametrize(
    "said",
    [
        "tomorrow",
        "tomorrow evening",
        "maybe tomorrow at 11",
        "tomorrow at 11 or 4",
        "tomorrow 4 to 5",
        "kal 4 ya 5 baje",
        "udya 7 nantar",
        "2 din baad 11 baje",
        "next week at 11",
        "kal 2 log aayenge",
        "tomorrow 5 people",
        "Not tomorrow at 11",
        "at 11 I work",
        "Call me at 10:30 am today",
        "He is in 11th",
        "Open 24/7",
        # A time from now is as open as any other.
        "Maybe call me in 2 hours",
        "Call me in 2 hours if I am free",
        "Call me in 2 hours, if I am free",
        "2 ghante baad shayad",
        "2 taasa nantar bahutek",
        "दो घंटे बाद शायद",
        "Don't call me in 2 hours",
        "in 2 hours or tomorrow at 5",
        "in 2 hours, or in 3 hours",
        "Call me in 2 hours at 5 pm",
        "Call me tomorrow in 2 hours",
        "Call me in 2 hours. No, leave it",
        "2 ghante lagenge",
        # A maybe in another part of the message, for days and parts of the day too.
        "Call me tomorrow at 5, if I am free",
        "Tomorrow at 5 pm. Maybe",
        "If I am free, call me tomorrow at 5",
        "agar time mila, kal 5 baje call karo",
        "Maybe, tomorrow at 5",
        "I might be busy, call me tomorrow at 5",
        "maybe tomorrow, call me at 5 pm",
        "call me in 2 hours, let me check with my wife",
        # Over, or no day at all.
        "Call me on 5/1/2025 at 11 am",
        "5 Jan 2026 at 11 am",
        "24-12-26 at 5 pm",
        "31/2 at 11 am",
        "31/2/2027 at 11 am",
        "kal 5 baje, shayad",
        "kal 5 baje call karo, agar time mila to",
        "udya 5 vajta, vel milala tar",
        "उद्या ५ वाजता, नक्की नाही",
        "Monday at 11, not sure",
        "tomorrow evening 6 pm, probably",
        "kal shaam 6 baje, dekhta hu",
        "Tomorrow at 5. No, leave it",
        "Not today, 5 pm",
        "aaj nahi, shaam 6 baje",
        None,
    ],
)
def test_what_leaves_the_time_open_is_not_clear(said: str | None) -> None:
    assert when.clear(said, NOW) is None


@pytest.mark.parametrize(
    ("said", "at"),
    [
        ("Call me on 5/1/2028 at 11 am", "2028-01-05 11:00"),
        ("Call me on 5/1/2027 at 11 am", "2027-01-05 11:00"),
        ("Call me on 5/1/28 11 am", "2028-01-05 11:00"),
        ("Call me on 5/1/27 at 11", "2027-01-05 11:00"),
        ("5 Jan 2028 at 11 am", "2028-01-05 11:00"),
        ("5 Jan, 2028 at 11 am", "2028-01-05 11:00"),
        ("Jan 5th, 2027, 11 am", "2027-01-05 11:00"),
        ("5 Jan '28 at 11 am", "2028-01-05 11:00"),
        ("5 Jan 28 at 11 am", "2028-01-05 11:00"),
        ("05-01-28 at 11 am", "2028-01-05 11:00"),
        ("05-01-27 11 am", "2027-01-05 11:00"),
        ("5.1.2027 at 11 am", "2027-01-05 11:00"),
        ("2027-01-05 at 11 am", "2027-01-05 11:00"),
        ("५ जानेवारी २०२८ ला ११ वाजता", "2028-01-05 11:00"),
        # No year in these.
        ("5 Jan 11 am", "2027-01-05 11:00"),
        ("5/1 at 11 am", "2027-01-05 11:00"),
        ("5 Jan 30 people will come at 11", "2027-01-05 11:00"),
    ],
)
def test_the_year_they_name_is_kept(said: str, at: str) -> None:
    found = when.clear(said, NOW)
    assert found is not None and f"{found.astimezone(IST):%Y-%m-%d %H:%M}" == at


def test_a_day_far_away_shows_its_year_and_one_that_is_over_is_no_wish() -> None:
    far = when.asked("Call me on 5/1/2028 at 11 am", NOW)
    assert far is not None and far.words == "5 Jan 2028 11:00 am"
    near = when.asked("Call me on 5/1/2027 at 11 am", NOW)
    assert near is not None and near.words == "5 Jan 11:00 am"
    for none in ("30 Feb 2027", "Feb 30, 2027 at 11", "31/2 at 11", "29 Feb 2027", "३० फरवरी 2027"):
        assert when.no_such_day(none, NOW), none
    for some in ("28 Feb 2027", "29 Feb 2028 at 11", "Friday at 11"):
        assert not when.no_such_day(some, NOW), some
    assert not when.one_time(["monday 30 feb 11 am"], NOW)
    for over in ("Call me on 5/1/2025 at 11 am", "Call me on 31/2 at 11 am"):
        assert when.asked(over, NOW) is None


@pytest.mark.parametrize(
    ("said", "told"),
    [
        ("Udya 11 vajta kathin aahe, meeting aahe mazi", "11:00 am tomorrow doesn't suit them"),
        ("Tomorrow at 11 is difficult", "11:00 am tomorrow doesn't suit them"),
        ("kal 11 baje mushkil hai", "11:00 am tomorrow doesn't suit them"),
        ("उद्या ११ वाजता कठीण आहे", "11:00 am tomorrow doesn't suit them"),
        ("कल ११ बजे मुश्किल है", "11:00 am tomorrow doesn't suit them"),
        ("I have a meeting tomorrow at 11", "11:00 am tomorrow doesn't suit them"),
        ("Tomorrow 11 is not possible now", "11:00 am tomorrow doesn't suit them"),
        ("I can't come on Monday at 4 pm", "4:00 pm on Monday doesn't suit them"),
        ("udya 11 la jamnar nahi", "11:00 am tomorrow doesn't suit them"),
        ("kal 11 baje nahi ho payega", "11:00 am tomorrow doesn't suit them"),
        ("Monday is difficult", "Monday doesn't suit them"),
        ("11 am is difficult", "11:00 am doesn't suit them"),
        ("I want a visit, tomorrow at 11 is difficult", "11:00 am tomorrow doesn't suit them"),
        ("Tomorrow 11 is difficult, call me at 4", "11:00 am tomorrow doesn't suit them"),
    ],
)
def test_a_time_they_refuse_is_told_as_one_and_never_as_their_wish(said: str, told: str) -> None:
    heard = when.hear(said, NOW)
    assert heard.asked is None and heard.open and heard.unsuited is not None
    assert when.unsuited_words(heard.unsuited, NOW) == told
    assert when.asked(said, NOW) is None and when.refuses(said, NOW)


@pytest.mark.parametrize(
    "said",
    [
        "Call me tomorrow at 3 if not busy",
        "Call me tomorrow at 3 if you are not busy",
        "If not busy call me tomorrow at 3",
        "Call me tomorrow at 3 unless you are busy",
        "kal 3 baje call karo agar busy nahi ho",
        "kal 3 baje call karo busy nahi ho to",
        "udya 3 vajta call kara jar busy nasal tar",
        "busy nasal tar udya 3 vajta call kara",
        "कल 3 बजे कॉल करो अगर बिजी नहीं हो",
        "उद्या 3 वाजता कॉल करा जर बिझी नसाल तर",
        "If tomorrow is not possible, call me Monday at 3",
        # Whether we come, and a call and a visit in one.
        "kal 11 baje aa rahe ho kya",
        "kal 11 baje aayenge aap",
        "उद्या 11 वाजता येणार का",
        "Call tomorrow at 11 then visit",
    ],
)
def test_a_wish_on_a_condition_is_no_refusal(said: str) -> None:
    heard = when.hear(said, NOW)
    assert heard.unsuited is None and not heard.refused
    assert turns._wants([turns._Said(NOW, said, uuid4())], NOW) == turns.AGREE


@pytest.mark.parametrize(
    ("said", "refused"),
    [
        ("Tomorrow is not possible for me", ["Sat"]),
        ("kal nahi aa sakta", ["Sat"]),
        ("Monday 11 doesn't suit me", ["Mon"]),
        ("Monday and Tuesday are not possible", ["Mon", "Tue"]),
        ("Tomorrow is not possible, Monday at 4 is fine", ["Sat"]),
        ("Tomorrow? Not possible.", ["Sat"]),
        ("Tomorrow at 11 am is difficult", ["Sat 11"]),
        ("Tomorrow is not possible if the rate is not fixed", ["Sat"]),
        ("After 5 tomorrow is difficult", []),
        ("Tomorrow at 5 is fine. Is a loan not possible?", []),
        ("Is parking covered?", []),
    ],
)
def test_every_day_they_refuse_is_kept(said: str, refused: list[str]) -> None:
    found = when.hear(said, NOW).refused
    at = [one.at.astimezone(IST) for one in found]
    told = [
        f"{on:%a}" + (f" {on.hour}" if one.by_hour else "")
        for one, on in zip(found, at, strict=True)
    ]
    assert told == refused


def test_the_line_after_a_refused_time_thanks_nobody_for_it() -> None:
    for said in ("Udya 11 vajta kathin aahe, meeting aahe mazi", "Tomorrow at 11 is difficult"):
        line = holding.told("time", said, "Fictional Homes")
        assert line is not None and "hank" not in line and "Fictional Homes" in line
    line = holding.told("time", "Call me tomorrow at 11", "Fictional Homes")
    assert line is not None and line.startswith("Thank you.")


@pytest.mark.parametrize(
    "said",
    [
        "maybe tomorrow at 11",
        "Tomorrow at 11? Not possible.",
        "Call me tomorrow at 5, if I am free",
        "kal 5 baje call karo, shayad",
        "Tomorrow at 5. No, leave it",
        "udya 11 vajta meeting aahe",
        "Monday or Tuesday at 11 is difficult",
        "Tomorrow after 5 is difficult, call me",
        "kal 11 baje nahi",
        "Don't call me tomorrow at 5",
        "It is not possible",
        "kathin aahe",
    ],
)
def test_a_doubt_leaves_no_time_and_names_none(said: str) -> None:
    heard = when.hear(said, NOW)
    assert heard.asked is None and heard.open and heard.unsuited is None


@pytest.mark.parametrize(
    ("said", "heard"),
    [
        ("Not today, tomorrow at 5", "tomorrow 5:00 pm"),
        ("I'm busy now, call me tomorrow at 5", "tomorrow 5:00 pm"),
        ("I am busy now call me tomorrow at 5", "tomorrow 5:00 pm"),
        ("abhi nahi, kal 5 baje call karo", "tomorrow 5:00 pm"),
        ("kal 5 baje call karo, abhi busy hu", "tomorrow 5:00 pm"),
        ("Tomorrow is difficult, Sunday at 11 works", "Sunday 11:00 am"),
        ("Tomorrow 11 is difficult but Sunday 11 is ok", "Sunday 11:00 am"),
        ("udya kathin aahe pan ravivari 11 vajta chalel", "Sunday 11:00 am"),
        ("Don't call me at 3, call me at 5 pm", "today 5:00 pm"),
        ("Why not tomorrow at 5?", "tomorrow 5:00 pm"),
        ("Can't we meet tomorrow at 5?", "tomorrow 5:00 pm"),
        ("Can we have a meeting tomorrow at 11?", "tomorrow 11:00 am"),
        ("Tomorrow at 5 is no problem", "tomorrow 5:00 pm"),
        ("kal 5 baje chalega ya nahi?", "tomorrow 5:00 pm"),
        ("kal 5 baje call karo, kuch kaam hai", "tomorrow 5:00 pm"),
        ("Call me tomorrow at 5 if possible", "tomorrow 5:00 pm"),
        ("Call me tomorrow at 5, the price is difficult", "tomorrow 5:00 pm"),
        ("No, call me tomorrow at 5", "tomorrow 5:00 pm"),
        ("Call me after 5", "today 5:00 pm"),
        ("We have a meeting place, visit tomorrow at 11?", "tomorrow 11:00 am"),
    ],
)
def test_a_time_that_suits_them_stays_their_wish(said: str, heard: str) -> None:
    asked = when.asked(said, NOW)
    assert asked is not None and asked.words == heard


@pytest.mark.parametrize(
    ("said", "words"),
    [
        ("Call me tomorrow at 5", "They want a call tomorrow, 5:00 pm"),
        ("Tomorrow at 3 looks bad", "They want to agree on a time"),
        ("kal 3 baje so raha hoon", "They want to agree on a time"),
        ("उद्या ३ वाजता गावी जायचंय", "They want to agree on a time"),
        ("maybe tomorrow at 11", "They want to agree on a time"),
        ("Udya 11 vajta kathin aahe, meeting aahe mazi", "11:00 am tomorrow doesn't suit them"),
    ],
)
def test_the_box_tells_a_time_as_a_wish_only_when_it_is_one(said: str, words: str) -> None:
    one = turns._Said(NOW, said, uuid4())
    before = turns._Said(NOW - timedelta(hours=1), "Call me on Sunday at 4", uuid4())
    assert turns._wants([one, before], NOW) == words
    assert (turns._time_in(one).asked is not None) == said.startswith("Call")


def test_a_no_since_then_leaves_no_older_time_as_their_wish() -> None:
    before = turns._Said(NOW - timedelta(hours=1), "Call me on Sunday at 4", uuid4())
    since = turns._Said(NOW, "Not possible, sorry", uuid4())
    assert turns._wants([since, before], NOW) == turns.AGREE


@pytest.mark.parametrize("said", ["2 BHK price?", "5 nahi chahiye", "2 is enough", "Thanks", None])
def test_words_without_a_time_leave_everything_as_it_was(said: str | None) -> None:
    heard = when.hear(said, NOW)
    assert heard.asked is None and heard.unsuited is None and not heard.about
