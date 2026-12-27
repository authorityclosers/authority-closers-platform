"""The website line end to end on PostgreSQL (owner, 30 Oct 2026: connecting websites and
landing pages in one step; lead_desk/websites.py).

A manager starts the Websites card and gets one line with the organisation's key. A page
with the line says hello and the site appears by itself; a lead form sent on it becomes a
lead with its answers, its page and where the visit came from; the same person sending
again soon is one lead; bots, other people's pages, paused and removed sites add nothing;
and the public key can't be used on the generic capture route.
"""

import asyncio
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import websites
from ac_platform.lead_desk.journey.providers import click_ids
from ac_platform.lead_desk.models import Lead, LeadSite, LeadSitePage, LeadSource
from ac_platform.lead_desk.websites_http import install_websites_http
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _organisation

BASE = "/v1/lead-desk"
WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
SITE = "https://www.fictionalclinic.example.com"
PAGE = f"{SITE}/book?utm_source=google&utm_medium=cpc&utm_campaign=Diwali&gclid=Cj0KCQ-fict"


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def _from(site: str) -> dict[str, str]:
    """What a browser sends from a page on ``site``: its Origin, the script's text body."""
    return {"Origin": site, "Content-Type": "text/plain"}


def _lead(key: str, **changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "k": key,
        "u": PAGE,
        "t": "Book a consultation",
        "form": "Book",
        "fields": [
            {"k": "Full name", "v": "Asha Fictional", "r": "name"},
            {"k": "Mobile number", "v": "98765 00041", "r": "phone"},
            {"k": "Email", "v": "asha@fictional.example.com", "r": "email"},
            {"k": "Which treatment?", "v": "Physiotherapy"},
            {"k": "Password", "v": "never-kept"},
        ],
        "a": {
            "last": {
                "utm_source": "google",
                "utm_medium": "cpc",
                "utm_campaign": "Diwali",
                "gclid": "Cj0KCQ-fict",
                "fbp": "fb.1.1730280000000.1234567890",
            },
            "first": {"utm_source": "newsletter", "at": 1729000000000},
        },
        "it": 14,
        "ms": 21000,
        "wd": False,
        "p": "wordpress",
    }
    body.update(changes)
    return body


def test_one_line_turns_a_websites_form_into_a_lead_with_its_source(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_websites_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                # Before anyone starts, a read makes nothing.
                empty = await client.get(f"{BASE}/websites")
                assert empty.status_code == 200, empty.text
                assert (empty.json()["key"], empty.json()["sites"]) == (None, [])
                started = await client.post(f"{BASE}/websites/start", headers=WRITE)
                assert started.status_code == 200, started.text
                card = started.json()
                key = card["key"]
                assert websites.KEY_PATTERN.fullmatch(key)
                assert card["snippet"] == (
                    f'<script src="{ORIGIN}/sx.js" data-key="{key}" async></script>'
                )
                client.cookies.clear()

                # The page says hello: the site appears by itself, waiting no more.
                hello = await client.post(
                    f"{BASE}/site/hello",
                    json={"k": key, "u": PAGE, "t": "Book", "f": 2, "p": "wordpress"},
                    headers=_from(SITE),
                )
                assert hello.status_code == 200, hello.text
                assert hello.json() == {"ok": True, "site": "active"}
                assert hello.headers["access-control-allow-origin"] == SITE
                assert "set-cookie" not in hello.headers

                # Someone else's page with the same key: nothing.
                stranger = await client.post(
                    f"{BASE}/site/hello",
                    json={"k": key, "u": PAGE},
                    headers=_from("https://someone-else.example.com"),
                )
                assert stranger.status_code == 403

                sent = await client.post(f"{BASE}/site/lead", json=_lead(key), headers=_from(SITE))
                assert sent.status_code == 202, sent.text
                assert sent.json() == {"received": True, "outcome": "received"}
                again = await client.post(f"{BASE}/site/lead", json=_lead(key), headers=_from(SITE))
                assert again.json()["received"] is True

                # A headless browser, and a form sent in a blink with no key pressed.
                for bot in (_lead(key, wd=True), _lead(key, it=0, ms=300)):
                    turned = await client.post(f"{BASE}/site/lead", json=bot, headers=_from(SITE))
                    assert turned.json() == {"received": True, "outcome": "received"}
                # No phone or email: nothing to call.
                nothing = await client.post(
                    f"{BASE}/site/lead",
                    json=_lead(key, fields=[{"k": "Name", "v": "Only A Name", "r": "name"}]),
                    headers=_from(SITE),
                )
                assert nothing.json() == {"received": False, "outcome": "no_contact"}

                # The public key is not a generic source key.
                async with setup.sessions() as db:
                    source = await db.scalar(
                        select(LeadSource).where(LeadSource.tenant_id == setup.state.tenant_id)
                    )
                assert source is not None and source.config["website"]["key"] == key
                generic = await client.post(
                    f"{BASE}/capture/{source.id}",
                    json={"name": "Generic", "phone": "+919876500042"},
                    headers={"X-Lead-Desk-Key": key},
                )
                assert generic.status_code in (401, 404)

            async with setup.sessions() as db:
                leads = (await db.scalars(select(Lead))).all()
                site = await db.scalar(select(LeadSite))
                pages = (await db.scalars(select(LeadSitePage))).all()
            assert len(leads) == 1
            lead = leads[0]
            assert (lead.name, lead.phone, lead.email) == (
                "Asha Fictional",
                "+919876500041",
                "asha@fictional.example.com",
            )
            assert lead.source == "webhook" and not lead.test_data
            assert lead.source_label == "Website · fictionalclinic.example.com"
            assert "Password" not in lead.payload
            assert lead.payload["Which treatment?"] == "Physiotherapy"
            assert lead.payload["Page"] == f"{SITE}/book"
            assert lead.payload["Came from"] == "Google Ads · Diwali"
            assert lead.payload["attribution"]["utm_campaign"] == "Diwali"
            assert lead.payload["attribution"]["first_touch"]["utm_source"] == "newsletter"
            assert lead.payload["website"]["host"] == "fictionalclinic.example.com"
            # Google Ads (and the other platforms) read the click id from the record.
            assert click_ids(lead.payload) == {"gclid": "Cj0KCQ-fict"}
            assert site is not None
            assert (site.host, site.added, site.status, site.platform, site.leads) == (
                "fictionalclinic.example.com",
                "seen",
                "active",
                "wordpress",
                1,
            )
            assert site.first_seen_at is not None and site.last_lead_at is not None
            (page,) = pages
            assert (page.path, page.views, page.forms, page.fills, page.leads, page.blocked) == (
                "/book",
                1,
                2,
                1,  # the same person sending again at once is the same fill ("known")
                1,
                2,
            )

            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                card = (await client.get(f"{BASE}/websites")).json()
                (shown,) = card["sites"]
                assert (shown["views"], shown["leads"], shown["forms"], shown["blocked"]) == (
                    1,
                    1,
                    2,
                    2,
                )
                assert shown["rate"] == 1.0
                assert shown["pages"][0]["path"] == "/book"
                site_id = shown["site_id"]

                # A test lead lands under Test leads.
                test = await client.post(f"{BASE}/websites/{site_id}/test", headers=WRITE)
                assert test.status_code == 201, test.text

                # Paused: the form adds nothing.
                paused = await client.post(
                    f"{BASE}/websites/{site_id}/status", json={"status": "paused"}, headers=WRITE
                )
                assert paused.json()["sites"][0]["status"] == "paused"
                client.cookies.clear()
                held = await client.post(
                    f"{BASE}/site/lead",
                    json=_lead(key, fields=[{"k": "Phone", "v": "98765 00043", "r": "phone"}]),
                    headers=_from(SITE),
                )
                assert held.json() == {"received": False, "outcome": "paused"}

                # Removed: it can't add itself back by saying hello.
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                removed = await client.delete(f"{BASE}/websites/{site_id}", headers=WRITE)
                assert removed.json()["sites"] == []
                client.cookies.clear()
                back = await client.post(
                    f"{BASE}/site/hello", json={"k": key, "u": PAGE}, headers=_from(SITE)
                )
                assert back.json() == {"ok": True, "site": "removed"}

                # A person adds it back; a new key stops the old line.
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                added = await client.post(
                    f"{BASE}/websites",
                    json={"address": "fictionalclinic.example.com"},
                    headers=WRITE,
                )
                assert added.json()["sites"][0]["status"] == "active"
                rotated = (await client.post(f"{BASE}/websites/key", headers=WRITE)).json()
                assert rotated["key"] != key
                client.cookies.clear()
                old = await client.post(
                    f"{BASE}/site/hello", json={"k": key, "u": PAGE}, headers=_from(SITE)
                )
                assert old.status_code == 401

            async with setup.sessions() as db:
                tests = (await db.scalars(select(Lead).where(Lead.test_data.is_(True)))).all()
            assert len(tests) == 1 and tests[0].payload["Came from"] == "Sales-xray · website-test"
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_sites_nobody_added_share_one_limit(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Sites that appeared by themselves take a workspace's leads together up to one limit;
    a site a manager added keeps its own."""
    monkeypatch.setattr(websites, "SEEN_SITES_LEADS_PER_WINDOW", 2)

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_websites_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                started = await client.post(f"{BASE}/websites/start", headers=WRITE)
                key = started.json()["key"]

                async def send(host: str, number: int) -> httpx.Response:
                    return await client.post(
                        f"{BASE}/site/lead",
                        json=_lead(
                            key,
                            u=f"https://{host}/book",
                            fields=[{"k": "Phone", "v": f"98765 001{number}", "r": "phone"}],
                        ),
                        headers=_from(f"https://{host}"),
                    )

                answers = [
                    (await send(f"page-{n}.fictional.example.com", 10 + n)).status_code
                    for n in range(3)
                ]
                assert answers == [202, 202, 429]
                added = await client.post(
                    f"{BASE}/websites", json={"address": "added.example.com"}, headers=WRITE
                )
                assert added.status_code in (200, 201), added.text
                assert (await send("added.example.com", 20)).status_code == 202
            async with setup.sessions() as db:
                phones = (await db.scalars(select(Lead.phone).order_by(Lead.phone))).all()
            assert phones == ["+919876500110", "+919876500111", "+919876500120"]
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_managers_sites_have_places_of_their_own(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Sites that appeared by themselves fill only their own places; one of them a manager
    names is the manager's from then on."""
    monkeypatch.setattr(websites, "MAX_SITES", 2)

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_websites_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                started = await client.post(f"{BASE}/websites/start", headers=WRITE)
                key = started.json()["key"]

                async def hello(host: str) -> str:
                    said = await client.post(
                        f"{BASE}/site/hello",
                        json={"k": key, "u": f"https://{host}/book"},
                        headers=_from(f"https://{host}"),
                    )
                    assert said.status_code == 200, said.text
                    return str(said.json()["site"])

                async def add(host: str) -> httpx.Response:
                    return await client.post(
                        f"{BASE}/websites", json={"address": host}, headers=WRITE
                    )

                seen = [await hello(f"seen-{n}.example.com") for n in range(3)]
                assert seen == ["active", "active", "full"]
                # The manager's own site has a place, and so has one that had appeared.
                assert (await add("ours.example.com")).status_code == 201
                named = await add("seen-0.example.com")
                assert named.status_code == 201, named.text
                assert {site["host"]: site["added"] for site in named.json()["sites"]} == {
                    "ours.example.com": "person",
                    "seen-0.example.com": "person",
                    "seen-1.example.com": "seen",
                }
                assert await hello("seen-2.example.com") == "active"
                refused = await add("third.example.com")
                assert refused.status_code == 422
                assert "up to 2 websites" in refused.json()["detail"]
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_sites_tracking_codes_reach_its_own_pages_only(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """A manager's IDs come with the hello of that site alone, live through a new key and are
    gone when emptied; the lead keeps the id its page's own event had."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_websites_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                for address in ("fictionalclinic.example.com", "other.example.com"):
                    card = (
                        await client.post(
                            f"{BASE}/websites", json={"address": address}, headers=WRITE
                        )
                    ).json()
                site_id = next(
                    s["site_id"] for s in card["sites"] if s["host"].startswith("fictional")
                )

                async def hello(key: str, site: str) -> Any:
                    answer = await client.post(
                        f"{BASE}/site/hello", json={"k": key, "u": f"{site}/"}, headers=_from(site)
                    )
                    return answer.json()

                assert await hello(card["key"], SITE) == {"ok": True, "site": "active"}
                put = f"{BASE}/websites/{site_id}/tags"
                script = await client.put(
                    put, json={"meta_pixel": "<script>alert(1)</script>"}, headers=WRITE
                )
                assert script.status_code == 422 and "only digits" in script.json()["detail"]
                saved = await client.put(
                    put,
                    json={"meta_pixel": "123456789012345", "google_ads": "AW-123456789/AbCdEfGh12"},
                    headers=WRITE,
                )
                assert saved.status_code == 200, saved.text
                tags = {"meta": "123456789012345", "ads": "AW-123456789", "label": "AbCdEfGh12"}
                key = (await client.post(f"{BASE}/websites/key", headers=WRITE)).json()["key"]
                assert key != card["key"]
                assert await hello(key, SITE) == {"ok": True, "site": "active", "tags": tags}
                assert "tags" not in await hello(key, "https://other.example.com")

                shared = "3f2b8c1e-0000-4000-8000-1234567890ab"
                sent = await client.post(
                    f"{BASE}/site/lead", json=_lead(key, eid=shared), headers=_from(SITE)
                )
                assert sent.json()["received"] is True

                # Paused, a site starts nothing; emptied, the codes are off.
                status = f"{BASE}/websites/{site_id}/status"
                await client.post(status, json={"status": "paused"}, headers=WRITE)
                assert await hello(key, SITE) == {"ok": True, "site": "paused"}
                await client.post(status, json={"status": "active"}, headers=WRITE)
                empty = {"meta_pixel": None, "google_ads": None}
                emptied = await client.put(put, json=empty, headers=WRITE)
                assert emptied.status_code == 200
                assert await hello(key, SITE) == {"ok": True, "site": "active"}
            async with setup.sessions() as db:
                lead = await db.scalar(select(Lead))
            assert lead is not None and lead.payload["website"]["event_id"] == shared
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_the_page_says_which_tags_run_and_the_manager_reads_it(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_websites_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                card = (
                    await client.post(f"{BASE}/websites", json={"address": SITE}, headers=WRITE)
                ).json()
                site_id, key = card["sites"][0]["site_id"], card["key"]
                put = f"{BASE}/websites/{site_id}/tags"
                ids = {"google_tag_manager": "gtm-fict123", "meta_pixel": "123456789012345"}
                saved = await client.put(put, json=ids, headers=WRITE)
                assert saved.status_code == 200, saved.text
                hello = await client.post(
                    f"{BASE}/site/hello", json={"k": key, "u": PAGE}, headers=_from(SITE)
                )
                assert hello.json()["tags"] == {"gtm": "GTM-FICT123", "meta": "123456789012345"}

                async def says(news: dict[str, Any], origin: str = SITE, **more: Any) -> Any:
                    return await client.post(
                        f"{BASE}/site/tags",
                        json={"k": key, "u": PAGE, "tg": news, **more},
                        headers=_from(origin),
                    )

                async def kept() -> Any:
                    return (await client.get(f"{BASE}/websites")).json()["sites"][0]["tag_news"]

                runs = {
                    "gtm": {"s": "ours", "id": "GTM-FICT123"},
                    "meta": {"s": "ours", "id": "123456789012345"},
                }
                assert (await says(runs, "https://someone-else.example.com")).status_code == 403
                assert await kept() == {}
                told = await says(runs)
                assert told.status_code == 202, told.text
                assert told.headers["access-control-allow-origin"] == SITE
                news = await kept()
                assert set(news) == {"gtm", "meta"}
                assert news["gtm"]["loaded_at"] and news["gtm"]["lead_at"] is None
                await says(runs, ev=["gtm"])
                news = await kept()
                assert news["gtm"]["lead_at"] and news["meta"]["lead_at"] is None

                # A page open since before Tag Manager was a box doesn't take it off; another
                # pixel starts with nothing said of it.
                older = await client.put(put, json={"meta_pixel": "999999999999999"}, headers=WRITE)
                (row,) = older.json()["sites"]
                assert row["tags"]["google_tag_manager"] == "GTM-FICT123"
                assert set(row["tag_news"]) == {"gtm"}

                # Two people change two tags at once: both stay. An Ads ID takes no label over.
                ads = {"google_ads": "AW-123456789/AbCdEfGh12"}
                both = await asyncio.gather(
                    client.put(put, json={"clarity": "ab12cd34ef"}, headers=WRITE),
                    client.put(put, json=ads, headers=WRITE),
                )
                assert [answer.status_code for answer in both] == [200, 200]

                async def ids_now() -> dict[str, str]:
                    (row,) = (await client.get(f"{BASE}/websites")).json()["sites"]
                    return {name: value for name, value in row["tags"].items() if value}

                assert await ids_now() == {
                    "google_tag_manager": "GTM-FICT123",
                    "meta_pixel": "999999999999999",
                    "clarity": "ab12cd34ef",
                    "google_ads": "AW-123456789",
                    "google_ads_label": "AbCdEfGh12",
                }
                # The version before writes a site's "tags" entry anew from the four it knows:
                # the later ones are kept elsewhere, so nothing is lost by going back to it.
                async with setup.sessions() as db:
                    website = (
                        (await db.scalars(select(LeadSource).where(LeadSource.kind == "webhook")))
                        .one()
                        .config["website"]
                    )
                host = SITE.removeprefix("https://").removeprefix("www.")
                assert set(website["tags"][host]) == {
                    "meta_pixel",
                    "google_ads",
                    "google_ads_label",
                }
                assert website["more_tags"][host] == {
                    "google_tag_manager": "GTM-FICT123",
                    "clarity": "ab12cd34ef",
                }
                await client.put(put, json={"google_ads": "AW-999999999"}, headers=WRITE)
                assert "google_ads_label" not in await ids_now()
                await client.put(put, json={"google_ads": None}, headers=WRITE)

                # Another company's site is not found here, and its tags stay as they are.
                other = await seed(setup.engine, role="admin")
                theirs = uuid4()
                async with setup.sessions() as db, db.begin():
                    db.add(
                        LeadSite(
                            id=theirs,
                            tenant_id=other.tenant_id,
                            host="theirs.example.com",
                            label="theirs.example.com",
                            status="active",
                            added="seen",
                            leads=0,
                            created_at=websites.utcnow(),
                            updated_at=websites.utcnow(),
                        )
                    )
                there = f"{BASE}/websites/{theirs}/tags"
                assert (await client.put(there, json=ids, headers=WRITE)).status_code == 404
                assert (await client.post(f"{there}/look", headers=WRITE)).status_code == 404

                # A new key keeps all of it; a paused site is not listened to.
                key = (await client.post(f"{BASE}/websites/key", headers=WRITE)).json()["key"]
                assert set(await kept()) == {"gtm"}
                await client.post(
                    f"{BASE}/websites/{site_id}/status", json={"status": "paused"}, headers=WRITE
                )
                assert (await says(runs)).status_code == 202
                assert set(await kept()) == {"gtm"}

                # A seller sees no tag, changes none and tests none.
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Membership)
                        .where(Membership.person_id == setup.state.person_id)
                        .values(role="member")
                    )
                assert (await client.get(f"{BASE}/websites")).status_code == 403
                assert (await client.put(put, json=ids, headers=WRITE)).status_code == 403
                assert (await client.post(f"{put}/look", headers=WRITE)).status_code == 403
        finally:
            await setup.engine.dispose()

    run(exercise())
