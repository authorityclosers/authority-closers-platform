"""What one sale is worth: one figure for Home, a month's target and the leakage report."""

from typing import Any

import pytest

from ac_platform.lead_desk.company_profile import told
from ac_platform.lead_desk.leakage import settings as leakage_settings
from ac_platform.lead_desk.one_sale import Earns, OneSale, one_sale, round_money


@pytest.mark.parametrize(
    ("amounts", "typed", "earns", "found"),
    [
        # Nothing known, and a guess is never the answer.
        ((), None, "all", OneSale(None, None, 0, True)),
        ((50_000, 60_000), None, "all", OneSale(None, None, 0, True)),
        # Three or four sales only where nobody typed anything.
        ((50_000, 60_000, 70_000), None, "all", OneSale(60_000, "few", 3, True)),
        ((50_000, 60_000, 70_000), 90_000, "all", OneSale(90_000, "typed", 0, True)),
        # The trade earns the whole sale: from five on, their average, whatever was typed.
        ((50_000,) * 4 + (100_000,), 90_000, "all", OneSale(60_000, "own", 5, False)),
        ((50_000,) * 5, None, "all", OneSale(50_000, "own", 5, False)),
        # A broker's Won amounts may be the price of the whole flat: what he typed counts.
        ((8_000_000,) * 6, 160_000, "part", OneSale(160_000, "typed", 0, True, True, True)),
        ((8_000_000,) * 6, None, "part", OneSale(8_000_000, "own", 6, True, True, True)),
        # Nobody said what the company sells: it may be a broker, so what it typed counts too.
        ((8_000_000,) * 6, 160_000, None, OneSale(160_000, "typed", 0, True, True)),
        ((8_000_000,) * 6, None, None, OneSale(8_000_000, "own", 6, True, True)),
        ((), None, None, OneSale(None, None, 0, True, True)),
        # Far apart: the middle sale (of two, the lower), with the lowest and the highest.
        (
            (300,) * 9 + (4_975, 20_000),
            None,
            "all",
            OneSale(300, "own", 11, False, low=300, high=20_000),
        ),
        (
            (300, 900, 20_000, 2_600),
            None,
            "all",
            OneSale(900, "few", 4, True, low=300, high=20_000),
        ),
        # What was typed keeps its weight, however far apart the sales are.
        ((300, 20_000) * 6, 1_500, None, OneSale(1_500, "typed", 0, True, True)),
    ],
)
def test_one_figure_in_one_order(
    amounts: tuple[int, ...], typed: int | None, earns: Earns | None, found: OneSale
) -> None:
    assert one_sale(amounts, typed, earns=earns) == found


def test_one_big_order_does_not_pull_the_usual_sale_up() -> None:
    before = one_sale((329,) * 10, None, earns="all")
    after = one_sale((329,) * 10 + (2_000_000,), None, earns="all")
    assert (before.amount, before.apart) == (329, False)
    assert (after.amount, after.low, after.high) == (329, 329, 2_000_000)


def test_an_average_is_as_exact_as_it_is_shown() -> None:
    assert (round_money(66_666.7), round_money(1_049), round_money(449.6)) == (66_700, 1_000, 450)


def test_whose_money_a_sale_is_comes_from_the_answers() -> None:
    def config(trade: str, branch: str | None = None) -> dict[str, Any]:
        answers: dict[str, Any] = {"sells": {"state": "typed", "value": {"trade": trade}}}
        if branch:
            answers["closest"] = {"state": "typed", "value": {"branch": branch}}
        return {told.KEY: {"answers": answers}}

    assert told.earns({}) is None
    assert told.earns(config("other")) is None
    assert told.earns(config("property", "builder")) == "all"
    assert told.earns(config("property", "broker")) == "part"
    # A builder or a broker: not said yet.
    assert told.earns(config("property")) is None
    assert told.earns(config("solar")) == "all"
    assert leakage_settings.rules_of(config("loans")).earns == "part"
    assert leakage_settings.rules_of(config("gym")).earns == "all"
    assert leakage_settings.rules_of({}).earns is None
