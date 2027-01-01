"""A size in a product's own name is part of the name; any other size is another quantity."""

from datetime import date

import pytest

from ac_platform.lead_desk.say.check import Known, Source, Special, Thing, check, learn, wrong

PLAIN = [
    "{name} is ₹{price}.",
    "{name} ₹{price} each",
    "{name} ki kimat ₹{price} hai",
    "{name} chi kimmat {price} rupaye ahe",
    "{name} - ₹{price}/-",
    "Dear Sir, our price for {name} is Rs. {price}.",
]
SIZED = [
    ("Kanda masala 500 g", 260, 230),
    ("Garam masala 200 gm", 150, 120),
    ("Cow ghee 1 litre", 700, 650),
    ("Cold pressed oil 5 litre", 1500, 1400),
    ("Water tank 1000 litre", 7000, 6500),
    ("Shampoo 200 ml", 180, 150),
    ("Rice bag 25 kg", 1800, 1650),
    ("Kaju 1 kg", 950, 900),
    ("LED bulb 9 W", 120, 100),
    ("Yoga course 3 months", 3000, 2500),
    ("Facial 1 hour", 1200, 1000),
    ("Filter candle 10 inch", 350, 300),
]
BUCKET = Thing("product:2", "Steel bucket", ((1, 333),))


def wait(text: str, known: Known, asked: str = "") -> bool:
    return bool(wrong(check(text, known, asked=asked, today=date(2026, 12, 27))))


@pytest.mark.parametrize("as_product", [True, False], ids=["product", "answer"])
@pytest.mark.parametrize(("name", "price", "other"), SIZED)
def test_a_wrong_price_waits_and_the_right_one_goes(
    name: str, price: int, other: int, as_product: bool
) -> None:
    known = learn(
        [Source("own:1", f"What does {name} cost?", f"{name} is ₹{price}.")],
        [Thing("product:1", name, ((1, price),)), BUCKET] if as_product else [BUCKET],
    )
    assert [line for line in PLAIN if not wait(line.format(name=name, price=other), known)] == []
    assert [line for line in PLAIN if wait(line.format(name=name, price=price), known)] == []


OIL = learn(
    [
        Source("own:0", "What does a tin of oil cost?", "Mustard oil 5 litre tin is ₹900."),
        Source("own:1", "Course fee?", "The baking course 3 months is ₹6,000."),
    ],
    [
        Thing("product:1", "Mustard oil 1 litre", ((1, 200),)),
        Thing("product:5", "Mustard oil 5 litre", ((1, 900),)),
        Thing("product:m", "Garam masala", ((1, 500),), (("200 g", 110), ("1 kg", 500))),
        Thing("product:t5", "Water tank 500 litre", ((1, 4200),)),
        Thing("product:t10", "Water tank 1000 litre", ((1, 7800),)),
        Thing("product:c", "Baking course 3 months", ((1, 6000),)),
    ],
)


@pytest.mark.parametrize(
    "text",
    [
        "Mustard oil 5 litre is ₹200.",
        "Water tank 500 litre is ₹7,800.",
        "Water tank 1000 litre is ₹4,200.",
        "5 litre mustard oil ₹850 only",
        "Mustard oil (1 litre) is ₹170.",
        "मस्टर्ड ऑइल १ लिटर ₹170 आहे.",
        "Mustard oil 1000 ml is ₹170.",
        "Mustard oil ₹170 for 1 litre.",
        "Garam masala 200 g is ₹90.",
        "Baking course 3 months ₹5,000 only",
        "Three months baking course ₹5,000 only",
        "2 packets of garam masala 200 g are ₹200.",
    ],
)
def test_the_size_tells_which_one_is_meant(text: str) -> None:
    assert wait(text, OIL)


@pytest.mark.parametrize(
    "text",
    [
        "Mustard oil 1 litre is ₹200 and 5 litre ₹900.",
        "Mustard oil 5 litre ₹900, 1 litre ₹200.",
        "Mustard oil 5 litre is ₹900, that is ₹180 per litre.",
        "5 litre mustard oil ghetla tar litre la 180 padto.",
        "Mustard oil 1 litre ₹200, half litre ₹110.",
        "Mustard oil 1 litre ₹200, 500 ml ₹110.",
        "Mustard oil 2 litre ₹400.",
        "2 bottles of mustard oil 1 litre are ₹400.",
        "Mustard oil 1 litre x 3 = 600",
        "4 bottles of 1 litre mustard oil will be ₹800.",
        "Garam masala 200 g is ₹110, 1 kg is ₹500.",
        "Garam masala 500 g is ₹260.",
        "Baking course 3 months ₹6,000, so ₹2,000 a month.",
        "Baking course 3 months ka 6000, mahine ka 2000 padta hai.",
        "Baking course 3 months ₹6,000: ₹2,000 now, ₹4,000 next month.",
        "Baking course 3 months in three parts of ₹2,000, ₹2,000 and ₹2,000.",
        "Water tank 500 litre or 1000 litre? ₹4,200 and ₹7,800.",
        "Parking is ₹50 for 1 hour.",
        "Petrol is ₹105 for 1 litre now.",
        "The room near us is ₹4,000 for 3 months.",
    ],
)
def test_another_quantity_is_never_called_wrong(text: str) -> None:
    assert not wait(text, OIL)
    assert not wait(text, OIL, asked="What is the price?")


def test_a_question_with_the_size_in_it() -> None:
    assert wait("₹170 only", OIL, asked="Mustard oil 1 litre price?")
    assert not wait("₹200 only", OIL, asked="Mustard oil 1 litre price?")
    assert not wait("₹380 only", OIL, asked="Mustard oil 2 litre price?")


def test_a_price_allowed_for_one_size_is_not_for_the_other() -> None:
    known = learn(
        [Source("own:0", "Oil 1 litre price?", "Mustard oil 1 litre is ₹200.")],
        [
            Thing("product:1", "Mustard oil 1 litre", ((1, 200),)),
            Thing("product:5", "Mustard oil 5 litre", ((1, 900),)),
        ],
        specials=[Special(17000, 1, "product:1")],
    )
    assert not wait("Mustard oil 1 litre is ₹170 for you.", known)
    assert wait("Mustard oil 5 litre is ₹170 for you.", known)
