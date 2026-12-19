"""What a Razorpay webhook says, and how money is written. Fictional values only."""

from __future__ import annotations

import hashlib
import hmac
import json
from typing import Any

import pytest

from ac_platform.lead_desk.payments import razorpay, rule

SECRET = "fictional-webhook-secret"  # noqa: S105


def body(**payment: Any) -> dict[str, Any]:
    entity = {
        "id": "pay_FictionalPay01",
        "amount": 19900,
        "currency": "INR",
        "status": "captured",
        "method": "upi",
        "amount_refunded": 0,
        "contact": "+919876500001",
        "email": "Payer@Example.com",
        "notes": [],
        "acquirer_data": {"rrn": "435100000001"},
        "created_at": 1_766_100_000,
        **payment,
    }
    return {
        "event": "payment.captured",
        "account_id": "acc_Fictional0001",
        "payload": {"payment": {"entity": entity}},
    }


def read(data: Any) -> razorpay.Paid | None:
    return razorpay.read(json.dumps(data).encode())


def test_only_this_accounts_signature_is_taken() -> None:
    raw = b'{"event":"payment.captured"}'
    good = hmac.new(SECRET.encode(), raw, hashlib.sha256).hexdigest()
    assert razorpay.signed(SECRET, raw, good)
    for bad in (None, "", "0" * 64, good[:-1], "ü"):
        assert not razorpay.signed(SECRET, raw, bad)
    assert not razorpay.signed(SECRET, raw + b" ", good)
    assert not razorpay.signed("another", raw, good)


def test_a_captured_payment_is_read() -> None:
    paid = read(body())
    assert paid is not None
    assert (paid.payment_id, paid.amount_minor, paid.refunded_minor) == (
        "pay_FictionalPay01",
        19900,
        0,
    )
    assert (paid.reference, paid.phone, paid.email) == (
        "435100000001",
        "+919876500001",
        "payer@example.com",
    )
    assert paid.account == "acc_Fictional0001" and paid.names == ()


def test_what_names_the_lead_comes_from_notes_link_and_order() -> None:
    data = body(notes={"lead_id": "L-1", "other": "x"})
    data["payload"]["payment_link"] = {"entity": {"reference_id": "ORDER-7", "notes": {}}}
    data["payload"]["order"] = {"entity": {"receipt": "ORDER-7", "notes": {"external_id": "E2"}}}
    paid = read(data)
    assert paid is not None and paid.names == ("L-1", "E2", "ORDER-7")


@pytest.mark.parametrize("status", ["authorized", "failed", "created", None])
def test_money_that_has_not_arrived_is_not_a_payment(status: str | None) -> None:
    assert read(body(status=status)) is None


@pytest.mark.parametrize(
    "change",
    [{"amount": 0}, {"amount": "19900"}, {"amount": True}, {"id": "order_x"}, {"currency": "inr"}],
)
def test_a_broken_payment_is_not_read(change: dict[str, Any]) -> None:
    assert read(body(**change)) is None


def test_anything_else_is_ignored() -> None:
    assert razorpay.read(b"not json") is None
    assert razorpay.read(b"[]") is None
    assert read({"event": "x", "payload": []}) is None


def test_refunds_are_a_running_total_and_never_more_than_was_paid() -> None:
    part, whole, over = (
        read(body(amount_refunded=5000)),
        read(body(status="refunded")),
        read(body(amount_refunded=99999)),
    )
    assert part is not None and part.refunded_minor == 5000
    assert whole is not None and whole.refunded_minor == 19900
    assert over is not None and over.refunded_minor == 19900


def test_razorpays_stand_in_email_is_nobodys() -> None:
    paid = read(body(email="void@razorpay.com", contact=None, acquirer_data=None))
    assert paid is not None and paid.email is None and paid.phone is None
    assert paid.reference is None


def test_a_bank_reference_is_one_however_it_is_typed() -> None:
    assert razorpay.clean_reference(" 4351 0000 0001 ") == "435100000001"
    assert razorpay.clean_reference("hdfcn52026") == "HDFCN52026"
    for bad in ("12", "paid yesterday!", None, "x" * 61):
        assert razorpay.clean_reference(bad) is None


def test_rupees_read_the_indian_way() -> None:
    assert [rule.rupees(n) for n in (100, 19950, 123456700, 1_000_000_000)] == [
        "₹1",
        "₹199.50",
        "₹12,34,567",
        "₹1,00,00,000",
    ]


def test_until_an_owner_chooses_nothing_changes() -> None:
    for config in (
        None,
        {},
        {"payments": "x"},
        {"payments": {"won_needs": "all", "min_amount": 0}},
    ):
        rules = rule.read_rules(config)
        assert rules == rule.Rules("nothing", False, 1)
        assert not rules.asks(app=True) and not rules.asks(app=False)
    apps = rule.read_rules({"payments": {"won_needs": "apps"}})
    assert apps.asks(app=True) and not apps.asks(app=False)
    assert rule.read_rules({"payments": {"won_needs": "everyone"}}).asks(app=False)
