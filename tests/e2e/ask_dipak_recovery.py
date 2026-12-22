"""Compiled mobile UI with explicit fictional chat responses and real offline toggles.

Separate browser context from acquisition acceptance: no real data/provider, and no
claim that the mocked chat API is a production/provider integration test. Screenshots
are retained in a JUnit property by the caller; no credentials/storage state persist.
"""

from __future__ import annotations

import asyncio
import base64
from typing import Any

from playwright.async_api import expect


async def prove_chat_recovery(browser: Any, origin: str) -> dict[str, Any]:
    context = await browser.new_context(
        viewport={"width": 390, "height": 844},
        is_mobile=True,
        has_touch=True,
        reduced_motion="reduce",
        service_workers="block",
    )
    prefix = "/v1/sales-xray/ask-dipak/conversations"
    accepted = asyncio.Event()
    drop = asyncio.Event()
    commands: list[dict[str, Any]] = []
    reads = 0
    body: dict[str, Any] = {}

    async def chat_api(route: Any) -> None:
        nonlocal reads, body
        path = route.request.url.split(origin)[-1]
        if path in {prefix, prefix + "/saved"}:
            await route.fulfill(json={"conversations": []})
        elif route.request.method == "POST":
            command = route.request.post_data_json
            commands.append(command)
            if len(commands) == 1:
                body = {
                    "id": path.split("/")[-2],
                    "title": command["text"],
                    "created_at": "2026-12-03T00:00:00Z",
                    "updated_at": "2026-12-03T00:00:00Z",
                    "pending": True,
                    "messages": [
                        {
                            "id": "accepted",
                            "role": "user",
                            "text": command["text"],
                            "request_id": command["request_id"],
                        }
                    ],
                }
                accepted.set()
                await drop.wait()
                await route.abort("internetdisconnected")
            else:
                assert command == commands[0], "Retry must reuse the exact request"
                await route.fulfill(json=body)
        else:
            reads += 1
            if reads >= 2:
                body = {
                    **body,
                    "pending": False,
                    "messages": [
                        *body["messages"],
                        {
                            "id": "reply",
                            "role": "assistant",
                            "text": "Fictional recovered guidance",
                            "source": "ai",
                            "language": "en",
                            "label": "AI guidance based on Dipak's material, not reviewed by Dipak",
                        },
                    ],
                }
            await route.fulfill(json=body)

    async def fixture_api(route: Any) -> None:
        path = route.request.url.split(origin)[-1].split("?", 1)[0]
        if path.startswith(prefix):
            await chat_api(route)
            return
        person = "00000000-0000-4000-8000-000000000002"
        tenant = "00000000-0000-4000-8000-000000000004"
        workspace = {"tenant_id": tenant, "name": "Fictional recovery workspace"}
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
                    {**workspace, "kind": "personal", "role": None, "sales_xray_enabled": True}
                ],
            },
            "/v1/me/sales-xray-workspaces/leads": {"workspaces": []},
            "/v1/me/consent": {
                "status": "current",
                "current_version": "synthetic-v1",
                "document": {
                    "version": "synthetic-v1",
                    "acknowledgement": "Fictional current consent",
                    "terms_path": "/terms",
                    "privacy_path": "/privacy",
                },
            },
            "/v1/sales-xray/ask-dipak/growth": {"active": [], "missions": [], "max_active": 3},
            "/v1/conversation/acquisition/submissions": {"submissions": [], "next_cursor": None},
        }
        if path in fixtures:
            await route.fulfill(json=fixtures[path])
        else:
            await route.fulfill(status=404, json={"detail": "Synthetic recovery fixture only"})

    page = None
    try:
        # The acquisition account was deliberately signed out above. This
        # independent UI proof has its own fictional identity and no cookies.
        await context.route("**/v1/**", fixture_api)
        page = await context.new_page()
        await page.goto(origin + "/ask-dipak")
        # Ask Dipak opens on Lessons; its Ask button leads to the chat's own start.
        await page.get_by_role("button", name="Ask", exact=True).click()
        field = page.get_by_role("textbox", name="Your sales question")
        await expect(field).to_be_visible()
        await field.fill("Fictional mobile connection question")
        await page.get_by_role("button", name="Send", exact=True).click()
        await asyncio.wait_for(accepted.wait(), 10)
        await context.set_offline(True)
        assert await page.evaluate("navigator.onLine") is False
        drop.set()
        await expect(
            page.get_by_role("alert").get_by_text("Connection lost, tap to retry", exact=True)
        ).to_be_visible()
        await expect(page.locator("[data-chat-user]")).to_have_text(
            "Fictional mobile connection question"
        )
        await expect(field).to_have_value("Fictional mobile connection question")
        offline_shot = base64.b64encode(await page.screenshot()).decode()
        await context.set_offline(False)
        assert await page.evaluate("navigator.onLine") is True
        await page.get_by_role("button", name="Retry message", exact=True).click()
        await expect(
            page.get_by_text("Your answer is being prepared. Please wait a moment.")
        ).to_be_visible()
        await expect(page.locator("[data-chat-user]")).to_have_count(1)
        await expect(field).to_have_value("Fictional mobile connection question")
        pending_shot = base64.b64encode(await page.screenshot()).decode()
        await expect(page.get_by_text("Fictional recovered guidance", exact=True)).to_be_visible()
        await expect(field).to_have_value("")
        assert len(commands) == 2 and reads == 2
        completed_shot = base64.b64encode(await page.screenshot()).decode()
        return {
            "viewport": [390, 844],
            "compiled_ui": True,
            "chat_api": "explicit synthetic responses",
            "identity": "fictional fixture; no account cookies",
            "offline_mid_request": True,
            "back_online": True,
            "exact_request_reused": True,
            "post_attempts": 2,
            "synthetic_dispatches": 1,
            "read_only_polls": reads,
            "no_duplicate_bubble": True,
            "draft_retained_until_completion": True,
            "real_provider_calls": 0,
            "screenshots_png_base64": {
                "offline": offline_shot,
                "pending": pending_shot,
                "completed": completed_shot,
            },
        }
    except Exception as failure:
        if page is not None:
            failure.add_note(
                "Synthetic recovery UI: " + (await page.locator("body").inner_text())[:1500]
            )
        raise
    finally:
        drop.set()
        await context.close()
