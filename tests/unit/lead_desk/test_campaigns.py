"""Campaigns: which ad a lead belongs to, what Google's numbers become, and when the page
may say what to stop and what to feed (lead_desk/ads_board, ad_advice, google_spend)."""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any

import pytest

from ac_platform.lead_desk import ad_advice
from ac_platform.lead_desk.ad_advice import Row, advise
from ac_platform.lead_desk.ads_board import Names, Spent, place
from ac_platform.lead_desk.connectors import google_spend

NAMES = Names.of(
    [
        Spent("meta", "120000000000001", "3 BHK enquiries", "INR", 100),
        Spent("google", "777", "Brand search", "INR", 100),
    ]
)


@pytest.mark.parametrize(
    ("source", "parts", "expected"),
    [
        ("meta", {"meta": {"campaign_id": "120000000000001"}}, ("meta", "120000000000001")),
        ("meta", {"meta": {"campaign_name": "3 bhk  Enquiries"}}, ("meta", "120000000000001")),
        ("meta", {}, ("meta", None)),
        ("webhook", {"google": {"campaign_id": 777}}, ("google", "777")),
        ("webhook", {"google": {"form_id": 1}}, ("google", None)),
        ("webhook", {"visit": {"gclid": "x" * 20, "utm_campaign": "777"}}, ("google", "777")),
        ("webhook", {"visit": {"gbraid": "x" * 20}}, ("google", None)),
        # Google puts its campaign's own number on every ad link.
        ("webhook", {"visit": {"gclid": "x" * 20, "gad_campaignid": "777"}}, ("google", "777")),
        ("webhook", {"visit": {"gad_campaignid": "888"}}, ("google", None)),
        (
            "webhook",
            {"visit": {"fbclid": "x", "utm_campaign": "3 BHK enquiries"}},
            ("meta", "120000000000001"),
        ),
        ("webhook", {"visit": {"utm_source": "instagram", "utm_medium": "paid"}}, ("meta", None)),
        # Facebook puts its id on every link, paid or not: not an ad by itself.
        ("webhook", {"visit": {"fbclid": "x"}}, None),
        ("webhook", {"visit": {"utm_source": "google", "utm_medium": "organic"}}, None),
        ("webhook", {"visit": {"utm_source": "newsletter"}}, None),
        ("manual", {}, None),
    ],
)
def test_a_lead_belongs_to_the_ad_that_brought_it(
    source: str, parts: dict[str, Any], expected: Any
) -> None:
    assert (
        place(
            source,
            meta_part=parts.get("meta"),
            google_part=parts.get("google"),
            attribution=parts.get("visit"),
            names=NAMES,
        )
        == expected
    )


def row(key: str, spend: float, leads: int, good: int, platform: str = "", **more: int) -> Row:
    return Row(key, spend, leads, good, more.get("sales", 0), more.get("worked", leads), platform)


def test_nothing_is_said_before_the_numbers_can_carry_it() -> None:
    assert advise([]).kind == "nothing"
    early = advise([row("a", 5000, 12, 3), row("b", 5000, 9, 1)])
    assert (early.kind, early.good, early.needed) == ("early", 4, 6)
    # Untouched leads can't be good yet, so most of them must have been called.
    waiting = advise([row("a", 5000, 50, 12, worked=10), row("b", 5000, 50, 12, worked=10)])
    assert (waiting.kind, waiting.untouched) == ("waiting", 80)
    assert advise([row("a", 5000, 40, 0), row("b", 5000, 5, 0)]).kind == "none_good"
    assert advise([row("a", 5000, 40, 20)]).kind == "one"
    # Ten against eight for the same money is chance, not a difference.
    assert advise([row("a", 5000, 40, 10), row("b", 5000, 40, 8)]).kind == "even"


def test_the_weak_one_is_stopped_and_the_strong_one_fed() -> None:
    found = advise([row("weak", 9000, 60, 2), row("strong", 6000, 60, 24), row("ok", 3000, 20, 6)])
    assert (found.kind, found.stop, found.feed) == ("choose", "weak", "strong")


def test_a_campaign_that_sells_is_never_stopped() -> None:
    found = advise([row("seller", 9000, 60, 4, sales=6), row("strong", 6000, 60, 24, sales=3)])
    assert found.stop is None and found.feed == "strong"


def test_a_campaign_whose_own_leads_wait_is_not_blamed() -> None:
    found = advise([row("waits", 9000, 20, 1, worked=5), row("strong", 6000, 60, 24)])
    assert found.stop is None


def test_what_we_cannot_see_is_never_held_against_a_campaign() -> None:
    ads = [row("weak", 9000, 60, 2, "google"), row("strong", 6000, 60, 24, "meta")]
    assert advise(ads).stop == "weak"
    # Twenty good leads came from Google without a campaign's name: they may be its own.
    nameless = [row("google", 0, 30, 20, "google"), row("meta", 0, 0, 0, "meta")]
    found = advise(ads, nameless)
    assert found.stop is None and (found.leads, found.good) == (150, 46)
    # Without a name on Meta's side they change nothing for Google's campaign.
    assert advise(ads, [row("meta", 0, 4, 1, "meta")]).stop == "weak"
    # Money and no lead at all: its people may call or write, so it is not called bad.
    unseen = advise([row("calls", 9000, 0, 0, "google"), row("strong", 6000, 60, 24, "meta")])
    assert unseen.stop is None and unseen.feed == "strong"
    # A platform that spent nothing here lends no leads to the sum.
    assert advise([row("a", 5000, 40, 20, "meta")], nameless).good == 20


def test_the_chances_add_up() -> None:
    assert ad_advice.at_most(10, 10, 0.3) == pytest.approx(1)
    assert ad_advice.at_least(0, 10, 0.3) == 1
    assert ad_advice.at_most(3, 10, 0.5) + ad_advice.at_least(4, 10, 0.5) == pytest.approx(1)
    assert ad_advice.at_most(0, 2, 0.5) == pytest.approx(0.25)


def test_a_big_company_is_compared_too() -> None:
    # Thousands of good leads: the sums stay finite and the answer the same.
    assert ad_advice.at_most(2500, 5000, 0.5) == pytest.approx(0.5, abs=0.01)
    found = advise([row("weak", 900_000, 9000, 900), row("strong", 600_000, 6000, 3100)])
    assert (found.kind, found.stop, found.feed) == ("choose", "weak", "strong")


def google_row(campaign: Any, day: str, micros: Any, clicks: Any = "4", name: str = "A") -> Any:
    return {
        "campaign": {"id": campaign, "name": name},
        "segments": {"date": day},
        "metrics": {"costMicros": micros, "clicks": clicks},
        "customer": {"currencyCode": "INR"},
    }


NOW = datetime(2026, 12, 26, 6, tzinfo=UTC)


def test_googles_rows_become_money_per_campaign_and_day() -> None:
    kept = google_spend.packed(
        [
            google_row("11", "2026-12-25", "1500000000"),
            google_row("11", "2026-12-24", "500500000"),
            google_row("22", "2026-12-01", "90000000", name="Old"),
            google_row("not-a-number", "2026-12-25", "1"),
            google_row("33", "yesterday", "1"),
        ],
        now=NOW,
    )
    assert kept["currency"] == "INR" and set(kept["campaigns"]) == {"11", "22"}
    week = google_spend.read(
        {google_spend.KEY: kept}, start=date(2026, 12, 20), end=date(2026, 12, 26)
    )
    assert [(item.campaign_id, item.cost, item.clicks) for item in week.campaigns] == [
        ("11", 2000.5, 8)
    ]
    assert week.at == NOW and google_spend.read({}, start=NOW.date(), end=NOW.date()).at is None


def test_a_very_big_account_keeps_its_total() -> None:
    kept = google_spend.packed(
        [google_row(str(n), "2026-12-25", str(n * 1_000_000)) for n in range(1, 101)], now=NOW
    )
    assert len(kept["campaigns"]) == google_spend.MAX_CAMPAIGNS + 1
    day = google_spend.read(
        {google_spend.KEY: kept}, start=NOW.date().replace(day=1), end=NOW.date()
    )
    assert sum(item.cost for item in day.campaigns) == sum(range(1, 101))
