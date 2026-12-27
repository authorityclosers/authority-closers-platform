"""Campaigns and "Is tracking working?" on PostgreSQL, with Meta and Google faked.

A manager connects Google Ads with one choice; what both platforms cost stands beside the
leads, good leads and sales their campaigns brought; a stage goes to Google once and its
answer comes back; one Pixel reaches every site; a test counts nowhere. A seller sees none
of it and another company sees nothing of ours.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import ads_http, website_tags
from ac_platform.lead_desk.ads_http import install_ads_http
from ac_platform.lead_desk.connectors import google_ads_api as gads
from ac_platform.lead_desk.connectors import google_spend, meta, meta_capi, meta_spend
from ac_platform.lead_desk.connectors.http import install_connectors_http
from ac_platform.lead_desk.journey import engine, mapping
from ac_platform.lead_desk.models import (
    Lead,
    LeadAdSpendDay,
    LeadConversion,
    LeadDeskSettings,
    LeadEvent,
    LeadSite,
    LeadSitePage,
    LeadSource,
)
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.websites_http import install_websites_http
from ac_platform.tenancy.models import Membership, Organisation
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_desk_meta_postgresql import ENV
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world

GOOGLE = {
    "AC_GOOGLE_ADS_CLIENT_ID": "client-1.apps.googleusercontent.com",
    "AC_GOOGLE_ADS_CLIENT_SECRET": "client-secret",
}
CUSTOMER = "1234567890"
PIXEL, DATASET = "123456789012345", "555555555555555"
META_CAMPAIGN = "120000000000001"
SITE = "https://www.fictionalclinic.example.com"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


class FakeAds:
    """Google Ads for one fictional advertiser: two campaigns, no conversion actions yet."""

    calls: list[str] = []
    refuse = False

    def __init__(self, cfg: Any, client: Any = None) -> None:
        self.cfg = cfg

    async def access_token(self, refresh_token: str) -> str:
        if FakeAds.refuse:
            raise gads.GoogleAdsApiError("Google ended the connection. Continue with Google again.")
        assert refresh_token == "refresh-1"  # noqa: S105 - the fake's own token
        return "access-1"

    async def search(
        self, customer_id: str, query: str, access: str, *, login: str | None
    ) -> list[dict[str, Any]]:
        FakeAds.calls.append(query)
        assert customer_id == CUSTOMER
        if "metrics.cost_micros" not in query:
            return []
        day = datetime.now(UTC).date().isoformat()
        return [
            {
                "campaign": {"id": campaign, "name": name},
                "segments": {"date": day},
                "metrics": {"costMicros": str(cost * 1_000_000), "clicks": "10"},
                "customer": {"currencyCode": "INR"},
            }
            for campaign, name, cost in (("777", "Brand search", 900), ("888", "Broad words", 2100))
        ]

    async def _ads(self, method: str, path: str, access: str, **more: Any) -> dict[str, Any]:
        FakeAds.calls.append(path)
        made = more["body"]["operations"]
        return {
            "results": [
                {"resourceName": f"customers/{CUSTOMER}/conversionActions/{50 + n}"}
                for n in range(len(made))
            ]
        }


class Outside:
    """Every other address: what was asked is kept, and each answer is set by the test."""

    def __init__(self) -> None:
        self.asked: list[tuple[str, Any]] = []
        self.receipt: dict[str, Any] = {}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        host, path = request.url.host, request.url.path
        self.asked.append((f"{host}{path}", request.content.decode()))
        if path.endswith("events:ingest"):
            return httpx.Response(200, json={"requestId": f"req-{len(self.asked)}"})
        if path.endswith("requestStatus:retrieve"):
            return httpx.Response(200, json={"requestStatusPerDestination": [self.receipt]})
        if path.endswith("/events"):
            return httpx.Response(200, json={"events_received": 1})
        if request.method == "GET":
            return httpx.Response(200, json={"last_fired_time": "2026-12-26T05:00:00+0000"})
        raise AssertionError(f"nothing else may be asked: {request.url}")

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self))


@pytest.fixture
def outside(monkeypatch: pytest.MonkeyPatch) -> Outside:
    for name, value in {**ENV, **GOOGLE}.items():
        monkeypatch.setenv(name, value)
    fake = Outside()

    @asynccontextmanager
    async def client() -> AsyncIterator[httpx.AsyncClient]:
        async with fake.client() as made:
            yield made

    monkeypatch.setattr(ads_http, "outside_client", client)
    monkeypatch.setattr(gads, "Ads", FakeAds)
    FakeAds.calls, FakeAds.refuse = [], False
    return fake


def install(here: World) -> None:
    settings = here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    context = RouteContext(settings, here.setup.require_actor, here.setup.sessions)
    install_connectors_http(here.setup.app, context)
    install_websites_http(here.setup.app, context)
    install_ads_http(here.setup.app, context)


async def google_source(here: World, *, active: bool = True, sends: bool = True) -> None:
    """What Continue with Google left: the account, with its sealed grant."""
    cfg = gads.config()
    assert cfg is not None
    now = datetime.now(UTC)
    async with here.setup.sessions() as db, db.begin():
        db.add(
            LeadSource(
                id=uuid4(),
                tenant_id=here.tenant_id,
                kind="webhook",
                label="Fictional Homes ads",
                config={
                    "connector": gads.CONNECTOR,
                    "customer_id": CUSTOMER,
                    "account_name": "Fictional Homes ads",
                    "token": gads.seal(
                        cfg.token_key, "refresh-1", customer_id=CUSTOMER, what="token"
                    ),
                    "sends": sends,
                    "forms": "all",
                },
                token_sha256=uuid4().hex * 2,
                active=active,
                received=0,
                created_by_person_id=here.setup.state.person_id,
                created_at=now,
                updated_at=now,
            )
        )


async def settings_row(db: Any, tenant_id: UUID) -> LeadDeskSettings:
    row = await db.get(LeadDeskSettings, tenant_id, with_for_update=True)
    if row is None:
        row = LeadDeskSettings(
            tenant_id=tenant_id, revision=1, config={}, updated_at=datetime.now(UTC)
        )
        db.add(row)
    assert isinstance(row, LeadDeskSettings)
    return row


async def meta_connected(here: World, *, dataset: str = DATASET) -> None:
    cfg = meta.config()
    assert cfg is not None
    async with here.setup.sessions() as db, db.begin():
        row = await settings_row(db, here.tenant_id)
        row.config = mapping.destination_saved(
            {
                **(row.config or {}),
                meta_capi.CONNECTION: {
                    "token": meta.seal(
                        cfg.token_key,
                        "org-user-token",
                        page_id=meta_capi.connection_bound(here.tenant_id),
                    ),
                    "at": int(time.time()),
                },
            },
            "meta",
            destination_id=dataset,
            destination_name="Fictional dataset",
            on=True,
            test_code=None,
            now=int(time.time()),
        )
        box = dict(row.config[mapping.KEY])
        providers = dict(box["providers"])
        providers["meta"] = {**providers["meta"], "events": {"new": "Lead"}}
        row.config = {**row.config, mapping.KEY: {**box, "providers": providers}}


async def visitor_sends(here: World, key: str, phone: str, **more: Any) -> dict[str, Any]:
    """Somebody sends the form on the company's website; the lead as it is kept then."""
    sent = await here.client.post(
        f"{BASE}/site/lead",
        json={
            "k": key,
            "u": f"{SITE}/book",
            "t": "Book",
            "fields": [
                {"k": "Name", "v": "Asha Fictional", "r": "name"},
                {"k": "Phone", "v": phone, "r": "phone"},
            ],
            "it": 9,
            "ms": 21000,
            "wd": False,
            **more,
        },
        headers={"Origin": SITE, "Content-Type": "text/plain"},
    )
    assert sent.status_code in (200, 202), sent.text
    async with here.setup.sessions() as db:
        lead = await db.scalar(select(Lead).where(Lead.phone == f"+91{phone}"))
        assert lead is not None
        return dict(lead.payload)


async def ingest(
    here: World, count: int, start: int, source: str, record: Any, **more: Any
) -> list[UUID]:
    made = []
    async with here.setup.sessions() as db, db.begin():
        desk = LeadDesk(
            db,
            Viewer(
                person_id=here.setup.state.person_id,
                tenant_id=here.tenant_id,
                role="admin",
                name="A",
            ),
        )
        for n in range(start, start + count):
            lead, _ = await desk.ingest(
                {"name": f"Fictional {n}", "phone": f"+9198765{n:05d}", **record},
                source=source,
                source_ref=f"ref-{n}",
                **more,
            )
            assert lead is not None
            made.append(lead.id)
    return made


def test_both_platforms_stand_side_by_side_and_only_managers_see_it(
    postgres_harness: Any, tmp_path: Path, outside: Outside
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            empty = (await here.client.get(f"{BASE}/campaigns")).json()
            assert [item["state"] for item in empty["platforms"]] == ["connect", "connect"]
            assert empty["advice"]["kind"] == "nothing" and empty["campaigns"] == []

            await google_source(here)
            await meta_connected(here)
            now = datetime.now(UTC)
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    LeadAdSpendDay(
                        tenant_id=here.tenant_id,
                        provider="meta",
                        ad_account_id="act_1",
                        campaign_id=META_CAMPAIGN,
                        campaign_name="3 BHK enquiries",
                        day=now.date(),
                        currency="INR",
                        spend=1500,
                        impressions=1000,
                        clicks=50,
                        meta_leads=4,
                        synced_at=now,
                    )
                )
            by_meta = await ingest(here, 4, 100, "meta", {"meta": {"campaign_id": META_CAMPAIGN}})
            await ingest(here, 2, 200, "webhook", {"google_ads": {"campaign_id": "888"}})
            await ingest(here, 1, 300, "webhook", {"attribution": {"gclid": "Cj0KCQjwFictional1"}})
            await ingest(here, 3, 400, "webhook", {})  # no ad brought these
            # Filed today, but the person sent it before these seven days and their spend.
            old = {"google_ads": {"campaign_id": "888"}}
            await ingest(here, 2, 700, "webhook", old, received_at=now - timedelta(days=20))
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(Lead).where(Lead.id == by_meta[0]).values(stage="won"))

            # The Meta side was read just now, so only Google is asked.
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                assert row is not None
                row.config = {
                    **row.config,
                    meta_spend.KEY: {"synced_at": now.isoformat(), "accounts": 1},
                }
            shown = await here.client.post(f"{BASE}/campaigns/refresh?days=7", headers=WRITE)
            assert shown.status_code == 200, shown.text
            board = shown.json()
            facebook, google = board["platforms"]
            assert (facebook["leads"], facebook["good"], facebook["sales"]) == (4, 1, 1)
            assert (facebook["perLead"], facebook["perSale"]) == (375, 1500)
            assert google["state"] == "on" and google["account"] == "Fictional Homes ads"
            assert google["spend"] == [{"currency": "INR", "amount": 3000}]
            assert (google["leads"], google["unnamed"], google["perGood"]) == (3, 1, None)
            assert [item["key"] for item in board["campaigns"]] == [
                "google:888",
                f"meta:{META_CAMPAIGN}",
                "google:777",
            ]
            assert board["advice"]["kind"] == "waiting"  # most leads are untouched

            # Pressed again at once: Google isn't asked again.
            asked = len(FakeAds.calls)
            both = await asyncio.gather(
                *(here.client.post(f"{BASE}/campaigns/refresh", headers=WRITE) for _ in range(2))
            )
            assert {answer.status_code for answer in both} == {200}
            assert len(FakeAds.calls) == asked
            assert (await here.client.get(f"{BASE}/campaigns?days=365")).status_code == 422

            # Google ends the connection: the numbers stay, and the page says why.
            FakeAds.refuse = True
            cfg = gads.config()
            assert cfg is not None
            later = datetime.now(UTC) + timedelta(hours=2)
            await google_spend.tick(here.setup.sessions, cfg, FakeAds(cfg), now=later)
            kept = (await here.client.get(f"{BASE}/campaigns")).json()["platforms"][1]
            assert "Continue with Google again" in kept["problem"]
            assert kept["spend"] == [{"currency": "INR", "amount": 3000}]

            # A seller sees none of it; another site can't press anything.
            here.as_seller()
            for path in ("campaigns", "tracking"):
                assert (await here.client.get(f"{BASE}/{path}")).status_code == 403
            for method, path in (
                ("POST", "campaigns/refresh"),
                ("POST", "tracking/check"),
                ("PUT", "tracking/pixel"),
                ("POST", "tracking/tests/google"),
            ):
                body = {} if path != "campaigns/refresh" else None
                refused = await here.client.request(
                    method, f"{BASE}/{path}", json=body, headers=WRITE
                )
                assert refused.status_code == 403, path
            here.as_admin()
            foreign = await here.client.put(
                f"{BASE}/tracking/pixel",
                json={"pixel": PIXEL},
                headers={**WRITE, "Origin": "https://evil.example.com"},
            )
            assert foreign.status_code == 403

            # Another company sees nothing of ours.
            other = await seed(here.setup.engine)
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    Organisation(
                        tenant_id=other.tenant_id,
                        created_by_person_id=other.person_id,
                        creation_command_id=uuid4(),
                        domain_verification_token=uuid4().hex + uuid4().hex,
                    )
                )
                await db.execute(
                    update(Membership)
                    .where(Membership.person_id == other.person_id)
                    .values(role="admin")
                )
            token = await _session(here.setup, other)
            here.client.cookies.set(here.setup.settings.session_cookie_name, token)
            theirs = (await here.client.get(f"{BASE}/campaigns")).json()
            assert theirs["campaigns"] == [] and theirs["platforms"][1]["state"] == "connect"
            view = (await here.client.get(f"{BASE}/tracking")).json()
            assert view["pixel"] is None and view["sites"] == 0

    run(exercise())


def test_a_stage_goes_to_google_once_and_its_answer_comes_back(
    postgres_harness: Any, tmp_path: Path, outside: Outside
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            await google_source(here)
            put = f"{BASE}/journey/ads/google_ads"
            on = {"destinationId": CUSTOMER, "destinationName": "Fictional Homes ads", "on": True}
            silent = await here.client.put(put, json=on, headers=WRITE)
            assert silent.status_code == 422 and "people who fill your forms" in silent.text
            saved = await here.client.put(put, json={**on, "consent": True}, headers=WRITE)
            assert saved.status_code == 200, saved.text

            rows = (await here.client.get(f"{BASE}/tracking")).json()["rows"]
            google = next(item for item in rows if item["key"] == "google")
            assert google["state"] == "quiet" and "gets your conversions ready" in google["words"]

            # Six hours later the conversion actions are Google's own.
            async def settings_edit(change: Any) -> None:
                async with here.setup.sessions() as db, db.begin():
                    row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                    assert row is not None
                    config = json.loads(json.dumps(row.config))
                    change(config[mapping.KEY]["providers"]["google_ads"])
                    row.config = config

            def ready(google: Any) -> None:
                google["extra"]["made_at"] = 1
                google["since"] = 1

            await settings_edit(ready)
            [clicked] = await ingest(
                here, 1, 500, "webhook", {"attribution": {"gclid": "Cj0KCQjwFictional1"}}
            )
            [refuser] = await ingest(
                here,
                1,
                501,
                "webhook",
                {
                    "attribution": {"gclid": "Cj0KCQjwFictional2"},
                    "website": {"host": "x.example.com", "ads_consent": "denied"},
                },
            )
            here.as_admin()
            for lead_id in (clicked, refuser):
                revision = (await here.detail(str(lead_id)))["lead"]["revision"]
                moved = await here.client.post(
                    f"{BASE}/leads/{lead_id}/stage",
                    json={
                        "commandId": str(uuid4()),
                        "expectedRevision": revision,
                        "step": "interested",
                        "via": "board",
                        "nextActionAt": (datetime.now(UTC) + timedelta(days=2)).isoformat(),
                    },
                    headers=WRITE,
                )
                assert moved.status_code == 200, moved.text
            later = datetime.now(UTC) + timedelta(minutes=10)

            async def tick(at: datetime) -> dict[str, int]:
                async with outside.client() as client:
                    return await engine.tick(
                        here.setup.sessions, client, environment="test", now=at
                    )

            # Two senders at the same moment send it once.
            await asyncio.gather(tick(later), tick(later))
            await tick(later + timedelta(seconds=30))
            sent = [json.loads(body) for path, body in outside.asked if "ingest" in path]
            assert len(sent) == 1
            assert sent[0]["events"][0]["adIdentifiers"] == {"gclid": "Cj0KCQjwFictional1"}
            assert sent[0]["consent"] == {"adUserData": "CONSENT_GRANTED"}
            async with here.setup.sessions() as db:
                [row] = (await db.scalars(select(LeadConversion))).all()
                assert row.lead_id == clicked and row.status == "delivered"

            async def google_row() -> dict[str, Any]:
                view = (await here.client.get(f"{BASE}/tracking")).json()
                return next(item for item in view["rows"] if item["key"] == "google")

            assert "still working" in (await google_row())["words"]
            outside.receipt = {"requestStatus": "PROCESSING"}
            await tick(later + timedelta(minutes=40))
            assert "still working" in (await google_row())["words"]
            outside.receipt = {"requestStatus": "SUCCESS"}
            await tick(later + timedelta(minutes=80))
            assert (await google_row())["words"] == "Google counted your lead stages."

            # A refusal has Google's reason and a place to look.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(update(LeadConversion).values(trace_id="req-9"))
            outside.receipt = {
                "requestStatus": "FAILED",
                "errorInfo": {"errorCounts": [{"reason": "PROCESSING_ERROR_REASON_EXPIRED_CLICK"}]},
            }
            await tick(later + timedelta(minutes=120))
            broken = await google_row()
            assert broken["state"] == "fault" and "90 days" in broken["fault"]

            # The person comes back and says no in the site's banner: what still waits for
            # them is dropped, though their first visit had said nothing.
            key = (await here.client.post(f"{BASE}/websites/start", headers=WRITE)).json()["key"]
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadConversion).values(
                        status="pending", delivered_at=None, trace_id=None, next_attempt_at=later
                    )
                )
            kept = await visitor_sends(here, key, "9876500500", cs="no")
            assert kept["website"] == {"ads_consent": "denied"}
            assert kept["attribution"]["gclid"] == "Cj0KCQjwFictional1"
            before = len(outside.asked)
            await tick(later + timedelta(minutes=130))
            assert len(outside.asked) == before
            async with here.setup.sessions() as db:
                [row] = (await db.scalars(select(LeadConversion))).all()
                assert (row.status, row.last_error_code) == ("dropped", "refused")

            # Off and on again within the hours Google needs: the waiting time stays.
            def new_again(google: Any) -> None:
                google["extra"]["made_at"] = int(time.time())

            await settings_edit(new_again)
            await here.client.put(put, json={**on, "on": False}, headers=WRITE)
            again = await here.client.put(put, json=on, headers=WRITE)
            assert again.status_code == 200, again.text
            assert "gets your conversions ready" in (await google_row())["words"]

            # Only checked, never counted: said as a fault, not as "it works".
            await here.client.put(put, json={**on, "testCode": "check"}, headers=WRITE)
            assert "only checks" in (await google_row())["words"]
            await here.client.put(put, json=on, headers=WRITE)

            # "Check with Google" asks Google to read an event and drop it.
            before = len(outside.asked)
            tested = await here.client.post(f"{BASE}/tracking/tests/google", json={}, headers=WRITE)
            assert tested.status_code == 200 and tested.json()["ok"] is True, tested.text
            [(_, body)] = outside.asked[before:]
            assert json.loads(body)["validateOnly"] is True
            assert (await google_row())["tested"]["ok"] is True

            # The account is switched off: a stage that still waits isn't sent.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadConversion).values(
                        status="pending", last_error_code=None, next_attempt_at=later
                    )
                )
                await db.execute(update(LeadSource).values(active=False))
            assert "doesn't hear" in (await google_row())["words"]
            before = len(outside.asked)
            await tick(later + timedelta(minutes=200))
            assert len(outside.asked) == before

    run(exercise())


def test_one_pixel_reaches_every_site_and_faults_have_a_repair(
    postgres_harness: Any, tmp_path: Path, outside: Outside
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            await meta_connected(here)
            started = (await here.client.post(f"{BASE}/websites/start", headers=WRITE)).json()
            key = started["key"]
            page = {"Origin": SITE, "Content-Type": "text/plain"}

            async def rows() -> dict[str, dict[str, Any]]:
                view = (await here.client.get(f"{BASE}/tracking")).json()
                return {item["key"]: item for item in view["rows"]}

            assert (await rows())["pixel"]["state"] == "off"
            put = f"{BASE}/tracking/pixel"
            wrong = await here.client.put(put, json={"pixel": "<script>"}, headers=WRITE)
            assert wrong.status_code == 422
            view = (await here.client.put(put, json={"pixel": PIXEL}, headers=WRITE)).json()
            assert view["pixel"] == PIXEL and view["dataset"] == DATASET

            async def hello(**more: Any) -> Any:
                return (
                    await here.client.post(
                        f"{BASE}/site/hello",
                        json={"k": key, "u": f"{SITE}/book", **more},
                        headers=page,
                    )
                ).json()

            assert (await hello())["tags"] == {"meta": PIXEL}
            # The page's own news isn't a second visit.
            assert "tags" not in await hello(px={"s": "ours", "id": PIXEL})
            async with here.setup.sessions() as db:
                [site] = (
                    await db.scalars(select(LeadSite).where(LeadSite.tenant_id == here.tenant_id))
                ).all()
                [seen] = (
                    await db.scalars(select(LeadSitePage).where(LeadSitePage.site_id == site.id))
                ).all()
                assert seen.views == 1
            # The site's Pixel and the lead stages go to two places: one button joins them.
            pixel = (await rows())["pixel"]
            assert pixel["state"] == "fault"
            assert pixel["repair"]["value"] == DATASET
            joined = await here.client.put(
                put, json={"pixel": DATASET, "everywhere": True}, headers=WRITE
            )
            assert joined.status_code == 200, joined.text
            checked = await here.client.post(f"{BASE}/tracking/check", headers=WRITE)
            assert checked.status_code == 200 and checked.json()["checkedAt"]
            # What the site said was of the Pixel before: this one speaks for itself.
            assert (await rows())["pixel"]["state"] == "quiet"
            await hello(px={"s": "ours", "id": DATASET})
            pixel = (await rows())["pixel"]
            assert pixel["state"] == "working" and pixel["seenBy"] == "your website and Meta"

            # A page's own Pixel that only tells of visits: the lead is ours to tell. Once it
            # was seen telling Meta of a lead, ours stays quiet about the first event.
            visits = {"s": "own", "id": DATASET}
            first = await visitor_sends(here, key, "9876500601", px=visits)
            assert "pixel" not in first["website"]
            await hello(px={**visits, "l": 1})
            second = await visitor_sends(here, key, "9876500602", px=visits)
            assert second["website"]["pixel"] == "own"
            assert second["website"]["pixel_id"] == DATASET

            # The test event: refused without Meta's code, and marked when it goes.
            tests = f"{BASE}/tracking/tests"
            outside.asked.clear()
            bare = await here.client.post(f"{tests}/conversions", json={}, headers=WRITE)
            assert bare.status_code == 422 and outside.asked == []
            tested = await here.client.post(
                f"{tests}/conversions", json={"code": "TEST12345"}, headers=WRITE
            )
            assert tested.status_code == 200 and tested.json()["ok"] is True, tested.text
            [(path, body)] = outside.asked
            assert path.endswith(f"/{DATASET}/events") and "test_event_code=TEST12345" in body
            conversions = (await rows())["conversions"]
            assert conversions["tested"]["ok"] and conversions["test"]["code"] == "TEST12345"

            # The website's test lead is kept out of every number.
            made = await here.client.post(
                f"{tests}/website", json={"siteId": str(site.id)}, headers=WRITE
            )
            assert made.status_code == 200, made.text
            board = (await here.client.get(f"{BASE}/campaigns")).json()
            assert [item["leads"] for item in board["platforms"]] == [0, 0]
            async with here.setup.sessions() as db:
                kinds = (await db.scalars(select(LeadEvent.kind))).all()
                assert "captured" in kinds
            none = await here.client.post(f"{tests}/forms", json={}, headers=WRITE)
            assert none.status_code == 409

            # Emptied, the Pixel leaves every site.
            await here.client.put(put, json={"pixel": None}, headers=WRITE)
            assert "tags" not in await hello()

    run(exercise())


def test_the_companys_pixel_is_tested_and_a_new_one_starts_with_nothing_said_of_it(
    postgres_harness: Any, tmp_path: Path, outside: Outside, monkeypatch: pytest.MonkeyPatch
) -> None:
    looked: list[dict[str, str]] = []

    async def look(address: str, *, tags: dict[str, str], **_: Any) -> website_tags.TagLook:
        looked.append(tags)
        return website_tags.TagLook(
            host="www.fictionalclinic.example.com",
            page=address,
            state="found",
            tag_manager=False,
            platform=None,
            found=(),
            blocked=(),
            unknown=(),
            looked_at=datetime.now(UTC),
        )

    monkeypatch.setattr(website_tags, "look", look)

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            install(here)
            here.as_admin()
            sites = f"{BASE}/websites"
            card = (await here.client.post(sites, json={"address": SITE}, headers=WRITE)).json()
            tags = f"{sites}/{card['sites'][0]['site_id']}/tags"
            pixel = f"{BASE}/tracking/pixel"

            async def runs(kind: str, tag_id: str) -> None:
                told = await here.client.post(
                    f"{BASE}/site/tags",
                    json={
                        "k": card["key"],
                        "u": f"{SITE}/book",
                        "tg": {kind: {"s": "ours", "id": tag_id}},
                    },
                    headers={"Origin": SITE, "Content-Type": "text/plain"},
                )
                assert told.status_code == 202, told.text

            async def seen() -> set[str]:
                return set((await here.client.get(sites)).json()["sites"][0]["tag_news"])

            await here.client.put(pixel, json={"pixel": PIXEL}, headers=WRITE)
            await here.client.put(tags, json={"clarity": "ab12cd34ef"}, headers=WRITE)
            # A rule of the site that stops the company's Pixel is looked for too.
            assert (await here.client.post(f"{tags}/look", headers=WRITE)).status_code == 200
            assert looked == [{"meta_pixel": PIXEL, "clarity": "ab12cd34ef"}]

            await runs("meta", PIXEL)
            await runs("clarity", "ab12cd34ef")
            assert await seen() == {"meta", "clarity"}
            # Saved again, the same Pixel is still seen running; another one is not.
            await here.client.put(pixel, json={"pixel": PIXEL}, headers=WRITE)
            assert await seen() == {"meta", "clarity"}
            await here.client.put(pixel, json={"pixel": DATASET}, headers=WRITE)
            assert await seen() == {"clarity"}

    run(exercise())
