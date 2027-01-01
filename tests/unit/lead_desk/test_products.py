"""A company's products: what so many cost, a list read row by row, a website that says what it
sells. Made-up shops and prices."""

from __future__ import annotations

import io
import json
import re
from dataclasses import replace

import httpx
import pytest

from ac_platform.lead_desk.capture import read_csv, read_file
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.products import catalogue, fetch, line, pictures, sheet, site, wants
from ac_platform.lead_desk.products.catalogue import Line, Product, Version

BOOK = Product(
    id="aaaaaaaaaaaa",
    name="The Quiet Habit",
    prices=(Line(1, 200), Line(25, 180), Line(100, 150)),
    versions=(Version("v1", "Paperback"), Version("v2", "Hardcover", 320, 12)),
    code="QH-1",
)
MUG = Product(id="bbbbbbbbbbbb", name="Blue Mug", prices=(Line(1, 90),), stock=0)


def listed(text: str) -> tuple[list[sheet.Row], list[sheet.Left]]:
    table = read_csv(text.encode(), find=sheet.headings)
    return sheet.rows_of(table, sheet.understand(table))


@pytest.mark.parametrize(
    ("pieces", "each"), [(1, 200), (24, 200), (25, 180), (99, 180), (5000, 150)]
)
def test_so_many_pieces_cost_what_their_line_says(pieces: int, each: int) -> None:
    assert BOOK.each(pieces) == each
    assert BOOK.each(pieces, "v2") == 320  # a version with a price of its own


def test_a_product_without_a_price_says_none() -> None:
    assert Product(id="c" * 12, name="Workshop").each(10) is None


def test_products_are_kept_small_and_read_back_the_same() -> None:
    config = catalogue.written({"other": 1}, [BOOK, MUG])
    assert config["other"] == 1
    assert catalogue.read(json.loads(json.dumps(config))) == (BOOK, MUG)
    assert "usual" not in json.dumps(config["products"])


def test_the_usual_product_and_the_price_list_are_one_list() -> None:
    config = catalogue.written({"revenue": {"sale": 500}}, [replace(BOOK, usual=True), MUG])
    assert config["revenue"] == {
        "sale": 500,
        "prices": [
            {"from": 1, "price": 200},
            {"from": 25, "price": 180},
            {"from": 100, "price": 150},
        ],
    }
    assert "prices" not in config["products"]["list"][0]
    # Changed where the list is changed, the product has the new prices at once.
    config["revenue"]["prices"] = [{"from": 1, "price": 210}]
    assert catalogue.read(config)[0].prices == (Line(1, 210),)


def test_what_is_kept_wrong_is_left_out_and_too_many_are_refused() -> None:
    config = {
        "products": {
            "list": [
                {"id": "x", "name": "No id"},
                {"id": "d" * 12, "name": "Odd", "prices": [{"from": 0, "price": 5}, "no"]},
                {"id": "d" * 12, "name": "Twice"},
            ]
        }
    }
    assert [(one.name, one.prices) for one in catalogue.read(config)] == [("Odd", ())]
    many = [Product(id=f"{n:012x}", name=f"Book {n}") for n in range(catalogue.MOST + 1)]
    with pytest.raises(DeskError):
        catalogue.written({}, many)


def test_a_customers_words_find_the_product() -> None:
    others = [Product(id=f"{n:012x}", name=f"Garden Guide {n}") for n in range(9)]
    shelf = [*others, BOOK, MUG]
    assert catalogue.fitting(shelf, "is quiet habit available? need 50 copies") == (BOOK,)
    assert catalogue.fitting(shelf, "hello") == ()
    assert catalogue.fitting(shelf, "hello", first=[MUG.id]) == (MUG,)
    assert catalogue.fitting([BOOK, MUG], "hello") == (BOOK, MUG)


def test_words_for_a_customer_and_for_the_ai() -> None:
    assert catalogue.offer_words(BOOK, "v1", 100, 150) == (
        "The Quiet Habit, Paperback\n100 × ₹150 = ₹15,000"
    )
    assert "from 25 pieces ₹180 each" in catalogue.message(BOOK)
    assert "₹" not in catalogue.message(BOOK, prices=False)
    assert "₹" not in catalogue.facts([BOOK, MUG], prices=False)
    assert "out of stock now" in catalogue.facts([MUG], prices=True)


# ----- a list ------------------------------------------------------------------------------


def test_a_price_list_with_columns_by_pieces() -> None:
    rows, left = listed(
        "Our books,,,\n"
        "Book name,ISBN,MRP,25+,Price for 100,Closing stock,Category\n"
        'The Quiet Habit,QH-1,"₹1,200.00",1080,900/-,340,Self help\n'
        "Small Steps,SS-2,199.50,,,0,\n"
        "Bad Row,BR-3,ask us,,,,\n"
        ",,,,,,\n"
        "Total,,,,,,\n"
    )
    quiet, small = rows
    assert quiet.prices == (Line(1, 1200), Line(25, 1080), Line(100, 900))
    assert (quiet.code, quiet.stock, quiet.group) == ("QH-1", 340, "Self help")
    assert small.prices == (Line(1, 200),) and small.rounded and small.stock == 0
    assert [(one.said, one.fault) for one in left] == [("Bad Row", "price")]


def test_rows_of_one_product_are_its_versions() -> None:
    rows, left = listed(
        "Handle,Title,Option1 Value,Variant Price,Image Src,Status\n"
        "tee,Plain Tee,Small,400,https://shop.example/a.jpg,active\n"
        "tee,,Large,450,,active\n"
        "cap,Plain Cap,Default Title,150,,draft\n"
    )
    tee, cap = (sheet.settled(one) for one in rows)
    assert [(one.name, one.price) for one in tee.versions] == [("Small", 400), ("Large", 450)]
    assert tee.prices == (Line(1, 400),) and tee.picture == "https://shop.example/a.jpg"
    assert cap.versions == () and cap.resting
    assert left == []


def test_the_same_name_twice_is_said_and_a_person_picks_columns() -> None:
    text = "Thing,Paise\nLamp,300\nLamp,310\n"
    table = read_file("list.csv", text.encode(), None, sheet.headings)
    assert "name" not in sheet.understand(table).columns
    known = sheet.understand(table, {"name": "Thing", "price": "Paise"})
    rows, left = sheet.rows_of(table, known)
    assert [(one.name, one.prices) for one in rows] == [("Lamp", (Line(1, 300),))]
    assert left[0].fault == "same_twice" and left[0].at == 3


# ----- a website ---------------------------------------------------------------------------


async def _public(host: str, port: int) -> list[str]:
    return ["93.184.216.34"] if not host.startswith("inside.") else ["10.0.0.7"]


def _site(pages: dict[str, tuple[str, str]], asked: list[str]) -> fetch.Opener:
    def answer(request: httpx.Request) -> httpx.Response:
        path = request.url.raw_path.decode()
        asked.append(f"{request.headers['host']}{path}")
        kind, body = pages.get(path, ("text/html", ""))
        return httpx.Response(
            200 if body else 404,
            headers={"content-type": kind},
            stream=httpx.ByteStream(body.encode()),
        )

    return fetch.Opener(httpx.AsyncClient(transport=httpx.MockTransport(answer)), _public)


async def test_a_shopify_shop_is_read_from_its_own_list() -> None:
    shop = {
        "products": [
            {
                "title": "Quiet &amp; Calm",
                "handle": "quiet-calm",
                "body_html": "<p>A small <b>book</b>.</p>",
                "product_type": "Books",
                "images": [{"src": "https://cdn.example/quiet.jpg"}],
                "variants": [
                    {"title": "Paperback", "price": "249.00", "sku": "Q1"},
                    {"title": "Hardcover", "price": "399.00", "sku": "Q2"},
                ],
            }
        ]
    }
    asked: list[str] = []
    opener = _site(
        {
            "/": ("text/html", "<script src='https://cdn.shopify.com/x.js'></script>"),
            "/products.json?limit=50&page=1": ("application/json", json.dumps(shop)),
        },
        asked,
    )
    found = await site.look("fictionalshop.in", opener)
    [row] = found.rows
    assert (found.by, row.name, row.group) == ("shopify", "Quiet & Calm", "Books")
    assert row.words == "A small book ."
    assert [(one.name, one.price) for one in row.versions] == [
        ("Paperback", 249),
        ("Hardcover", 399),
    ]
    assert row.link == "https://fictionalshop.in/products/quiet-calm"
    assert row.picture == "https://cdn.example/quiet.jpg"


async def test_a_page_and_the_product_pages_it_links_to() -> None:
    def product(name: str, price: str, currency: str = "INR") -> str:
        said = {
            "@type": "Product",
            "name": name,
            "image": ["/p.jpg"],
            "offers": {"@type": "Offer", "price": price, "priceCurrency": currency},
        }
        return f"<script type='application/ld+json'>{json.dumps(said)}</script>"

    asked: list[str] = []
    opener = _site(
        {
            "/": (
                "text/html",
                "<a href='/product/lamp'>x</a><a href='/product/lamp#top'>y</a>"
                "<a href='https://other.example/product/no'>z</a><a href='/about'>w</a>",
            ),
            "/product/lamp": ("text/html", product("Lamp", "1,250.00")),
        },
        asked,
    )
    found = await site.look("https://www.fictionalshop.in", opener)
    [lamp] = found.rows
    assert lamp.prices == (Line(1, 1250),) and lamp.link.endswith("/product/lamp")
    assert lamp.picture == "https://www.fictionalshop.in/p.jpg"
    assert not any("other.example" in one for one in asked)
    dollars = site.described(
        fetch.Got("https://a.in/product/x", product("Cup", "5", "USD").encode(), "text/html")
    )
    assert dollars[0].prices == ()  # another currency is never read as rupees


@pytest.mark.parametrize("typed", ["localhost", "http://10.0.0.1", "not a site", ""])
async def test_what_is_no_public_website_is_refused(typed: str) -> None:
    with pytest.raises(DeskError):
        await site.look(typed, _site({}, []))


async def test_an_address_inside_is_never_asked() -> None:
    asked: list[str] = []
    opener = _site({"/": ("text/html", "x")}, asked)
    assert await opener.get("https://inside.fictionalshop.in/") is None
    assert await opener.get("http://fictionalshop.in/") is None
    assert await opener.get("https://fictionalshop.in:8443/") is None
    assert asked == []


# ----- pictures and lines of history -------------------------------------------------------


def _picture(size: tuple[int, int] = (2400, 1200)) -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGBA", size, (200, 30, 40, 128)).save(out, format="WEBP")
    return out.getvalue()


def test_a_picture_becomes_a_light_jpeg() -> None:
    from PIL import Image

    data = pictures.light(_picture())
    with Image.open(io.BytesIO(data)) as image:
        assert (image.format, image.size, image.mode) == ("JPEG", (1080, 540), "RGB")
    with pytest.raises(DeskError):
        pictures.light(b"<svg/>")


def test_what_a_lead_wants_is_read_with_todays_prices() -> None:
    payload = {
        "_wants": [
            {"product": BOOK.id, "name": "Old name", "pieces": 100},
            {"product": MUG.id, "name": "Blue Mug", "pieces": 2, "each": 80},
            {"product": "e" * 12, "name": "Gone", "pieces": 1},
            {"pieces": 3},
        ]
    }
    found = wants.views(payload, [BOOK, MUG])
    assert [(one.name, one.amount, one.by_hand) for one in found] == [
        ("The Quiet Habit", 15000, False),
        ("Blue Mug", 160, True),
        ("Gone", None, False),
    ]
    assert wants.total(found) is None and wants.total(found[:2]) == 15160
    assert wants.said(found[:2]) == "The Quiet Habit × 100, Blue Mug × 2"
    assert wants.sales({}, {}) is None  # a company with neither shows nothing


def test_a_line_of_history_is_read_or_left_out() -> None:
    read = line.sale_line(line.stored("wants", words="Lamp", amount=300))
    assert read is not None and (read.did, read.words, read.amount) == ("wants", "Lamp", 300)
    assert line.sale_line({"sale": {"did": "else"}}) is None
    assert line.sale_line({}) is None


@pytest.mark.parametrize("inside", ["64:ff9b::a00:5", "2002:a00:5::1", "2001:0:a00:5::1"])
async def test_an_address_wrapped_in_another_is_never_asked(inside: str) -> None:
    asked: list[str] = []

    async def resolve(host: str, port: int) -> list[str]:
        return [inside]

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url))
        return httpx.Response(200, text="inside")

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as client:
        assert await fetch.Opener(client, resolve).get("https://shop.example/") is None
    assert asked == []


def test_the_ai_reads_the_prices_a_buyer_reads() -> None:
    known = catalogue.facts([BOOK], prices=True)
    for amount in set(re.findall(r"₹[\d,]+", known)):
        assert amount in catalogue.message(BOOK)
    assert "from 100 pieces ₹150 each" in known
