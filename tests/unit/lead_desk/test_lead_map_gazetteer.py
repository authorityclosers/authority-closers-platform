"""A typed city is one place on earth, or none: never a guess (lead_map/gazetteer.py)."""

from __future__ import annotations

import pytest

from ac_platform.lead_desk.lead_map import gazetteer


@pytest.mark.parametrize(
    ("typed", "name", "state"),
    [
        ("Pune", "Pune", 27),
        ("poona", "Pune", 27),
        ("Kothrud, Pune", "Pune", 27),
        ("पुणे", "Pune", 27),
        ("Bangalore", "Bengaluru", 29),
        ("Patna, Bihar", "Patna", 10),
        ("Leh", "Leh", 37),
        ("Srinagar", "Srinagar", 1),
        ("Srinagar, Uttarakhand", "Srinagar", 5),
        ("Itanagar", "Itanagar", 12),
        ("Aurangabad, Bihar", "Aurangabad", 10),
        ("Wai, Satara", "Wai", 27),
        ("New Delhi", "Delhi", 7),
    ],
)
def test_a_town_of_india(typed: str, name: str, state: int) -> None:
    spot = gazetteer.find(typed)
    assert spot is not None
    assert (spot.name, spot.state, spot.country) == (name, state, "IN")
    assert gazetteer.by_key(spot.key) == spot


@pytest.mark.parametrize(
    ("typed", "country"), [("Dubai", "AE"), ("dubai, UAE", "AE"), ("Singapore", "SG")]
)
def test_a_city_abroad(typed: str, country: str) -> None:
    spot = gazetteer.find(typed)
    assert spot is not None
    assert (spot.country, spot.state) == (country, 0)


@pytest.mark.parametrize(
    "typed",
    [
        "",
        "   ",
        "asdf",
        "Maharashtra",
        "near the station",
        "Pune, Mumbai",
        "Chennai / Delhi",
        "x" * 500,
        "12345",
    ],
)
def test_nothing_is_guessed(typed: str) -> None:
    assert gazetteer.find(typed) is None


def test_every_key_is_one_place_inside_the_world() -> None:
    known = gazetteer._known()
    assert len(known.keys) > 10_000
    for spot in known.keys.values():
        assert -90 <= spot.lat <= 90 and -180 <= spot.lon <= 180
        assert (spot.state in gazetteer.STATES) == (spot.country == "IN"), spot


def test_every_state_and_union_territory_has_a_town() -> None:
    there = {spot.state for spot in gazetteer._known().keys.values() if spot.country == "IN"}
    assert there == set(gazetteer.STATES)


def test_a_neighbourhood_lies_in_its_city_or_is_not_known() -> None:
    known = gazetteer.area("Baner", "Pune")
    assert known is not None and known[1] is not None
    assert gazetteer.km(known[1], (18.559, 73.787)) < 3
    unknown = gazetteer.area("No Such Nagar", "Pune")
    assert unknown is not None and unknown[0].name == "Pune" and unknown[1] is None
    assert gazetteer.area("Baner", "asdf") is None
