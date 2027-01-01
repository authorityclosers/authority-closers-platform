"""What a company's own Razorpay says, read without a database. Made-up keys and amounts."""

from __future__ import annotations

import hashlib
import hmac

import httpx
import pytest

from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.money.amounts import foreign
from ac_platform.lead_desk.razorpay import account, client


def test_only_the_very_bytes_with_the_right_secret_are_razorpays() -> None:
    body = b'{"event":"payment_link.paid"}'
    right = hmac.new(b"made-up", body, hashlib.sha256).hexdigest()
    assert client.signed(b"made-up", body, right)
    for secret, said, signature in (
        (b"another", body, right),
        (b"made-up", body + b" ", right),
        (b"made-up", body, right[:-1]),
        (b"made-up", body, ""),
        (b"made-up", body, None),
        (b"made-up", body, "é"),
    ):
        assert not client.signed(secret, said, signature)


@pytest.mark.parametrize(
    ("key_id", "secret"),
    [
        ("rzp_live_", "made-up-secret"),
        ("key_live_FICTIONAL01", "made-up-secret"),
        ("rzp_live_FICTIONAL01", "with a space in it"),
        ("rzp_live_FICTIONAL01", "naïve-secret"),
        ("rzp_live_FICTIONAL01", "short"),
        ("rzp_live_FICTIONAL01", "too-long" * 30),
    ],
)
def test_keys_that_cant_be_right_are_refused_before_razorpay_is_asked(
    key_id: str, secret: str
) -> None:
    with pytest.raises(DeskError) as refused:
        account.checked(account.Connect(key_id=key_id, key_secret=secret))
    assert secret not in str(refused.value)


def test_test_keys_are_known_as_such() -> None:
    made = account.checked(
        account.Connect(key_id=" rzp_test_FICTIONAL01 ", key_secret="made-up-secret")  # noqa: S106
    )
    assert made.test and made.key_id == "rzp_test_FICTIONAL01"


def test_only_money_that_came_in_is_read_from_a_link() -> None:
    link = client.link_of(
        {
            "id": "plink_Fictional1",
            "amount": 50000,
            "short_url": "javascript:alert(1)",
            "status": "paid",
            "payments": [
                {"payment_id": "pay_1", "amount": 50000, "status": "captured"},
                {"payment_id": "pay_2", "amount": 50000, "status": "failed"},
                {"payment_id": "pay_3", "amount": -5, "status": "captured"},
            ],
        }
    )
    assert link is not None and link.url == ""
    assert [one.id for one in link.payments] == ["pay_1"]


async def test_a_look_counts_what_went_back_and_keeps_each_currency() -> None:
    answers = {
        "/v1/payment_links/plink_1": {
            "id": "plink_1",
            "amount": 50000,
            "status": "paid",
            "payments": [
                {"payment_id": "pay_1", "amount": 50000, "status": "captured"},
                {"payment_id": "pay_2", "amount": 50000, "status": "captured"},
            ],
        },
        "/v1/payments/pay_1": {"amount": 50000, "currency": "INR", "amount_refunded": 9000},
        "/v1/payments/pay_1/refunds": {
            "items": [
                {"id": "rfnd_1", "amount": 1000, "status": "processed"},
                {"id": "rfnd_2", "amount": 3000, "status": "pending"},
                {"id": "rfnd_3", "amount": 5000, "status": "failed"},
            ]
        },
        "/v1/payments/pay_2": {"amount": 2500, "currency": "USD", "amount_refunded": 0},
    }
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request.url.path)
        return httpx.Response(200, json=answers[request.url.path])

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        link = await client.Api("rzp_test_FICTIONAL01", "made-up", http).link("plink_1")
    assert link.payments == (
        client.Payment("pay_1", 50000, {"rfnd_1": 1000}, "INR"),
        client.Payment("pay_2", 2500, {}, "USD"),
    )
    assert "/v1/payments/pay_2/refunds" not in asked


@pytest.mark.parametrize(
    ("currency", "least", "said"),
    [("USD", 2500, "USD 25.00"), ("JPY", 2500, "JPY 2,500"), ("KWD", 2500, "KWD 2.500")],
)
def test_another_currency_is_shown_as_its_own(currency: str, least: int, said: str) -> None:
    assert foreign(currency, least) == said
