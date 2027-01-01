"""What a small company's own page says, read into facts. Made-up company, no network."""

import pytest

from ac_platform.http.rate_limits import DEFAULT_RATE_LIMIT_RULES
from ac_platform.lead_desk.company_start import reading, start

HOST = "neelmotihomes.example"
PAGE = """
<html><head><title>Home | Neelmoti Homes | Pune</title>
<meta name="description" content="Two and three bedroom flats in Baner &amp; Wakad.">
<script type="application/ld+json">
{"@type": "RealEstateAgent", "address": {"streetAddress": "4 Baner Road",
 "addressLocality": "Pune", "postalCode": "411045"},
 "openingHours": "Mo-Sa 10:00-19:00"}
</script></head><body>
<a href="tel:+919876084001">Call</a> <a href="mailto:hello@neelmotihomes.example?subject=x">Mail</a>
<a href="https://www.instagram.com/neelmotihomes/">Instagram</a>
<a href="https://other.example/contact">Elsewhere</a> <a href="/about-us">About</a>
<a href="/contact-us#map">Contact</a>
</body></html>
"""


def test_a_page_is_read_into_facts() -> None:
    read = reading.read(PAGE, HOST)
    assert read.facts["name"] == "Neelmoti Homes"
    assert read.facts["about"] == "Two and three bedroom flats in Baner & Wakad."
    assert read.facts["phone"] == "+91 98760 84001"
    assert read.facts["email"] == "hello@neelmotihomes.example"
    assert read.facts["hours"] == "Mon to Sat, 10:00 to 19:00"
    assert read.facts["links"] == "instagram.com/neelmotihomes"
    assert "Pune" in read.facts["address"]
    assert read.more == f"https://{HOST}/contact-us"
    assert "offers" not in read.facts  # nothing is made up


@pytest.mark.parametrize("html", ["", "<title>Home</title>", "<title>A | B | C</title><p>x"])
def test_an_empty_page_says_nothing(html: str) -> None:
    assert reading.read(html, HOST).facts == {}


def test_a_guess_must_say_the_whole_name() -> None:
    read = reading.read(PAGE, HOST)
    assert reading.says_name(read, "Neelmoti Homes")
    assert not reading.says_name(read, "Neelmoti Solar")
    assert not reading.says_name(read, "A")
    assert reading.guesses("Neelmoti Homes")[0] == "neelmotihomes.com"
    assert reading.guesses("ab") == []
    assert reading.host_name("neelmoti-homes.example") == "Neelmoti Homes"


@pytest.mark.parametrize(
    ("raw", "said"),
    [
        ("+91 98760-84001", "+91 98760 84001"),
        ("09876084001", "+91 98760 84001"),
        ("+44 20 7946 0000", "+442079460000"),
        ("108", ""),
    ],
)
def test_phones_are_written_one_way(raw: str, said: str) -> None:
    assert reading._phone(raw) == said


def test_what_is_kept_is_what_is_stored() -> None:
    state = {
        "host": HOST,
        "reached": True,
        "found": {"name": "Neelmoti", "address": "Old", "offers": ["Flats"], "links": {"x": "y"}},
        "facts": {
            "name": {"value": "Neelmoti Homes", "from": "you"},
            "address": {"value": "4 Baner Road, Pune 411045", "from": "you"},
            "offers": {"value": "2 BHK, 3 BHK", "from": "you"},
            "links": {"value": "x", "from": "website", "kept": False},
        },
    }
    before = {"name": "N", "address": "", "city": "", "website": "", "gstin": "kept"}
    after = start.details_from(before, state)
    assert after == {
        "name": "Neelmoti Homes",
        "address": "4 Baner Road, Pune 411045",
        "city": "Pune",
        "website": HOST,
        "gstin": "kept",
    }
    assert start.website_words(state) == {
        "name": "Neelmoti Homes",
        "address": "4 Baner Road, Pune 411045",
        "offers": ["2 BHK", "3 BHK"],
    }
    # A page we only guessed is never written down as theirs.
    assert start.details_from(before, {**state, "guessed": True})["website"] == ""


def test_the_home_card_goes_back_to_the_step() -> None:
    assert start.ask_of({}) is None
    assert start.ask_of({start.KEY: {"step": "leads"}}) is None
    assert start.ask_of(start.begun({}, "now"))


def test_looking_for_a_companys_website_has_a_limit_of_its_own() -> None:
    [rule] = [rule for rule in DEFAULT_RATE_LIMIT_RULES if rule.name == "company-start-website"]
    for path in ("find", "find/more"):
        assert rule.path.fullmatch(f"/v1/lead-desk/company-start/{path}")
    assert not rule.path.fullmatch("/v1/lead-desk/company-start/keep")
    assert (rule.method, rule.capacity, rule.refill_seconds) == ("POST", 12, 300)
