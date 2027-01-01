"""The few calls to Razorpay a company's payment links need. Amounts are paise.

Nothing here is kept or logged: neither the keys nor an answer's own words. A refusal becomes
one of a few kinds with words the person can act on."""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any, Final, Literal
from urllib.parse import quote

import httpx

from ac_platform.lead_desk import outbound

API: Final = "https://api.razorpay.com/v1"
SECONDS: Final = 15.0
HOME: Final = "INR"
REFUNDS: Final = 100  # the most Razorpay lists at once
Kind = Literal["keys", "busy", "refused", "known", "gone"]
WORDS: Final[dict[str, str]] = {
    "keys": "Razorpay didn't accept these keys. Copy both again from Razorpay's settings.",
    "busy": "Razorpay didn't answer. Try again in a minute.",
    "refused": "Razorpay didn't take this. Check the amount and try again.",
    "known": "Razorpay has this link already.",
    "gone": "Razorpay doesn't know this link.",
}


class RazorpayError(Exception):
    """A refusal; the message is safe to show."""

    def __init__(self, kind: Kind) -> None:
        super().__init__(WORDS[kind])
        self.kind = kind


@dataclass(frozen=True, slots=True)
class Payment:
    """Money that came by a link, and what went back of it: each refund by its own id, and
    only one that Razorpay carried out."""

    id: str
    amount: int
    refunds: Mapping[str, int] = field(default_factory=dict)
    currency: str = HOME
    # When it was paid, as Razorpay says; None: it didn't.
    at: datetime | None = None


@dataclass(frozen=True, slots=True)
class Link:
    id: str
    url: str
    amount: int
    status: str
    reference: str
    payments: tuple[Payment, ...] = ()
    recovered: bool = False


def paise(value: Any) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def moment(value: Any) -> datetime | None:
    """Razorpay's own time, in seconds."""
    if isinstance(value, bool) or not isinstance(value, int) or not 0 < value < 32_503_680_000:
        return None
    return datetime.fromtimestamp(value, UTC)


def currency(value: Any) -> str:
    """The three letters of a currency; not said: rupees."""
    said = str(value or HOME).strip().upper()
    return said if len(said) == 3 and said.isascii() and said.isalpha() else HOME


def link_of(raw: Any) -> Link | None:
    """A payment link as Razorpay writes it, or None when it is none."""
    if not isinstance(raw, Mapping) or not isinstance(raw.get("id"), str):
        return None
    listed = raw.get("payments")
    # One payment may come as itself, several as a list.
    several = listed if isinstance(listed, list) else [listed] if listed else []
    payments = tuple(
        Payment(str(one["payment_id"]), paise(one.get("amount")), at=moment(one.get("created_at")))
        for one in several
        if isinstance(one, Mapping)
        and one.get("payment_id")
        and one.get("status") in ("captured", "refunded", None)
        and paise(one.get("amount"))
    )
    url = str(raw.get("short_url") or "")
    return Link(
        id=raw["id"],
        url=url if url.startswith("https://") else "",
        amount=paise(raw.get("amount")),
        status=str(raw.get("status") or ""),
        reference=str(raw.get("reference_id") or ""),
        payments=payments,
    )


def signed(secret: bytes, body: bytes, signature: str | None) -> bool:
    """Whether Razorpay sent these very bytes."""
    if not signature:
        return False
    wanted = hmac.new(secret, body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(wanted.encode(), signature.strip().encode())


class Api:
    """One company's Razorpay, with its keys."""

    def __init__(self, key_id: str, key_secret: str, http: httpx.AsyncClient | None = None) -> None:
        self._auth = httpx.BasicAuth(key_id, key_secret)
        self._http = http

    async def _ask(self, method: str, path: str, **more: Any) -> Mapping[str, Any]:
        try:
            answer = await outbound.request(
                self._http, method, f"{API}{path}", seconds=SECONDS, auth=self._auth, **more
            )
        except httpx.HTTPError:
            raise RazorpayError("busy") from None
        if answer.status_code in (401, 403):
            raise RazorpayError("keys")
        if answer.status_code == 429 or answer.status_code >= 500:
            raise RazorpayError("busy")
        try:
            said = answer.json()
        except ValueError:
            raise RazorpayError("busy") from None
        if answer.status_code >= 400:
            error = said.get("error") if isinstance(said, Mapping) else None
            about = str(error.get("description") or "") if isinstance(error, Mapping) else ""
            if "reference_id" in about and "exist" in about:
                raise RazorpayError("known")
            raise RazorpayError("gone" if method == "GET" else "refused")
        return said if isinstance(said, Mapping) else {}

    async def try_keys(self) -> None:
        """Asks for one link; only keys that work may."""
        await self._ask("GET", "/payment_links", params={"count": "1"})

    async def make(
        self,
        *,
        amount: int,
        reference: str,
        words: str,
        ends: int,
        name: str | None,
        phone: str | None,
        lead: str,
    ) -> Link:
        """A link for so many paise. Asked twice with one reference, Razorpay makes one."""
        customer = {
            **({"name": name[:50]} if name else {}),
            **({"contact": phone} if phone else {}),
        }
        body = {
            "amount": amount,
            "currency": "INR",
            "accept_partial": False,
            "reference_id": reference,
            "description": words[:2000],
            "expire_by": ends,
            # The link goes out from the company's own chat; Razorpay writes to nobody.
            "notify": {"sms": False, "email": False},
            "reminder_enable": False,
            "notes": {"lead": lead},
            **({"customer": customer} if customer else {}),
        }
        try:
            made = link_of(await self._ask("POST", "/payment_links", json=body))
        except RazorpayError as error:
            if error.kind != "known":
                raise
            made = await self.by_reference(reference, lead)
        if made is None or not made.url:
            raise RazorpayError("busy")
        return made

    async def by_reference(self, reference: str, lead: str) -> Link | None:
        said = await self._ask("GET", "/payment_links", params={"reference_id": reference})
        listed = said.get("payment_links")
        for raw in listed if isinstance(listed, list) else []:
            found = link_of(raw)
            if found is None or found.reference != reference:
                continue
            # Another request may still be saving its link. Only recover our own.
            notes = raw.get("notes")
            if not isinstance(notes, Mapping) or notes.get("lead") != lead:
                raise RazorpayError("refused")
            return replace(found, recovered=True)
        return None

    async def link(self, link_id: str) -> Link:
        """The link as it stands, each payment with what went back of it."""
        found = link_of(await self._ask("GET", f"/payment_links/{quote(link_id, safe='')}"))
        if found is None:
            raise RazorpayError("gone")
        payments = []
        for one in found.payments:
            path = f"/payments/{quote(one.id, safe='')}"
            said = await self._ask("GET", path)
            # The sum on the payment can hold a refund that is only asked for: the list says
            # which went back.
            back = await self._refunds(path) if paise(said.get("amount_refunded")) else {}
            of = currency(said.get("currency"))
            amount = one.amount if of == HOME else paise(said.get("amount")) or one.amount
            at = moment(said.get("created_at")) or one.at
            payments.append(Payment(one.id, amount, back, of, at))
        return Link(
            found.id, found.url, found.amount, found.status, found.reference, tuple(payments)
        )

    async def _refunds(self, path: str) -> dict[str, int]:
        said = await self._ask("GET", f"{path}/refunds", params={"count": str(REFUNDS)})
        listed = said.get("items")
        return {
            str(one["id"]): paise(one.get("amount"))
            for one in (listed if isinstance(listed, list) else [])
            if isinstance(one, Mapping)
            and one.get("id")
            and one.get("status") == "processed"
            and paise(one.get("amount"))
        }

    async def end(self, link_id: str) -> None:
        await self._ask("POST", f"/payment_links/{quote(link_id, safe='')}/cancel")
