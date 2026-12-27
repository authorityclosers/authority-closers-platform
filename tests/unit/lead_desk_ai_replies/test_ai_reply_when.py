"""The time a buyer asks for, read from their words. Every line is made up."""

from datetime import UTC, datetime, timedelta

import pytest

from ac_platform.lead_desk.ai_replies import when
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
