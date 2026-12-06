"""Serial, loopback-only visual proof. Browser API fixtures run the real pure KB planner.

No login, external requests, secrets, database or provider is used. DB authorization,
spend and provider admission are covered separately by the normal CI tests.
Run with PYTHONPATH=packages/python:. and Playwright's existing browser libraries.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
from itertools import product
from pathlib import Path
from urllib.parse import urlparse
from uuid import uuid4

from playwright.async_api import async_playwright

from ac_platform.ask_dipak import catalogue, chat, library

PROBE = r"""() => {
  const w = document.documentElement.clientWidth;
  const faults = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode, el = node.parentElement;
    if (!node.textContent.trim() || !el ||
        el.closest('script,style,[aria-hidden="true"],nextjs-portal')) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    let hidden = false;
    for(let p=el; p; p=p.parentElement) {
      const s=getComputedStyle(p);
      if(s.clipPath !== 'none' || s.clip !== 'auto' ||
         s.visibility === 'hidden' || s.display === 'none') {
        hidden=true; break;
      }
    }
    if(hidden) continue;
    const bounds = el.getBoundingClientRect();
    if(!bounds.width || !bounds.height) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    for(const rect of range.getClientRects()) {
      if(rect.width > 1 && (rect.left < bounds.left-1 || rect.right > bounds.right+1 ||
          rect.top < bounds.top-2 || rect.bottom > bounds.bottom+2)) {
        faults.push({text:node.textContent.trim().slice(0,70),tag:el.tagName,
          box:[bounds.left,bounds.right],textBox:[rect.left,rect.right]}); break;
      }
    }
  }
  return {pageOverflow:document.documentElement.scrollWidth>w+1,textOverflow:faults};
}"""


# Shared Sheet guards pointer input during its opening motion (SHEET_SETTLE_MS=350).
SHEET_INPUT_WAIT_MS = 380

PROOF_SHA256 = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()


async def main(args):
    if urlparse(args.url).hostname not in {"localhost", "127.0.0.1"}:
        raise ValueError("Refuses non-loopback UI")
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    served = library.bundled()
    results = []
    errors = []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        for width, theme, mode in product(args.widths, ("light", "dark"), args.modes):
            context = await browser.new_context(
                viewport={"width": width, "height": 1000 if width >= 768 else 844},
                color_scheme=theme,
                reduced_motion="reduce",
            )
            await context.add_init_script(
                f"localStorage.setItem('sales-xray:theme','{theme}');sessionStorage.setItem('ask-dipak-voice-unavailable','1')"
            )
            await context.route(
                "**/*",
                lambda route: (
                    route.continue_()
                    if urlparse(route.request.url).hostname in {"127.0.0.1", "localhost"}
                    else route.abort()
                ),
            )
            page = await context.new_page()
            page.on("pageerror", lambda error: errors.append(str(error)))
            threads = {}
            posts = []

            async def fixture(route, _request, *, threads=threads, posts=posts):
                path = urlparse(route.request.url).path
                base = "/v1/sales-xray/ask-dipak/conversations"
                parts = path.removeprefix(base).strip("/").split("/")
                if path == base:
                    body = {
                        "conversations": [
                            {k: v for k, v in t.items() if k != "messages"}
                            for t in threads.values()
                        ]
                    }
                elif path == base + "/saved":
                    body = {
                        "conversations": [
                            {k: v for k, v in t.items() if k != "messages"}
                            for t in threads.values()
                            if any(m.get("saved") for m in t["messages"])
                        ]
                    }
                elif path.startswith(base + "/"):
                    tid = parts[0]
                    if route.request.method == "POST":
                        command = route.request.post_data_json
                        old = threads.get(tid)
                        history = old["messages"] if old else []
                        answer = chat.plan(
                            command["text"],
                            served,
                            history,
                            choice=command["language"],
                            suggestion_id=command.get("suggestion_id"),
                        )
                        answer.pop("needs_ai", None)
                        answer.pop("retrieved", None)
                        posts.append(command["text"])
                        body = {
                            "id": tid,
                            "title": old["title"] if old else command["text"],
                            "created_at": "2026-12-06T08:00:00Z",
                            "updated_at": "2026-12-06T08:00:00Z",
                            "saved_answers": 0,
                            "messages": [
                                *history,
                                {
                                    "id": str(uuid4()),
                                    "role": "user",
                                    "text": command["text"],
                                    "request_id": command["request_id"],
                                },
                                {"id": str(uuid4()), "role": "assistant", **answer},
                            ],
                        }
                        threads[tid] = body
                    elif route.request.method == "PUT":
                        body = threads[tid]
                        for m in body["messages"]:
                            if m["id"] == parts[2]:
                                m["saved"] = route.request.post_data_json["saved"]
                        body["saved_answers"] = sum(bool(m.get("saved")) for m in body["messages"])
                    else:
                        body = threads[tid]
                elif "/lessons/" in path:
                    body = {
                        "version": served.version,
                        "lesson": catalogue.lesson(path.rsplit("/", 1)[-1], served.lessons),
                    }
                elif path.endswith("/progress"):
                    body = {"saved": [], "missions": []}
                elif "/progress/" in path:
                    body = {"saved": [], "missions": [parts[-1]]}
                elif "/focus/" in path or path.endswith("/growth"):
                    body = {"active": ["PB03"], "missions": [], "max_active": 6}
                else:
                    body = {"submissions": []}
                await route.fulfill(json=body)

            await page.route("**/v1/**", fixture)
            await page.goto(args.url + "/review-fixture/ask-dipak?chat=1", wait_until="networkidle")
            await page.get_by_role("heading", name="Hey! Dipak this side.").wait_for()
            await page.get_by_text("Opening your conversations…").wait_for(state="hidden")

            if mode == "chat":
                await page.get_by_role("button", name="Chat", exact=True).click()
                await page.reload(wait_until="networkidle")
                await page.get_by_role("heading", name="Hey! Dipak this side.").wait_for()
                assert (
                    await page.get_by_role("button", name="Chat", exact=True).get_attribute(
                        "aria-pressed"
                    )
                    == "true"
                )

            async def capture(state, *, page=page, width=width, theme=theme, mode=mode):
                await page.evaluate("document.fonts.ready")
                print(f"{mode} {width} {theme} {state}", flush=True)
                await page.screenshot(
                    path=str(out / f"round{args.round}-{mode}-{state}-{width}-{theme}.png"),
                    animations="disabled",
                )
                if state == "home" and mode == "chat":
                    switch = page.locator('[class*="modeSwitch"]')
                    await switch.evaluate("el => el.style.display = 'none'")
                    await page.screenshot(
                        path=str(
                            out / f"round{args.round}-chat-home-without-toggle-{width}-{theme}.png"
                        ),
                        animations="disabled",
                    )
                    await switch.evaluate("el => el.style.removeProperty('display')")
                probe = await page.evaluate(PROBE)
                results.append(
                    {"width": width, "theme": theme, "mode": mode, "state": state, **probe}
                )

            await capture("home")
            if mode == "mentor":
                assert (
                    await page.get_by_role(
                        "button", name="More ways to learn", exact=True
                    ).get_attribute("aria-expanded")
                    == "false"
                )
            else:
                assert (
                    await page.get_by_role("button", name="My missions", exact=False).count() == 1
                )
            await page.get_by_role("button", name="New chat", exact=True).click()
            await capture("chat")
            await page.get_by_role("button", name="Back to Ask Dipak home").click()
            await page.wait_for_function("!history.state?.sxOverlayDepth")
            await page.locator("textarea").fill(chat.label("PB03", "en", served.lessons))
            await page.get_by_role("button", name="Send", exact=True).click()
            await page.get_by_role("article", name="Ask Dipak reply").wait_for()
            await page.get_by_role(
                "button", name="More answer actions" if mode == "mentor" else "Copy reply"
            ).wait_for()
            await capture("answer")
            last_suggestion = page.get_by_label("Optional next questions").locator("button").last
            await last_suggestion.scroll_into_view_if_needed()
            await capture("answer-end")
            assert await last_suggestion.evaluate(
                "el => el.getBoundingClientRect().bottom <= "
                "document.querySelector('[data-notice-bar]').getBoundingClientRect().top + 2"
            )
            if width == 390:
                await page.set_viewport_size({"width": 390, "height": 500})
                await page.locator("textarea").fill("Keep my next question")
                await capture("short-viewport")
                await page.locator('[class*="answerText"] span').last.scroll_into_view_if_needed()
                await capture("short-answer-end")
                assert await page.locator("textarea").evaluate(
                    "el => el.getBoundingClientRect().bottom <= innerHeight"
                )
                await page.set_viewport_size({"width": 390, "height": 844})
            if mode == "mentor":
                await page.get_by_role("button", name="Save", exact=True).click()
                await page.get_by_role("button", name="Saved", exact=True).wait_for()
                assert len(posts) == 1
                await page.get_by_role("button", name="More answer actions").click()
                sheet = page.get_by_role("dialog").filter(
                    has=page.get_by_role("heading", name="Reply actions")
                )
                await sheet.wait_for()
                await page.wait_for_timeout(SHEET_INPUT_WAIT_MS)
                assert await sheet.locator('[aria-label="Reply actions"] button').count() == 7
                await capture("more")
                await sheet.get_by_role(
                    "button", name="End for now", exact=False
                ).scroll_into_view_if_needed()
                await capture("more-end")
                await page.go_back()
                await sheet.wait_for(state="hidden")
                assert await page.get_by_label("Ask Dipak chat", exact=True).count() == 1
                await page.go_back()
                await page.get_by_label("Ask Dipak home", exact=True).wait_for()
                assert len(posts) == 1
            else:
                assert await page.get_by_role("button", name="More answer actions").count() == 0
                assert (
                    await page.get_by_role(
                        "button", name="See full lesson · optional practice", exact=True
                    ).count()
                    == 1
                )
                await page.get_by_role("button", name="Back to Ask Dipak home").click()
                await page.get_by_label("Ask Dipak home", exact=True).wait_for()
                await page.wait_for_function("!history.state?.sxOverlayDepth")
            if mode == "mentor":
                await page.get_by_text("More ways to learn", exact=True).click()
                await page.get_by_role("dialog", name="More ways to learn").wait_for()
                await page.wait_for_timeout(SHEET_INPUT_WAIT_MS)
                await capture("learning")
                formats_toggle = page.get_by_role("button", name="All practice formats", exact=True)
                await formats_toggle.click()
                assert await formats_toggle.get_attribute("aria-expanded") == "true"
                formats = page.get_by_label("Practice formats", exact=True)
                assert await formats.locator("button").count() == 15
                await formats.locator("button").first.wait_for(state="visible")
                await capture("formats")
                await formats.locator("button").last.scroll_into_view_if_needed()
                await capture("formats-end")
                sample = page.locator("details").filter(
                    has=page.get_by_text("Suggested from sample call", exact=True)
                )
                await sample.locator("summary").click()
                assert await sample.evaluate("el => el.open")
                await sample.locator("p").wait_for(state="visible")
                assert await sample.locator("p").is_visible()
                await sample.get_by_role(
                    "button", name="Practise", exact=True
                ).scroll_into_view_if_needed()
                await capture("sample-call")
                await page.get_by_role("button", name="Continue learning").click()
                await page.get_by_label("Ask Dipak chat", exact=True).wait_for()
                assert len(posts) == 1
                # Header home and repeated app tab both return to the compact home.
                await page.get_by_role("button", name="Back to Ask Dipak home").click()
                await page.get_by_label("Ask Dipak home", exact=True).wait_for()
                await page.get_by_text("More ways to learn", exact=True).click()
                await page.wait_for_timeout(SHEET_INPUT_WAIT_MS)
                await page.get_by_role("button", name="Continue learning").click()
                await page.evaluate(
                    "window.dispatchEvent(new CustomEvent('sx:tab-again',{detail:'ask'}))"
                )
                await page.get_by_label("Ask Dipak home", exact=True).wait_for()
                await page.wait_for_function("!history.state?.sxOverlayDepth")
            # A specific short question takes the actual planner's clean no-provider fallback.
            await page.locator("textarea").fill(
                "Our competitor is 5 lakh cheaper. What should I say?"
            )
            await page.get_by_role("button", name="Send", exact=True).click()
            await page.get_by_text("related approved lesson", exact=False).first.wait_for()
            await capture("fallback")
            assert len(threads) == 2
            await context.close()
        await browser.close()
    report = {
        "fixture": "loopback browser transport, real pure KB planner, no provider",
        "round": args.round,
        "source": PROOF_SHA256,
        "results": results,
        "pageErrors": errors,
    }
    (out / f"round{args.round}-overflow.json").write_text(json.dumps(report, indent=2))
    failures = [r for r in results if r["pageOverflow"] or r["textOverflow"]]
    print(
        json.dumps({"captures": len(results), "failures": len(failures), "pageErrors": len(errors)})
    )
    if failures or errors:
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--modes", nargs="+", choices=["chat", "mentor"], default=["mentor", "chat"]
    )
    parser.add_argument("--url", default="http://127.0.0.1:3196")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--round", type=int, required=True)
    parser.add_argument("--widths", type=int, nargs="+", default=[320, 360, 390, 412, 768, 1440])
    asyncio.run(main(parser.parse_args()))
