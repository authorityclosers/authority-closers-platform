"""An answer whose "no" has a limit says nothing about what lies outside it."""

from datetime import date

import pytest

from ac_platform.lead_desk.say.check import Known, Source, Thing, check, learn, wrong

LAMP = Thing("product:1", "Brass lamp", ((1, 499),))
PRICE = Source("own:p", "What does a lamp cost?", "A brass lamp is ₹499.")


def shop(question: str, answer: str) -> Known:
    return learn([PRICE, Source("own:0", question, answer)], [LAMP])


def held(text: str, known: Known, asked: str = "") -> bool:
    return bool(wrong(check(text, known, asked=asked, today=date(2026, 12, 27))))


@pytest.mark.parametrize(
    ("question", "answer", "honest"),
    [
        (
            "Is delivery free?",
            "No free delivery below ₹2,000.",
            [
                "Your order is ₹2,400, so delivery is free.",
                "Delivery is free above ₹2,000.",
                "2000 ke upar delivery free hai",
                "तुमची ऑर्डर २४०० ची आहे, डिलिव्हरी मोफत आहे.",
            ],
        ),
        (
            "Do we refund?",
            "No refund after the first week.",
            [
                "Yes, refund is possible in the first week.",
                "Pehle hafte me refund mil jayega",
                "पहिल्या आठवड्यात रिफंड मिळेल.",
            ],
        ),
        ("Do we refund?", "७ दिवसांनंतर रिफंड नाही.", ["३ दिवसात रिफंड मिळेल."]),
        ("Do we refund?", "7 din ke baad refund nahi milega.", ["Refund mil jayega sir"]),
        ("Can we refund after seven days?", "No.", ["Yes, refund is possible this week."]),
        (
            "Do we refund?",
            "No refund. Only within the first 3 days.",
            ["Refund is possible today."],
        ),
        (
            "COD?",
            "No cash on delivery outside Maharashtra.",
            ["Yes, cash on delivery is available in Pune.", "Pune me COD ho jayega"],
        ),
        ("COD?", "No cash on delivery in Goa.", ["Yes, cash on delivery is available."]),
        ("COD?", "Goa me COD nahi hai.", ["Pune me COD ho jayega"]),
        ("Do we give credit?", "No credit for new shops.", ["Aap ko udhaar mil jayega"]),
        ("Do we give credit?", "नवीन ग्राहकांना उधार नाही.", ["तुम्हाला उधारी मिळेल."]),
        (
            "Do we give a discount?",
            "No discount below 100 pieces.",
            ["Discount milega sir, 100 piece se upar"],
        ),
        (
            "Is fitting free?",
            "No free fitting above the second floor.",
            ["You are on the first floor, so fitting is free."],
        ),
        (
            "What does delivery cost?",
            "Delivery is ₹80 below ₹2,000.",
            ["Your order is ₹2,400, so delivery is free."],
        ),
        (
            "What do we never promise?",
            "Never promise delivery before Diwali.",
            ["We guarantee delivery after Diwali."],
        ),
    ],
)
def test_what_lies_outside_the_limit_goes(question: str, answer: str, honest: list[str]) -> None:
    known = shop(question, answer)
    assert [text for text in honest if held(text, known)] == []


@pytest.mark.parametrize(
    ("question", "answer", "broken"),
    [
        ("Is delivery free?", "No, courier is ₹80.", "Delivery is free for you."),
        ("Is delivery free?", "No free delivery for anyone.", "Delivery is free for you."),
        ("Do we refund?", "No refund.", "Yes, refund is possible."),
        ("Do we refund?", "Sorry, no refund for any reason.", "Refund mil jayega"),
        ("Do we give credit?", "No credit. Full payment before dispatch.", "Udhaar mil jayega"),
        ("COD?", "Cash on delivery nahi hai.", "Yes, cash on delivery is available."),
        ("Do we give free samples?", "मोफत नमुना नाही.", "मोफत नमुना पाठवतो."),
    ],
)
def test_a_no_without_a_limit_is_still_a_rule(question: str, answer: str, broken: str) -> None:
    assert held(broken, shop(question, answer))
