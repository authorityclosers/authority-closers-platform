"""Commission sums (money/commission.py): exact to the paisa, no database. Made-up orders."""

from __future__ import annotations

from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk.money import book, commission
from ac_platform.lead_desk.money.commission import Choices, Ledger, Rule, Won, lines_due, share

ASHA, RAVI = uuid4(), uuid4()
START = date(2026, 1, 1)


def when(day: int, month: int = 6) -> str:
    return datetime(2026, month, day, 6, tzinfo=UTC).isoformat()


def due(name: str, amount: int, at: str) -> dict[str, Any]:
    return {"id": name, "amount": amount, "at": at, "from": "sale", "due": None}


def pay(name: str, at: str, **parts: int) -> dict[str, Any]:
    return {"id": name, "parts": parts, "how": "upi", "at": at, "by": str(ASHA)}


def link(name: str, amount: int, pays: dict[str, Any], **more: Any) -> dict[str, Any]:
    """A payment link of the company's own, for so many whole rupees."""
    return {"id": name, "amount": amount, "words": "Copies", "pays": pays, **more}


def came(paise: int, at: str, back: int = 0, **more: Any) -> dict[str, Any]:
    return {"in": paise, "back": back, "at": at, **more}


def purse(
    dues: list[Any], pays: list[Any], owner: Any = ASHA, source: str = "manual", links: Any = ()
) -> Any:
    lead = SimpleNamespace(
        id=uuid4(),
        owner_person_id=owner,
        source=source,
        payload={"_links": list(links)},
        test_data=False,
    )
    return book.Purse(lead, [(lead, {"dues": dues, "pays": pays, "asks": []})])  # type: ignore[arg-type,list-item]


def choices(**more: Any) -> Choices:
    rule = Rule(START, 1000, 500, 5)
    return Choices(**{"on": True, "sellers": {ASHA: (rule,)}, **more})


TODAY = date(2026, 12, 27)
WON = Won(date(2026, 6, 1), ASHA, 995_000, False)


def sums(kept: Choices, one: Any, won: Won | None = WON, ledger: Ledger | None = None) -> list[int]:
    return [line.commission for line in lines_due(ledger or Ledger(), kept, one, won, TODAY)[0]]


@pytest.mark.parametrize("halves_as", ["two entries", "two payments"])
def test_the_example(halves_as: str) -> None:
    """50 copies for ₹9,950 in two halves at 10 %, then 25 copies for ₹4,975 at 5 %."""
    first = (
        [due("a", 497_500, when(1)), due("b", 497_500, when(2))]
        if halves_as == "two entries"
        else [due("a", 995_000, when(1))]
    )
    half = "b" if halves_as == "two entries" else "a"
    one = purse(
        [*first, due("c", 497_500, when(1, 9))],
        [
            pay("p1", when(3), a=497_500),
            pay("p2", when(20), **{half: 497_500}),
            pay("p3", when(2, 9), c=497_500),
        ],
    )
    assert sums(choices(), one) == [49_750, 49_750, 24_875]


def test_half_a_paisa_and_a_fee() -> None:
    assert share(5, 1000) == 1  # 0.5 paisa
    assert share(4, 1000) == 0
    assert share(497_500, 1000, 200) == 48_755  # 2 % payment fee off first
    assert share(497_500, 750) == 37_313


def test_nothing_without_money_a_win_or_a_rule() -> None:
    order = [due("a", 995_000, when(1))]
    paid = [pay("p1", when(3), a=497_500)]
    assert sums(choices(), purse(order, [])) == []
    assert sums(choices(), purse(order, paid), None) == []
    assert sums(choices(sellers={RAVI: (Rule(START, 1000, 500, 5),)}), purse(order, paid)) == []


def test_an_old_order_keeps_the_old_rule() -> None:
    kept = choices(
        sellers={ASHA: (Rule(START, 1000, 500, 5), Rule(date(2026, 7, 1), 2000, 100, 5))}
    )
    one = purse(
        [due("a", 995_000, when(1)), due("b", 100_000, when(5, 7))],
        [pay("p1", when(20, 8), a=995_000, b=100_000)],
    )
    assert sums(kept, one) == [99_500, 1_000]


def test_a_payment_taken_back_gives_back_what_it_earned() -> None:
    one = purse([due("a", 995_000, when(1))], [pay("p1", when(3), a=333_333)])
    ledger = Ledger()
    [line] = lines_due(ledger, choices(), one, WON, TODAY)[0]
    ledger.lines[line.id] = line
    assert sums(choices(), one, ledger=ledger) == []  # written once
    one.homes[0][1]["pays"][0]["undone_at"] = when(9)
    # Whatever the rule is by now.
    [back] = lines_due(ledger, choices(sellers={}), one, WON, TODAY)[0]
    assert back.commission == -line.commission and back.back_of == line.id
    ledger.lines[back.id] = back
    assert sums(choices(), one, ledger=ledger) == []


def test_another_seller_now_is_asked_not_guessed() -> None:
    one = purse([due("a", 995_000, when(1))], [pay("p1", when(3), a=497_500)], owner=RAVI)
    made, asks = lines_due(Ledger(), choices(), one, WON, TODAY)
    assert made == [] and asks == {"a": 497_500}
    decided = Ledger(decided={"a": ASHA})
    assert sums(choices(), one, ledger=decided) == [49_750]
    assert sums(choices(), one, ledger=Ledger(decided={"a": None})) == []


def test_the_owners_choices() -> None:
    order, paid = [due("a", 995_000, when(1))], [pay("p1", when(3), a=497_500)]
    web = purse(order, paid, source="webhook")
    assert sums(choices(), web) == [49_750]
    assert sums(choices(web=False), web) == []
    # The same business bought before: a repeat order.
    again = Won(WON.day, ASHA, 995_000, True)
    assert sums(choices(repeat="business"), purse(order, paid), again) == [24_875]
    # The repeat percent goes on for half a year only.
    late = purse([*order, due("b", 100_000, when(9, 12))], [pay("p1", when(10, 12), b=100_000)])
    assert sums(choices(), late) == [5_000]
    assert sums(choices(lasts="half_year"), late) == []


def test_the_next_pay_day() -> None:
    assert commission.next_pay_day(5, date(2026, 12, 27)) == date(2027, 1, 5)
    assert commission.next_pay_day(5, date(2026, 12, 5)) == date(2026, 12, 5)
    assert commission.next_pay_day(31, date(2027, 2, 10)) == date(2027, 2, 28)


def keep(ledger: Ledger, one: Any, won: Won = WON) -> list[int]:
    """Writes what is new, as the desk does, and says what the company owes by now."""
    for line in lines_due(ledger, choices(), one, won, TODAY)[0]:
        assert line.id not in ledger.lines
        ledger.lines[line.id] = line
    assert lines_due(ledger, choices(), one, won, TODAY)[0] == []  # once
    return [line.commission for line in ledger.lines.values()]


def test_a_link_without_an_entry_earns_and_a_refund_takes_its_part() -> None:
    money = came(995_000, when(3))
    one, ledger = purse([], [], links=[link("L", 9950, {"P": money})]), Ledger()
    assert keep(ledger, one) == [99_500]
    money["back"] = 33_333
    assert keep(ledger, one) == [99_500, -99_500, 96_167]  # 10 % of ₹9,616.67
    money["back"] = 995_000
    assert sum(keep(ledger, one)) == 0


@pytest.mark.parametrize("kept_with", ["the link", "the payment"])
def test_a_link_with_an_entry_earns_once(kept_with: str) -> None:
    """As the entry's link keeps it, or each payment by itself; what is over earns too."""
    entry = {"pay": "p1", "net": 995_000}
    money = came(995_000, when(3), **({"due": entry} if kept_with == "the payment" else {}))
    links = [link("L", 9950, {"P": money}, **({"due": entry} if kept_with == "the link" else {}))]
    one = purse([due("a", 600_000, when(1))], [pay("p1", when(3), a=600_000)], links=links)
    assert keep(Ledger(), one) == [60_000, 39_500]
    # Taken off by a person: nothing of it earns.
    ledger = Ledger()
    keep(ledger, one)
    one.homes[0][1]["pays"][0]["undone_at"] = when(4)
    assert sum(keep(ledger, one)) == 0


def test_money_that_waits_for_an_answer_earns_nothing() -> None:
    """Money to collect asks itself: "Same ₹4,975?"."""
    waits = {**pay("p2", when(4)), "over": 497_500, "link": "L", "same": {"as": "p1"}}
    money = came(497_500, when(4), due={"pay": "p2", "net": 497_500})
    one = purse(
        [due("a", 497_500, when(1))],
        [pay("p1", when(3), a=497_500), waits],
        links=[link("L", 4975, {"P": money})],
    )
    ledger = Ledger()
    assert keep(ledger, one) == [49_750]
    # Another one: it counts too, on nothing they owed.
    waits["same"] = {"as": "p1", "said": "another"}
    assert keep(ledger, one) == [49_750, 49_750]


@pytest.mark.parametrize("first", ["typed", "link"])
@pytest.mark.parametrize("same", [True, False])
def test_a_typed_payment_and_a_link_that_may_be_one(first: str, same: bool) -> None:
    typed, linked = (when(3), when(4)) if first == "typed" else (when(4), when(3))
    money = came(497_500, linked)
    one = purse(
        [due("a", 497_500, when(1))],
        [pay("p1", typed, a=497_500)],
        links=[link("L", 4975, {"P": money})],
    )
    ledger = Ledger()
    assert keep(ledger, one) == [49_750]
    [pair] = commission.taken(ledger, one).pairs
    assert (pair.waits, pair.other) == (("P", "p1") if first == "typed" else ("p1", "P"))
    ledger.same[pair.waits] = pair.other, same
    pays = one.homes[0][1]["pays"]
    if same:  # what the answer does in Money to collect: the link's payment instead of the typed
        said = {"as": "p1", "said": "same"}
        pays[0]["undone_at"] = when(5)
        pays.append({**pay("p2", linked, a=497_500), "link": "L", "same": said})
        money["due"] = {"pay": "p2", "net": 497_500}
    assert commission.taken(ledger, one).pairs == []
    assert sum(keep(ledger, one)) == (49_750 if same else 99_500)
    # The link's money goes back: one payment is gone with it, of two the typed one stays.
    money["back"] = 497_500
    if same:
        pays[-1]["undone_at"] = when(6)
    assert sum(keep(ledger, one)) == (0 if same else 49_750)


def test_far_apart_or_another_amount_is_another_payment() -> None:
    for paise, at in ((497_500, when(20)), (497_400, when(4))):
        one = purse(
            [due("a", 497_500, when(1))],
            [pay("p1", when(3), a=497_500)],
            links=[link("L", paise // 100, {"P": came(paise, at)})],
        )
        assert commission.taken(Ledger(), one).pairs == [] and len(keep(Ledger(), one)) == 2


def test_a_second_link_is_a_repeat_order_and_parts_of_one_are_not() -> None:
    won = Won(WON.day, ASHA, 497_500, False)
    halves = link("L", 4975, {"P": came(200_000, when(2)), "Q": came(297_500, when(3))})
    more = link("M", 9950, {"R": came(995_000, when(9))})
    assert keep(Ledger(), purse([], [], links=[halves, more]), won) == [20_000, 29_750, 49_750]


def test_test_money_earns_nothing() -> None:
    links = [link("L", 9950, {"P": came(995_000, when(3))}, test=True)]
    assert sums(choices(), purse([], [], links=links)) == []
    one, ledger = purse([due("a", 995_000, when(1))], [pay("p1", when(3), a=497_500)]), Ledger()
    assert keep(ledger, one) == [49_750]
    one.test = True  # marked as a test lead later on
    assert keep(ledger, one) == [49_750, -49_750]
    assert sums(choices(), one) == []


def test_an_order_the_owner_turned_round_stays_so() -> None:
    one = purse([due("a", 995_000, when(1))], [pay("p1", when(3), a=497_500)])
    ledger = Ledger()
    keep(ledger, one)
    [line] = ledger.lines.values()
    for new in (
        commission._less(line, 0, TODAY),
        commission.replace(
            line, id="x", percent=500, order="repeat", commission=24_875, fixed=True
        ),
    ):
        ledger.lines[new.id] = new
    one.homes[0][1]["pays"].append(pay("p2", when(4), a=497_500))
    assert keep(ledger, one) == [49_750, -49_750, 24_875, 24_875]
    for each in one.homes[0][1]["pays"]:
        each["undone_at"] = when(9)
    assert sum(keep(ledger, one)) == 0
    # Kept in the log with it.
    assert commission._line(ledger.lines["x"].stored()).fixed


def test_an_old_customers_new_order_is_asked_about() -> None:
    """First won before the seller had a percent: nothing is earned unasked, nothing is silent."""
    old = Won(date(2025, 3, 1), ASHA, None, False)
    one = purse([due("a", 995_000, when(5))], [pay("p1", when(6), a=995_000)])
    ledger = Ledger()
    assert lines_due(ledger, choices(), one, old, TODAY) == ([], {"a": 995_000})
    ledger.decided["a"] = None
    assert lines_due(ledger, choices(), one, old, TODAY) == ([], {})
    ledger.decided["a"] = ASHA
    [line], asks = lines_due(ledger, choices(), one, old, TODAY)
    assert (line.commission, line.order, asks) == (99_500, "first", {})


def test_an_old_order_before_any_percent_is_not_asked_about() -> None:
    old = Won(date(2025, 3, 1), ASHA, None, False)
    one = purse([due("a", 995_000, "2025-03-02T06:00:00+00:00")], [pay("p1", when(6), a=995_000)])
    assert lines_due(Ledger(), choices(), one, old, TODAY) == ([], {})
