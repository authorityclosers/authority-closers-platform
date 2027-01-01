"""Messages written without looking at the check, for shops of every kind: made-up companies,
people and prices. The ordinary ones are written down as they came; none is left out."""

import json
from pathlib import Path
from typing import Any

from ac_platform.lead_desk.say.check import Known, Source, Thing, check, learn, wrong

FRESH: dict[str, Any] = json.loads(Path(__file__).with_name("fresh.json").read_text("utf-8"))


def known(company: dict[str, Any]) -> Known:
    return learn(
        [Source(f"own:{at}", asked, says) for at, (asked, says) in enumerate(company["answers"])],
        [
            Thing(f"product:{key}", name, tuple((start, each) for start, each in lines))
            for key, name, lines in company["products"]
        ],
    )


SHOPS = {name: known(company) for name, company in FRESH["companies"].items()}


def held(row: list[str]) -> bool:
    shop, asked, says = row
    return bool(wrong(check(says, SHOPS[shop], asked=asked)))


def test_at_most_one_ordinary_message_in_a_hundred_waits() -> None:
    waits = [row for row in FRESH["ordinary"] if held(row)]
    assert len(FRESH["ordinary"]) > 600
    assert len(waits) * 100 <= len(FRESH["ordinary"]), waits


def test_the_wrong_ones_wait() -> None:
    assert [row for row in FRESH["wrong"] if not held(row)] == []
