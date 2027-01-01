"""Real loopback browser -> AC cookie auth -> PostgreSQL -> private WAV storage.

Requires the standalone static export and explicit disposable loopback database.
All call data and session credentials are synthetic. No API route is mocked;
no provider request, Google sign-in, production runtime or VPS is exercised.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
import secrets
import socket
import threading
import time
from collections.abc import Iterator
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import pytest
import uvicorn
from fastapi import FastAPI
from playwright.sync_api import expect, sync_playwright
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from starlette.staticfiles import StaticFiles

from ac_platform.application.settings import Settings
from ac_platform.conversation_intelligence.application import ConversationApplication
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.models import ConversationCheckpoint
from ac_platform.conversation_intelligence.report_store import ConversationReports
from ac_platform.conversation_intelligence.reporting_pipeline import StageRequest
from ac_platform.conversation_intelligence.worker import OfflineConversationWorker
from ac_platform.http.auth import install_identity_http
from ac_platform.http.conversation import install_conversation_http
from ac_platform.http.conversation_acquisition_runtime import install_acquisition_runtime
from ac_platform.http.conversation_intake import ConversationIntakeRuntime
from ac_platform.http.problem import register_problem_handlers
from ac_platform.http.request_limits import RequestBodyLimitMiddleware
from ac_platform.http.routes import RouteContext
from ac_platform.http.sales_xray_workspaces import install_sales_xray_workspaces_http
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.lead_desk.ai_replies.http import install_ai_replies_http
from ac_platform.tenancy.models import Membership, Organisation
from tests.database.test_conversation_inference_postgresql import _provider_quote
from tests.database.test_conversation_intake_postgresql import policy
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_reporting_pipeline_postgresql import (
    ReportingBroker,
    completed_checkpoint,
    enqueue,
    text_quote,
)
from tests.database.test_conversation_reports_postgresql import _build_fixture

ROOT = Path(__file__).resolve().parents[2]


@dataclass(frozen=True, repr=False)
class BrowserBackend:
    origin: str
    cookie_name: str
    cookie_value: str
    recording_id: str
    source_sha256: str
    upload_bytes: bytes
    mode: str
    report_summary: str
    companies_only: bool


async def _generate_durable_report(postgres_harness: Any, fixture: Any) -> None:
    """Generate one report through the durable C2/C4/C5 worker before serving HTTP."""

    prepared = fixture.prepared
    engine = create_async_engine(postgres_harness.url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    broker = ReportingBroker(prepared.data)
    worker = ConversationInferenceWorker(sessions, prepared.storage, broker)
    try:
        source_sha256 = hashlib.sha256(prepared.data).hexdigest()
        quote_id, quote = await _provider_quote(
            sessions,
            prepared.state,
            prepared.recording_id,
            prepared.scope_id,
            source_sha256,
        )
        asr = await enqueue(sessions, prepared, quote_id, quote, None, "browser-durable-asr")
        assert await worker.run_once()
        async with sessions() as db:
            c2_row = await db.scalar(
                select(ConversationCheckpoint)
                .where(
                    ConversationCheckpoint.recording_id == prepared.recording_id,
                    ConversationCheckpoint.stage == "C2",
                )
                .order_by(ConversationCheckpoint.created_at)
            )
            assert c2_row is not None
            c2 = c2_row.id
        assert c2 == await completed_checkpoint(sessions, asr)

        facts = StageRequest(
            stage="C4", transcript_checkpoint_id=c2, provider="gemini", model="gemini-3.8-flash"
        )
        quote_id, quote = await text_quote(sessions, prepared, facts)
        fact_view = await enqueue(
            sessions, prepared, quote_id, quote, facts, "browser-durable-facts"
        )
        assert await worker.run_once()
        c4 = await completed_checkpoint(sessions, fact_view)

        coaching = StageRequest(
            stage="C5",
            transcript_checkpoint_id=c2,
            fact_checkpoint_ids=(c4,),
            provider="gemini",
            model="gemini-3.8-flash",
            max_completion_tokens=1_800,
        )
        quote_id, quote = await text_quote(sessions, prepared, coaching)
        report_view = await enqueue(
            sessions, prepared, quote_id, quote, coaching, "browser-durable-coaching"
        )
        assert await worker.run_once()
        await completed_checkpoint(sessions, report_view)
        assert broker.routes == ["elevenlabs", "gemini", "gemini"]
        async with sessions() as db:
            async with db.begin():
                report = await ConversationReports(ConversationApplication(db)).get(
                    fixture.actor, UUID(report_view["id"])
                )
            assert report["report"] is not None
            assert report["report"]["summary"] == "A synthetic draft from saved facts."
    finally:
        await engine.dispose()


@pytest.fixture
def postgres_harness() -> Any:
    # Each browser flow has its own verified control account in an isolated
    # schema, rather than colliding on the account's canonical email.
    yield from _postgres_harness.__wrapped__()


def _make_live_backend(
    postgres_harness: Any,
    tmp_path_factory: pytest.TempPathFactory,
    request: pytest.FixtureRequest,
    *,
    mode: str,
    companies_only: bool,
) -> Iterator[BrowserBackend]:
    exported = ROOT / "apps/sales-xray-web/out"
    if not (exported / "index.html").is_file():
        pytest.fail("Build the Sales XRay static export before this browser proof.")
    fixture = run(_build_fixture(postgres_harness, tmp_path_factory.mktemp("browser-call")))
    if mode == "durable":
        run(_generate_durable_report(postgres_harness, fixture))
    elif mode != "imported":
        raise AssertionError(f"Unknown browser proof mode: {mode}")
    prepared = fixture.prepared
    token = secrets.token_urlsafe(32)
    pepper = "synthetic-browser-proof-session-pepper"
    listener = socket.socket()
    request.addfinalizer(listener.close)
    listener.bind(("127.0.0.1", 0))
    listener.listen(128)
    origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
    settings = Settings(
        _env_file=None,
        environment="test",
        public_app_url="http://learner.test",
        admin_app_url="http://admin.test",
        coach_app_url="http://coach.test",
        api_url="http://api.test",
        sales_xray_app_url=origin,
        sales_xray_companies_only=companies_only,
        public_learner_tenant_id=uuid4() if companies_only else prepared.state.tenant_id,
        operations_tenant_id=uuid4(),
        session_token_pepper=pepper,
        oauth_transaction_secret=secrets.token_urlsafe(32),
        email_challenge_secret=secrets.token_urlsafe(32),
    )
    control: dict[str, Any] = {}
    stopped = threading.Event()

    async def serve() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        worker_task: asyncio.Task[Any] | None = None
        try:
            async with sessions() as database, database.begin():
                await database.execute(
                    update(IdentitySession)
                    .where(IdentitySession.id == prepared.state.session_id)
                    .values(
                        token_hash=hmac.new(
                            pepper.encode(), token.encode(), hashlib.sha256
                        ).digest()
                    )
                )
                if mode == "imported":
                    await ConversationReports(
                        ConversationApplication(database)
                    ).import_internal_draft(
                        fixture.actor,
                        prepared.run_id,
                        fixture.intent,
                        storage=prepared.storage,
                        key="synthetic-browser-prepared-draft",
                    )
                # Import needs the fixture administrator. Serve the finished report as a member.
                if companies_only:
                    membership = await database.get(
                        Membership, (prepared.state.tenant_id, prepared.state.person_id)
                    )
                    assert membership is not None
                    membership.role = "member"
                    # Keep the same report owner, worker and storage in a registered workspace.
                    database.add(
                        Organisation(
                            tenant_id=prepared.state.tenant_id,
                            created_by_person_id=prepared.state.person_id,
                            creation_command_id=uuid4(),
                            domain_verification_token=secrets.token_urlsafe(32),
                        )
                    )
            app = FastAPI(docs_url=None, redoc_url=None)
            register_problem_handlers(app)
            require_actor = install_identity_http(app, settings=settings, sessions=sessions)
            if companies_only:
                install_ai_replies_http(app, RouteContext(settings, require_actor, sessions))
            intake_runtime = ConversationIntakeRuntime(
                policy(prepared.scope_id, prepared.state.tenant_id),
                prepared.storage,
                prepared.scratch,
            )
            install_sales_xray_workspaces_http(
                app, settings=settings, require_actor=require_actor, intake=intake_runtime
            )
            install_conversation_http(
                app, settings=settings, require_actor=require_actor, intake_runtime=intake_runtime
            )
            install_acquisition_runtime(
                app,
                settings=settings,
                sessions=sessions,
                require_actor=require_actor,
                runtime=None,
            )
            app.add_middleware(
                RequestBodyLimitMiddleware,
                conversation_upload_max_bytes=prepared.storage.max_bytes,
            )
            app.mount("/", StaticFiles(directory=exported, html=True))
            worker = OfflineConversationWorker(
                sessions, storage=prepared.storage, scratch=prepared.scratch, environment="test"
            )

            async def pump() -> None:
                while not stopped.is_set():
                    await worker.run_once()
                    await asyncio.sleep(0.1)

            worker_task = asyncio.create_task(pump())
            server = uvicorn.Server(
                uvicorn.Config(app, host="127.0.0.1", log_level="error", access_log=False)
            )
            control["server"] = server
            await server.serve(sockets=[listener])
        except BaseException as error:
            # Do not emit driver tracebacks, credentials or provider payloads.
            control["error_type"] = type(error).__name__
        finally:
            stopped.set()
            if worker_task is not None:
                await worker_task
            await engine.dispose()

    def start() -> None:
        with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
            runner.run(serve())

    thread = threading.Thread(target=start, name="sales-xray-synthetic-browser-api", daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 30
        while not getattr(control.get("server"), "started", False):
            assert "error_type" not in control, control.get("error_type")
            assert time.monotonic() < deadline, "Synthetic browser API did not start."
            time.sleep(0.05)
        # Distinct valid WAV bytes ensure the upload cannot reuse the prepared call.
        upload = bytearray(prepared.data)
        upload[44:46] = b"\x01\x00"
        yield BrowserBackend(
            origin,
            settings.session_cookie_name,
            token,
            str(prepared.recording_id),
            prepared.state.source_sha256,
            bytes(upload),
            mode,
            (
                "A synthetic qualitative draft for human review."
                if mode == "imported"
                else "A synthetic draft from saved facts."
            ),
            companies_only,
        )
    finally:
        stopped.set()
        server = control.get("server")
        if server is not None:
            server.should_exit = True
        thread.join(timeout=20)
        listener.close()
        assert not thread.is_alive(), "Synthetic browser API failed to stop."
        assert "error_type" not in control, control.get("error_type")


@pytest.fixture(params=[False, True], ids=["personal", "company"])
def companies_only(request: pytest.FixtureRequest) -> bool:
    return bool(request.param)


@pytest.fixture
def live_backend(
    postgres_harness: Any,
    tmp_path_factory: pytest.TempPathFactory,
    request: pytest.FixtureRequest,
    companies_only: bool,
) -> Iterator[BrowserBackend]:
    yield from _make_live_backend(
        postgres_harness, tmp_path_factory, request, mode="imported", companies_only=companies_only
    )


@pytest.fixture
def durable_live_backend(
    postgres_harness: Any,
    tmp_path_factory: pytest.TempPathFactory,
    request: pytest.FixtureRequest,
    companies_only: bool,
) -> Iterator[BrowserBackend]:
    yield from _make_live_backend(
        postgres_harness, tmp_path_factory, request, mode="durable", companies_only=companies_only
    )


def _exercise_browser(backend: BrowserBackend, evidence: Path) -> None:
    evidence.mkdir(parents=True, exist_ok=True)
    if backend.companies_only:
        evidence = evidence / "company"
        evidence.mkdir(exist_ok=True)
    prefix = "durable-" if backend.mode == "durable" else ""
    receipt_path = evidence / f"{prefix}authenticated-browser.json"
    assert not receipt_path.exists(), "Use a fresh browser evidence directory."
    network: list[dict[str, Any]] = []
    presence: list[bool] = []
    external: list[str] = []
    errors: list[str] = []
    checks: list[str] = []
    proof: dict[str, Any] = {
        "transport": "Chromium real TCP HTTP -> AC cookie auth -> disposable PostgreSQL",
        "data": (
            "synthetic WAV and synthetic provider-response fixture"
            if backend.mode == "imported"
            else "synthetic WAV and synthetic durable C2/C4/C5/C6 worker output"
        ),
        "source": (
            "synthetic imported private draft"
            if backend.mode == "imported"
            else "synthetic durable C2/C4/C5/C6 worker via ReportingBroker"
        ),
        "generatedViaDurableWorker": backend.mode == "durable",
        "synthetic_task_routes": ["elevenlabs:scribe_v2", "gemini:gemini-3.8-flash"]
        if backend.mode == "durable"
        else [],
        "api_route_mocks_configured": False,
        "provider_processing_configured": False,
        "worker_kind": (
            "OfflineConversationWorker"
            if backend.mode == "imported"
            else "ConversationInferenceWorker with synthetic ReportingBroker"
        ),
        "expected_provider_calls": 0,
        "provider_network_counter_installed": False,
        "google_login_tested": False,
        "production_runtime_tested": False,
        "checks": checks,
        "network": network,
        "company_presence": presence,
        "external_requests": external,
        "browser_errors": errors,
        "passed": False,
    }
    with sync_playwright() as playwright, ExitStack() as cleanup:
        browser = playwright.chromium.launch(headless=True)
        cleanup.callback(browser.close)
        context = browser.new_context(
            viewport={"width": 1365, "height": 1000}, service_workers="block"
        )
        cleanup.callback(context.close)

        def boundary(route: Any) -> None:
            if route.request.url.startswith(backend.origin + "/"):
                route.continue_()
            else:
                external.append(urlsplit(route.request.url).hostname or "non-http")
                route.abort()

        context.route("**/*", boundary)
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)[:300]))

        def record(response: Any) -> None:
            path = urlsplit(response.url).path
            # The company shell announces a foreground screen independently
            # of the recording. Check its exact request and real response.
            if (
                backend.companies_only
                and path == "/v1/lead-desk/chats/here"
                and response.request.method == "POST"
                and response.status == 200
            ):
                body = response.request.post_data_json
                assert set(body) == {"front", "device"}
                assert isinstance(body["front"], bool) and body["device"]
                presence.append(body["front"])
                return
            if path.startswith("/v1/"):
                network.append(
                    {"method": response.request.method, "path": path, "status": response.status}
                )

        page.on("response", record)
        try:
            page.goto(backend.origin, wait_until="networkidle")
            # Signed out, the app is one sign-in page (26 Dec 2026). A call may
            # still be chosen first, at its own address.
            expect(
                page.get_by_role("heading", name="Sign in or create your account", exact=True)
            ).to_be_visible()
            page.goto(f"{backend.origin}/analysis/new/", wait_until="networkidle")
            proof["initial_headings"] = page.get_by_role("heading").all_text_contents()
            expect(page.get_by_role("link", name="Sign in with AC")).to_be_visible()
            expect(page.locator(".recording-history-item")).to_have_count(0)
            assert not any(item["path"] == "/v1/conversation/recordings" for item in network)
            assert presence == []
            page.screenshot(path=str(evidence / f"{prefix}onboarding-desktop.png"), full_page=True)
            checks.append("Unauthenticated onboarding shows AC sign-in and no private history.")
            context.add_cookies(
                [
                    {
                        "name": backend.cookie_name,
                        "value": backend.cookie_value,
                        "url": backend.origin,
                        "httpOnly": True,
                        "sameSite": "Lax",
                    }
                ]
            )
            page.goto(backend.origin, wait_until="networkidle")
            expect(page.get_by_role("heading", name="Saved calls")).to_be_visible()
            directory = context.request.get(backend.origin + "/v1/me/sales-xray-workspaces")
            assert directory.status == 200
            (workspace,) = directory.json()["workspaces"]
            assert workspace["kind"] == ("organisation" if backend.companies_only else "personal")
            assert workspace["tenant_id"] == directory.json()["selected_tenant_id"]
            page.locator(".recording-history-item").filter(has_text="Open report").click()
            report = page.get_by_role("region", name="Sales call report")
            expect(report).to_be_visible()
            expect(
                report.get_by_text("Rating this call’s 18 sales skills", exact=False)
            ).to_be_visible()
            expect(report.locator(".studio-report-summary")).to_have_text(backend.report_summary)
            expect(page.locator(".studio-report-summary")).to_be_visible()
            overview = page.get_by_label("Dipak’s call review", exact=True)
            expect(overview).to_be_visible()
            if backend.mode == "durable":
                overview.locator('button[data-insight-number="01"]').click()
                expect(
                    overview.get_by_text("A synthetic reason to repeat this.", exact=False)
                ).to_be_visible()
                overview.get_by_role("button", name="Back to review points").click()
                checks.append(
                    "Durable C5/C6 overview fields reach the mounted UI through the real API."
                )
            expect(
                page.get_by_text("AI draft · Dipak has not reviewed this", exact=True)
            ).to_have_count(0)
            details = page.get_by_text("Report details", exact=True)
            details.click()
            expect(
                page.get_by_text(
                    "Review status: draft; Dipak has not adjudicated this report.",
                    exact=False,
                )
            ).to_be_visible()
            details.click()
            checks.append("Review provenance remains available in collapsed Report details.")
            page.wait_for_function("document.querySelector('audio')?.readyState >= 1")
            assert page.locator("audio").get_attribute("src") == (
                f"/v1/conversation/recordings/{backend.recording_id}/source"
            )
            assert page.locator("audio").evaluate("audio => audio.duration") == 1
            # Keep the real media clock slow enough to observe a seek after
            # playback begins. A running clock cannot remain exactly at zero.
            page.locator("audio").evaluate(
                "audio => { audio.pause(); audio.playbackRate = 0.1; audio.currentTime = 0.5; }"
            )
            page.wait_for_function(
                "(() => { const audio = document.querySelector('audio'); "
                "return audio && !audio.seeking && audio.currentTime === 0.5; })()"
            )
            page.get_by_role("tab", name="Call moments", exact=True).click()
            page.get_by_role("region", name="Sales call report").locator(
                "button.studio-moment"
            ).first.click()
            page.wait_for_function("document.querySelector('audio')?.paused === false")
            assert 0 <= page.locator("audio").evaluate("audio => audio.currentTime") < 0.05
            source = context.request.get(
                backend.origin + f"/v1/conversation/recordings/{backend.recording_id}/source",
                headers={"Range": "bytes=4-99"},
            )
            assert source.status == 206 and len(source.body()) == 96
            assert source.headers["cache-control"] == "private, no-store"
            checks.append(
                "Saved draft opens with bound transcript, authenticated WAV playback "
                "and timestamp seek."
            )
            checks.append(
                "Authenticated single-byte-range playback returns 206 and private no-store."
            )
            page.screenshot(
                path=str(evidence / f"{prefix}saved-report-desktop.png"), full_page=True
            )
            page.set_viewport_size({"width": 390, "height": 844})
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            page.screenshot(path=str(evidence / f"{prefix}saved-report-mobile.png"), full_page=True)
            checks.append("Report fits a 390px viewport without horizontal page overflow.")
            page.set_viewport_size({"width": 1365, "height": 1000})
            page.reload(wait_until="networkidle")
            page.locator(".recording-history-item").filter(has_text="Open report").click()
            expect(page.get_by_role("region", name="Sales call report")).to_be_visible()
            assert not any(item["method"] != "GET" for item in network), [
                item for item in network if item["method"] != "GET"
            ]
            if backend.companies_only:
                assert presence.count(True) >= 2  # First open and reload.
            else:
                assert presence == []
            checks.append(
                "Refreshing and reopening a saved report requires no upload or provider rerun."
            )
            page.get_by_role("button", name="Analyse another call").click()
            page.get_by_label("Choose sales call audio").set_input_files(
                {
                    "name": "Synthetic browser call.wav",
                    "mimeType": "audio/wav",
                    "buffer": backend.upload_bytes,
                }
            )
            expect(page.get_by_role("button", name="Continue to analysis")).to_be_enabled()
            page.get_by_role("button", name="Continue to analysis").click()
            expect(page.get_by_role("heading", name="Ready to upload privately")).to_be_visible()
            # Owner, 19 Oct: the person never sees a price, not even ₹0.
            expect(page.get_by_text("₹0 · local audio measurements", exact=True)).to_have_count(0)
            expect(page.get_by_text("Processing cost")).to_have_count(0)
            upload = page.get_by_role("button", name="Upload and measure privately")
            expect(upload).to_be_disabled()
            page.get_by_role("checkbox").check()
            upload.click()
            expect(page.get_by_role("heading", name="Local audio analysis is ready")).to_be_visible(
                timeout=45000
            )
            expect(page.get_by_role("region", name="Sales call report")).to_have_count(0)
            checks.append(
                "New WAV follows real quote, consent, upload, queued native worker "
                "and local completion."
            )
            checks.append("A local measurements run does not fabricate a generated sales report.")
            page.screenshot(
                path=str(evidence / f"{prefix}local-analysis-completed.png"), full_page=True
            )
            report_reads = sum(item["path"].endswith("/report") for item in network)
            page.wait_for_timeout(16000)
            assert report_reads == sum(item["path"].endswith("/report") for item in network)
            checks.append(
                "Completed local runs stop polling, observed beyond the 15-second retry cap."
            )
            assert not errors
            assert not external
            assert any(item["status"] == 202 and item["method"] == "POST" for item in network)
            proof["passed"] = True
        finally:
            if not proof["passed"]:
                proof["failure_visible_text"] = page.locator("body").inner_text()[:12000]
                page.screenshot(path=str(evidence / f"{prefix}failure.png"), full_page=True)
            receipt_path.write_text(
                json.dumps(proof, ensure_ascii=False, indent=2), encoding="utf-8"
            )


@pytest.mark.e2e
def test_real_browser_saved_report_playback_and_local_upload(
    live_backend: BrowserBackend, tmp_path: Path
) -> None:
    evidence = Path(os.environ.get("AC_SALES_XRAY_BROWSER_EVIDENCE_DIR", str(tmp_path)))
    _exercise_browser(live_backend, evidence)


@pytest.mark.e2e
def test_real_browser_durable_worker_report_playback(
    durable_live_backend: BrowserBackend, tmp_path: Path
) -> None:
    evidence = Path(os.environ.get("AC_SALES_XRAY_BROWSER_EVIDENCE_DIR", str(tmp_path)))
    _exercise_browser(durable_live_backend, evidence)


@pytest.mark.e2e
def test_real_browser_waits_out_a_release_hold(live_backend: BrowserBackend) -> None:
    """A release (owner, 27 Oct 2026): while the edge holds requests, the saved calls read
    waits behind one calm notice and loads when the release ends, with no error shown."""
    held: list[str] = []
    errors: list[str] = []
    # The edge holds like a real release: every API request, and the app's own probe,
    # for the release's few seconds from the saved calls read (release-hold.ts: any
    # normal answer means the release has ended). Holding the recordings read alone let
    # the page's other API answers end the hold at once, so the card showed only from the
    # read's 2-second retry, and on a slow runner that fell outside the 5-second wait
    # (v1.60's release PR, 14 Nov 2026).
    release_seconds = 7.0
    hold_began: list[float] = []
    with sync_playwright() as playwright, ExitStack() as cleanup:
        browser = playwright.chromium.launch(headless=True)
        cleanup.callback(browser.close)
        context = browser.new_context(
            viewport={"width": 390, "height": 844}, service_workers="block"
        )
        cleanup.callback(context.close)
        context.add_cookies(
            [
                {
                    "name": live_backend.cookie_name,
                    "value": live_backend.cookie_value,
                    "url": live_backend.origin,
                    "httpOnly": True,
                    "sameSite": "Lax",
                }
            ]
        )

        def holding(path: str) -> bool:
            if path == "/v1/conversation/recordings" and not hold_began:
                hold_began.append(time.monotonic())
            return (
                (path.startswith("/v1/") or path == "/favicon.ico")
                and bool(hold_began)
                and time.monotonic() - hold_began[0] < release_seconds
            )

        def edge(route: Any) -> None:
            url = route.request.url
            if not url.startswith(live_backend.origin + "/"):
                route.abort()
            elif holding(urlsplit(url).path):
                held.append(urlsplit(url).path)
                route.fulfill(
                    status=503,
                    headers={
                        "Retry-After": "30",
                        "X-Authority-Closers-Route": "release-hold-production",
                    },
                    content_type="text/plain",
                    body="Authority Closers production is completing a reviewed release.",
                )
            else:
                route.continue_()

        context.route("**/*", edge)
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)[:300]))
        page.goto(live_backend.origin)
        # The hold is one notice, where every app notice goes (phone personas ph1-43,
        # 1 Nov 2026): a status card that folds to a pill after a while, so once the hold
        # ends its words are checked wherever they are, not the card's role.
        notice = page.get_by_role("status").filter(has_text="Sales XRay is updating")
        expect(notice).to_be_visible()
        expect(notice).to_contain_text("Back in a moment")
        expect(page.get_by_role("heading", name="Saved calls")).to_be_visible(timeout=30_000)
        expect(page.locator(".recording-history-item").first).to_be_visible(timeout=30_000)
        expect(page.get_by_text("Sales XRay is updating")).to_have_count(0)
        assert "/v1/conversation/recordings" in held
        assert not errors, errors
