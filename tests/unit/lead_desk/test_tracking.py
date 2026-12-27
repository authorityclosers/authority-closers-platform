"""Is tracking working? The plain fault and its repair, from what really happened
(lead_desk/tracking), and what the script's pixel news becomes (lead_desk/websites)."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from urllib.parse import parse_qs
from uuid import uuid4

import httpx
import pytest

from ac_platform.lead_desk import tracking, websites
from ac_platform.lead_desk.connectors import meta, meta_capi
from ac_platform.lead_desk.journey import mapping
from ac_platform.lead_desk.journey.providers import meta as meta_sender
from ac_platform.lead_desk.store import DeskError

NOW = datetime(2026, 12, 26, 6, tzinfo=UTC)
PIXEL, OTHER = "123456789012345", "555555555555555"
HOST = "clinic.example.com"


def site(**more: Any) -> Any:
    values = {"id": uuid4(), "host": HOST, "last_seen_at": NOW, "last_lead_at": None, **more}
    return SimpleNamespace(**values)


def config(pixel: str | None = PIXEL, *, news: Any = None, tags: Any = None) -> dict[str, Any]:
    website: dict[str, Any] = {"pixels": {HOST: news} if news else {}, "tags": tags or {}}
    return {"website": {**website, **({"pixel": pixel} if pixel else {})}}


def pixel(given: dict[str, Any], sites: Any, dataset: str | None = None, **heard: Any) -> Any:
    return tracking.pixel_row(given, sites, dataset=dataset, heard=heard, now=NOW)


def ago(**delta: Any) -> int:
    return int((NOW - timedelta(**delta)).timestamp())


def test_a_pixel_works_when_a_page_said_so() -> None:
    row = pixel(config(news={"ours": ago(minutes=5)}), [site()])
    assert (row.state, row.seen_by, row.fault) == ("working", "your website", None)
    assert row.test and row.test.value == f"https://{HOST}/?sx_check=1"
    row = pixel(config(news={"ours": ago(hours=5)}), [site()], **{PIXEL: {"fired": ago(minutes=1)}})
    assert row.seen_by == "your website and Meta" and row.last_at == NOW - timedelta(minutes=1)


def test_a_pixel_says_what_is_missing() -> None:
    off = pixel(config(None), [site()])
    assert (off.state, off.repair.kind) == ("off", "pixel")
    nowhere = pixel(config(), [])
    assert (nowhere.state, nowhere.repair.href) == ("fault", tracking.WEBSITES)
    assert pixel(config(), [site()]).state == "quiet"
    banner = pixel(config(news={"waits": ago(hours=1)}), [site()])
    assert banner.state == "quiet" and "cookie banner" in banner.words
    blocked = pixel(config(news={"blocked": ago(hours=1)}), [site()])
    assert blocked.state == "fault" and "ad blocker" in blocked.fault
    # One visitor's ad blocker is nothing while other visitors are seen.
    mixed = pixel(config(news={"blocked": ago(hours=1), "ours": ago(hours=2)}), [site()])
    assert mixed.state == "working"
    silent = pixel(config(news={"ours": ago(days=5)}), [site()])
    assert silent.state == "fault" and "hasn't started" in silent.words


def test_two_pixels_for_one_company_are_a_fault_with_one_button() -> None:
    row = pixel(config(news={"ours": ago(hours=1)}), [site()], dataset=OTHER)
    assert row.state == "fault" and (row.repair.kind, row.repair.value) == ("use_pixel", OTHER)
    # The page runs its own, and the company's leads go somewhere else: the leads move.
    own = config(None, news={"own": ago(hours=1), "id": PIXEL})
    row = pixel(own, [site()], dataset=OTHER)
    assert row.state == "fault" and row.repair.href == tracking.STAGES
    assert pixel(own, [site()], dataset=PIXEL).state == "working"


def test_a_pixel_taken_off_the_page_is_not_held_against_it() -> None:
    # The page ran its own until 20 days ago; since then the company's runs there.
    since = {"own": ago(days=20), "id": OTHER, "ours": ago(hours=1)}
    for dataset in (None, PIXEL):
        row = pixel(config(news=since), [site()], dataset=dataset)
        assert (row.state, row.repair) == ("working", None)
    # Both seen these days: some pages still run their own.
    both = pixel(config(news={**since, "own": ago(days=1)}), [site()], dataset=PIXEL)
    assert both.state == "fault" and "runs Pixel" in both.words
    # Visits come and none shows it any more: that is said, not "send your leads there".
    silent = pixel(config(None, news={"own": ago(days=20), "id": OTHER}), [site()], dataset=PIXEL)
    assert silent.state == "fault" and "hasn't started" in silent.words
    assert silent.repair is None


def test_a_website_that_went_silent_is_a_fault() -> None:
    assert tracking.website_row([], now=NOW).state == "off"
    assert tracking.website_row([site(last_seen_at=None)], now=NOW).state == "fault"
    assert tracking.website_row([site()], now=NOW).state == "quiet"
    old = tracking.website_row([site(last_seen_at=NOW - timedelta(days=9))], now=NOW)
    assert old.state == "fault" and "9 days" in old.words
    good = tracking.website_row([site(last_lead_at=NOW - timedelta(hours=3))], now=NOW)
    assert good.state == "working" and "3 hours ago" in good.words


def test_googles_refusals_have_plain_words() -> None:
    assert "another Google Ads account" in tracking.refusal(
        "google_invalid_operating_account_for_click"
    )
    assert tracking.refusal("google_some_new_reason") == "Google's answer: some new reason."


# ----- the test event -------------------------------------------------------------------


ENV = {
    "AC_META_APP_ID": "1234567890",
    "AC_META_APP_SECRET": "app-secret",
    "AC_META_LOGIN_CONFIG_ID": "987654321",
    "AC_META_WEBHOOK_VERIFY_TOKEN": "verify-me",
    "AC_LEAD_DESK_TOKEN_KEY": "a2tra2tra2tra2tra2tra2tra2tra2tra2tra2tra2s=",
}


def test_metas_test_goes_only_with_a_code_and_is_never_called_a_lead(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(meta_capi, "connection_token", lambda *args: "token-1")
    seen: list[Any] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, parse_qs(request.content.decode())))
        return httpx.Response(200, json={"events_received": 1, "fbtrace_id": "t"})

    settings = {mapping.KEY: {"providers": {"meta": {"on": True, "destination": {"id": PIXEL}}}}}

    async def send(code: str) -> dict[str, Any]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await tracking.test_meta(client, settings, uuid4(), code, NOW)

    for wrong in ("", "hello world", "<script>"):
        with pytest.raises(DeskError):
            asyncio.run(send(wrong))
    assert seen == []
    said = asyncio.run(send("TEST12345"))
    assert said["ok"] is True and tracking.TEST_EVENT in said["words"]
    [(path, body)] = seen
    assert path.endswith(f"/{PIXEL}/events") and body["test_event_code"] == ["TEST12345"]
    [event] = json.loads(body["data"][0])
    assert event["event_name"] == "Sales XRay test"
    assert event["event_name"] not in ("Lead", "Purchase")
    # Nobody's details: the made-up address, hashed.
    assert "example.com" not in json.dumps(body)


def test_meta_says_when_it_last_heard_a_pixel(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith(PIXEL):
            return httpx.Response(200, json={"last_fired_time": "2026-12-26T05:00:00+0000"})
        return httpx.Response(403, json={"error": {"code": 10}})

    async def ask() -> Any:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await tracking.ask_meta(client, "token-1", [PIXEL, OTHER])

    assert meta.config() is not None
    assert asyncio.run(ask()) == {PIXEL: {"fired": ago(hours=1)}}


# ----- one pixel, one count -------------------------------------------------------------


def test_the_companys_pixel_reaches_every_site_and_a_sites_own_stays() -> None:
    given = config(tags={"other.example.com": {"meta_pixel": OTHER, "ga4": "G-ABCDEF1234"}})
    assert websites.live_tags(given, HOST) == {"meta_pixel": PIXEL}
    assert websites.live_tags(given, "other.example.com")["meta_pixel"] == OTHER
    assert websites.company_pixel(config("<script>")) is None
    assert websites.live_tags({}, HOST) == {}


def test_another_pixel_starts_without_the_news_of_the_one_before() -> None:
    def changed(news: Any, to: str | None) -> dict[str, Any]:
        before = config(news=news)
        website = {**before["website"], "pixel": to}
        websites._forget_changed(before, website)
        return {"website": website}

    ran = {"ours": ago(minutes=5), "waits": ago(hours=1)}
    assert pixel(changed(ran, PIXEL), [site()]).state == "working"
    assert changed(ran, PIXEL)["website"]["pixels"][HOST] == ran
    row = pixel(changed(ran, OTHER), [site()])
    assert (row.state, row.words[:6]) == ("quiet", "Ready.")
    # What the page's own Pixel did still holds while it runs, and that it told of leads.
    own = {"own": ago(hours=1), "id": OTHER, "leads": ago(hours=1)}
    assert changed({**own, **ran}, OTHER)["website"]["pixels"][HOST] == own
    old = {**own, "own": ago(days=9)}
    assert changed({**old, **ran}, OTHER)["website"]["pixels"][HOST] == {"leads": own["leads"]}


def test_only_well_formed_pixel_news_is_kept() -> None:
    assert websites.pixel_news({"s": "own", "id": PIXEL}) == websites.PixelNews("own", PIXEL)
    assert websites.pixel_news({"s": "ours", "id": "<b>"}) == websites.PixelNews("ours", None)
    assert websites.pixel_news({"s": "own", "l": 1}) == websites.PixelNews("own", None, True)
    assert websites.pixel_news({"s": "ours", "l": 1}) == websites.PixelNews("ours", None)
    for wrong in (None, "ours", {"s": "hacked"}, {}, {"s": ["ours"]}):
        assert websites.pixel_news(wrong) is None


def test_a_pixel_that_tells_of_leads_is_believed_for_a_month() -> None:
    now = int(datetime.now(UTC).timestamp())
    assert not websites.own_pixel_counts(config(None, news={"own": now}), HOST)
    assert websites.own_pixel_counts(config(None, news={"own": now, "leads": now - 60}), HOST)
    assert not websites.own_pixel_counts(config(None, news={"leads": now - 40 * 86_400}), HOST)
    for wrong in (None, {}, {"website": None}, {"website": {"pixels": {HOST: "x"}}}):
        assert not websites.own_pixel_counts(wrong, HOST)


@pytest.mark.parametrize(
    ("website", "counts"),
    [
        # Our own pixel shares its event id: Meta sees one lead, told twice.
        ({"event_id": "0b9a2b0e-3b0e-4b7e-9b0e-0b9a2b0e3b0e"}, True),
        # The page's own pixel already told the same dataset, without an id to share.
        ({"pixel": "own", "pixel_id": PIXEL}, False),
        ({"pixel": "own"}, False),
        # An id beside it is what another tag of ours was told, Meta was not.
        (
            {
                "pixel": "own",
                "pixel_id": PIXEL,
                "event_id": "0b9a2b0e-3b0e-4b7e-9b0e-0b9a2b0e3b0e",
            },
            False,
        ),
        # It tells another dataset: ours has heard nothing yet.
        ({"pixel": "own", "pixel_id": OTHER}, True),
    ],
)
def test_the_first_lead_is_told_to_meta_once(website: dict[str, Any], counts: bool) -> None:
    lead: Any = SimpleNamespace(
        id=uuid4(),
        source="webhook",
        source_ref=None,
        email="asha@example.com",
        phone="+919876500041",
        payload={
            "website": {"host": HOST, **website},
            "attribution": {"fbp": "fb.1.1730280000000.1234567890"},
        },
        created_at=NOW,
    )
    who = meta_sender.identity(lead)
    assert who is not None
    settings = SimpleNamespace(destination_id=PIXEL)
    first = meta_sender.body(who, event_name="Lead", at=NOW, settings=settings)
    assert (first is not None) is counts
    # Later stages are ours alone, so they always go.
    assert meta_sender.body(who, event_name="Booked", at=NOW, settings=settings) is not None
