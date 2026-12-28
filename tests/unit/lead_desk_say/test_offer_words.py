"""What the app writes over an offer (offer-words.ts) says prices the server took from the
company's own list: its message never waits. Made-up names."""

from __future__ import annotations

from datetime import date

import pytest

from ac_platform.lead_desk.say.check import check, learn, wrong
from tests.unit.lead_desk_say.messages import ANSWERS, DIARY, MUG

URL = "https://pay.example/one"
SAID = {
    "en": (
        "For {buyer}",
        "Delivery: {delivery}",
        "Pay {now} now, {later} later:\n" + URL,
        "{now} first, {later} later\nPay {now} to asha@okbank (Fictional Books)",
        "Pay {total}:\n" + URL,
        "This price is for you until {until}. Orders close on {close}.",
    ),
    "hi": (
        "{buyer} के लिए",
        "डिलीवरी: {delivery}",
        "अभी {now} दें, {later} बाद में:\n" + URL,
        "पहले {now}, बाद में {later}\n{now} यहाँ दें: asha@okbank (Fictional Books)",
        "{total} यहाँ दें:\n" + URL,
        "यह दाम आपके लिए {until} तक है। ऑर्डर {close} को बंद होंगे।",
    ),
    "mr": (
        "{buyer} यांच्यासाठी",
        "डिलिव्हरी: {delivery}",
        "आता {now} द्या, {later} नंतर:\n" + URL,
        "आधी {now}, नंतर {later}\n{now} इथे द्या: asha@okbank (Fictional Books)",
        "{total} इथे द्या:\n" + URL,
        "ही किंमत तुमच्यासाठी {until}पर्यंत आहे. ऑर्डर {close} रोजी बंद होतील.",
    ),
}
DAYS = {
    "en": ("30 January", "3 January", "10 January"),
    "hi": ("30 जनवरी", "3 जनवरी", "10 जनवरी"),
    "mr": ("30 जानेवारी", "3 जानेवारी", "10 जानेवारी"),
}


def rupees(amount: int) -> str:
    text = str(amount)
    head, tail = text[:-3], text[-3:]
    parts = []
    while len(head) > 2:
        head, last = head[:-2], head[-2:]
        parts.insert(0, last)
    return "₹" + ",".join([*([head] if head else []), *parts, tail])


@pytest.mark.parametrize("tongue", SAID)
@pytest.mark.parametrize("paying", [2, 3, 4])
@pytest.mark.parametrize(
    ("title", "pieces", "each", "share"),
    [
        ("Quiet Book, Marathi", 50, 199, 50),
        ("Quiet Book, Hardcover", 25, 199, 50),
        ("Blue Mug", 10, 250, 50),
        ("Blue Mug", 60, 220, 30),
        ("Leather Diary", 1, 450, 33),
        ("Leather Diary, Red, Hindi", 1200, 450, 25),
    ],
)
def test_the_words_over_an_offer_never_wait(
    tongue: str, paying: int, title: str, pieces: int, each: int, share: int
) -> None:
    total = pieces * each
    now = -(-total * share // 100)
    delivery, until, close = DAYS[tongue]
    said = SAID[tongue]
    text = "\n\n".join(
        [
            said[0],
            f"{title}\n{pieces:,} × {rupees(each)} = {rupees(total)}\nPrinted and packed",
            f"{said[1]}\n{said[paying]}",
            said[5],
            "Fictional Books",
        ]
    ).format(
        buyer="Ramesh Kale",
        now=rupees(now),
        later=rupees(total - now),
        total=rupees(total),
        delivery=delivery,
        until=until,
        close=close,
    )
    known = learn(ANSWERS, (MUG, DIARY), people=("Ramesh Kale",))
    held = wrong(check(text, known, today=date(2026, 12, 27)))
    assert [(mark.kind, mark.said) for mark in held] == []


def test_another_price_in_them_waits() -> None:
    known = learn(ANSWERS, (MUG, DIARY))
    text = "For Ramesh Kale\n\nBlue Mug\n10 × ₹230 = ₹2,300\n\nPay ₹2,300:\nhttps://pay.example/one"
    assert wrong(check(text, known, today=date(2026, 12, 27)))
