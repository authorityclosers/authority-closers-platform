"""The words of a payment reminder, and which day the ladder speaks. Made-up people."""

from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

from ac_platform.lead_desk.models import LeadWhatsAppTemplate
from ac_platform.lead_desk.money import remind, settings
from ac_platform.lead_desk.money.book import Purse, read

TODAY = date(2026, 12, 26)
SINCE = datetime(2026, 12, 1, tzinfo=UTC)
ON = settings.Settings(ladder=True, since=SINCE)
REMINDER = (
    "Hi {{1}}, your payment of {{2}} to {{3}} is due on {{4}}. If you have already paid,"
    " please ignore this message."
)


def purse(*dues: tuple[int, date | None], asks: list[dict[str, Any]] | None = None) -> Purse:
    money = read(
        {
            "_money": {
                "dues": [
                    {"id": f"d{n}", "amount": amount, "due": day.isoformat() if day else None}
                    for n, (amount, day) in enumerate(dues)
                ],
                "asks": asks or [],
            }
        }
    )
    return Purse(cast(Any, None), [(cast(Any, None), money)])


def template(text: str, *example: str, **more: Any) -> LeadWhatsAppTemplate:
    body = {
        "type": "BODY",
        "text": text,
        "example": {
            "body_text": [list(example) or ["Asha", "₹5,000", "Fictional Homes", "10 January"]]
        },
    }
    return cast(
        LeadWhatsAppTemplate,
        SimpleNamespace(
            **{
                "name": "payment_reminder",
                "language": "en",
                "category": "UTILITY",
                "components": [body],
                **more,
            }
        ),
    )


def days(count: int) -> date:
    return TODAY + timedelta(days=count)


def test_what_is_past_is_asked_together_and_else_the_next_day() -> None:
    late = remind.asks_for(purse((100, days(-12)), (50, days(-2)), (70, days(9))), TODAY)
    assert (late.amount, late.day, late.dues) == (150, days(-2), ("d0", "d1"))
    ahead = remind.asks_for(purse((70, days(9)), (30, days(4))), TODAY)
    assert (ahead.amount, ahead.day) == (30, days(4))
    # No day is said for a sum when one part of it has none.
    assert remind.asks_for(purse((70, days(-3)), (30, None)), TODAY).day is None


def test_the_words_say_name_amount_day_and_where_to_pay() -> None:
    setup = settings.Settings(upi="fictional@okbank", payee="Fictional Homes")
    asked = remind.Asked(12000000, days(-12), ("a",))
    text = remind.words("en", "Joshi Dairy", "Fictional Homes", asked, TODAY, setup)
    assert "Joshi Dairy" in text and "₹1,20,000 was due by 14 December" in text
    assert text.endswith("You can pay by UPI: fictional@okbank (Fictional Homes)")
    for language in remind.LANGUAGES:
        for day in (None, days(-1), TODAY, days(1)):
            said = remind.words(
                language, "Asha", "Homes", remind.Asked(500000, day, ()), TODAY, setup
            )
            assert "₹5,000" in said and "{" not in said
            assert not any(word in said.lower() for word in ("legal", "action", "immediately"))
    assert "14 दिसंबर" in remind.words("hi", "आशा", "Homes", asked, TODAY, setup)
    assert "14 डिसेंबर" in remind.words("mr", "आशा", "Homes", asked, TODAY, setup)


def test_only_a_template_that_says_the_amount_is_a_payment_reminder() -> None:
    good = template(REMINDER)
    assert remind.fills(good.components, "Asha", "Homes", "₹70", "3 May") == [
        "Asha",
        "₹70",
        "Homes",
        "3 May",
    ]
    assert remind.fills(good.components, "Asha", "Homes", "₹70", None) is None
    hello = template("Hi {{1}}, thank you for your visit to {{2}}. How was it?", "Asha", "Homes")
    offer = template(REMINDER, category="MARKETING")
    assert remind.payment_templates([hello, offer, good]) == [good]


def test_the_ladder_speaks_on_its_days_only() -> None:
    def step(day: int, **more: Any) -> str | None:
        found = remind.step_now(purse((100, days(day))), more.get("setup", ON), TODAY)
        return found[0] if found else None

    assert [step(day) for day in (3, 2, 1, 0, -1, -2, -3, -4, -5, -7, -8, -9, -40)] == [
        None,
        "before",
        None,  # the day before is no second "before"
        "day",
        "day",  # the company was closed on the day itself
        None,
        "after3",
        "after3",
        None,
        "after7",
        "after7",
        None,
        None,
    ]
    # Switched on today: what was due three days ago got its day before that.
    fresh = settings.Settings(ladder=True, since=datetime(2026, 12, 26, 5, tzinfo=UTC))
    assert step(-1, setup=fresh) is None and step(0, setup=fresh) == "day"
    assert step(0, setup=settings.Settings()) is None
    assert step(0, setup=settings.Settings(ladder=True, since=SINCE, steps=("after3",))) is None


def test_one_step_is_said_once_until_its_day_moves() -> None:
    asked = {"at": "2026-12-26T06:00:00+00:00", "step": "day", "dues": ["d0"]}
    done = purse((100, TODAY), asks=[{**asked, "day": TODAY.isoformat()}])
    assert remind.step_now(done, ON, TODAY) is None
    moved = purse((100, TODAY), asks=[{**asked, "day": days(-20).isoformat()}])
    assert remind.step_now(moved, ON, TODAY) is not None


def test_a_upi_address_is_found_in_how_to_pay_and_checked() -> None:
    def config(text: str) -> dict[str, Any]:
        return {"things": [{"id": "pay", "text": text}]}

    assert settings.upi_in(config("GPay on fictional.homes@okbank or cash")) == (
        "fictional.homes@okbank"
    )
    assert settings.upi_in(config("Write to pay@fictional.example")) is None
    assert settings.upi_in({}) is None
    assert settings.read({"money": {"upi": "not one", "ladder": True}}) == settings.Settings()


def test_a_receipt_is_no_reminder_and_the_sign_is_said_once() -> None:
    receipt = template(
        "Hi {{1}}, we received your payment of {{2}} for {{3}} on {{4}}. Thank you!",
        name="payment_received",
    )
    booking = template("Hi {{1}}, your booking amount of {{2}} with {{3}} is for {{4}}.")
    assert remind.payment_templates([receipt, booking]) == []
    hindi = template(
        "नमस्ते {{1}}, {{3}} को आपका {{2}} का भुगतान {{4}} तक देना है। अगर आप भुगतान कर चुके हैं"
        " तो इस संदेश पर ध्यान न दें।",
        language="hi",
    )
    marathi = template(
        "नमस्कार {{1}}, {{3}} ला तुमचे {{2}} चे पेमेंट {{4}} पर्यंत द्यायचे आहे. पैसे भरले"
        " असतील तर या संदेशाकडे दुर्लक्ष करा.",
        language="mr",
    )
    for ours in (template(REMINDER), hindi, marathi):
        assert remind.asks_kindly(ours.components[0]["text"])
    for text in ("₹{{2}} is due on {{3}}", "Rs. {{2}} is due on {{3}}", "{{2}} rupees due {{3}}"):
        signed = template(f"Hi {{{{1}}}}, {text}.", "Asha", "5,000", "10 January")
        filled = remind.fills(signed.components, "Asha", "Homes", "₹70", "3 May")
        assert filled is None or filled[1] == "70", text
    written = template("Hi {{1}}, ₹{{2}} is due on {{3}}.", "Asha", "5,000", "10 January")
    assert remind.fills(written.components, "Asha", "Homes", "₹70", "3 May") == [
        "Asha",
        "70",
        "3 May",
    ]


def test_a_reminder_that_did_not_go_is_not_said_to_have_gone() -> None:
    tried = {
        "at": "2026-12-26T06:00:00+00:00",
        "step": "day",
        "dues": ["d0"],
        "day": TODAY.isoformat(),
        "failed": True,
    }
    one = purse((100, TODAY), asks=[tried])
    assert one.reminded_at() is None
    assert remind.step_now(one, ON, TODAY) is None  # and it is not tried twice
