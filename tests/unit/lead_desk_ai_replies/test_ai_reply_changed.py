"""When a changed message says something else. Every message is made up."""

import pytest

from ac_platform.lead_desk.ai_replies import changed


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("Is parking covered?", "is parking covered"),
        ("Ok  thanks", "OK, thanks!!"),
        ("I'm coming", "I’m coming."),
        ("budget 1,50,000", "Budget 150000"),
        ("घर कब मिलेगा?", "घर कब मिलेगा"),
        ("Yes ❤️", "yes ❤"),
        (None, " "),
    ],
)
def test_punctuation_capitals_and_spaces_say_nothing_new(
    before: str | None, after: str | None
) -> None:
    assert changed.same(before, after)


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("Is parking covered?", "Is the lift working?"),
        ("Can I visti today", "Can I visit today"),
        ("1.5 crore", "15 crore"),
        ("Come at 10:30", "Come at 1030"),
        ("10% now", "10 now"),
        ("घर", "घरे"),
        ("Yes 👍", "Yes 👎"),
        (None, "My plan"),
    ],
)
def test_other_words_numbers_or_signs_do(before: str | None, after: str | None) -> None:
    assert not changed.same(before, after)
