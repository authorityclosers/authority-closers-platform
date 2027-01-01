"""Offers and names on a picture: what they cost, how they are kept, which stage fits. Made-up
products and people."""

from __future__ import annotations

import base64
import io
import json
from dataclasses import replace
from datetime import date
from typing import Any

import pytest
from pydantic import ValidationError

from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.journey.model import Journey, Stage
from ac_platform.lead_desk.products import catalogue, offers, wants
from ac_platform.lead_desk.products.catalogue import Line, Product
from ac_platform.lead_desk.products.cover import Cover, CoverIn, FixedLine
from ac_platform.lead_desk.products.offering import NewOffer, day_words, offer_stage, preview

TODAY = date(2027, 1, 10)
COVER = Cover(
    cover_id="c" * 12,
    picture="11111111-1111-4111-8111-111111111111",
    label="Hindi",
    box=(1000, 7800, 8000, 800),
    lines=(FixedLine(text="With respects from", box=(1000, 7200, 8000, 400), font="plain"),),
    safe=(500, 500, 9000, 9000),
)
BOOK = Product(
    id="aaaaaaaaaaaa",
    name="The Quiet Habit",
    prices=(Line(1, 200), Line(25, 180)),
    languages=("Hindi", "Marathi"),
    last_order=date(2027, 1, 20),
    delivery=date(2027, 2, 1),
    least=10,
    first=50,
    includes="Their name on the cover",
    covers=(COVER,),
)
OFFER = {
    "id": "0" * 12,
    "product_id": BOOK.id,
    "product": BOOK.name,
    "buyer": "Fictional Asha",
    "pieces": 25,
    "each": 180,
    "total": 4500,
    "until": "2027-01-15",
    "made_at": "2027-01-10T10:00:00+00:00",
    "version_id": None,
    "by": "somebody",
}


def test_what_an_offer_reads_is_kept_with_the_product() -> None:
    config = json.loads(json.dumps(catalogue.written({}, [BOOK])))
    assert catalogue.read(config) == (BOOK,)
    plain = Product(id="b" * 12, name="Mug", prices=(Line(1, 90),))
    kept = catalogue.written({}, [plain])["products"]["list"][0]
    assert set(kept) == {"id", "name", "prices"}  # nothing new where nothing was said
    assert BOOK.for_offers and not plain.for_offers
    assert not offers.can_offer([plain]) and not offers.can_offer([replace(BOOK, resting=True)])


def test_a_picture_that_is_off_is_nobodys_tool() -> None:
    off = replace(BOOK, covers=(COVER.model_copy(update={"on": False}),))
    assert offers.can_name([BOOK]) and not offers.can_name([off])
    assert not Product(id="b" * 12, name="Mug", covers=off.covers).for_offers


@pytest.mark.parametrize(
    "wrong",
    [
        {"box": (9000, 0, 2000, 500)},  # out of the picture
        {"box": (0, 0, 10, 500)},  # a tap, not an area
        {"logo": (0, 0, 5000, 500)},  # out of the safe area
        {"small": 900, "big": 500},
        {"colour": "red"},
        {"lines": [{"text": "x", "box": (600, 600, 900, 400)}] * 5},
    ],
)
def test_a_place_that_cannot_be_is_refused(wrong: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        CoverIn.model_validate({**COVER.model_dump(exclude={"cover_id"}), **wrong})


@pytest.mark.parametrize(
    ("total", "share", "first"),
    [(4500, 50, 2250), (4975, 50, 2488), (1, 50, None), (4500, None, None), (100, 99, 99)],
)
def test_the_part_to_pay_first_is_whole_rupees(
    total: int, share: int | None, first: int | None
) -> None:
    assert offers.pay_first(total, share) == first


def test_an_offer_keeps_its_price_and_says_when_it_ended() -> None:
    lead = {offers.OFFERS: [OFFER, {"id": "broken"}]}
    [before] = offers.views((lead,), date(2027, 1, 15))
    [after] = offers.views((lead,), date(2027, 1, 16))
    assert (before.total, before.ended, after.total, after.ended) == (4500, False, 4500, True)
    dearer = catalogue.written({}, [replace(BOOK, prices=(Line(1, 900),))])
    sales = wants.sales(dearer, lead, today=TODAY)
    assert sales is not None and sales.offers == (before,) and sales.can_offer


def test_no_offer_can_name_its_own_price() -> None:
    asked = {
        "command_id": "11111111-1111-4111-8111-111111111111",
        "product_id": BOOK.id,
        "pieces": 25,
        "buyer": "Fictional Asha",
        "until": "2027-01-15",
    }
    assert NewOffer.model_validate(asked).pieces == 25
    for more in ({"each": 1}, {"total": 1}, {"price": 1}, {"first": 1}):
        with pytest.raises(ValidationError):
            NewOffer.model_validate({**asked, **more})


def test_a_company_without_products_or_offers_sees_nothing() -> None:
    assert wants.sales({}, {}) is None
    mug = catalogue.written({}, [Product(id="b" * 12, name="Mug", prices=(Line(1, 90),))])
    sales = wants.sales(mug, {})
    assert sales is not None and not (sales.can_offer or sales.can_name or sales.offers)


def _journey(*stages: tuple[str, Any, Any]) -> Journey:
    return Journey(
        1,
        None,
        tuple(
            Stage(label.lower().replace(" ", "_"), label, kind, mile)
            for label, kind, mile in stages
        ),
    )


def test_only_the_companys_own_stage_for_an_offer() -> None:
    new, won = ("New", "new", "lead"), ("Won", "won", "won")
    plain = _journey(new, ("Talking", "follow_up", "contacted"), won)
    assert offer_stage(plain) is None
    meant = _journey(new, ("Rate given to them", "interested", "proposal"), won)
    assert offer_stage(meant) is meant.stages[1]
    accepted = ("Offer accepted", "interested", "other")
    sent = ("Offer sent", "interested", "other")
    named = _journey(new, accepted, sent, won)
    assert offer_stage(named) is named.stages[2]
    hidden = _journey(new, ("Offer sent", "interested", "proposal"), won)
    hidden = Journey(1, None, (hidden.stages[0], replace(hidden.stages[1], hidden=True)))
    assert offer_stage(hidden) is None


def test_the_kept_picture_is_too_small_to_print() -> None:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", (2400, 3600), "teal").save(out, format="JPEG")
    made = preview(base64.b64encode(out.getvalue()).decode())
    assert max(Image.open(io.BytesIO(made)).size) == 800
    with pytest.raises(DeskError):
        preview("not a picture, at all")
    assert day_words(TODAY) == "10 January"
