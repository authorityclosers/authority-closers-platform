"""Money to the paisa. Kept as whole paise, so nothing is ever rounded on the way; said in
rupees everywhere else: on the screen, in a message, in what the app sends and gets
(1180.5 is ₹1,180.50)."""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Any, Final

from pydantic import BeforeValidator, PlainSerializer

PAISE: Final = 100
AMOUNT_MAX: Final = 1_000_000_000 * PAISE  # one hundred crore rupees


def of_rupees(value: Any) -> int:
    """What the app sends (rupees, at most two decimals) as paise."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise ValueError("Send the amount in rupees.")
    paise = Decimal(str(value)) * PAISE
    if not paise.is_finite() or paise != paise.to_integral_value():
        raise ValueError("An amount has two decimals at most.")
    return int(paise)


def in_rupees(paise: int) -> int | float:
    """The other way: 118050 is 1180.5, 500000 is 5000."""
    return paise // PAISE if paise % PAISE == 0 else paise / PAISE


# In a request: rupees come in, paise are worked with.
RupeesIn = Annotated[int, BeforeValidator(of_rupees)]
# In an answer: paise in the code, rupees in the JSON.
Paise = Annotated[int, PlainSerializer(in_rupees, return_type=int | float, when_used="json")]


# How many decimals a currency has, where it isn't two (ISO 4217).
_DECIMALS: Final[dict[str, int]] = {
    **dict.fromkeys(("JPY", "KRW", "VND", "CLP", "ISK", "UGX", "XAF", "XOF"), 0),
    **dict.fromkeys(("BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"), 3),
}


def foreign(currency: str, least: int) -> str:
    """ "USD 25.00": another currency's own words, from its smallest part."""
    places = _DECIMALS.get(currency, 2)
    return f"{currency} {Decimal(least).scaleb(-places):,.{places}f}"


def rupees(paise: int) -> str:
    """₹1,20,000 as India writes it, with the paise only when there are some."""
    whole, rest = divmod(abs(paise), PAISE)
    text = str(whole)
    head, tail = text[:-3], text[-3:]
    while len(head) > 2:
        head, tail = head[:-2], f"{head[-2:]},{tail}"
    said = f"{head},{tail}" if head else tail
    return f"{'-' if paise < 0 else ''}₹{said}{f'.{rest:02d}' if rest else ''}"
