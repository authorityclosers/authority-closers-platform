"""Loopback-only chat journey proof against disposable migrated PostgreSQL and Next dev.

Start Next on localhost3186 and run with PYTHONPATH=packages/python:. and an explicit
AC_TEST_DATABASE_URL pointing to disposable loopback PostgreSQL. No real accounts,
provider keys or production data are used. Browser speech requires a separate phone test.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import tempfile
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn
from playwright.async_api import async_playwright, expect
from pydantic import AnyHttpUrl

from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.ask_dipak.coaching_http import install_ask_dipak_coaching_http
from ac_platform.http.routes import RouteContext
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_submission_http_postgresql import _setup

ROOT = Path(__file__).resolve().parents[2]

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--output", type=Path, required=True)
args = parser.parse_args()
OUT = args.output.resolve()
OUT.mkdir(parents=True, exist_ok=True)
UI = "http://127.0.0.1:3186"


async def main(engine):
    with tempfile.TemporaryDirectory(prefix="ask-dipak-browser-") as tmp:
        setup = await _setup(engine, Path(tmp))
        setup.settings.sales_xray_app_url = AnyHttpUrl(UI)
        ctx = RouteContext(setup.settings, setup.require_actor, setup.sessions)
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

                        async def proxy(route):
                            parsed = urlsplit(route.request.url)
                            response = await route.fetch(
                                url="http://127.0.0.1:3187"
                                + parsed.path
                                + ("?" + parsed.query if parsed.query else ""),
                                headers={
                                    **route.request.headers,
                                    "origin": UI,
                                    "cookie": setup.settings.session_cookie_name
                                    + "="
                                    + setup.token,
                                },
                            )
                            await route.fulfill(response=response)

                        await context.route("**/v1/sales-xray/ask-dipak/**", proxy)
                        page = await context.new_page()
                        await page.goto(
                            UI + "/review-fixture/ask-dipak?chat=1", wait_until="domcontentloaded"
                        )
                        await page.get_by_role("heading", name="Hey! Dipak this side.").wait_for()
                        await page.screenshot(path=str(OUT / f"{size[0]}-{theme}-home.png"))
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
                            # Reopen the real session and durable API history.
                            await page.goto(
                                UI + "/review-fixture/ask-dipak?chat=1&view=topics",
                                wait_until="domcontentloaded",
                            )
                            await page.goto(
                                UI + "/review-fixture/ask-dipak?chat=1",
                                wait_until="domcontentloaded",
                            )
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
                            await page.get_by_role("button", name="New chat", exact=True).click()
                            await page.get_by_role("button", name="History", exact=True).click()
                            await page.get_by_role("button", name=text, exact=False).last.click()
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
                                    "history": True,
                                    "overflow": False,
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
        print(
            f"Passed {len(receipts)} browser journeys with real migrated API; "
            "reduced motion in all six viewport/theme pairs."
        )


with contextmanager(conversation_harness)(ROOT) as engine:
    asyncio.run(main(engine))
