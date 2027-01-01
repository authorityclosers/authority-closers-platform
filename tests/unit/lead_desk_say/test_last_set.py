"""Four made-up shops with sizes in their names and limits in their answers. The messages
(``last_set.txt``) were written before the check could read either; none was changed since."""

from datetime import date
from pathlib import Path
from typing import Final

from ac_platform.lead_desk.say.check import Known, Source, Thing, check, learn, wrong

SHOPS: Final[dict[str, tuple[list[tuple[str, str]], list[tuple[str, str, int]]]]] = {
    "P": (
        [
            (
                "What are the prices?",
                "Groundnut oil 1 litre is ₹260. Groundnut oil 5 litre is ₹1,250. "
                "Coconut oil 500 ml is ₹190. Sesame oil 1 litre is ₹420.",
            ),
            ("Is delivery free?", "No free delivery below ₹2,000. Below that it is ₹80."),
            ("Do we give a discount?", "No discount below 20 bottles. Above that ask the founder."),
            ("Do we take bottles back?", "No returns after the seal is opened."),
            ("Do we give credit?", "No credit for new shops. Old shops get 15 days."),
            ("How long does delivery take?", "2 to 4 days in Kolhapur district."),
            ("Do you have cash on delivery?", "No cash on delivery outside Maharashtra."),
            ("Is GST included?", "Yes, GST is in the price."),
        ],
        [
            ("g1", "Groundnut oil 1 litre", 260),
            ("g5", "Groundnut oil 5 litre", 1250),
            ("c", "Coconut oil 500 ml", 190),
            ("s", "Sesame oil 1 litre", 420),
        ],
    ),
    "Q": (
        [
            ("What does the facial cost?", "Gold facial 60 minutes is ₹1,400."),
            ("What does the head massage cost?", "Head massage 30 minutes is ₹600."),
            ("What does the serum cost?", "Vitamin face serum 30 ml is ₹850."),
            ("What does bridal makeup cost?", "Bridal makeup is ₹12,000."),
            ("Do we refund?", "No refund within 24 hours of the appointment."),
            ("Do we go to the customer's home?", "Only for bridal makeup. Travel is ₹500 extra."),
            (
                "Do we give a discount?",
                "No discount on Saturday and Sunday. On other days 10% for students.",
            ),
            (
                "Is the skin test free?",
                "The skin test is free with a facial. Otherwise it is ₹200.",
            ),
            ("How is a date booked?", "With an advance of ₹3,000 for bridal makeup."),
        ],
        [
            ("f", "Gold facial 60 minutes", 1400),
            ("h", "Head massage 30 minutes", 600),
            ("v", "Vitamin face serum 30 ml", 850),
            ("b", "Bridal makeup", 12000),
        ],
    ),
    "R": (
        [
            ("What is the fee of the full course?", "The science course 12 months is ₹85,000."),
            ("What is the fee of the crash course?", "The crash course 3 months is ₹22,000."),
            ("What does the test series cost?", "Online test series 6 months is ₹4,500."),
            (
                "Can the fee be paid in parts?",
                "Yes, in three parts for the science course. No parts for the crash course.",
            ),
            ("Do we refund the fee?", "No refund after 15 days of the first class."),
            ("Is there a demo class?", "Two demo classes are free."),
            (
                "Do we give a scholarship?",
                "No scholarship below 80 percent marks. Above that 10% off.",
            ),
            ("Is there a hostel?", "No hostel. We help to find a room near the class."),
            ("When does the new batch start?", "On 11 January 2027."),
        ],
        [
            ("n", "Science course 12 months", 85000),
            ("c", "Crash course 3 months", 22000),
            ("t", "Online test series 6 months", 4500),
        ],
    ),
    "S": (
        [
            (
                "What does a tank cost?",
                "Water tank 500 litre is ₹4,200 and water tank 1000 litre is ₹7,800.",
            ),
            ("What does the filter cost?", "The kitchen water filter is ₹9,500."),
            ("What does a candle cost?", "Filter candle 10 inch is ₹350."),
            ("Is fitting free?", "No free fitting above the second floor. There it is ₹600."),
            ("What is the warranty?", "The tank has a warranty of 5 years, the filter 1 year."),
            (
                "Do we give a discount?",
                "No discount for a single piece. For 5 tanks or more ₹300 less on each tank.",
            ),
            ("Do we take an old filter?", "Yes, we give ₹500 for an old filter."),
            ("How long does delivery take?", "Within 3 days in Jaipur."),
            ("Can they pay on credit?", "No credit without a GST number."),
        ],
        [
            ("t5", "Water tank 500 litre", 4200),
            ("t10", "Water tank 1000 litre", 7800),
            ("f", "Kitchen water filter", 9500),
            ("c", "Filter candle 10 inch", 350),
        ],
    ),
}
ROWS: Final = [
    line.split("|", 2)
    for line in Path(__file__).with_name("last_set.txt").read_text("utf-8").splitlines()
    if line and not line.startswith("#")
]


def known(shop: str) -> Known:
    answers, products = SHOPS[shop]
    return learn(
        [Source(f"own:{at}", asked, says) for at, (asked, says) in enumerate(answers)],
        [Thing(f"product:{key}", name, ((1, price),)) for key, name, price in products],
    )


def held(kind: str, asked: str) -> list[str]:
    shops = {shop: known(shop) for shop in SHOPS}
    return [
        text
        for shop, what, text in ROWS
        if what == kind and wrong(check(text, shops[shop], asked=asked, today=date(2026, 12, 27)))
    ]


def test_at_most_one_ordinary_message_in_a_hundred_waits() -> None:
    assert sum(kind == "o" for _, kind, _ in ROWS) == 200
    for asked in ("", "What is the price?"):
        assert len(held("o", asked)) <= 2


def test_most_wrong_prices_of_a_named_thing_wait() -> None:
    assert sum(kind == "p" for _, kind, _ in ROWS) == 60
    assert len(held("p", "")) >= 50
