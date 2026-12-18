"""What one Razorpay webhook says, read strictly. Pure: no database, no network.

Razorpay signs the raw body with HMAC-SHA256 (hex) in ``X-Razorpay-Signature``. Every
event about money carries the payment itself; a payment counts only once Razorpay says it
is captured. Events without a captured payment (failed, authorized) say nothing here.
Razorpay sends an event again until it gets a 200, and out of order, so the payment's own
id and its running refund total are what is kept, never the event.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Final

from ac_platform.lead_desk.capture import normalise_phone

MAX_BODY: Final = 256 * 1024
_PAYMENT = re.compile(r"pay_[A-Za-z0-9]{6,40}")
_ACCOUNT = re.compile(r"acc_[A-Za-z0-9]{6,30}")
_REFERENCE = re.compile(r"[A-Z0-9][A-Z0-9/_-]{5,59}")
METHODS: Final = frozenset({"upi", "card", "netbanking", "wallet", "emi", "paylater", "bank"})
# Razorpay's stand-in when a customer gave no email.
NO_EMAIL: Final = frozenset({"void@razorpay.com"})
# The notes a payment link or order may carry its lead in.
LEAD_NOTES: Final = ("lead_id", "sx_lead_id", "lead", "external_id", "reference")


class BadSignature(ValueError):
    """Not signed with this account's secret (or not signed at all)."""


@dataclass(frozen=True, slots=True)
class Paid:
    """A captured payment, as Razorpay states it."""

    payment_id: str
    account: str | None
    amount_minor: int
    refunded_minor: int
    currency: str
    method: str
    reference: str | None
    phone: str | None
    email: str | None
    paid_at: datetime
    # What may name its lead, most direct first.
    names: tuple[str, ...]


def signed(secret: str, raw: bytes, signature: str | None) -> bool:
    expected = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    return signature is not None and hmac.compare_digest(
        signature.strip().encode("utf-8", "replace"), expected.encode()
    )


def clean_reference(value: object) -> str | None:
    """A bank reference as it is kept: upper case, no spaces; None when it can't be one."""
    if not isinstance(value, str):
        return None
    text = re.sub(r"\s+", "", value).upper()
    return text if _REFERENCE.fullmatch(text) else None


def _entity(payload: Mapping[str, Any], name: str) -> Mapping[str, Any]:
    holder = payload.get(name)
    found = holder.get("entity") if isinstance(holder, Mapping) else None
    return found if isinstance(found, Mapping) else {}


def _names(payload: Mapping[str, Any], payment: Mapping[str, Any]) -> Iterator[str]:
    link, order = _entity(payload, "payment_link"), _entity(payload, "order")
    invoice = _entity(payload, "invoice")
    for holder in (payment, link, order, invoice):
        notes = holder.get("notes")  # Razorpay sends [] when there are none.
        if isinstance(notes, Mapping):
            yield from (notes[key] for key in LEAD_NOTES if isinstance(notes.get(key), str))
    for value in (link.get("reference_id"), order.get("receipt"), invoice.get("receipt")):
        if isinstance(value, str):
            yield value


def read(raw: bytes) -> Paid | None:
    """The captured payment in this message, or None when it isn't about one."""
    try:
        body = json.loads(raw)
    except (ValueError, RecursionError):
        return None
    payload = body.get("payload") if isinstance(body, dict) else None
    if not isinstance(payload, Mapping):
        return None
    payment = _entity(payload, "payment")
    payment_id, amount = payment.get("id"), payment.get("amount")
    currency = payment.get("currency")
    if (
        payment.get("status") not in ("captured", "refunded")
        or not isinstance(payment_id, str)
        or _PAYMENT.fullmatch(payment_id) is None
        or type(amount) is not int
        or not 0 < amount <= 100_000_000_000_000
        or not isinstance(currency, str)
        or re.fullmatch(r"[A-Z]{3}", currency) is None
    ):
        return None
    refunded = payment.get("amount_refunded")
    refunded = refunded if type(refunded) is int else 0
    if payment.get("status") == "refunded":
        refunded = amount
    bank = payment.get("acquirer_data")
    bank = bank if isinstance(bank, Mapping) else {}
    reference = next(
        filter(None, (clean_reference(bank.get(key)) for key in ("utr", "rrn"))),
        None,
    )
    method = payment.get("method")
    method = "bank" if method == "bank_transfer" else method
    email = payment.get("email")
    email = email.strip().lower()[:320] if isinstance(email, str) and "@" in email else None
    at = payment.get("created_at")
    account = body.get("account_id")
    return Paid(
        payment_id=payment_id,
        account=account if isinstance(account, str) and _ACCOUNT.fullmatch(account) else None,
        amount_minor=amount,
        refunded_minor=min(max(refunded, 0), amount),
        currency=currency,
        method=method if isinstance(method, str) and method in METHODS else "other",
        reference=reference,
        phone=normalise_phone(payment.get("contact")),
        email=None if email in NO_EMAIL else email,
        paid_at=datetime.fromtimestamp(at, UTC)
        if type(at) is int and 0 < at < 4_102_444_800
        else datetime.now(UTC),
        names=tuple(
            dict.fromkeys(name.strip()[:120] for name in _names(payload, payment) if name.strip())
        ),
    )
