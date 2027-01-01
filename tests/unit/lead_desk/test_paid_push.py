"""Somebody paid (paid_push): when it is news, and what a phone may say of it."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk import apns, notify_prefs, paid_push

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)


def ago(**delta: float) -> str:
    return (NOW - timedelta(**delta)).isoformat()


@pytest.mark.parametrize(
    ("rang", "worth", "told"),
    [
        ({}, 50_000, "news"),
        # Its payment told it a moment ago; one of an hour ago was another sale's.
        ({"paid": ago(minutes=5), "got": 50_000}, 50_000, "same"),
        ({"paid": ago(hours=1), "got": 50_000}, 50_000, "news"),
        # A small payment doesn't stand for a big sale, unless it is the first part of it.
        ({"paid": ago(minutes=3), "got": 40_000, "order": 40_000}, 6_000_000, "news"),
        ({"paid": ago(minutes=3), "got": 40_000}, 6_000_000, "news"),
        ({"paid": ago(minutes=3), "got": 40_000, "order": 6_000_000}, 6_000_000, "joins"),
        # Nobody says how much the sale is: the payment did.
        ({"paid": ago(minutes=3), "got": 40_000}, None, "joins"),
        # Money in another currency can't be compared.
        ({"paid": ago(minutes=3), "got": None}, 6_000_000, "news"),
        # Taken back and marked again.
        ({"won": ago(days=2)}, 50_000, "again"),
        ({"won": ago(days=8)}, 50_000, "news"),
        ({"won": "yesterday"}, 50_000, "news"),
    ],
)
def test_when_a_won_lead_is_news(rang: dict[str, Any], worth: int | None, told: str) -> None:
    assert paid_push.won_verdict(rang, worth, NOW) == told


def test_a_buyer_who_asked_again_buys_again() -> None:
    assert paid_push.won_verdict({"won": ago(days=2)}, 700, NOW, asked_again=True) == "news"
    just = {"won": ago(days=2), "paid": ago(minutes=5), "got": 700}
    assert paid_push.won_verdict(just, 700, NOW, asked_again=True) == "same"


@pytest.mark.parametrize(
    ("rang", "paise", "order", "told"),
    [
        ({}, 50_000, None, "news"),
        # The Won of a moment ago told it: the whole of it, or a part of that order.
        ({"won": ago(minutes=5), "worth": 80_000}, 80_000, None, "same"),
        ({"won": ago(minutes=5), "worth": 80_000}, 30_000, 80_000, "joins"),
        ({"won": ago(minutes=5), "worth": None}, 30_000, None, "joins"),
        # Another amount, the next payment of it, or a late one.
        ({"won": ago(minutes=5), "worth": 80_000}, 30_000, 30_000, "news"),
        ({"won": ago(minutes=5), "worth": 80_000}, 90_000, None, "news"),
        ({"won": ago(minutes=5), "worth": 80_000}, None, None, "news"),
        ({"won": ago(minutes=5), "worth": 80_000, "paid": ago(minutes=1)}, 80_000, None, "news"),
        ({"won": ago(minutes=20), "worth": 80_000}, 80_000, None, "news"),
    ],
)
def test_when_a_payment_is_news(
    rang: dict[str, Any], paise: int | None, order: int | None, told: str
) -> None:
    assert paid_push.payment_verdict(rang, paise, order, NOW) == told


def line(key: str, title: str, body: str = "") -> Any:
    return SimpleNamespace(dedupe_key=f"paid:{key}", title=title, body=body)


def test_one_push_says_all_it_brings() -> None:
    first = line("pay:1", "₹300 received", "Fictional Asha · Lamp · part of ₹900 · won by Ravi")
    assert paid_push._said([first], hide=False) == (first.title, first.body)
    # On a lock screen others see, no amount: not of the order either.
    hidden = ("Payment received", "Fictional Asha · Lamp · won by Ravi")
    assert paid_push._said([first], hide=True) == hidden
    second = line("typed:2", "₹500 received")
    assert paid_push._said([first, second], hide=False) == (
        "2 payments received",
        "₹500 received, ₹300 received",
    )
    assert paid_push._said([first, second], hide=True)[1] == "Tap to see them."
    sales = line("list:3", "3 new sales")
    assert paid_push._said([sales, line("won:4", "Sale of ₹700")], hide=False)[0] == "4 new sales"
    assert paid_push._said([first, sales], hide=False)[0] == "4 payments and sales"


@pytest.mark.parametrize(
    ("title", "said"),
    [
        ("₹1,500 received", "Payment received"),
        ("₹1,180.50 received", "Payment received"),
        ("USD 25.00 received", "Payment received"),
        ("Sale of ₹700", "New sale"),
        ("Fictional Ravi won ₹4,800", "Fictional Ravi made a sale"),
        ("You won ₹1,200", "You made a sale"),
        ("Fictional Asha bought", "Fictional Asha bought"),
        ("3 new sales", "3 new sales"),
    ],
)
def test_hidden_amounts_leave_no_amount(title: str, said: str) -> None:
    assert paid_push.hidden(title) == said


def test_a_push_carries_ids_only_and_each_phone_says_plain_words() -> None:
    lead = uuid4()
    alert = paid_push.PaidAlert(
        uuid4(), uuid4(), uuid4(), "paid", lead, "warm-v1.success", paid_push.link(lead)
    )
    data = alert.data()
    assert set(data) == {"type", "kind", "what", "tenant", "line", "sound", "lead", "open"}
    # Android's app of today says "Back to your leads" of a nudge without a connection, and
    # that a call is due of any kind it doesn't know.
    assert data["kind"] == "nudge"
    assert paid_push.lead_in(data["open"]) == lead
    assert apns.words(data) == ("You have a payment", "Tap to see who paid.")
    assert apns.words({**data, "what": "won"}) == ("You have a new sale", "Tap to see it.")
    assert apns.place(data) == f"/leads#lead={lead}&paid=1"
    # Several are about no one lead.
    more = paid_push.PaidAlert(uuid4(), uuid4(), uuid4(), "won", lines=3).data()
    assert "lead" not in more and apns.place(more) == "/leads"
    assert apns.words(more) == ("You have new sales", "Tap to see them.")


@pytest.mark.parametrize("href", ["/leads", "/leads#lead=1&paid=1", "/leads/money", None])
def test_only_its_own_link_names_a_lead(href: str | None) -> None:
    assert paid_push.lead_in(href) is None


def test_payments_ring_in_quiet_hours_unless_they_are_held() -> None:
    person = uuid4()
    prefs = notify_prefs.read({}, person)
    assert prefs.on["payments"] and not prefs.hold_payments and not prefs.hide_amounts
    hours = {"days": [0], "start": "09:00", "end": "10:00"}

    def rings(kind: notify_prefs.Kind = "payments", **mine: bool) -> bool:
        config = {"work_hours": hours, "notify": {str(person): {"quiet": True, **mine}}}
        return notify_prefs.allows(config, person, kind, NOW)

    assert rings() and not rings("chats")
    assert not rings(hold_payments=True)
    assert not rings(payments=False)
    assert rings(hold_payments=True, quiet=False)
