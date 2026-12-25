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
