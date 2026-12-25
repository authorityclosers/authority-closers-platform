"""The words of the line that says what is due within the hour."""

from ac_platform.lead_desk import due_soon


def test_a_reminder_says_when_they_said_stop() -> None:
    assert due_soon.words("Asha Sample", "follow_up", 40) == "Asha Sample: follow-up in 40 min"
    assert (
        due_soon.words("Asha Sample", "follow_up", 0, stopped=True)
        == "Asha Sample: follow-up now · they said stop"
    )
