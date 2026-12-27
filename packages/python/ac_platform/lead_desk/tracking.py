"""Is tracking working? One line each for the Pixel, the website, the lead forms, Meta's
Conversions API and Google: the last event, who saw it, and one plain fault with its repair.

Everything shown comes from something that happened: a page that told us its Pixel runs, a
lead that arrived, a platform's own answer. ``check`` asks Meta when it last heard each
Pixel and Google for its newest leads. ``send_test`` sends only marked tests:

- **Conversions API**: one event named ``TEST_EVENT`` with the code from Meta's own "Test
  events" screen; without a code nothing is sent. The name matters: Meta counts test events
  too, so it is never called "Lead" or a stage's name.
- **Google** has no test events: its check (``validateOnly``) reads an event and drops it.
- **Website and lead forms**: the test leads that exist already, kept out of every number.

What was asked and answered last is kept in the Lead Desk settings under ``tracking``.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any, Final, Literal
from uuid import uuid4

import httpx
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel
from sqlalchemy import func, select

from ac_platform.lead_desk import ads_board, connected_apps, websites
from ac_platform.lead_desk.connectors import google_ads_api, meta, meta_capi
from ac_platform.lead_desk.journey import engine, mapping
from ac_platform.lead_desk.journey.http import waiting_words
from ac_platform.lead_desk.journey.providers import google_ads as google_sender
from ac_platform.lead_desk.journey.providers import sha256
from ac_platform.lead_desk.models import LeadConversion, LeadDeskSettings, LeadSite, LeadSource
from ac_platform.lead_desk.store import DeskError, LeadDesk

KEY: Final[str] = "tracking"
TEST_EVENT: Final[str] = "Sales XRay test"
TEST_CODE: Final[re.Pattern[str]] = meta_capi.TEST_CODE
QUIET: Final[timedelta] = timedelta(days=3)  # a website with no visit for this long
PIXEL_LATE: Final[timedelta] = timedelta(days=2)
RECENT: Final[timedelta] = timedelta(days=7)
MAX_PIXELS: Final[int] = 5

RowKey = Literal["pixel", "website", "forms", "conversions", "google"]


class _View(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class Repair(_View):
    """What puts a fault right: a page to open, or something done from here."""

    kind: Literal["open", "pixel", "use_pixel", "google", "meta"]
    label: str
    href: str | None = None
    value: str | None = None


class TestOffer(_View):
    kind: Literal["open_site", "website", "forms", "conversions", "google"]
    label: str
    value: str | None = None  # the page to open, or the site's id
    code: str | None = None  # Meta's test code used last
    note: str  # what the test does, so nobody fears it


class Tested(_View):
    at: datetime
    ok: bool
    words: str


class Row(_View):
    key: RowKey
    name: str
    # working; fault: something is wrong; quiet: nothing wrong, nothing seen yet; off.
    state: Literal["working", "fault", "quiet", "off"]
    words: str
    last_at: datetime | None = None
    seen_by: str | None = None
    fault: str | None = None
    repair: Repair | None = None
    test: TestOffer | None = None
    tested: Tested | None = None


class Tracking(_View):
    rows: list[Row]
    pixel: str | None  # the company's one Pixel ID
    dataset: str | None  # where Meta hears the stages
    dataset_name: str | None
    sites: int
    meta_connected: bool
    checked_at: datetime | None


def _epoch(value: object) -> datetime | None:
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return datetime.fromtimestamp(value, UTC)
    return None


def _box(config: Mapping[str, Any]) -> dict[str, Any]:
    value = config.get(KEY)
    return dict(value) if isinstance(value, Mapping) else {}


def _tested(box: Mapping[str, Any], key: str) -> Tested | None:
    value = (box.get("tests") or {}).get(key)
    if not isinstance(value, Mapping):
        return None
    at = _epoch(value.get("at"))
    if at is None:
        return None
    return Tested(at=at, ok=value.get("ok") is True, words=str(value.get("words") or "")[:300])


def short(pixel: str) -> str:
    """A Pixel ID as people compare it: its last four digits."""
    return f"…{pixel[-4:]}"


# ----- the Pixel ------------------------------------------------------------------------

STAGES: Final[str] = "/settings/stages"
WEBSITES: Final[str] = "/settings/sources"


def _runs_its_own(said: Mapping[str, Any]) -> bool:
    """Whether a page of this site still runs a Pixel of its own. Ours never starts beside
    one, so ours seen running there for days since means that one was taken off."""
    own, ours = _epoch(said.get("own")), _epoch(said.get("ours"))
    return own is not None and (ours is None or ours - own <= PIXEL_LATE)


def without_ours(said: Mapping[str, Any]) -> dict[str, Any]:
    """What a site's visits said once our Pixel there is another one: of the page's own, what
    still holds; that it told Meta of leads stays, so no lead is told twice."""
    left = ("own", "id", "leads") if _runs_its_own(said) else ("leads",)
    return {name: said[name] for name in left if name in said}


def pixel_row(
    source_config: Mapping[str, Any],
    sites: list[LeadSite],
    *,
    dataset: str | None,
    heard: Mapping[str, Any],
    now: datetime,
) -> Row:
    """The Pixel on the company's own sites, by what their pages said (``sx.js``)."""

    def row(state: Literal["working", "fault", "quiet", "off"], words: str, **more: Any) -> Row:
        return Row(key="pixel", name="Meta Pixel", state=state, words=words, **more)

    company = websites.company_pixel(source_config)
    news = (source_config.get("website") or {}).get("pixels") or {}
    used: dict[str, str] = {}
    for site in sites:
        pixel = websites.live_tags(source_config, site.host).get("meta_pixel")
        if pixel:
            used[site.host] = pixel
    own = {
        site.host: dict(news[site.host])
        for site in sites
        if isinstance(news.get(site.host), Mapping) and _runs_its_own(news[site.host])
    }
    if not company and not used and not own:
        return row(
            "off",
            "Your website doesn't tell Meta who visits.",
            repair=Repair(kind="pixel", label="Add your Pixel"),
        )
    if not sites:
        return row(
            "fault",
            f"Pixel {short(company or '')} is ready.",
            fault="No website has our line yet, so the Pixel has nowhere to run.",
            repair=Repair(kind="open", label="Connect your website", href=WEBSITES),
        )
    runs: list[tuple[datetime, str]] = []
    waits: datetime | None = None
    blocked: datetime | None = None
    for site in sites:
        said = news.get(site.host)
        if not isinstance(said, Mapping):
            continue
        for state in ("ours", "own"):
            at = _epoch(said.get(state))
            if at:
                runs.append((at, site.host))
        waits = max(filter(None, (waits, _epoch(said.get("waits")))), default=None)
        blocked = max(filter(None, (blocked, _epoch(said.get("blocked")))), default=None)
    last, host = max(runs, default=(None, ""))
    ids = set(used.values()) | {str(said["id"]) for said in own.values() if said.get("id")}
    meta_at = max(
        filter(None, (_epoch((heard.get(pixel) or {}).get("fired")) for pixel in ids)),
        default=None,
    )
    seen = " and ".join([*(["your website"] if last else []), *(["Meta"] if meta_at else [])])
    facts = {
        "last_at": max(filter(None, (last, meta_at)), default=None),
        "seen_by": seen or None,
        "test": TestOffer(
            kind="open_site",
            label="Open my website",
            value=f"https://{host or next(iter(used), sites[0].host)}/?sx_check=1",
            note="Your page opens and says at the bottom whether the Pixel started.",
        ),
    }
    # Visits come, and none has shown the page's own Pixel for days: it may be off by now.
    gone = {
        site.host
        for site in sites
        if site.host in own
        and site.last_seen_at
        and site.last_seen_at - (_epoch(own[site.host].get("own")) or now) > PIXEL_LATE
    }
    # The page's own Pixel and the place Meta hears the stages must be one: Meta joins a
    # visit to a customer only inside one of them.
    for site_host, said in own.items():
        theirs, mine = said.get("id"), dataset or used.get(site_host)
        if theirs and mine and theirs != mine and site_host not in gone:
            return row(
                "fault",
                f"{site_host} runs Pixel {short(str(theirs))}, your leads go to {short(mine)}.",
                fault="Meta can't join a visit to its lead, and can count one lead twice.",
                repair=Repair(
                    kind="open", label=f"Send my leads to {short(str(theirs))}", href=STAGES
                )
                if dataset
                else Repair(kind="use_pixel", label=f"Use {short(str(theirs))}", value=str(theirs)),
                **facts,
            )
    apart = next(
        (pixel for name, pixel in used.items() if name not in own and dataset not in (None, pixel)),
        None,
    )
    if apart and dataset:
        return row(
            "fault",
            f"Your website uses Pixel {short(apart)}, your leads go to {short(dataset)}.",
            fault="Meta can't join a visit to its lead, and can count one lead twice.",
            repair=Repair(kind="use_pixel", label=f"Use {short(dataset)} for both", value=dataset),
            **facts,
        )
    visited = max(filter(None, (site.last_seen_at for site in sites)), default=None)
    if last is None:
        if waits:
            return row("quiet", "It waits for a visitor to say yes to your cookie banner.", **facts)
        if blocked:
            return row(
                "fault",
                "Meta's Pixel file didn't load in the last visitor's browser.",
                fault="An ad blocker can do that. Open your website in another browser to be sure.",
                **facts,
            )
        return row("quiet", "Ready. It starts with the next visit to your website.", **facts)
    if visited and visited - last > PIXEL_LATE and now - last > PIXEL_LATE:
        return row(
            "fault",
            f"Visits come to {host}, but the Pixel hasn't started for some days.",
            fault="Something on the page stops it: a cookie banner or a change to the page.",
            **facts,
        )
    return row("working", f"Runs on {host}.", **facts)


# ----- the website ----------------------------------------------------------------------


def website_row(sites: list[LeadSite], *, now: datetime) -> Row:
    def row(state: Literal["working", "fault", "quiet", "off"], words: str, **more: Any) -> Row:
        return Row(key="website", name="Website", state=state, words=words, **more)

    connect = Repair(kind="open", label="Connect your website", href=WEBSITES)
    if not sites:
        return row("off", "Forms on your website don't bring leads here yet.", repair=connect)
    newest = max(sites, key=lambda site: site.last_seen_at or datetime.min.replace(tzinfo=UTC))
    lead_at = max(filter(None, (site.last_lead_at for site in sites)), default=None)
    offer = TestOffer(
        kind="website",
        label="Send a test",
        value=str(newest.id),
        note="A made-up lead arrives under Test leads. It counts nowhere.",
    )
    if newest.last_seen_at is None:
        return row(
            "fault",
            f"{newest.host} is added, no visit seen yet.",
            fault="Our line isn't on the page, or nobody has opened it since.",
            repair=Repair(kind="open", label="See how to add it", href=WEBSITES),
            test=offer,
        )
    facts = {"last_at": newest.last_seen_at, "seen_by": "Sales XRay", "test": offer}
    if now - newest.last_seen_at > QUIET:
        return row(
            "fault",
            f"No visit to {newest.host} seen for {(now - newest.last_seen_at).days} days.",
            fault="Our line may have left the page with a change to the site.",
            repair=Repair(kind="open", label="Check my website", href=WEBSITES),
            **facts,
        )
    words = (
        f"{newest.host} is seen. The last lead came {ago(lead_at, now)}."
        if lead_at
        else f"{newest.host} is seen. No form has been sent yet."
    )
    return row("working" if lead_at else "quiet", words, **facts)


def ago(at: datetime, now: datetime) -> str:
    minutes = max(0, int((now - at).total_seconds() // 60))
    if minutes < 2:
        return "just now"
    if minutes < 60:
        return f"{minutes} minutes ago"
    hours = minutes // 60
    if hours < 48:
        return f"{hours} hour{'s' if hours > 1 else ''} ago"
    return f"{hours // 24} days ago"


# ----- the lead forms -------------------------------------------------------------------

SOURCES: Final[str] = "/settings/sources"


async def forms_row(desk: LeadDesk) -> Row:
    pages = await connected_apps._meta_leads(desk.db, desk.tenant_id)
    google = await connected_apps._google(desk.db, desk.tenant_id)
    on = [name for name, app in (("Meta", pages), ("Google", google)) if app.connections]
    live = [
        name
        for name, app in (("Meta", pages), ("Google", google))
        if any(item.state != "off" for item in app.connections)
    ]

    def row(state: Literal["working", "fault", "quiet", "off"], words: str, **more: Any) -> Row:
        return Row(key="forms", name="Lead forms", state=state, words=words, **more)

    if not live:
        return row(
            "off",
            "Leads from your ads' own forms don't come here yet.",
            repair=Repair(kind="open", label="Connect a form", href=SOURCES),
        )
    found = [
        (app.last_event.at, name)
        for name, app in (("Meta", pages), ("Google", google))
        if app.last_event
    ]
    last, by = max(found, default=(None, None))
    facts: dict[str, Any] = {"last_at": last, "seen_by": f"{by}, then Sales XRay" if by else None}
    if await test_form(desk) is not None:
        facts["test"] = TestOffer(
            kind="forms",
            label="Send a test",
            note="Meta makes a test lead on your form. It arrives here within a minute.",
        )
    problem = pages.last_error
    if problem is not None:
        return row(
            "fault",
            f"{' and '.join(on)} connected.",
            fault=problem.words,
            repair=Repair(kind="open", label="Put it right", href=SOURCES),
            **facts,
        )
    if last is None:
        return row("quiet", f"{' and '.join(live)} connected. No lead yet.", **facts)
    return row("working", f"{by}'s forms bring leads in.", **facts)


async def test_form(desk: LeadDesk) -> tuple[str, str] | None:
    """A connected Page and one of its forms, for Meta's own test lead."""
    rows = (
        await desk.db.scalars(
            select(LeadSource)
            .where(
                LeadSource.tenant_id == desk.tenant_id,
                LeadSource.kind == "meta",
                LeadSource.active.is_(True),
            )
            .order_by(LeadSource.last_received_at.desc().nullslast(), LeadSource.created_at)
        )
    ).all()
    for source in rows:
        config = source.config or {}
        listed = config.get("form_list")
        forms = config.get("forms", "all")
        for item in listed if isinstance(listed, list) else []:
            form_id = str(item.get("id") or "") if isinstance(item, Mapping) else ""
            if form_id and (forms == "all" or form_id in {str(form) for form in forms or []}):
                return str(config.get("page_id") or ""), form_id
    return None


# ----- what goes back to the platforms --------------------------------------------------


async def _sent(desk: LeadDesk, provider: str) -> dict[str, Any]:
    """The newest events of one platform: taken, counted, refused and waiting. One sent
    as a test proves nothing about the real ones."""
    base = (
        LeadConversion.tenant_id == desk.tenant_id,
        LeadConversion.provider == provider,
        LeadConversion.test.is_(False),
    )
    taken, counted = (
        await desk.db.execute(
            select(
                func.max(LeadConversion.delivered_at),
                func.max(LeadConversion.delivered_at).filter(
                    LeadConversion.trace_id.like(f"{engine.COUNTED}%")
                ),
            ).where(*base)
        )
    ).one()
    newest = (
        await desk.db.execute(
            select(LeadConversion.status, LeadConversion.last_error_code)
            .where(*base, LeadConversion.created_at >= desk.now - RECENT)
            .order_by(LeadConversion.created_at.desc())
            .limit(20)
        )
    ).all()
    refused = [row.last_error_code for row in newest if row.status in ("rejected", "dead_letter")]
    waiting = [row.last_error_code for row in newest if row.status == "pending"]
    return {
        "taken": taken,
        "counted": counted,
        "waiting": next((code for code in waiting if code), None),
        # Only while nothing newer was taken: a refusal long repaired is no fault.
        "refused": refused[0]
        if refused and newest[0].status in ("rejected", "dead_letter")
        else None,
    }


async def conversions_row(desk: LeadDesk, config: Mapping[str, Any], box: Mapping[str, Any]) -> Row:
    saved = mapping.read(config, "meta")

    def row(state: Literal["working", "fault", "quiet", "off"], words: str, **more: Any) -> Row:
        return Row(
            key="conversions",
            name="Conversions API",
            state=state,
            words=words,
            tested=_tested(box, "conversions"),
            **more,
        )

    if meta.config() is None:
        return row("off", "Meta isn't set up here yet.")
    if not mapping.module("meta").connected(config, desk.tenant_id):
        return row(
            "off",
            "Meta doesn't hear which leads become customers.",
            repair=Repair(kind="meta", label="Continue with Meta"),
        )
    if not saved.ready:
        return row(
            "off",
            "Meta doesn't hear which leads become customers.",
            repair=Repair(kind="open", label="Send my stages to Meta", href=STAGES),
        )
    sent = await _sent(desk, "meta")
    code = box.get("code")
    facts: dict[str, Any] = {
        "last_at": sent["taken"],
        "seen_by": "Meta" if sent["taken"] else None,
        "test": TestOffer(
            kind="conversions",
            label="Send a test",
            code=code if isinstance(code, str) else None,
            note=f"One event named “{TEST_EVENT}”, with your test code. No real lead is in it.",
        ),
    }
    if sent["waiting"]:
        words = waiting_words("meta", sent["waiting"])
        if words:
            return row(
                "fault",
                "Your stages wait here.",
                fault=words,
                repair=Repair(kind="meta", label="Continue with Meta"),
                **facts,
            )
    if saved.test_code:
        return row(
            "fault",
            "Every stage still goes with a test code.",
            fault="Meta keeps showing them as tests. Take the code away when you're done.",
            repair=Repair(kind="open", label="Take the code away", href=STAGES),
            **facts,
        )
    if sent["refused"]:
        return row(
            "fault",
            "Meta refused the newest stage.",
            fault=f"Meta's answer: {sent['refused'].removeprefix('meta_')}. "
            "Open the stages to see which lead, and try it again.",
            repair=Repair(kind="open", label="See what was refused", href=STAGES),
            **facts,
        )
    if sent["taken"] is None:
        return row("quiet", "Ready. The next stage a lead reaches goes to Meta.", **facts)
    return row("working", "Meta took your newest lead stage.", **facts)


async def google_row(desk: LeadDesk, config: Mapping[str, Any], box: Mapping[str, Any]) -> Row:
    def row(state: Literal["working", "fault", "quiet", "off"], words: str, **more: Any) -> Row:
        return Row(
            key="google",
            name="Google Ads",
            state=state,
            words=words,
            tested=_tested(box, "google"),
            **more,
        )

    if google_ads_api.config() is None:
        return row("off", "Signing in with Google isn't here yet.")
    live = [source for source in await ads_board.google_sources(desk) if source.active]
    if not live:
        return row(
            "off",
            "Google doesn't hear which leads become customers.",
            repair=Repair(kind="google", label="Connect Google Ads"),
        )
    saved = mapping.read(config, "google_ads")
    chosen = next(
        (s for s in live if str((s.config or {}).get("customer_id")) == saved.destination_id), None
    )
    if (chosen or live[0]).config.get("sends") is not True:
        return row(
            "fault",
            "Leads come in, nothing goes back.",
            fault="Google wasn't asked, or wasn't allowed, to hear your lead stages.",
            repair=Repair(kind="google", label="Continue with Google"),
        )
    if not saved.ready or chosen is None:
        return row(
            "off",
            "Leads come in. Google doesn't hear which become customers.",
            repair=Repair(kind="google", label="Send my stages to Google", value="account"),
        )
    sent = await _sent(desk, "google_ads")
    facts: dict[str, Any] = {
        "last_at": sent["counted"] or sent["taken"],
        "seen_by": "Google" if sent["taken"] else None,
        "test": TestOffer(
            kind="google",
            label="Check with Google",
            note="Google reads one made-up event and throws it away. It counts nothing.",
        ),
    }
    if saved.test_code:
        return row(
            "fault",
            "Google only checks your stages now.",
            fault="It counts none of them. Pick your account once more to count them.",
            repair=Repair(kind="google", label="Count them", value="account"),
            **facts,
        )
    made_at = saved.extra.get(google_sender.MADE_AT)
    ready_at = _epoch(made_at + google_sender.NEW_ACTION) if isinstance(made_at, int) else None
    if ready_at and ready_at > desk.now and not sent["taken"]:
        hours = max(1, round((ready_at - desk.now).total_seconds() / 3600))
        return row(
            "quiet",
            f"Google gets your conversions ready. The first stage goes in about {hours} "
            f"hour{'s' if hours > 1 else ''}.",
            **facts,
        )
    if sent["waiting"]:
        words = waiting_words("google_ads", sent["waiting"])
        if words:
            again = "Continue with Google" in words
            asks = sent["waiting"] == "google_consent" or "off and on again" in words
            return row(
                "fault",
                "Your stages wait here.",
                fault=words,
                repair=Repair(kind="google", label="Continue with Google")
                if again
                else Repair(kind="google", label="Put it right", value="account")
                if asks
                else Repair(
                    kind="open",
                    label="Open Google Ads",
                    href="https://ads.google.com/aw/conversions",
                ),
                **facts,
            )
    if sent["refused"]:
        return row(
            "fault",
            "Google refused the newest stage.",
            fault=refusal(sent["refused"]),
            repair=Repair(kind="open", label="See what was refused", href=STAGES),
            **facts,
        )
    if sent["taken"] is None:
        return row("quiet", "Ready. The next good lead goes to Google.", **facts)
    if sent["counted"] is None:
        return row("working", "Google took your newest stage and is still working on it.", **facts)
    return row("working", "Google counted your lead stages.", **facts)


REFUSED: Final[dict[str, str]] = {
    "click_not_found": "The ad click behind this lead isn't in this Google Ads account.",
    "invalid_click": "The click behind this lead didn't come from a Google ad.",
    "invalid_operating_account_for_click": "The click belongs to another Google Ads account.",
    "expired_click": "The ad click was more than 90 days old.",
    "invalid_gclid": "The click id was cut short on the way. A redirect on your site can do that.",
    "operating_account_mismatch_for_ad_identifier": (
        "The click belongs to another Google Ads account."
    ),
    "invalid_gbraid": "The click id was cut short on the way. A redirect on your site can do that.",
    "invalid_wbraid": "The click id was cut short on the way. A redirect on your site can do that.",
    "user_id_not_found_for_gclid": "Google couldn't match this lead to its ad click.",
    "user_id_not_found": "Google couldn't match this lead's phone or email to anyone.",
    "conversion_precedes_click": "This lead's stage is older than its ad click.",
    "event_too_old": "The stage came too late: Google takes recent ones only.",
}


def refusal(code: str) -> str:
    short_code = code.removeprefix("google_")
    return REFUSED.get(short_code, f"Google's answer: {short_code.replace('_', ' ')}.")


# ----- the whole screen -----------------------------------------------------------------


async def _site_facts(desk: LeadDesk) -> tuple[LeadSource | None, list[LeadSite]]:
    source = await websites.SiteBook(desk, app_url="").source(create=False)
    sites = (
        await desk.db.scalars(
            select(LeadSite)
            .where(LeadSite.tenant_id == desk.tenant_id, LeadSite.status == "active")
            .order_by(LeadSite.created_at)
        )
    ).all()
    return source, [site for site in sites if not websites.is_test_host(site.host)]


async def read(desk: LeadDesk) -> Tracking:
    desk._require_manager()
    settings = await desk.db.get(LeadDeskSettings, desk.tenant_id)
    config = dict((settings.config if settings else None) or {})
    box = _box(config)
    source, sites = await _site_facts(desk)
    source_config = dict((source.config if source else None) or {})
    stages = mapping.read(config, "meta")
    dataset = stages.destination_id if stages.on else None
    heard = box.get("heard") if isinstance(box.get("heard"), Mapping) else {}
    return Tracking(
        rows=[
            pixel_row(source_config, sites, dataset=dataset, heard=heard or {}, now=desk.now),
            website_row(sites, now=desk.now),
            await forms_row(desk),
            await conversions_row(desk, config, box),
            await google_row(desk, config, box),
        ],
        pixel=websites.company_pixel(source_config),
        dataset=dataset,
        dataset_name=stages.destination_name if stages.on else None,
        sites=len(sites),
        meta_connected=meta.config() is not None
        and mapping.module("meta").connected(config, desk.tenant_id),
        checked_at=_epoch(box.get("checked_at")),
    )


async def keep(desk: LeadDesk, change: Mapping[str, Any]) -> None:
    """Add to what is kept under ``tracking``, under the settings row's lock."""
    row = await desk.db.get(
        LeadDeskSettings, desk.tenant_id, with_for_update=True, populate_existing=True
    )
    if row is None:
        row = LeadDeskSettings(
            tenant_id=desk.tenant_id,
            revision=1,
            config={},
            updated_by_person_id=None,
            updated_at=desk.now,
        )
        desk.db.add(row)
    box = _box(row.config or {})
    for name, value in change.items():
        before = box.get(name)
        box[name] = (
            {**before, **value}
            if isinstance(before, Mapping) and isinstance(value, dict)
            else value
        )
    row.config = {**(row.config or {}), KEY: box}
    await desk.db.flush()


async def pixels_to_ask(desk: LeadDesk) -> tuple[str | None, list[str]]:
    """The connection's token and the Pixels worth asking Meta about."""
    cfg = meta.config()
    settings = await desk.db.get(LeadDeskSettings, desk.tenant_id)
    config = dict((settings.config if settings else None) or {})
    if cfg is None:
        return None, []
    source, sites = await _site_facts(desk)
    source_config = dict((source.config if source else None) or {})
    found = [
        websites.company_pixel(source_config),
        mapping.read(config, "meta").destination_id,
        *(websites.live_tags(source_config, site.host).get("meta_pixel") for site in sites),
    ]
    asked = list(dict.fromkeys(pixel for pixel in found if pixel))[:MAX_PIXELS]
    return meta_capi.connection_token(config, cfg, desk.tenant_id), asked


async def ask_meta(
    client: httpx.AsyncClient, token: str | None, pixels: list[str]
) -> dict[str, dict[str, Any]]:
    """When Meta last heard each Pixel, as Meta says it; one it won't show is left out."""
    cfg = meta.config()
    out: dict[str, dict[str, Any]] = {}
    if cfg is None or token is None:
        return out
    for pixel in pixels:
        try:
            response = await client.get(
                f"{cfg.graph}/{pixel}",
                params={"fields": "last_fired_time"},
                headers={"Authorization": f"Bearer {token}"},
                timeout=10,
            )
            answer = response.json() if response.status_code == 200 else {}
        except (httpx.HTTPError, ValueError):
            continue
        said = answer.get("last_fired_time") if isinstance(answer, Mapping) else None
        try:
            fired = datetime.fromisoformat(str(said)) if said else None
        except ValueError:
            fired = None
        if fired is not None and fired.tzinfo is not None:
            out[pixel] = {"fired": int(fired.timestamp())}
    return out


def test_body(now: datetime) -> dict[str, Any]:
    """The one event a Conversions API test sends: nobody's, and named as a test."""
    return {
        "event_name": TEST_EVENT,
        "event_time": int(now.timestamp()),
        "event_id": f"sx-test-{uuid4()}",
        "action_source": "system_generated",
        "user_data": {
            "em": [sha256("test@example.com")],
            "external_id": [sha256("sales-xray-test")],
        },
        "custom_data": {"event_source": "crm", "lead_event_source": meta_capi.CRM_NAME},
    }


async def test_meta(
    client: httpx.AsyncClient, config: Mapping[str, Any], desk_id: Any, code: str, now: datetime
) -> dict[str, Any]:
    """Send Meta one marked test event. Refused here without Meta's test code."""
    if not TEST_CODE.fullmatch(code):
        raise DeskError(422, "Copy the code from Meta's Test events screen, like TEST12345.")
    cfg = meta.config()
    saved = mapping.read(config, "meta")
    token = meta_capi.connection_token(config, cfg, desk_id) if cfg else None
    if cfg is None or token is None or not saved.destination_id:
        raise DeskError(409, "Connect Meta and pick where your stages go first.")
    answer = await meta_capi.post_event(
        client,
        cfg,
        dataset_id=saved.destination_id,
        token=token,
        body=test_body(now),
        test_code=code,
    )
    if answer.delivered:
        words = f"Meta took it. Look for “{TEST_EVENT}” on its Test events screen."
    else:
        words = (
            waiting_words("meta", answer.error_code)
            or "Meta didn't take the test. Check the code and try again."
        )
    return {"at": int(now.timestamp()), "ok": answer.delivered, "words": words}


async def test_google(
    client: httpx.AsyncClient, desk: LeadDesk, config: Mapping[str, Any]
) -> dict[str, Any]:
    """Google reads one made-up event and drops it (``validateOnly``)."""
    saved = mapping.read(config, "google_ads")
    option = next((name for name in saved.events.values() if name), None)
    if not saved.destination_id or option is None:
        raise DeskError(409, "Connect Google Ads and send your stages first.")
    payload = google_sender.body(
        {"lead_ref": f"test-{uuid4()}", "em": sha256("test@example.com")},
        event_name=option,
        at=desk.now - timedelta(minutes=1),
        settings=saved,
    )
    answer = await google_sender.send(
        client,
        config=config,
        tenant_id=desk.tenant_id,
        destination=saved.destination_id,
        payload=payload,
        test_code="check",
        db=desk.db,
    )
    if answer.delivered:
        words = "Google read it and would take it. Nothing was counted."
    else:
        code = answer.error_code or ""
        words = waiting_words("google_ads", code) or refusal(code)
    return {"at": int(desk.now.timestamp()), "ok": answer.delivered, "words": words}
