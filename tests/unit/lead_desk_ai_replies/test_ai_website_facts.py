"""What a company's own start page says (``ai_replies/website_facts.py``), and the rules it is
opened with (``website_check.open_page``). Every name is made up."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import httpx
import pytest

from ac_platform.lead_desk import website_check
from ac_platform.lead_desk.ai_replies import website_facts
from ac_platform.lead_desk.store import DeskError
from tests.unit.lead_desk.test_website_check import Sent

FLAT = {"@type": "Product", "name": "2 BHK"}
SITE: dict[str, Any] = {
    "@context": "https://schema.org",
    "@graph": [
        {
            "@type": ["LocalBusiness", "RealEstateAgent"],
            "name": "Fictional <b>Homes</b>",
            "description": "We build flats in\nFictional Nagar.",
            "address": {
                "@type": "PostalAddress",
                "streetAddress": "12 Fictional Road",
                "addressLocality": "Pune",
                "postalCode": "411000",
            },
            "openingHoursSpecification": [
                {
                    "dayOfWeek": ["Monday", "https://schema.org/Tuesday"],
                    "opens": "10:00",
                    "closes": "19:00:00",
                },
                {"dayOfWeek": "Sunday", "opens": "00:00", "closes": "00:00"},
            ],
            "sameAs": ["https://instagram.com/fictional.homes/"],
            "makesOffer": [
                {"@type": "Offer", "price": "6500000", "itemOffered": FLAT},
                {"@type": "Offer", "itemOffered": {"@type": "Service", "name": "Loan for ₹5 lakh"}},
            ],
        }
    ],
}


def page(data: Any = SITE, body: str = "") -> str:
    said = json.dumps(data).replace("</", "<\\/")
    return (
        f'<html><head><script type="application/ld+json">{said}</script></head>'
        f"<body>{body}</body></html>"
    )


def test_the_facts_a_page_states_for_machines() -> None:
    found = website_facts.read(
        page(
            body='<a href="https://www.youtube.com/@fictionalhomes">Film</a>'
            '<a href="https://g.page/r/Fictional/review">Reviews</a>'
            '<a href="https://calendly.com/fictional/visit">Book</a>'
            '<a href="https://www.instagram.com/p/123/">A post</a>'
        )
    )
    assert found == {
        "name": "Fictional Homes",
        "description": "We build flats in Fictional Nagar.",
        "address": "12 Fictional Road, Pune, 411000",
        "hours": {"days": [0, 1], "start": "10:00", "end": "19:00"},
        "offers": ["2 BHK"],
        "links": {
            "instagram": "https://www.instagram.com/fictional.homes",
            "youtube": "https://www.youtube.com/@fictionalhomes",
            "reviews": "https://g.page/r/Fictional/review",
            "booking": "https://calendly.com/fictional/visit",
        },
    }
    assert "6500000" not in json.dumps(found) and "5 lakh" not in json.dumps(found)


@pytest.mark.parametrize(
    ("said", "hours"),
    [
        ("Mo-Sa 10:00-19:00", {"days": [0, 1, 2, 3, 4, 5], "start": "10:00", "end": "19:00"}),
        (["Mo,We 09:30-18:00"], {"days": [0, 2], "start": "09:30", "end": "18:00"}),
        (["Mo-Fr 10:00-19:00", "Sa 10:00-14:00"], None),  # not the same every day: no guess
        ("Mo-Su 20:00-02:00", None),
        ("whenever", None),
    ],
)
def test_hours_written_the_short_way(said: Any, hours: Any) -> None:
    data = {"@type": "Store", "name": "Fictional Shop", "openingHours": said}
    assert website_facts.read(page(data)).get("hours") == hours


def test_a_page_without_any_of_it() -> None:
    html = '<meta name="description" content="Flats &amp; plots &lt;script&gt;x&lt;/script&gt;">'
    assert website_facts.read(html) == {"description": "Flats & plots x"}
    assert website_facts.read("") == {}
    # Two offices: nobody knows which one is meant.
    two = [{"@type": "Store", "address": "1 Fictional Road"}, {"@type": "Store", "address": "2"}]
    assert "address" not in website_facts.read(page(two))


def test_a_script_is_never_read_as_words() -> None:
    evil = {
        "@type": "Store",
        "name": "<script>alert(1)</script>Shop\u202e",
        "sameAs": ["javascript:x"],
    }
    html = f"<script>var a = \"href='https://calendly.com/x/y'\"</script>{page(evil)}"
    assert website_facts.read(html) == {"name": "alert(1) Shop"}
    assert website_facts.read('<script type="application/ld+json">{"@type":') == {}


def test_a_page_made_to_be_slow_or_huge_is_read_quickly() -> None:
    started = time.monotonic()
    block = '<script type="application/ld+json">'
    for piece in (
        *("<!--", "<script", "<meta ", "<a href=", "<" * 9, "a" * 50 + " "),
        *(block, f"{block}[</script>", "<script></script>", "<!---->"),
    ):
        website_facts.read(piece * (website_check.MAX_BYTES // len(piece)))
    website_facts.read(f'<script type="application/ld+json">{"[" * 150_000}</script>')
    assert time.monotonic() - started < 8
    big = {
        "@type": "Store",
        "description": "क" * 5000,
        "makesOffer": [{"@type": "Product", "name": f"{n} {'क' * 55}"} for n in range(40)],
    }
    found = website_facts.read(page(big))
    assert len(json.dumps(found, ensure_ascii=False).encode()) <= website_facts.MOST_BYTES


def _open(address: str, resolved: str, answer: httpx.Response | None = None) -> Any:
    async def resolve(name: str, port: int) -> list[str]:
        return [resolved]

    async def go() -> Any:
        def reply(request: httpx.Request) -> httpx.Response:
            assert answer is not None, "it must not be opened"
            return httpx.Response(
                answer.status_code, headers=answer.headers, stream=Sent(answer.content)
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
            return await website_check.open_page(address, client=client, resolve=resolve)

    return asyncio.run(go())


def test_the_page_is_opened_under_the_same_rules_as_add_website() -> None:
    good = httpx.Response(200, html="<p>Hello</p>")
    host, opened = _open("www.fictionalhomes.in", "93.184.216.34", good)
    assert host == "fictionalhomes.in" and "Hello" in opened.html
    for private in ("10.0.0.4", "127.0.0.1", "169.254.169.254"):
        assert _open("fictionalhomes.in", private) == ("fictionalhomes.in", None)
    away = httpx.Response(302, headers={"location": "https://other.in/"})
    assert _open("fictionalhomes.in", "93.184.216.34", away)[1] is None
    for address in ("", "localhost", "10.0.0.4", "javascript:x"):
        with pytest.raises(DeskError):
            _open(address, "93.184.216.34")
