"""Loopback-only chat journey proof against disposable migrated PostgreSQL and Next dev.

Start Next on localhost3186 and run with PYTHONPATH=packages/python:. and an explicit
AC_TEST_DATABASE_URL pointing to disposable loopback PostgreSQL. No real accounts,
provider keys or production data are used. Browser speech requires a separate phone test.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn
from playwright.async_api import async_playwright, expect
from pydantic import AnyHttpUrl

from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.ask_dipak.coaching_http import install_ask_dipak_coaching_http
from ac_platform.ask_dipak.http import install_ask_dipak_http
from ac_platform.http.routes import RouteContext
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_submission_http_postgresql import _setup

ROOT = Path(__file__).resolve().parents[2]

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--output", type=Path, required=True)
args = parser.parse_args()
OUT = args.output.resolve()
OUT.mkdir(parents=True, exist_ok=True)
# A failed rerun must never leave a previous run's success receipts in place.
for receipt_name in ("acceptance.json", "entry-points.json", "source.json", "h1v2-states.json"):
    (OUT / receipt_name).unlink(missing_ok=True)
UI = "http://127.0.0.1:3186"
HEAD = subprocess.check_output(["/usr/bin/git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
PROOF_SHA256 = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()


async def main(engine):
    with tempfile.TemporaryDirectory(prefix="ask-dipak-browser-") as tmp:
        setup = await _setup(engine, Path(tmp))
        setup.settings.sales_xray_app_url = AnyHttpUrl(UI)
        ctx = RouteContext(setup.settings, setup.require_actor, setup.sessions)
        install_ask_dipak_http(setup.app, ctx)
        install_ask_dipak_chat_http(setup.app, ctx)
        install_ask_dipak_coaching_http(setup.app, ctx)
        ready = asyncio.Event()

        class ProofServer(uvicorn.Server):
            async def startup(self, sockets=None):
                await super().startup(sockets)
                ready.set()

        server = ProofServer(
            uvicorn.Config(
                setup.app, host="127.0.0.1", port=3187, log_level="error", access_log=False
            )
        )
        task = asyncio.create_task(server.serve())
        receipts = []
        entry_receipts = []
        h1v2_receipts = []
        try:
            await asyncio.wait_for(ready.wait(), timeout=10)
            async with async_playwright() as pw:
                browser = await pw.chromium.launch(headless=True)
                for size in [(360, 740), (390, 844), (1440, 1000)]:
                    for theme in ["light", "dark"]:
                        context = await browser.new_context(
                            viewport={"width": size[0], "height": size[1]}, color_scheme=theme
                        )
                        await context.add_cookies(
                            [
                                {
                                    "name": setup.settings.session_cookie_name,
                                    "value": setup.token,
                                    "url": UI,
                                    "secure": False,
                                    "httpOnly": True,
                                }
                            ]
                        )
                        await context.add_init_script(
                            f"localStorage.setItem('sales-xray:theme','{theme}');"
                        )

                        # Every viewport/theme must start with an unticked mission,
                        # so prior journeys cannot mask first-time activation races.
                        api_headers = {
                            "origin": UI,
                            "cookie": setup.settings.session_cookie_name + "=" + setup.token,
                        }
                        # Each visual home starts empty for the same disposable seller.
                        # Delete only harness-owned conversations through the real private API.
                        existing = await context.request.get(
                            "http://127.0.0.1:3187/v1/sales-xray/ask-dipak/conversations",
                            headers=api_headers,
                        )
                        assert existing.status == 200
                        for conversation in (await existing.json())["conversations"]:
                            removed = await context.request.delete(
                                "http://127.0.0.1:3187/v1/sales-xray/ask-dipak/conversations/"
                                + conversation["id"],
                                headers=api_headers,
                            )
                            assert removed.status == 200
                        reset = await context.request.put(
                            "http://127.0.0.1:3187/v1/sales-xray/ask-dipak/progress/PB03",
                            headers=api_headers,
                            data={"item": "mission", "on": False},
                        )
                        assert reset.status == 200
                        mission_writes = []
                        api_errors = []

                        # Only the chat/lesson/progress/mission routes reach the
                        # disposable API. Every other app read is fictional or
                        # explicitly refused; no dev/staging account is used.
                        async def fixture_api(
                            route, _request, *, mission_writes=mission_writes, api_errors=api_errors
                        ):
                            parsed = urlsplit(route.request.url)
                            path = parsed.path
                            person = str(setup.state.person_id)
                            tenant = str(setup.state.tenant_id)
                            if path.startswith("/v1/sales-xray/ask-dipak/"):
                                is_mission_write = route.request.method == "PUT" and path in {
                                    "/v1/sales-xray/ask-dipak/progress/PB03",
                                    "/v1/sales-xray/ask-dipak/focus/PB03",
                                }
                                body = route.request.post_data_json if is_mission_write else None
                                tracked = is_mission_write and (
                                    "/focus/" in path or body.get("item") == "mission"
                                )
                                if tracked:
                                    mission_writes.append(
                                        {"event": "request", "path": path, **body}
                                    )
                                    if body.get("item") == "mission":
                                        # A slow save deterministically exposes an early focus call.
                                        await asyncio.sleep(0.35)
                                response = await route.fetch(
                                    max_retries=2 if route.request.method == "GET" else 0,
                                    url="http://127.0.0.1:3187"
                                    + path
                                    + ("?" + parsed.query if parsed.query else ""),
                                    headers={
                                        **route.request.headers,
                                        "origin": UI,
                                        "cookie": setup.settings.session_cookie_name
                                        + "="
                                        + setup.token,
                                    },
                                )
                                if response.status >= 400:
                                    api_errors.append({"path": path, "status": response.status})
                                if tracked:
                                    mission_writes.append(
                                        {
                                            "event": "response",
                                            "path": path,
                                            "status": response.status,
                                        }
                                    )
                                await route.fulfill(response=response)
                                return
                            workspace = {"tenant_id": tenant, "name": "Fictional workspace"}
                            fixtures = {
                                "/v1/me/workspaces": {
                                    "person_id": person,
                                    "session_id": "00000000-0000-4000-8000-000000000005",
                                    "selected_tenant_id": tenant,
                                    "workspaces": [workspace],
                                },
                                "/v1/me/sales-xray-workspaces": {
                                    "selected_tenant_id": tenant,
                                    "workspaces": [
                                        {
                                            **workspace,
                                            "kind": "organisation",
                                            "role": "member",
                                            "sales_xray_enabled": True,
                                        }
                                    ],
                                },
                                "/v1/lead-desk": {
                                    "me": {
                                        "person_id": person,
                                        "name": "Fictional seller",
                                        "role": "member",
                                        "can_manage": False,
                                    },
                                    "numbers": {
                                        "calls": 0,
                                        "connected": 0,
                                        "talk_seconds": 0,
                                        "follow_ups_done": 0,
                                        "new_assigned": 0,
                                    },
                                    "counts": {
                                        "open": 0,
                                        "new": 0,
                                        "follow_up_due": 0,
                                        "not_connected": 0,
                                        "later_today": 0,
                                        "unassigned": 0,
                                        "overdue": 0,
                                        "call_back": 0,
                                    },
                                    "queue": [],
                                    "call_mode": "phone",
                                    "sandbox": False,
                                    "generated_at": "2026-12-02T12:00:00Z",
                                    "upcoming": [],
                                    "templates": [],
                                    "call_back": [],
                                },
                                "/v1/lead-desk/leads": {
                                    "leads": [],
                                    "total": 0,
                                    "next_offset": None,
                                    "stage_counts": {},
                                    "view_counts": {"to_call": 0, "follow_ups": 0, "all": 0},
                                },
                                "/v1/lead-desk/next": None,
                                "/v1/lead-desk/sides": {
                                    "inbound": {
                                        "leads": 0,
                                        "new": 0,
                                        "to_call": 0,
                                        "follow_ups": 0,
                                    },
                                    "cold": {"imported": 0, "unworked": 0, "attempted": 0},
                                },
                                "/v1/conversation/acquisition/submissions": {
                                    "submissions": [],
                                    "next_cursor": None,
                                },
                            }
                            if path in fixtures and route.request.method == "GET":
                                await route.fulfill(json=fixtures[path])
                            else:
                                await route.fulfill(
                                    status=404, json={"detail": "Fictional proof only"}
                                )

                        async def loopback_only(route):
                            if urlsplit(route.request.url).hostname not in {
                                "127.0.0.1",
                                "localhost",
                            }:
                                await route.abort()
                            else:
                                await route.fallback()

                        await context.route("**/v1/**", fixture_api)
                        await context.route("**/*", loopback_only)
                        page = await context.new_page()
                        await page.goto(UI + "/ask-dipak", wait_until="domcontentloaded")
                        await page.get_by_role("heading", name="Hey! Dipak this side.").wait_for()
                        await page.screenshot(path=str(OUT / f"{size[0]}-{theme}-home.png"))
                        small_targets = await page.evaluate("""()=>[...document.querySelectorAll(
                          '[aria-label="Ask Dipak chat"] button,'+
                          '[aria-label="Ask Dipak chat"] select'
                        )].flatMap(e=>{const r=e.getBoundingClientRect();
                          return r.width&&r.height&&(r.width<43.9||r.height<43.9)
                            ?[{label:e.getAttribute('aria-label')||e.textContent,
                               width:r.width,height:r.height}]:[];})""")
                        assert not small_targets, small_targets
                        if size[0] < 500:
                            # The page uses viewport-fit=cover. The chat replaces the
                            # shell bar, so retain its real env() top safe area.
                            cdp = await context.new_cdp_session(page)
                            await cdp.send(
                                "Emulation.setSafeAreaInsetsOverride",
                                {
                                    "insets": {
                                        "top": 47,
                                        "topMax": 47,
                                        "bottom": 0,
                                        "left": 0,
                                        "right": 0,
                                    },
                                },
                            )
                            await page.wait_for_function("""()=>getComputedStyle(
                              document.querySelector('[aria-label="Ask Dipak chat"] header')
                            ).paddingTop==='47px'""")
                            for action in ["History", "New chat"]:
                                bounds = await page.get_by_role(
                                    "button", name=action, exact=True
                                ).bounding_box()
                                assert bounds and bounds["y"] >= 47, bounds
                            await page.screenshot(
                                path=str(OUT / f"{size[0]}-{theme}-safe-area-47.png")
                            )
                            await page.set_viewport_size({"width": size[0], "height": 420})
                            await page.wait_for_function("""()=>{
                              const bar=document.querySelector('[data-compact]')
                                .getBoundingClientRect();
                              const nav=document.querySelector(
                                'nav[aria-label="Mobile Sales Xray navigation"]'
                              ).getBoundingClientRect();
                              return bar.bottom<=nav.top&&bar.bottom<=innerHeight;
                            }""")
                            for action in ["History", "New chat"]:
                                bounds = await page.get_by_role(
                                    "button", name=action, exact=True
                                ).bounding_box()
                                assert bounds and bounds["y"] >= 47, bounds
                            await page.screenshot(
                                path=str(OUT / f"{size[0]}-{theme}-safe-area-47-short.png")
                            )
                            await page.set_viewport_size({"width": size[0], "height": size[1]})
                            await cdp.send(
                                "Emulation.setSafeAreaInsetsOverride",
                                {
                                    "insets": {
                                        "top": 0,
                                        "topMax": 0,
                                        "bottom": 0,
                                        "left": 0,
                                        "right": 0,
                                    },
                                },
                            )
                            await page.wait_for_function("""()=>getComputedStyle(
                              document.querySelector('[aria-label="Ask Dipak chat"] header')
                            ).paddingTop==='0px'""")
                            await cdp.detach()
                        # Picked H1v2 states use real stored guidance, not concept copy.
                        await page.get_by_role("textbox", name="Your sales question").fill(
                            "ग्राहक कह रहा है कीमत ज़्यादा है"
                        )
                        await page.get_by_role("button", name="Send", exact=True).click()
                        choices = page.locator('[aria-label="Optional next questions"]')
                        await choices.wait_for()
                        await page.screenshot(
                            path=str(OUT / f"{size[0]}-{theme}-h1v2-2-diagnosis.png")
                        )
                        await choices.locator("button").nth(1).click()
                        full = page.get_by_role("button", name="Show full reply", exact=True)
                        await full.wait_for()
                        await page.screenshot(
                            path=str(OUT / f"{size[0]}-{theme}-h1v2-3-streaming.png")
                        )
                        # The screenshot consumes part of the natural reveal interval.
                        # Observe completion here; all 24 journeys below click Show full
                        # immediately, without a screenshot racing the transient control.
                        await (
                            page.locator('[aria-label="Ask Dipak reply"]')
                            .last.locator('[aria-label="Optional next questions"]')
                            .wait_for()
                        )
                        await page.screenshot(
                            path=str(OUT / f"{size[0]}-{theme}-h1v2-4-answer.png")
                        )
                        assert await page.locator('[aria-label="Ask Dipak reply"]').last.evaluate(
                            """e=>[...e.querySelectorAll('button')].every(b=>{
                              const r=b.getBoundingClientRect();
                              return r.width>=43.9&&r.height>=43.9;
                            })"""
                        )
                        trigger = page.get_by_role("button", name="History", exact=True)
                        await trigger.click()
                        drawer = page.get_by_role("dialog", name="Conversation history")
                        await expect(drawer).to_be_visible()
                        # Native modal keeps keyboard focus inside and Escape restores trigger.
                        await page.keyboard.press("Tab")
                        assert await drawer.evaluate("d=>d.contains(document.activeElement)")
                        await page.screenshot(
                            path=str(OUT / f"{size[0]}-{theme}-h1v2-5-history.png")
                        )
                        await page.keyboard.press("Escape")
                        await expect(drawer).not_to_be_visible()
                        await expect(trigger).to_be_focused()
                        await page.goto(UI + "/ask-dipak?view=history")
                        await expect(
                            page.get_by_role("dialog", name="Conversation history")
                        ).to_be_visible()
                        await page.get_by_role("button", name="Close history", exact=True).click()
                        await page.goto(UI + "/ask-dipak")
                        await page.get_by_role("button", name="New chat", exact=True).click()
                        h1v2_receipts.append(
                            {
                                "viewport": size,
                                "theme": theme,
                                "five_states": True,
                                "top_safe_area_47px": size[0] < 500,
                                "guidance": "real API, competitor branch PB03",
                                "modal_focus_and_escape": True,
                                "direct_history_route": True,
                            }
                        )
                        for language, text in [
                            ("en", "customer says price is high"),
                            ("hi", "ग्राहक कहता है कीमत बहुत ज्यादा है"),
                            ("mr", "ग्राहक म्हणतो किंमत खूप महाग आहे"),
                            ("hinglish", "customer bolta hai price bahut high hai"),
                        ]:
                            await page.get_by_role("button", name="New chat", exact=True).click()
                            await page.locator("#chat-language").select_option("auto")
                            field = page.get_by_role("textbox", name="Your sales question")
                            await field.fill(text)
                            await page.get_by_role("button", name="Send", exact=True).click()
                            suggestions = page.locator('[aria-label="Optional next questions"]')
                            await suggestions.wait_for()
                            assert await suggestions.locator("button").count() == 4
                            diagnosis = page.locator('[aria-label="Ask Dipak reply"]').last
                            question = diagnosis.locator("strong")
                            await expect(question).to_be_visible()
                            assert await question.evaluate(
                                "e=>getComputedStyle(e).display==='block'&&"
                                "Number(getComputedStyle(e).fontWeight)>=600"
                            )
                            expected_hint = {
                                "en": "No right or wrong answer. Pick the closest.",
                                "hi": "कोई सही या ग़लत जवाब नहीं। जो सबसे क़रीब लगे, वही चुनिए।",
                                "mr": "कोणतेही उत्तर बरोबर किंवा चूक नाही. सर्वात जवळचा पर्याय निवडा.",
                                "hinglish": (
                                    "Koi sahi ya galat jawab nahi. "
                                    "Jo sabse kareeb lage, woh chuniye."
                                ),
                            }[language]
                            assert (
                                await suggestions.evaluate("e=>e.nextElementSibling.textContent")
                                == expected_hint
                            )
                            assert (
                                await suggestions.locator("button").last.locator("svg").count() == 1
                            )
                            assert "₹" not in await diagnosis.inner_text()
                            assert await field.get_attribute("placeholder") == (
                                "Ask in English, हिंदी or मराठी"
                            )
                            await suggestions.locator("button").first.click()
                            full = page.get_by_role("button", name="Show full reply", exact=True)
                            await full.wait_for()
                            await full.click()
                            latest = page.locator('[aria-label="Ask Dipak reply"]').last
                            assert "PB04" in await latest.inner_text()
                            before = await latest.locator(
                                '[aria-label="Optional next questions"]'
                            ).inner_text()
                            await latest.locator(
                                '[aria-label="Optional next questions"] button'
                            ).first.click()
                            full = page.get_by_role("button", name="Show full reply", exact=True)
                            if await full.count():
                                await full.click()
                            await (
                                page.locator('[aria-label="Ask Dipak reply"]')
                                .last.locator('[aria-label="Optional next questions"]')
                                .wait_for()
                            )
                            assert (
                                await page.locator('[aria-label="Optional next questions"]').count()
                                == 1
                            )
                            after = await page.locator(
                                '[aria-label="Optional next questions"]'
                            ).inner_text()
                            assert before != after
                            await expect(
                                page.locator('[aria-label="Ask Dipak reply"]')
                            ).to_have_count(3)
                            assert await page.locator("html").evaluate(
                                "(e)=>e.scrollWidth<=innerWidth"
                            )
                            await field.fill("Keep my unsent draft")
                            # Click the shipped global tabs, letting Next unmount
                            # Ask Dipak and render the real Leads route. Do not
                            # substitute a topics view for a global tab switch.
                            if size[0] < 500:
                                nav = page.get_by_role(
                                    "navigation", name="Mobile Sales Xray navigation", exact=True
                                )
                            else:
                                nav = page.get_by_role(
                                    "complementary", name="Sales Xray navigation", exact=True
                                )
                            await nav.locator('a[href="/leads"]').first.click()
                            await expect(page).to_have_url(UI + "/leads")
                            await expect(
                                page.locator('[aria-label="Ask Dipak chat"]')
                            ).to_have_count(0)
                            await expect(
                                nav.locator('a[href="/leads"][aria-current="page"]')
                            ).to_have_count(1)
                            await page.get_by_text(
                                "Nobody to call right now", exact=True
                            ).wait_for()
                            await expect(
                                page.get_by_role("button", name="Finding next call…", exact=True)
                            ).to_have_count(0)
                            await page.screenshot(path=str(OUT / f"{size[0]}-{theme}-leads.png"))
                            if size[0] < 500:
                                await nav.locator('a[href="/ask-dipak"]').click()
                            else:
                                # The shipped desktop rail groups Coaching under
                                # Results; Back returns directly to this chat.
                                await page.go_back()
                            await expect(page).to_have_url(UI + "/ask-dipak")
                            await expect(
                                page.get_by_role("textbox", name="Your sales question")
                            ).to_have_value("Keep my unsent draft")
                            await expect(
                                page.locator('[aria-label="Ask Dipak reply"]')
                            ).to_have_count(3)
                            composer = await page.locator("[data-compact]").bounding_box()
                            navigation = await page.locator(
                                'nav[aria-label="Mobile Sales Xray navigation"]'
                            ).bounding_box()
                            if navigation:
                                assert composer["y"] + composer["height"] <= navigation["y"]
                            await page.screenshot(
                                path=str(OUT / f"{size[0]}-{theme}-{language}-thread.png")
                            )
                            await page.get_by_role("button", name="History", exact=True).click()
                            await page.get_by_role(
                                "button", name="Start new chat", exact=True
                            ).click()
                            await page.get_by_role("button", name="History", exact=True).click()
                            await (
                                page.get_by_role("dialog", name="Conversation history")
                                .get_by_role("button", name=text, exact=True)
                                .first.click()
                            )
                            await expect(
                                page.locator('[aria-label="Ask Dipak reply"]')
                            ).to_have_count(3)
                            receipts.append(
                                {
                                    "viewport": size,
                                    "theme": theme,
                                    "language": language,
                                    "diagnosis": True,
                                    "full_reply": True,
                                    "changed_suggestions": True,
                                    "draft_resume": True,
                                    "global_leads_tab_and_back": True,
                                    "history": True,
                                    "overflow": False,
                                }
                            )
                        await (
                            page.locator('[aria-label="Ask Dipak reply"]')
                            .last.get_by_role(
                                "button", name="See full lesson · optional practice", exact=True
                            )
                            .click()
                        )
                        await expect(page).to_have_url(UI + "/ask-dipak?lesson=PB03")
                        await page.locator('[data-part="turn"]').wait_for()
                        await page.locator("[data-answer-gate] button").click()
                        # Existing lesson practice and mission state stay on the
                        # canonical PB03 ID, through the real progress API.
                        bookmark = page.get_by_role("button", name="Save lesson", exact=True)
                        if await bookmark.count():
                            await bookmark.click()
                        await expect(
                            page.get_by_role("button", name="Remove saved lesson", exact=True)
                        ).to_have_attribute("aria-pressed", "true")
                        # The desktop rail repeats the mission control; use the
                        # lesson's own mission section for the same action.
                        commit = page.locator('[data-part="mission"] button[aria-pressed="false"]')
                        await expect(commit).to_be_enabled()
                        await commit.click()
                        undo = page.locator('[data-part="mission"] button[aria-pressed="true"]')
                        await expect(undo).to_be_disabled()
                        await expect(undo).to_be_enabled()
                        first_growth = await context.request.get(
                            "http://127.0.0.1:3187/v1/sales-xray/ask-dipak/growth",
                            headers=api_headers,
                        )
                        assert first_growth.status == 200
                        assert "PB03" in (await first_growth.json())["active"]
                        # Undo also waits for its save; re-commit proves the control
                        # is usable again, without a Missions-screen workaround.
                        await undo.click()
                        await expect(commit).to_be_disabled()
                        await expect(commit).to_be_enabled()
                        undone = await context.request.get(
                            "http://127.0.0.1:3187/v1/sales-xray/ask-dipak/growth",
                            headers=api_headers,
                        )
                        assert undone.status == 200
                        assert "PB03" not in (await undone.json())["active"]
                        await commit.click()
                        await expect(undo).to_be_enabled()
                        expected_writes = []
                        for on in (True, False, True):
                            for endpoint, body in (
                                ("progress", {"item": "mission", "on": on}),
                                ("focus", {"active": on}),
                            ):
                                path = f"/v1/sales-xray/ask-dipak/{endpoint}/PB03"
                                expected_writes.extend(
                                    [
                                        {"event": "request", "path": path, **body},
                                        {"event": "response", "path": path, "status": 200},
                                    ]
                                )
                        assert mission_writes == expected_writes, mission_writes
                        assert not api_errors, api_errors
                        await expect(
                            page.locator('[data-part="mission"] [data-mission-state]')
                        ).to_have_attribute("data-mission-state", "on")
                        await expect(page.locator('[data-lesson-state="failed"]')).to_have_count(0)
                        await page.screenshot(path=str(OUT / f"{size[0]}-{theme}-full-lesson.png"))
                        # Browser Back returns to the same thread and unsent draft.
                        await page.go_back()
                        await expect(
                            page.get_by_role("textbox", name="Your sales question")
                        ).to_have_value("Keep my unsent draft")
                        await expect(page.locator('[aria-label="Ask Dipak reply"]')).to_have_count(
                            3
                        )
                        await page.get_by_role("button", name="History", exact=True).click()
                        await page.get_by_role("button", name="My missions", exact=False).click()
                        await expect(page).to_have_url(UI + "/ask-dipak?view=missions")
                        await page.get_by_role(
                            "heading", name="My Next-call missions", exact=True
                        ).wait_for()
                        mission = page.locator('[data-mission="PB03"]')
                        await mission.wait_for()
                        activate = mission.get_by_role("button", name="Make active", exact=True)
                        await expect(activate).to_have_count(0)
                        await expect(
                            mission.get_by_role("button", name="Drop", exact=True)
                        ).to_be_visible()
                        await expect(page.locator("[data-missions-empty]")).to_have_count(0)
                        await page.screenshot(path=str(OUT / f"{size[0]}-{theme}-missions.png"))
                        await page.go_back()
                        await expect(
                            page.get_by_role("textbox", name="Your sales question")
                        ).to_have_value("Keep my unsent draft")
                        entry_receipts.append(
                            {
                                "viewport": size,
                                "theme": theme,
                                "lesson_id": "PB03",
                                "full_lesson_and_back": True,
                                "missions_and_back": True,
                                "canonical_bookmark_and_mission": True,
                                "first_time_mission_active_from_lesson": True,
                                "delayed_save_ms": 350,
                                "undo_and_recommit": True,
                                "missions_make_active_workaround": False,
                                "mission_write_order": mission_writes,
                                "api_errors": api_errors,
                            }
                        )
                        await page.emulate_media(reduced_motion="reduce")
                        await page.get_by_role("button", name="New chat", exact=True).click()
                        await page.get_by_role("textbox", name="Your sales question").fill("PB03")
                        await page.get_by_role("button", name="Send", exact=True).click()
                        await page.locator('[aria-label="Optional next questions"]').wait_for()
                        assert (
                            await page.get_by_role(
                                "button", name="Show full reply", exact=True
                            ).count()
                            == 0
                        )
                        if size[0] < 500:
                            await page.set_viewport_size({"width": size[0], "height": 420})
                            await page.get_by_role("textbox", name="Your sales question").focus()
                            await page.wait_for_timeout(100)
                            composer = await page.locator("[data-compact]").bounding_box()
                            navigation = await page.locator(
                                'nav[aria-label="Mobile Sales Xray navigation"]'
                            ).bounding_box()
                            assert composer["y"] + composer["height"] <= navigation["y"]
                            await page.screenshot(
                                path=str(OUT / f"{size[0]}-{theme}-short-viewport.png")
                            )
                        await context.unroute_all(behavior="wait")
                        await context.close()
                await browser.close()
        finally:
            server.should_exit = True
            await task
            await setup.engine.dispose()
        (OUT / "acceptance.json").write_text(json.dumps(receipts, indent=2) + "\n")
        (OUT / "h1v2-states.json").write_text(json.dumps(h1v2_receipts, indent=2) + "\n")
        (OUT / "entry-points.json").write_text(json.dumps(entry_receipts, indent=2) + "\n")
        source = {
            "head": HEAD,
            "proof_sha256": PROOF_SHA256,
            "journeys": len(receipts),
            "entry_point_journeys": len(entry_receipts),
            "routes": [
                "/ask-dipak",
                "/leads",
                "/ask-dipak?lesson=PB03",
                "/ask-dipak?view=missions",
            ],
            "chat_lessons_progress_missions": "real API and disposable migrated PostgreSQL",
            "identity_and_leads": "fictional browser API responses",
            "report_context_turn": "deferred by driver to slice 4",
            "real_phone_validated": False,
        }
        (OUT / "source.json").write_text(json.dumps(source, indent=2) + "\n")
        print(
            f"Passed {len(receipts)} browser journeys with real migrated API; "
            "global Leads switch/back, lesson/mission entry, and reduced motion "
            "in all six viewport/theme pairs."
        )


with contextmanager(conversation_harness)(ROOT) as engine:
    asyncio.run(main(engine))
