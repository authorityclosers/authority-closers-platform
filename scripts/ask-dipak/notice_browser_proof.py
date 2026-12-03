"""Local browser regression for notifications above the chat composer.

Run Next on loopback3186. Every API response is fictional and all nonlocal
requests are blocked; no accounts, providers or database are used.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
UI = "http://127.0.0.1:3186"
TITLE = "Asha Fictional is your lead now"
PERSON = "00000000-0000-4000-8000-000000000002"
TENANT = "00000000-0000-4000-8000-000000000004"
SESSION = "00000000-0000-4000-8000-000000000005"
HEAD = subprocess.check_output(["/usr/bin/git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
PROOF_SHA256 = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
WORKSPACE = {"tenant_id": TENANT, "name": "Fictional workspace"}


async def main(output: Path, voice: bool = False) -> None:
    receipts = []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        for width, height in [(360, 740), (390, 844), (1440, 1000)]:
            for theme in ["light", "dark"]:
                for motion in ["no-preference", "reduce"]:
                    name = f"{width}-{theme}-{motion}"
                    print("Testing " + name, flush=True)
                    context = await browser.new_context(
                        viewport={"width": width, "height": height},
                        color_scheme=theme,
                        reduced_motion=motion,
                        service_workers="block",
                    )
                    await context.add_init_script(
                        f"localStorage.setItem('sales-xray:theme','{theme}');"
                    )
                    if voice:
                        # Contract/geometry fixture only: no claim about device recognition.
                        await context.add_init_script("""window.SpeechRecognition=class {
                          start(){window.__chatSpeech=this;}
                          abort(){} stop(){this.onend?.();}
                        };""")
                    writes = []

                    async def fixture(route, writes=writes):
                        parsed = urlsplit(route.request.url)
                        if parsed.hostname not in {"127.0.0.1", "localhost"}:
                            await route.abort()
                            return
                        path = parsed.path
                        if not path.startswith("/v1/"):
                            await route.continue_()
                            return
                        data = {
                            "/v1/me/workspaces": {
                                "person_id": PERSON,
                                "session_id": SESSION,
                                "selected_tenant_id": TENANT,
                                "workspaces": [WORKSPACE],
                            },
                            "/v1/me/sales-xray-workspaces": {
                                "selected_tenant_id": TENANT,
                                "workspaces": [
                                    {
                                        **WORKSPACE,
                                        "kind": "organisation",
                                        "role": "member",
                                        "sales_xray_enabled": True,
                                    }
                                ],
                            },
                            "/v1/updates": {"notes": [], "unseen_count": 0},
                            "/v1/notifications": {
                                "notifications": [
                                    {
                                        "id": "fictional-composer-notice",
                                        "kind": "lead_assigned",
                                        "title": TITLE,
                                        "body": "Fictional enquiry for a local layout check.",
                                        "href": "/leads",
                                        "urgent": True,
                                        "created_at": datetime.now(UTC).isoformat(),
                                        "read": False,
                                    }
                                ],
                                "unread_count": 1,
                            },
                            "/v1/sales-xray/ask-dipak/conversations": {"conversations": []},
                            "/v1/sales-xray/ask-dipak/growth": {
                                "max_active": 6,
                                "active": [],
                                "missions": [],
                            },
                            "/v1/sales-xray/ask-dipak/progress": {
                                "saved": [],
                                "missions": [],
                                "missions_done": 0,
                            },
                            "/v1/conversation/acquisition/submissions": {
                                "submissions": [],
                                "next_cursor": None,
                            },
                        }
                        if route.request.method != "GET":
                            writes.append(path)
                        if path in data:
                            await route.fulfill(json=data[path])
                        else:
                            await route.fulfill(status=404, json={"detail": "Fictional proof only"})

                    await context.route("**/*", fixture)
                    page = await context.new_page()
                    page.set_default_timeout(20000)
                    await page.goto(UI + "/ask-dipak", wait_until="domcontentloaded")
                    await page.get_by_role("heading", name="Hey! Dipak this side.").wait_for()
                    await expect(
                        page.get_by_role("button", name="New chat", exact=True)
                    ).to_be_enabled()
                    await expect(
                        page.get_by_role("navigation", name="Mobile Sales Xray navigation")
                        if width < 500
                        else page.get_by_role("complementary", name="Sales Xray navigation")
                    ).to_be_visible()
                    # Wait for the shipped shell's entry animation before focusing.
                    await page.wait_for_timeout(700)
                    field = page.get_by_role("textbox", name="Your sales question")
                    await field.fill("Keep my editable fictional draft")
                    notice = page.locator("[data-placed]").filter(has_text=TITLE)
                    await expect(notice).to_be_visible()

                    async def geometry(page=page):
                        return await page.evaluate(
                            """title=>{
                              const card=[...document.querySelectorAll('[data-placed]')]
                                .find(e=>e.textContent.includes(title));
                              const bar=document.querySelector('[data-notice-bar]');
                              const send=[...bar.querySelectorAll('button')]
                                .find(e=>e.textContent.trim()==='Send');
                              const field=bar.querySelector('textarea');
                              // A placement/resize frame can briefly remove the card.
                              // Count that as not settled, within the same timeout.
                              if(!card||!send||!field)return {above:false,send_clear:false,
                                field_clear:false,onscreen:false,notice_bottom:null,
                                composer_top:null,measurable:false};
                              const a=card.getBoundingClientRect(),b=bar.getBoundingClientRect();
                              const clear=e=>{const r=e.getBoundingClientRect();
                                return [0.2,0.5,0.8].every(f=>e.contains(
                                  document.elementFromPoint(r.x+r.width/2,r.y+r.height*f)));};
                              return {notice_bottom:a.bottom,composer_top:b.top,
                                above:a.bottom<=b.top,send_clear:clear(send),field_clear:clear(field),
                                onscreen:a.top>=0&&a.bottom<=innerHeight};
                            }""",
                            TITLE,
                        )

                    async def settled(page=page, geometry=geometry, name=name):
                        stable = 0
                        for _ in range(60):
                            result = await geometry()
                            if (
                                all(
                                    result[k]
                                    for k in ["above", "send_clear", "field_clear", "onscreen"]
                                )
                                and result["composer_top"] - result["notice_bottom"] <= 24
                            ):
                                stable += 1
                                if stable >= 6:
                                    return result
                            else:
                                stable = 0
                            await page.wait_for_timeout(50)
                        result["layout"] = await page.evaluate("""()=>({
                            scroll:scrollY,
                            root:document.querySelector('[aria-label="Ask Dipak chat"]')
                              .getBoundingClientRect().toJSON(),
                            main:document.getElementById('main-content').getBoundingClientRect().toJSON(),
                            lift:document.querySelector('[data-corner-own]')?.parentElement?.style.cssText,
                            corner:document.documentElement.style.cssText})""")
                        print(json.dumps(result), flush=True)
                        await page.screenshot(path=str(output / f"{name}-FAILED.png"))
                        raise AssertionError("notice_covers_composer")

                    normal = await settled()
                    # Open the actual notice: its full actions also remain above typing.
                    folded = notice.locator('button[aria-expanded="false"]')
                    if await folded.count():
                        await folded.click()
                    expanded = await settled()
                    await field.focus()
                    expanded = await settled()
                    await expect(field).to_have_value("Keep my editable fictional draft")
                    await expect(notice).to_be_visible()
                    await page.screenshot(path=str(output / f"{name}.png"))
                    short = None
                    if width < 500:
                        await page.set_viewport_size({"width": width, "height": 420})
                        await field.focus()
                        short = await settled()
                        await page.screenshot(path=str(output / f"{name}-short.png"))
                    voice_states = []
                    if voice:
                        for choice, expected in [
                            ("en", "en-IN"),
                            ("hi", "hi-IN"),
                            ("mr", "mr-IN"),
                            ("hinglish", "hi-IN"),
                        ]:
                            await page.locator("#chat-language").select_option(choice)
                            await page.get_by_role(
                                "button", name="Speak question", exact=True
                            ).click()
                            assert await page.evaluate("window.__chatSpeech.lang") == expected
                            await expect(
                                page.get_by_role("button", name="Stop microphone", exact=True)
                            ).to_be_visible()
                            listening = await settled()
                            await page.screenshot(path=str(output / f"{name}-mic-{choice}.png"))
                            await page.get_by_role("button", name="Cancel", exact=True).click()
                            await expect(field).to_have_value("Keep my editable fictional draft")
                            await page.get_by_role(
                                "button", name="Speak question", exact=True
                            ).click()
                            await page.evaluate("""()=>{const s=window.__chatSpeech;
                              s.onresult({results:[[{transcript:'fictional reviewed words'}]]});
                              s.onend();}""")
                            await expect(field).to_have_value(
                                "Keep my editable fictional draft fictional reviewed words"
                            )
                            assert not writes, "recognition_must_never_auto_send"
                            await field.fill("Keep my editable fictional draft")
                            voice_states.append(
                                {
                                    "language": choice,
                                    "recognition_language": expected,
                                    "listening_geometry": listening,
                                    "cancel_restores_draft": True,
                                    "editable_without_sending": True,
                                }
                            )
                    # Grow the actual composer without changing the viewport: its
                    # ResizeObserver must move the notice, including on desktop.
                    await field.evaluate("e=>{e.style.minHeight='88px';}")
                    grown = await settled()
                    await expect(notice).to_be_visible()
                    assert not writes, "typing_must_not_acknowledge_or_send"
                    assert await page.locator("html").evaluate("e=>e.scrollWidth<=innerWidth")
                    await notice.get_by_role("button", name="Dismiss", exact=True).click()
                    await expect(notice).to_have_count(0)
                    await expect(field).to_have_value("Keep my editable fictional draft")
                    receipts.append(
                        {
                            "viewport": [width, height],
                            "theme": theme,
                            "motion": motion,
                            "normal": normal,
                            "expanded": expanded,
                            "short": short,
                            "grown_composer": grown,
                            "draft_preserved": True,
                            "explicit_dismissal": True,
                            "no_writes": True,
                            "voice_contract_fixture": voice_states,
                        }
                    )
                    await context.close()
        await browser.close()
    await asyncio.to_thread(
        (output / "acceptance.json").write_text,
        json.dumps(
            {
                "head": HEAD,
                "proof_sha256": PROOF_SHA256,
                "api": "fictional fixtures only; no database/accounts/provider",
                "real_phone": False,
                "journeys": receipts,
            },
            indent=2,
        )
        + "\n",
    )
    print(f"Passed {len(receipts)} notification/composer journeys.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--voice",
        action="store_true",
        help="Exercise browser speech contract with an explicit fictional recognizer",
    )
    args = parser.parse_args()
    output = args.output
    output.mkdir(parents=True, exist_ok=True)
    (output / "acceptance.json").unlink(missing_ok=True)
    asyncio.run(main(output, args.voice))
