"""The leakage report's statistics against published values and by hand."""

from __future__ import annotations

import random
from uuid import UUID

import pytest

from ac_platform.lead_desk.leakage import maths


@pytest.mark.parametrize(
    ("paid", "leads", "low", "high"),
    [  # Newcombe 1998, single proportions, Wilson's score method (table I, method 3).
        (81, 263, 0.2553, 0.3662),
        (15, 148, 0.0624, 0.1605),
        (0, 20, 0.0, 0.1611),
        (1, 29, 0.0061, 0.1718),
    ],
)
def test_the_limits_of_one_rate(paid: int, leads: int, low: float, high: float) -> None:
    found = maths.wilson(paid / leads, leads)
    assert found == (pytest.approx(low, abs=0.0001), pytest.approx(high, abs=0.0001))


@pytest.mark.parametrize(
    ("first", "second", "low", "high"),
    [  # Newcombe 1998, differences between proportions, method 10 (table II).
        ((56, 70), (48, 80), 0.0524, 0.3339),
        ((9, 10), (3, 10), 0.1705, 0.8090),
        ((6, 7), (2, 7), 0.0582, 0.8062),
        ((5, 56), (0, 29), -0.0381, 0.1926),
        ((0, 10), (0, 20), -0.1611, 0.2775),
        ((0, 10), (0, 10), -0.2775, 0.2775),
        ((10, 10), (0, 20), 0.6791, 1.0),
        ((10, 10), (0, 10), 0.6075, 1.0),
    ],
)
def test_the_limits_of_a_gap(
    first: tuple[int, int], second: tuple[int, int], low: float, high: float
) -> None:
    found = maths.gap_limits(second[0] / second[1], second[1], first[0] / first[1], first[1])
    assert found == (pytest.approx(low, abs=0.0001), pytest.approx(high, abs=0.0001))


def test_no_leads_say_nothing() -> None:
    assert maths.wilson(0.0, 0) == (0.0, 1.0)
    assert maths.clearness(0.0, 0, 0.5, 40) == 0.0


def test_how_clear_a_gap_is_and_its_95_percent_limits_say_the_same() -> None:
    rng = random.Random(4)  # noqa: S311  (made-up data)
    for _ in range(300):
        leads, others = rng.randrange(30, 900), rng.randrange(30, 900)
        rate, other = rng.randrange(leads // 4) / leads, rng.randrange(others // 3) / others
        clear = maths.clearness(rate, leads, other, others)
        low, _ = maths.gap_limits(rate, leads, other, others)
        assert (clear > maths.Z) == (low > 0)
        if 0 < clear < 11.9:  # twelve is as far as it looks
            assert maths.gap_limits(rate, leads, other, others, clear)[0] == pytest.approx(
                0, abs=1e-6
            )


def test_by_chance_is_the_one_sided_share() -> None:
    assert maths.by_chance(maths.Z) == pytest.approx(maths.CHANCE)
    assert maths.by_chance(0) == 0.5


def test_a_gap_that_stands_out_alone_must_be_clearer() -> None:
    quiet = {f"reason {number}": 0.4 for number in range(11)}
    assert maths.stand_out({**quiet, "late": 2.1}) == frozenset()
    assert maths.stand_out({**quiet, "late": 3.0}) == {"late"}
    # The same gap among others that are all clear.
    assert maths.stand_out({"late": 2.1, "promise": 3.4, "price": 2.9}) == {
        "late",
        "promise",
        "price",
    }
    assert maths.stand_out({"late": 2.1}) == {"late"}
    assert maths.stand_out({}) == frozenset()


def test_nothing_stands_out_without_passing_the_95_percent_limits() -> None:
    rng = random.Random(7)  # noqa: S311  (made-up data)
    for _ in range(300):
        clear = {str(number): rng.uniform(0, 5) for number in range(rng.randrange(1, 15))}
        found = maths.stand_out(clear)
        assert all(clear[key] >= maths.Z - 1e-9 for key in found)
        # Whatever is clearer than one that stands out stands out too.
        least = min((clear[key] for key in found), default=99)
        assert found == {key for key, value in clear.items() if value >= least}


def test_the_comparison_takes_the_mix_of_the_leads_with_the_problem() -> None:
    cheap, dear = maths.mixes("Cheap", "Web"), maths.mixes("Dear", "Web")
    others: dict[object, maths.Tally] = {}
    for groups, leads, paid in ((cheap, 100, 30), (dear, 300, 15)):
        for group in groups:
            tally = others.setdefault(group, maths.Tally())
            tally.leads += leads
            tally.paid += paid
    found = maths.matched([(cheap, 60), (dear, 20)], others)
    assert found is not None
    # 60 of 80 at 30%, 20 of 80 at 5%; all together they would be 11.25%.
    assert found.rate == pytest.approx(0.75 * 0.30 + 0.25 * 0.05)
    assert found.like == 1
    assert found.leads == pytest.approx(1 / (0.75**2 / 100 + 0.25**2 / 300))
    assert found.leads < 400


def test_a_small_group_gives_way_to_a_wider_one() -> None:
    seller = maths.mixes("Cheap", "Web", None)
    others = {group: maths.Tally(9, 9) for group in seller[:1]}
    others |= {group: maths.Tally(200, 20) for group in seller[1:]}
    found = maths.matched([(seller, 40)], others)
    assert found is not None
    assert (found.rate, found.like) == (0.1, 0)
    assert maths.matched([(seller, 40)], {}) is None
    assert maths.matched([], others) is None


def test_the_closest_mix_is_the_same_salesperson_course_and_source() -> None:
    somebody = UUID(int=7)
    names = [group[0] for group in maths.mixes("Cheap", "Web", somebody)]  # type: ignore[index]
    assert names == ["own", "own course", "both", "course", "source", "all"]
    assert maths.mixes("Cheap", "Web", somebody)[2:] == maths.mixes("Cheap", "Web")
