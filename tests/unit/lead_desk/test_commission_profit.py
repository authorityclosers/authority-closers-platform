"""Commission counted on profit: what pieces cost by their steps and on their day, parts and
refunds to the paisa, and what is asked instead of guessed. Made-up numbers only."""

from __future__ import annotations

import random
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

import pytest

from ac_platform.lead_desk.money import costs
from ac_platform.lead_desk.money.commission import (
    KEY,
    Choices,
    Ledger,
    Rule,
    Won,
    costless,
    deals,
    door,
    lines_due,
    read,
    share,
)
from ac_platform.lead_desk.products.catalogue import Line, Product, Version
from tests.unit.lead_desk.test_commission_sums import ASHA, due, pay, purse, when

TODAY = date(2026, 6, 20)
MUG = Product(
    id="aaaaaaaaaaa1",
    name="Fictional Mug",
    prices=(Line(1, 200), Line(25, 180)),
    versions=(Version("big", "Big", price=300), Version("blue", "Blue")),
)


def at(day: int, hour: int = 6) -> datetime:
    return datetime(2026, 6, day, hour, tzinfo=UTC)


def of_profit(first: int = 1000, repeat: int = 500, fee: int = 0) -> Choices:
    return Choices(
        on=True, fee=fee, sellers={ASHA: (Rule(date(2026, 1, 1), first, repeat, 5, "profit"),)}
    )


def stood(name: str, deal: int, cost: int, start: int = 0, fee: int = 0) -> costs.Kept:
    return costs.Kept(name, UUID(int=1), name, deal, start, cost, fee)


def test_a_cost_goes_by_the_steps_of_its_day() -> None:
    known = costs.Costs()
    old = costs.Cost(at(2), (costs.Step(1, 9000), costs.Step(25, 7050)), {}, 5000)
    known.products[MUG.id] = [old, costs.Cost(at(10), (costs.Step(1, 12000),), {"big": 15000}, 0)]
    wanted = {"_wants": [{"product": MUG.id, "name": "Fictional Mug", "pieces": 25}]}
    assert known.of_wants(wanted, [MUG], at(5)) == (450_000, 25 * 7050 + 5000)
    assert known.of_wants(wanted, [MUG], at(12)) == (450_000, 25 * 12000)
    # Written later on the order's own day: that one. On a later day: nobody knows.
    assert known.of_wants(wanted, [MUG], at(2, 1)) == (450_000, 25 * 7050 + 5000)
    assert known.of_wants(wanted, [MUG], at(1)) == (450_000, None)
    # A version with a price of its own needs a cost of its own; another one is as the product.
    big = {"_wants": [{"product": MUG.id, "name": "m", "pieces": 2, "version": "big"}]}
    blue = {"_wants": [{"product": MUG.id, "name": "m", "pieces": 2, "version": "blue"}]}
    assert known.of_wants(big, [MUG], at(5)) == (60_000, None)
    assert known.of_wants(big, [MUG], at(12)) == (60_000, 30_000)
    assert known.of_wants(blue, [MUG], at(5)) == (40_000, 18_000 + 5000)
    assert known.of_wants({}, [MUG], at(5)) == (None, None)
    gone = {"_wants": [{"product": "b" * 12, "name": "Gone", "pieces": 2, "each": 100}]}
    assert known.of_wants(gone, [MUG], at(5)) == (20_000, None)


def test_a_part_earns_its_part_and_a_refund_takes_it_back() -> None:
    order = purse([due("a", 995_000, when(5))], [pay("p1", when(6), a=497_500)])
    won = Won(date(2026, 6, 5), ASHA, 995_000, False)
    ledger = Ledger()
    # 10 % of 9,950 less 4,000 is 595.
    ledger.spent.orders["a"] = stood("a", 995_000, 400_000)
    [half], asks = lines_due(ledger, of_profit(), order, won, TODAY)
    assert (half.commission, half.percent, asks) == (29_750, 1000, {})
    ledger.lines[half.id] = half
    order.homes[0][1]["pays"].append(pay("p2", when(7), a=497_500))
    [rest], _ = lines_due(ledger, of_profit(), order, won, TODAY)
    assert rest.commission == 29_750
    ledger.lines[rest.id] = rest
    order.homes[0][1]["pays"][0]["undone_at"] = when(8)
    [back], _ = lines_due(ledger, of_profit(), order, won, TODAY)
    assert (back.commission, back.back_of) == (-29_750, half.id)


def test_no_cost_earns_nothing_and_is_asked() -> None:
    order = purse([due("a", 995_000, when(5))], [pay("p1", when(6), a=497_500)])
    won = Won(date(2026, 6, 5), ASHA, 995_000, False)
    ledger = Ledger()
    assert lines_due(ledger, of_profit(), order, won, TODAY) == ([], {})
    [(name, (who, received))] = costless(ledger, of_profit(), order, won).items()
    assert (name, who.seller, received) == ("a", ASHA, 497_500)
    ledger.spent.orders["a"] = stood("a", 995_000, 1_200_000)
    # More cost than money: nothing, and never less.
    [line], _ = lines_due(ledger, of_profit(), order, won, TODAY)
    assert line.commission == 0 and costless(ledger, of_profit(), order, won) == {}


def test_two_halves_of_one_order_share_its_cost() -> None:
    order = purse([due("a", 497_500, when(5)), due("b", 497_500, when(6))], [])
    won = Won(date(2026, 6, 5), ASHA, 995_000, False)
    parts = deals(Ledger(), order, won, {})
    assert [(one.group, one.whole, one.at) for one in parts.values()] == [
        ("a", 995_000, 0),
        ("a", 995_000, 497_500),
    ]
    later = Won(date(2026, 6, 5), ASHA, 497_500, False)
    assert [one.whole for one in deals(Ledger(), order, later, {}).values()] == [497_500] * 2


@pytest.mark.parametrize("seed", range(40))
def test_any_parts_and_refunds_add_up_to_the_paisa(seed: int) -> None:
    dice = random.Random(seed)  # noqa: S311
    deal = dice.randint(10_001, 3_000_000)
    kept = stood("a", deal, dice.randint(0, deal), fee=dice.choice([0, 200, 236]))
    choices = of_profit(dice.randint(1, 5000), fee=kept.fee)
    whole = kept.whole(choices.sellers[ASHA][0].first)
    order = purse([due("a", deal, when(5))], [])
    pays: list[dict[str, Any]] = order.homes[0][1]["pays"]
    won = Won(date(2026, 6, 5), ASHA, deal, False)
    ledger = Ledger()
    ledger.spent.orders["a"] = kept

    def write() -> int:
        new, _ = lines_due(ledger, choices, order, won, TODAY)
        ledger.lines.update({line.id: line for line in new})
        assert lines_due(ledger, choices, order, won, TODAY)[0] == []
        return sum(line.commission for line in ledger.lines.values())

    def left() -> int:
        return deal - sum(one["parts"]["a"] for one in pays if not one.get("undone_at"))

    for number in range(dice.randint(2, 9)):
        if left():
            part = dice.randint(1, left())
            pays.append(pay(f"p{number}", when(6 + number), a=part))
        if dice.random() < 0.4:
            dice.choice(pays)["undone_at"] = when(20)
        if dice.random() < 0.6:
            write()
    if left():
        pays.append(pay("last", when(19), a=left()))
    assert write() == whole
    for one in pays:
        one["undone_at"] = when(20)
    assert write() == 0


def test_of_the_money_received_is_as_it_was() -> None:
    config = {
        KEY: {
            "on": True,
            "sellers": {
                str(ASHA): [{"from": "2026-01-01", "first": 1000, "repeat": 500, "pay_day": 5}]
            },
        }
    }
    choices = read(config)
    assert not choices.profit and choices.sellers[ASHA][0].of == "received"
    order = purse([due("a", 995_000, when(5))], [pay("p1", when(6), a=333_333)])
    won = Won(date(2026, 6, 5), ASHA, 995_000, False)
    [line], _ = lines_due(Ledger(), choices, order, won, TODAY)
    assert line.commission == share(333_333, 1000) and "cost" not in line.stored()
    assert door(config, "owner", UUID(int=9), TODAY) is None
    config[KEY]["sellers"][str(ASHA)][0]["of"] = "profit"  # type: ignore[index]
    assert door(config, "owner", UUID(int=9), TODAY) == "cost"
    assert door(config, "admin", UUID(int=9), TODAY) is None
    assert door(config, "member", ASHA, TODAY) == "earn"
    assert door({KEY: {**config[KEY], "admins": True}}, "admin", UUID(int=9), TODAY) == "cost"


def test_what_a_piece_earns_is_never_said_too_high() -> None:
    # 25 pieces at 180, 70.50 each and 50 once: 10 % of 2,687.50 is 268.75, 10.75 a piece.
    assert costs.earns(1000, 18_000, 25, 25 * 7050 + 5000, 0) == 1075
    assert costs.earns(1000, 10_000, 3, 10_000, 0) == 666
    assert costs.earns(1000, 10_000, 1, 12_000, 0) == 0
