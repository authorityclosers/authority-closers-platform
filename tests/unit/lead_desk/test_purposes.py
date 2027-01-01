"""What a list is for, and who may open it (lead_desk/purposes.py). Fictional rows only."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest

from ac_platform.lead_desk import interest, purposes
from ac_platform.lead_desk.journey import model as journeys

BINA = UUID("2f0d1b52-6a55-4c0b-9d0e-3b7c1a9f4e11")
CHETAN = UUID("2f0d1b52-6a55-4c0b-9d0e-3b7c1a9f4e12")


def _config(**lists: Any) -> dict[str, Any]:
    return {purposes.SETTING: lists}


def test_a_list_says_what_it_is_for() -> None:
    config = _config(
        creators={"purpose": "partners", "word": "  maker  ", "people": [str(BINA)]},
        printers={"purpose": "suppliers"},
        press={"purpose": "other", "word": "", "people": None},
    )
    found = purposes.read(config)
    assert {key: (rule.purpose, rule.word) for key, rule in found.items()} == {
        "creators": ("partners", "maker"),
        "printers": ("suppliers", purposes.WORDS["suppliers"]),
        "press": ("other", purposes.WORDS["other"]),
    }
    assert purposes.purpose_of(config, "creators") == "partners"
    for key in (None, "main", "enquiries"):
        assert purposes.purpose_of(config, key) == purposes.SALES


@pytest.mark.parametrize(
    "config",
    [
        None,
        {},
        {"lists": None},
        {"lists": "partners"},
        {"lists": ["creators"]},
        _config(creators="partners"),
        _config(creators={"purpose": "friends"}),
        _config(creators={"purpose": ["partners"]}),
        _config(main={"purpose": "partners"}),
        _config(creators={"purpose": "sales"}),
    ],
)
def test_what_cannot_be_read_is_sales(config: Any) -> None:
    assert purposes.read(config) == {}
    assert purposes.purpose_of(config, "creators") == purposes.SALES
    assert purposes.may_open(config, "creators", manages=False, person_id=BINA)


def test_who_may_open_a_list() -> None:
    config = _config(
        creators={"purpose": "partners", "people": [str(BINA), 7, "nobody", str(CHETAN).upper()]}
    )
    assert purposes.may_open(config, "creators", manages=False, person_id=BINA)
    assert not purposes.may_open(config, "creators", manages=False, person_id=CHETAN)
    assert purposes.may_open(config, "creators", manages=True, person_id=CHETAN)
    assert purposes.may_open(config, None, manages=False, person_id=CHETAN)


def test_the_words_for_a_written_query_hold_no_braces() -> None:
    for sql in (purposes.sales_sql(), purposes.sales_sql("l", None), purposes.open_sql()):
        assert "{" not in sql
        assert "}" not in sql


def test_only_an_app_or_an_import_writes_letters() -> None:
    assert interest.by_app_line({"by_app": {"label": "Own system"}})
    assert interest.by_app_line({"source": "import"})
    assert not interest.by_app_line({"source": "seller", "via": "bulk"})
    # With no stage that names our own act, the stage alone decides, as before.
    assert interest.of([("main", journeys.default_journey())]).plain
