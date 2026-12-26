"""Does each tag work (lead_desk/website_tags.py): what a page may say of its tags, what is
kept of it, and what one look at the page and its public Tag Manager file finds."""

from __future__ import annotations

import asyncio
import time
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest

from ac_platform.http.rate_limits import DEFAULT_RATE_LIMIT_RULES
from ac_platform.lead_desk import website_tags, websites
from ac_platform.lead_desk.store import DeskError
from ac_platform.lead_desk.website_tags import TagLook, look, news_of, visit_news, written
from tests.unit.lead_desk.test_website_check import Sent

KEY = "sxw_fictionalkeyfictionalkey0001"
SCRIPT = "https://app.sx.example/sx.js"
LINE = f'<script src="{SCRIPT}" data-key="{KEY}" async></script>'
HOST = "fictionalclinic.in"
PIXEL = "123456789012345"
GTM_PAGE = (
    "<script>(function(w,d,s,l,i){})(window,document,'script','dataLayer','GTM-FICT123');</script>"
)


def test_the_new_ids_are_ids_and_never_script() -> None:
    tags = websites.clean_tags(
        websites.SiteTags(
            google_tag_manager=" gtm-fict123 ",
            clarity="AB12cd34ef",
            linkedin="1234567",
            linkedin_conversion="7654321",
        )
    )
    assert tags == {
        "google_tag_manager": "GTM-FICT123",
        "clarity": "ab12cd34ef",
        "linkedin": "1234567",
        "linkedin_conversion": "7654321",
    }
    for bad in (
        {"google_tag_manager": "GTM-<script>"},
        {"google_tag_manager": "G-AB12CD34EF"},
        {"clarity": "https://www.clarity.ms/tag/x"},
        {"linkedin": "12"},
        {"linkedin_conversion": "7654321"},  # without the partner it belongs to
    ):
        with pytest.raises(DeskError):
            websites.clean_tags(websites.SiteTags(**bad))


def test_a_page_says_only_kinds_public_ids_and_times() -> None:
    said = visit_news(
        {
            "tg": {
                "gtm": {"s": "ours", "id": "GTM-FICT123", "x": 2},
                "meta": {"s": "own", "id": "<script>"},
                "ga4": {"s": "blocked"},
                "ads": {"s": "stolen"},
                "clarity": "ours",
                "person": {"s": "ours", "id": "asha@fictional.example.com"},
            },
            "ev": ["gtm", "ga4", 5, "person"],
        }
    )
    assert said == {
        "gtm": {"state": "ours", "id": "GTM-FICT123", "twice": True, "lead": True},
        "meta": {"state": "own", "id": None, "twice": False, "lead": False},
        # A tag whose file never came can't have heard of a lead.
        "ga4": {"state": "blocked", "id": None, "twice": False, "lead": False},
    }
    for nothing in ({}, {"tg": []}, {"tg": {"gtm": {}}}, {"tg": {"gtm": {"s": ["ours"]}}}):
        assert visit_news(nothing) == {}


def _site(seen: dict[str, Any]) -> dict[str, Any]:
    return {"website": {"key": KEY, "seen": {HOST: seen}}}


def test_the_last_of_each_thing_is_kept_and_read_back() -> None:
    first = visit_news({"tg": {"meta": {"s": "ours", "id": PIXEL}}, "ev": ["meta"]})
    kept = website_tags._with({}, first, 1000)
    later = website_tags._with(kept, visit_news({"tg": {"meta": {"s": "blocked"}}}), 2000)
    assert later == {"meta": {"ours": 1000, "id": PIXEL, "lead": 1000, "blocked": 2000}}
    news = news_of(_site(later), HOST)["meta"]
    assert (news.state, news.tag_id) == ("blocked", PIXEL)
    assert news.loaded_at == news.lead_at == datetime.fromtimestamp(1000, UTC)
    # Another ID says nothing with the old one's times.
    other = visit_news({"tg": {"meta": {"s": "own", "id": "999999999999999"}}})
    assert website_tags._with(later, other, 3000) == {
        "meta": {"own": 3000, "id": "999999999999999"}
    }
    assert news_of(_site(later), "other.in") == {}
    for broken in ({"meta": "x"}, {"meta": {}}, {"meta": {"ours": "soon"}}):
        assert news_of(_site(broken), HOST) == {}


def test_the_same_news_is_not_written_again_at_once() -> None:
    news = visit_news({"tg": {"gtm": {"s": "ours", "id": "GTM-FICT123"}}})
    kept = website_tags._with({}, news, 1000)
    assert website_tags._fresh(kept, news, 1000 + 60, website_tags.EVERY_S)
    assert not website_tags._fresh(kept, news, 1000 + 60, website_tags.SOON_S)
    assert not website_tags._fresh(kept, news, 1000 + 600, website_tags.EVERY_S)
    lead = {"gtm": {**news["gtm"], "lead": True}}
    assert not website_tags._fresh(kept, lead, 1001, website_tags.EVERY_S)
    assert not website_tags._fresh({}, news, 1001, website_tags.EVERY_S)


def test_tags_written_the_way_each_platform_hands_them_out() -> None:
    page = f"""
      {GTM_PAGE}
      <noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-FICT123"></iframe>
      <script async src="https://www.googletagmanager.com/gtag/js?id=G-FICT123456"></script>
      <script>gtag('config', 'G-FICT123456'); gtag("config", "AW-123456789");
      fbq('init', '{PIXEL}'); fbq('track', 'PageView');
      _linkedin_partner_id = "1234567";
      (function(c,l,a,r,i,t,y){{}})(window, document, "clarity", "script", "ab12cd34ef");</script>
      <p>Write G-SPOT123 or GTM-NOTATAG to us</p>"""
    assert written(page) == {
        "gtm": ["GTM-FICT123"],
        "meta": [PIXEL],
        "ga4": ["G-FICT123456"],
        "ads": ["AW-123456789"],
        "clarity": ["ab12cd34ef"],
        "linkedin": ["1234567"],
    }
    # A page built by a framework holds the same code as text inside text.
    assert written('"children":"fbq(\\"init\\", \\"' + PIXEL + '\\")"') == {"meta": [PIXEL]}


CONTAINER = (
    '{"function":"__googtag","vtp_tagId":"G-FICT123456"},'
    '{"function":"__awct","vtp_enableConversionLinker":true,"vtp_conversionId":"123456789"},'
    '{"function":"__bzi","vtp_partnerId":"1234567","vtp_conversionId":"76543210"},'
    '{"function":"__html","vtp_html":"\\u003Cscript\\u003Efbq(\\"init\\",\\"' + PIXEL + '\\")"}'
    '{"container":"GTM-FICT123"}'
)


def test_the_tags_a_container_carries() -> None:
    assert written(CONTAINER, carried=True) == {
        "meta": [PIXEL],
        "ga4": ["G-FICT123456"],
        "ads": ["AW-123456789"],
        "linkedin": ["1234567"],
    }


def test_a_page_made_to_be_slow_is_read_quickly() -> None:
    started = time.monotonic()
    for piece in ("fbq(  ", "fbq('init' ,", '__awct"', '"clarity" , "script" , ', "\\x22", "id=G-"):
        written(piece * (1_000_000 // len(piece)), carried=True)
    assert time.monotonic() - started < 10


def _look(
    html: str, tags: dict[str, str], *, policy: str = "", gtm: int = 200, clarity: int = 200
) -> tuple[TagLook, list[str]]:
    asked: list[str] = []

    def reply(request: httpx.Request) -> httpx.Response:
        host = request.headers["host"]
        asked.append(f"{host}{request.url.path}")
        if host == "www.googletagmanager.com":
            return httpx.Response(gtm, text=CONTAINER if gtm == 200 else "Not Found")
        if host == "www.clarity.ms":
            return httpx.Response(clarity)
        headers = {"content-security-policy": policy} if policy else {}
        return httpx.Response(200, headers=headers, stream=Sent(html.encode()))

    async def resolve(host: str, port: int) -> list[str]:
        return ["93.184.216.34"]

    async def go() -> TagLook:
        async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
            return await look(
                f"https://{HOST}/book",
                key=KEY,
                script_url=SCRIPT,
                tags=tags,
                client=client,
                resolve=resolve,
            )

    return asyncio.run(go()), asked


def test_a_look_names_the_tags_on_the_page_and_in_its_container() -> None:
    found, asked = _look(f"<head>{LINE}{GTM_PAGE}</head>", {"google_analytics": "G-FICT123456"})
    assert (found.state, found.host, found.page) == ("found", HOST, f"https://{HOST}/book")
    assert {(item.kind, item.place) for item in found.found} == {
        ("gtm", "page"),
        ("ga4", "manager"),
        ("ads", "manager"),
        ("meta", "manager"),
        ("linkedin", "manager"),
    }
    assert asked == [f"{HOST}/book", "www.googletagmanager.com/gtm.js"]
    assert (found.blocked, found.unknown) == ((), ())


def test_a_last_page_that_is_gone_falls_back_to_the_home_page() -> None:
    asked: list[str] = []

    def reply(request: httpx.Request) -> httpx.Response:
        asked.append(f"{request.headers['host']}{request.url.path}")
        if request.url.path == "/":
            return httpx.Response(200, stream=Sent(f"<head>{LINE}</head>".encode()))
        return httpx.Response(404)

    async def resolve(host: str, port: int) -> list[str]:
        return ["93.184.216.34"]

    async def go(address: str) -> TagLook:
        async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
            return await look(
                address, key=KEY, script_url=SCRIPT, tags={}, client=client, resolve=resolve
            )

    found = asyncio.run(go(f"https://www.{HOST}/old-offer"))
    assert (found.state, found.page) == ("found", f"https://www.{HOST}/")
    assert asked == [f"www.{HOST}/old-offer", f"www.{HOST}/"]


def test_a_line_that_sits_in_tag_manager_is_found(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(globals(), "CONTAINER", CONTAINER + LINE)
    assert _look(f"<head>{GTM_PAGE}</head>", {})[0].state == "found"
    assert _look("<head></head>", {})[0].state == "no_line"


def test_a_page_without_tags_asks_no_platform() -> None:
    found, asked = _look(f"<head>{LINE}</head>", {"meta_pixel": PIXEL})
    assert (found.found, asked) == ((), [f"{HOST}/book"])


def test_an_id_the_platform_does_not_know() -> None:
    tags = {"google_tag_manager": "GTM-FICT123", "clarity": "ab12cd34ef"}
    found, _ = _look(LINE, tags, gtm=404, clarity=204)
    assert found.unknown == ("gtm", "clarity")
    # An answer that says nothing about the ID accuses nobody.
    found, _ = _look(LINE, tags, gtm=500, clarity=500)
    assert found.unknown == ()


def test_a_sites_own_rule_that_stops_a_tag() -> None:
    tags = {"meta_pixel": PIXEL, "google_analytics": "G-FICT123456"}
    ours = "https://app.sx.example"
    rule = f"script-src 'self' {ours} https://www.googletagmanager.com; connect-src {ours}"
    assert _look(LINE, tags, policy=rule)[0].blocked == ("meta",)
    trusted = "script-src 'nonce-a' 'strict-dynamic'"
    assert _look(LINE, tags, policy=trusted)[0].blocked == ()


def test_each_address_may_say_and_look_only_so_often() -> None:
    rules = {rule.name: rule for rule in DEFAULT_RATE_LIMIT_RULES}
    assert rules["website-tags"].path.fullmatch("/v1/lead-desk/site/tags")
    assert rules["website-tags-look"].path.fullmatch(
        "/v1/lead-desk/websites/00000000-0000-4000-8000-000000000001/tags/look"
    )
