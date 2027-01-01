"""Real standalone Sales XRay browser proof for host-only password sessions.

The browser reaches the static export and the real identity/conversation routes over
one loopback TCP origin. The account, memberships, report and password are synthetic
and live in one disposable PostgreSQL schema. No API route or provider request is
mocked, and the proof never contacts Google or an external host.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import socket
import threading
import time
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import pytest
import uvicorn
from fastapi import FastAPI
from playwright.sync_api import TimeoutError as BrowserTimeoutError
from playwright.sync_api import expect, sync_playwright
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from starlette.staticfiles import StaticFiles

from ac_platform.application.settings import Settings
from ac_platform.conversation_intelligence.application import ConversationApplication
from ac_platform.conversation_intelligence.models import ConversationRecording
from ac_platform.conversation_intelligence.report_store import ConversationReports
from ac_platform.http.auth import install_identity_http
from ac_platform.http.conversation import install_conversation_http
from ac_platform.http.conversation_acquisition_runtime import install_acquisition_runtime
from ac_platform.http.conversation_execution_control import install_execution_control_http
from ac_platform.http.conversation_intake import ConversationIntakeRuntime
from ac_platform.http.problem import register_problem_handlers
from ac_platform.http.sales_xray_profile import install_sales_xray_profile_http
from ac_platform.http.sales_xray_workspaces import install_sales_xray_workspaces_http
from ac_platform.identity.learner_consent import CURRENT_LEARNER_CONSENT_VERSION
from ac_platform.identity.models import PasswordCredential, Person
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.identity.password_auth import hash_password
from ac_platform.tenancy.models import Membership, Organisation, Tenant
from tests.database.test_conversation_intake_postgresql import policy
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_reports_postgresql import _build_fixture

ROOT = Path(__file__).resolve().parents[2]
SALES_XRAY_BROWSER_ORIGIN_ENV = "AC_SALES_XRAY_STANDALONE_BROWSER_EVIDENCE_DIR"
NAVIGATION_CANCEL_SECONDS = 1.0
# The build's own files a page still loads when it is left: its scripts, its style
# sheets, and the route files of the pages its links lead to.
CANCELLED_FILES = {
    "script": (
        re.compile(r"/_next/static/chunks/[A-Za-z0-9_-]{8,80}\.js"),
        ("application/javascript", "text/javascript"),
    ),
    "stylesheet": (
        re.compile(r"/_next/static/chunks/[A-Za-z0-9_-]{8,80}\.css"),
        ("text/css",),
    ),
    "fetch": (
        re.compile(r"/(?:[a-z0-9_-]+/)*__next\.[A-Za-z0-9_.$!-]{1,120}\.txt"),
        ("text/plain",),
    ),
}


@dataclass(frozen=True, slots=True)
class BrowserAccount:
    email: str
    password: str
    own_tenant_id: UUID
    second_tenant_id: UUID
    foreign_tenant_id: UUID
    own_workspace_name: str
    recording_id: UUID


@dataclass(frozen=True, slots=True)
class StandaloneBackend:
    origin: str
    account: BrowserAccount
    session_cookie_name: str


@pytest.fixture
def postgres_harness() -> Any:
    """Use the existing loopback-only, schema-isolated PostgreSQL harness."""

    yield from _postgres_harness.__wrapped__()  # type: ignore[attr-defined]


async def _prepare_account(postgres_harness: Any, fixture: Any) -> BrowserAccount:
    """Import one private draft, then attach a verified synthetic password account."""

    person_id = fixture.prepared.state.person_id
    own_tenant_id = fixture.prepared.state.tenant_id
    second_tenant_id = uuid4()
    foreign_tenant_id = uuid4()
    email = f"sales-xray-browser-{uuid4().hex}@example.test"
    password = "Synthetic-browser-" + uuid4().hex + "!"
    own_workspace_name = "Disposable Sales XRay tenant"
    engine = create_async_engine(postgres_harness.url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with sessions() as database, database.begin():
            # Model a call registered before automatic rating was enabled.
            await database.execute(
                update(ConversationRecording)
                .where(ConversationRecording.id == fixture.prepared.recording_id)
                .values(brain4_auto_eligible=None)
            )
            # The report fixture is imported through its production report-store
            # boundary while it still has the reviewed control-account actor.
            await ConversationReports(ConversationApplication(database)).import_internal_draft(
                fixture.actor,
                fixture.prepared.run_id,
                fixture.intent,
                storage=fixture.prepared.storage,
                key="standalone-browser-private-draft",
            )
            person = await database.get(Person, person_id)
            assert person is not None
            person.email = email
            person.first_name = "Synthetic browser"
            person.display_name = "Synthetic browser account"
            person.email_verified_at = fixture.prepared.state.now
            person.consent_version = CURRENT_LEARNER_CONSENT_VERSION
            person.consented_at = fixture.prepared.state.now
            membership = await database.scalar(
                select(Membership).where(
                    Membership.tenant_id == own_tenant_id,
                    Membership.person_id == person_id,
                )
            )
            assert membership is not None
            membership.role = "learner"
            existing_session = await database.get(
                IdentitySession, fixture.prepared.state.session_id
            )
            assert existing_session is not None
            existing_session.selected_tenant_id = None
            database.add(
                Tenant(
                    id=second_tenant_id,
                    slug=second_tenant_id.hex,
                    name="Synthetic second Sales XRay workspace",
                )
            )
            await database.flush()
            database.add(
                Membership(
                    tenant_id=second_tenant_id,
                    person_id=person_id,
                    role="learner",
                )
            )
            database.add(
                Organisation(
                    tenant_id=second_tenant_id,
                    created_by_person_id=person_id,
                    creation_command_id=uuid4(),
                    domain_verification_token="synthetic-browser-organisation-" + uuid4().hex,
                )
            )
            database.add(
                Tenant(
                    id=foreign_tenant_id,
                    slug=foreign_tenant_id.hex,
                    name="Synthetic foreign tenant",
                )
            )
            database.add(
                PasswordCredential(
                    person_id=person_id,
                    password_hash=hash_password(password),
                )
            )
    finally:
        await engine.dispose()
    return BrowserAccount(
        email=email,
        password=password,
        own_tenant_id=own_tenant_id,
        second_tenant_id=second_tenant_id,
        foreign_tenant_id=foreign_tenant_id,
        own_workspace_name=own_workspace_name,
        recording_id=fixture.prepared.recording_id,
    )


def _make_backend(
    postgres_harness: Any,
    tmp_path_factory: pytest.TempPathFactory,
    request: pytest.FixtureRequest,
    *,
    companies_only: bool,
) -> Iterator[StandaloneBackend]:
    exported = ROOT / "apps/sales-xray-web/out"
    if not (exported / "index.html").is_file() or not (exported / "login/index.html").is_file():
        pytest.fail("Build the Sales XRay static export with its login route before this proof.")

    fixture = run(_build_fixture(postgres_harness, tmp_path_factory.mktemp("standalone-browser")))
    account = run(_prepare_account(postgres_harness, fixture))
    intake_runtime = ConversationIntakeRuntime(
        policy(fixture.prepared.scope_id, fixture.prepared.state.tenant_id),
        fixture.prepared.storage,
        fixture.prepared.scratch,
    )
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
        public_learner_tenant_id=None,
        operations_tenant_id=uuid4(),
        session_token_pepper=uuid4().hex + uuid4().hex,
        oauth_transaction_secret=uuid4().hex + uuid4().hex,
        email_challenge_secret=uuid4().hex + uuid4().hex,
        # As in production the account has accepted today's Terms: the page's
        # own check of that is answered 200, never "not configured" (503).
        learner_consent_version=CURRENT_LEARNER_CONSENT_VERSION,
    )
    # Identity and the Sales Xray routes share the public learner tenant, as in
    # production. The call is in Personal, separate from the one organisation.
    # The conversation routes keep the base settings.
    profile_settings = Settings.model_validate(
        {**settings.model_dump(), "public_learner_tenant_id": account.own_tenant_id}
    )
    control: dict[str, Any] = {}
    stopped = threading.Event()

    async def serve() -> None:
        engine = create_async_engine(postgres_harness.url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            application = FastAPI(docs_url=None, redoc_url=None)
            register_problem_handlers(application)
            require_actor = install_identity_http(
                application, settings=profile_settings, sessions=sessions
            )
            install_sales_xray_profile_http(
                application, settings=profile_settings, require_actor=require_actor
            )
            install_sales_xray_workspaces_http(
                application,
                settings=profile_settings,
                require_actor=require_actor,
                intake=intake_runtime,
            )
            install_conversation_http(
                application,
                settings=settings,
                require_actor=require_actor,
                intake_runtime=intake_runtime,
            )
            install_acquisition_runtime(
                application,
                settings=settings,
                sessions=sessions,
                require_actor=require_actor,
                runtime=None,
            )
            install_execution_control_http(
                application,
                settings=settings,
                sessions=sessions,
                require_actor=require_actor,
            )
            application.mount("/", StaticFiles(directory=exported, html=True))
            server = uvicorn.Server(
                uvicorn.Config(
                    application,
                    host="127.0.0.1",
                    log_level="error",
                    access_log=False,
                )
            )
            control["server"] = server
            await server.serve(sockets=[listener])
        except BaseException as error:
            # Do not expose database URLs, password material or provider payloads.
            control["error_type"] = type(error).__name__
        finally:
            stopped.set()
            await engine.dispose()

    def start() -> None:
        with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
            runner.run(serve())

    thread = threading.Thread(target=start, name="sales-xray-standalone-browser-api", daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 30
        while not getattr(control.get("server"), "started", False):
            assert "error_type" not in control, control.get("error_type")
            assert time.monotonic() < deadline, "Standalone Sales XRay API did not start."
            time.sleep(0.05)
        yield StandaloneBackend(origin, account, settings.session_cookie_name)
    finally:
        stopped.set()
        server = control.get("server")
        if server is not None:
            server.should_exit = True
        thread.join(timeout=20)
        listener.close()
        assert not thread.is_alive(), "Standalone Sales XRay API failed to stop."
        assert "error_type" not in control, control.get("error_type")


@pytest.fixture
def standalone_backend(
    postgres_harness: Any,
    tmp_path_factory: pytest.TempPathFactory,
    request: pytest.FixtureRequest,
) -> Iterator[StandaloneBackend]:
    yield from _make_backend(postgres_harness, tmp_path_factory, request, companies_only=False)


@pytest.fixture
def company_backend(
    postgres_harness: Any,
    tmp_path_factory: pytest.TempPathFactory,
    request: pytest.FixtureRequest,
) -> Iterator[StandaloneBackend]:
    yield from _make_backend(postgres_harness, tmp_path_factory, request, companies_only=True)


def _evidence_dir(tmp_path: Path) -> Path:
    evidence = Path(os.environ.get(SALES_XRAY_BROWSER_ORIGIN_ENV, str(tmp_path))).resolve()
    if evidence == ROOT or ROOT in evidence.parents:
        pytest.fail("Browser evidence must be outside the user Git workspace.")
    evidence.mkdir(parents=True, exist_ok=True)
    return evidence


def _metric_value(page: Any, label: str, unit: str) -> float:
    metric = page.get_by_text(label, exact=True).locator("..")
    value = metric.locator("strong").inner_text()
    match = re.fullmatch(rf"(-?\d+(?:\.\d+)?)\s+{re.escape(unit)}", value.strip())
    assert match is not None, f"Unexpected {label} value: {value!r}"
    return float(match.group(1))


@contextmanager
def _navigation_window(page: Any, windows: list[dict[str, Any]]) -> Iterator[None]:
    window = {"started_at": time.monotonic(), "from": urlsplit(page.url).path}
    yield
    # The caller must verify the destination and its UI inside the window.
    window.update(completed_at=time.monotonic(), to=urlsplit(page.url).path)
    windows.append(window)


def _completed_window(
    failure: dict[str, Any],
    windows: list[dict[str, Any]],
    navigations: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """The navigation this failure belongs to: one that really reached its destination."""
    return next(
        (
            item
            for item in windows
            if item["started_at"] <= failure["failed_at"] <= item["completed_at"]
            and any(
                item["started_at"] <= navigation["at"] <= item["completed_at"]
                and navigation["path"] == item["to"]
                for navigation in navigations
            )
        ),
        None,
    )


def _verify_cancelled_chunk(
    failure: dict[str, Any],
    *,
    origin: str,
    exported: Path,
    http: Any,
    windows: list[dict[str, Any]],
    navigations: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """Accept only a navigation-bound cancellation of the build's own file, with
    independent byte proof."""
    pattern, content_types = CANCELLED_FILES.get(failure["resource_type"], (None, ()))
    route_file = failure["resource_type"] == "fetch" and re.fullmatch(
        r"_rsc=[A-Za-z0-9_-]{1,64}", failure["query"]
    )
    if (
        pattern is None
        or not pattern.fullmatch(failure["path"])
        or failure["method"] != "GET"
        or failure["error"] != "net::ERR_ABORTED"
        or failure["origin"] != origin
        or (failure["query"] and not route_file)
        or not failure["main_frame"]
    ):
        return None
    window = _completed_window(failure, windows, navigations)
    if window is None:
        return None
    local = (exported / failure["path"].lstrip("/")).resolve()
    assert exported.resolve() in local.parents and local.is_file(), "Cancelled chunk is missing."
    response = http.get(origin + failure["path"], max_redirects=0)
    try:
        assert response.status == 200, "Cancelled chunk did not independently return HTTP 200."
        content_type = response.headers.get("content-type", "").split(";", 1)[0].strip()
        assert content_type in content_types, content_type
        served_hash = hashlib.sha256(response.body()).hexdigest()
        local_hash = hashlib.sha256(local.read_bytes()).hexdigest()
        assert served_hash == local_hash, "Cancelled chunk bytes differ from the static export."
        return {
            "failure": failure["summary"],
            "path": failure["path"],
            "navigation": window,
            "status": response.status,
            "content_type": content_type,
            "served_sha256": served_hash,
            "exported_sha256": local_hash,
        }
    finally:
        response.dispose()


def _at_rest(page: Any, rests: list[dict[str, Any]]) -> None:
    """Let a page end its reads before the next step.

    Every step checks its own screen, and a read that a navigation ends is
    judged at the end of the journey. So one page whose reads the browser never
    reports as ended goes into the receipt; the journey goes on.
    """
    started = time.monotonic()
    try:
        page.wait_for_load_state("networkidle", timeout=10_000)
        rest = True
    except BrowserTimeoutError:
        rest = False
    rests.append(
        {
            "path": urlsplit(page.url).path,
            "at_rest": rest,
            "seconds": round(time.monotonic() - started, 2),
        }
    )


def _workspace_selected(response: Any) -> bool:
    """The server's answer that a workspace switch took effect."""
    return (
        urlsplit(response.url).path == "/v1/context"
        and response.request.method == "POST"
        and response.status == 200
    )


@contextmanager
def _workspace_switch(
    page: Any, switches: list[dict[str, Any]], rests: list[dict[str, Any]]
) -> Iterator[None]:
    """A switch that lands in place (owner bug #17, 29 Oct 2026).

    The page must not reload: a marker set on the window before the tap is
    still there after it. The tap and the server's answer are recorded as
    soft navigations: the old workspace's screens unmount and cancel the
    reads they still had on their way, exactly as a route change does.
    """
    page.evaluate("window.__sxBeforeSwitch = true")
    switches.append({"at": time.monotonic(), "path": urlsplit(page.url).path, "kind": "tap"})
    with page.expect_response(_workspace_selected):
        yield
    switches.append({"at": time.monotonic(), "path": urlsplit(page.url).path, "kind": "selected"})
    # The new workspace's frame replaces the old one: its page outline is gone.
    expect(page.locator("[data-standing-in]")).to_have_count(0)
    _at_rest(page, rests)
    switches.append({"at": time.monotonic(), "path": urlsplit(page.url).path, "kind": "landed"})
    assert page.evaluate("window.__sxBeforeSwitch === true"), (
        "The workspace switch reloaded the page."
    )


def _pick_workspace(menu: Any, name: re.Pattern[str]) -> None:
    """Tap a workspace in the switcher: one tap switches.

    The owner dropped the "Switch to <name>?" step (live bench, 11 Dec 2026:
    "no confirmation, change directly"), which ph2-15 had added on 1 Nov 2026.
    """
    menu.get_by_role("menuitemradio", name=name).click()


def _address(item: dict[str, Any]) -> str:
    return item["path"] + (f"?{item['query']}" if item["query"] else "")


def _navigation_cancelled_read(
    failure: dict[str, Any],
    *,
    origin: str,
    navigations: list[dict[str, Any]],
    server_errors: set[str],
    windows: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """Accept only a same-origin API GET that a main-frame navigation cancelled."""
    if (
        failure["method"] != "GET"
        or failure["error"] != "net::ERR_ABORTED"
        or failure["origin"] != origin
        or not failure["path"].startswith("/v1/")
        or failure["resource_type"] != "fetch"
        or not failure["main_frame"]
        or _address(failure) in server_errors
    ):
        return None
    # The browser reports the cancelled read within milliseconds of the
    # navigation's commit (before it for a document, after it for a route).
    # Where a page is left while its files still arrive, these reports queue
    # behind theirs: there the completed navigation around it counts.
    navigation = next(
        (
            item
            for item in navigations
            if abs(item["at"] - failure["failed_at"]) <= NAVIGATION_CANCEL_SECONDS
        ),
        None,
    ) or _completed_window(failure, windows, navigations)
    if navigation is None:
        return None
    return {"failure": failure["summary"], "query": failure["query"], "navigation": navigation}


def _exercise_browser(backend: StandaloneBackend, evidence: Path) -> None:
    receipt_path = evidence / "standalone-auth-browser.json"
    assert not receipt_path.exists(), "Use a fresh standalone browser evidence directory."
    network: list[dict[str, Any]] = []
    external: list[str] = []
    browser_errors: list[str] = []
    request_failures: list[str] = []
    failure_details: list[dict[str, Any]] = []
    navigation_windows: list[dict[str, Any]] = []
    navigations: list[dict[str, Any]] = []
    workspace_switches: list[dict[str, Any]] = []
    rests: list[dict[str, Any]] = []
    checks: list[str] = []
    proof: dict[str, Any] = {
        "transport": "Chromium real TCP HTTP -> AC password cookie -> disposable PostgreSQL",
        "static_export": "apps/sales-xray-web/out",
        "api_route_mocks_configured": False,
        "provider_requests_configured": False,
        "google_login_tested": False,
        "credentials": "synthetic verified account; password excluded from evidence",
        "checks": checks,
        "network": network,
        "external_requests": external,
        "browser_errors": browser_errors,
        "request_failures": request_failures,
        "request_failure_details": failure_details,
        "completed_navigation_windows": navigation_windows,
        "main_frame_navigations": navigations,
        "workspace_switches_in_place": workspace_switches,
        "pages_at_rest": rests,
        "passed": False,
    }
    with sync_playwright() as playwright, ExitStack() as cleanup:
        browser = playwright.chromium.launch(headless=True)
        cleanup.callback(browser.close)
        context = browser.new_context(
            viewport={"width": 1365, "height": 1000},
            service_workers="block",
        )
        cleanup.callback(context.close)

        def boundary(route: Any) -> None:
            request_url = route.request.url
            if request_url.startswith(backend.origin + "/"):
                route.continue_()
                return
            external.append(urlsplit(request_url).hostname or "non-http")
            route.abort()

        context.route("**/*", boundary)
        page = context.new_page()
        page.on("pageerror", lambda error: browser_errors.append(str(error)[:300]))

        def failed_request(failed: Any) -> None:
            parsed = urlsplit(failed.url)
            summary = f"{failed.method} {parsed.path}: {failed.failure}"
            request_failures.append(summary)
            failure_details.append(
                {
                    "summary": summary,
                    "method": failed.method,
                    "origin": f"{parsed.scheme}://{parsed.netloc}",
                    "path": parsed.path,
                    "query": parsed.query,
                    "error": failed.failure,
                    "same_origin": failed.url.startswith(backend.origin + "/")
                    and not parsed.query
                    and not parsed.fragment,
                    "resource_type": failed.resource_type,
                    "main_frame": failed.frame == page.main_frame,
                    "failed_at": time.monotonic(),
                }
            )

        page.on("requestfailed", failed_request)
        page.on(
            "framenavigated",
            lambda frame: (
                navigations.append({"at": time.monotonic(), "path": urlsplit(frame.url).path})
                if frame == page.main_frame
                else None
            ),
        )

        def record(response: Any) -> None:
            parsed = urlsplit(response.url)
            path = parsed.path
            if path.startswith(("/v1/", "/_next/static/")):
                network.append(
                    {
                        "method": response.request.method,
                        "path": path,
                        "query": parsed.query,
                        "status": response.status,
                        "cache_control": (response.header_value("cache-control") or "")[:128],
                        "content_type": (response.header_value("content-type") or "")[:128],
                    }
                )

        page.on("response", record)
        try:
            # Signed out, the app is one sign-in page (26 Dec 2026). A call may
            # still be chosen first, at its own address.
            page.goto(backend.origin, wait_until="networkidle")
            expect(
                page.get_by_role("heading", name="Sign in or create your account", exact=True)
            ).to_be_visible()
            with page.expect_response(
                lambda response: (
                    urlsplit(response.url).path == "/v1/conversation/acquisition/entry"
                    and response.status == 200
                )
            ) as entry_response:
                page.goto(f"{backend.origin}/analysis/new/", wait_until="networkidle")
            entry = entry_response.value.json()
            assert entry == {
                "enabled": False,
                "site_key": None,
                "challenge_action": None,
                "policy_revision": None,
                "allowance_seconds": None,
            }
            proof["acquisition_entry"] = entry
            expect(page.get_by_role("link", name="Sign in with AC")).to_be_visible()
            # This fixture exercises the account-only fallback. Its disabled
            # entry response unmounts AcquisitionStudio's availability widget,
            # legitimately cancelling that transient read. Verify the real API
            # from the settled browser page, independently of response ordering.
            availability = page.evaluate(
                """
                async () => {
                  const response = await fetch('/v1/conversation/acquisition/availability', {
                    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
                  });
                  return {
                    status: response.status,
                    body: await response.json(),
                    cache_control: response.headers.get('cache-control'),
                  };
                }
                """
            )
            assert availability == {
                "status": 200,
                "body": {"paused": False},
                "cache_control": "no-store",
            }
            proof["public_availability_probe"] = availability
            checks.append("real-public-availability-boolean-no-store")
            expect(page.locator(".recording-history-item")).to_have_count(0)
            assert not any(item["path"] == "/v1/conversation/recordings" for item in network)
            page.screenshot(path=str(evidence / "anonymous-home.png"), full_page=True)
            checks.append("Anonymous home shows AC sign-in and no private history request.")

            with _navigation_window(page, navigation_windows):
                page.get_by_role("link", name="Sign in with AC").click()
                expect(page).to_have_url(re.compile(re.escape(f"{backend.origin}/login") + r"/?$"))
                expect(page.locator("#account-auth-heading")).to_be_visible()
                page.get_by_role("button", name="Use my existing password", exact=True).click()
                expect(page.get_by_role("heading", name="Welcome back.")).to_be_visible()
            page.screenshot(path=str(evidence / "login.png"), full_page=True)
            page.get_by_label("Email address").fill(backend.account.email)
            password_input = page.get_by_label("Password", exact=True)
            expect(page.get_by_role("button", name="Show password", exact=True)).to_be_visible()
            password_input.fill(backend.account.password)
            with _navigation_window(page, navigation_windows):
                page.get_by_role("button", name="Sign in").click()
                # A member with no role and no photo is asked for those two once,
                # right after a sign-in (owner, 10 Dec 2026).
                expect(page).to_have_url(
                    re.compile(re.escape(f"{backend.origin}/welcome") + r"/?\?about=1$")
                )
                expect(
                    page.get_by_role("heading", name=re.compile(r"^What.s your role"))
                ).to_be_visible()
                _at_rest(page, rests)
            # The sign-in opens that question itself. Where the reads it needs take
            # longer than its two seconds, Home opens and asks.
            proof["first_page_opened_by"] = (
                "Home" if "/dashboard/" in [item["path"] for item in navigations] else "the sign-in"
            )
            page.screenshot(path=str(evidence / "about-you.png"), full_page=True)
            checks.append("Correct password login asks a new member for a role and a photo.")
            with _navigation_window(page, navigation_windows):
                page.get_by_role("button", name="Skip setup", exact=True).click()
                expect(page).to_have_url(f"{backend.origin}/dashboard/")
                _at_rest(page, rests)
            checks.append("Both can be skipped; Home opens and asks nothing more.")

            # Personal is open, the workspace with the account's call; the Sales
            # Xray directory supplies Personal and the registered organisation.
            switcher = page.get_by_role("button", name="Current workspace: Personal", exact=True)
            expect(switcher).to_be_visible()
            switcher.click()
            workspace_menu = page.get_by_role("menu", name="Switch account")
            expect(workspace_menu.get_by_role("menuitemradio")).to_have_count(2)
            expect(
                workspace_menu.get_by_role("menuitemradio", name=re.compile(r"Personal.*Just you"))
            ).to_have_attribute("aria-checked", "true")
            expect(
                workspace_menu.get_by_text("Synthetic second Sales XRay workspace", exact=True)
            ).to_be_visible()
            page.screenshot(path=str(evidence / "workspace-switcher.png"), full_page=True)
            switcher.click()
            checks.append(
                "The Sales XRay directory supplies Personal + an organisation; "
                "Personal is open, where the account's call is."
            )

            switcher.click()
            # The header names the tapped workspace at once (Admin #17, 26 Oct
            # 2026), and the switch lands in place once the server confirms it
            # (owner bug #17, 29 Oct 2026): wait for that before reading data.
            with _workspace_switch(page, workspace_switches, rests):
                _pick_workspace(
                    workspace_menu,
                    re.compile(r"Synthetic second Sales XRay workspace.*Organisation"),
                )
            expect(
                page.get_by_role(
                    "button",
                    name="Current workspace: Synthetic second Sales XRay workspace",
                    exact=True,
                )
            ).to_be_visible()
            expect(
                page.get_by_text("Sales XRay isn't on for this workspace yet", exact=True)
            ).to_have_count(0)
            organisation = page.evaluate(
                """async recordingId => {
                  const directory = await fetch('/v1/me/sales-xray-workspaces', {
                    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
                  });
                  const history = await fetch('/v1/conversation/recordings', {
                    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
                  });
                  const personal = await fetch('/v1/conversation/recordings/' + recordingId, {
                    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
                  });
                  return {directory_status: directory.status, directory: await directory.json(),
                    history_status: history.status, history: await history.json(),
                    personal_recording_status: personal.status};
                }""",
                str(backend.account.recording_id),
            )
            assert organisation["directory_status"] == organisation["history_status"] == 200
            directory = organisation["directory"]
            assert directory["selected_tenant_id"] == str(backend.account.second_tenant_id)
            selected_workspace = next(
                item
                for item in directory["workspaces"]
                if item["tenant_id"] == directory["selected_tenant_id"]
            )
            assert selected_workspace["sales_xray_enabled"] is True
            assert organisation["history"] == {"recordings": []}
            assert organisation["personal_recording_status"] == 404
            expect(page.locator(".recording-history-item")).to_have_count(0)
            proof["organisation_workspace"] = organisation
            # Nothing reloaded, so anything kept in memory for Personal would
            # still be here: the organisation's own New analysis must not show
            # Personal's saved call.
            page.get_by_role("complementary", name="Sales XRay navigation", exact=True).get_by_role(
                "link", name="Upload calls", exact=True
            ).click()
            expect(page).to_have_url(f"{backend.origin}/analysis/new/")
            expect(page.get_by_text("Start with your sales call", exact=True)).to_be_visible()
            _at_rest(page, rests)
            expect(page.locator(".recording-history-item")).to_have_count(0)
            checks.append(
                "The switch lands in place (no reload) and the organisation's New "
                "analysis shows none of Personal's saved calls."
            )
            page.set_viewport_size({"width": 390, "height": 844})
            page.screenshot(path=str(evidence / "workspace-enabled-phone.png"), full_page=True)
            page.set_viewport_size({"width": 1365, "height": 1000})
            page.get_by_role(
                "button", name="Current workspace: Synthetic second Sales XRay workspace"
            ).click()
            # Back to Personal, in place as well: wait for it to land before
            # tapping New analysis (builder, 26 Oct 2026: a tap during the
            # switch was lost).
            with _workspace_switch(page, workspace_switches, rests):
                _pick_workspace(workspace_menu, re.compile(r"Personal.*Just you"))
            expect(switcher).to_be_visible()
            checks.append(
                "Registered organisation is enabled; its empty history and 404 for the "
                "Personal recording preserve workspace isolation."
            )

            page.get_by_role("complementary", name="Sales XRay navigation", exact=True).get_by_role(
                "link", name="Upload calls", exact=True
            ).click()
            expect(page).to_have_url(f"{backend.origin}/analysis/new/")
            expect(page.get_by_text("Start with your sales call", exact=True)).to_be_visible()
            expect(page.get_by_role("heading", name="Saved calls")).to_be_visible()
            expect(page.locator(".recording-history-item")).to_have_count(1)
            checks.append(
                "Automatic Personal selection then New analysis opens CallStudio "
                "and private history."
            )

            saved_call = page.locator(".recording-history-item").first
            expect(saved_call.get_by_text("Open report", exact=True)).to_be_visible()
            saved_call.click()
            report = page.get_by_role("region", name="Sales call report")
            expect(report).to_be_visible()
            expect(
                report.get_by_role("heading", name="What to take into your next call.")
            ).to_be_visible()
            # A computer says it once, in the sentence; the phone's short mark is
            # not drawn from 900 px up.
            expect(report.get_by_text("sales skills are not rated")).to_be_visible()
            checks.append(
                "The saved historical call opens its source-bound report without a rating."
            )

            audio = page.locator("audio").first
            expect(audio).to_be_visible()
            page.wait_for_function("document.querySelector('audio')?.readyState >= 1")
            assert audio.get_attribute("src") == (
                f"/v1/conversation/recordings/{backend.account.recording_id}/source"
            )
            duration = audio.evaluate("audio => audio.duration")
            assert duration == pytest.approx(1, abs=0.02)
            source_events = [
                item
                for item in network
                if item["method"] == "GET" and item["path"].endswith("/source")
            ]
            assert source_events
            assert any(
                item["status"] in (200, 206)
                and item["content_type"].startswith("audio/wav")
                and item["cache_control"] == "private, no-store"
                for item in source_events
            )
            playback = audio.evaluate(
                """
                async audio => {
                  await audio.play();
                  return {paused: audio.paused, readyState: audio.readyState};
                }
                """
            )
            assert playback["paused"] is False
            page.wait_for_function("document.querySelector('audio')?.currentTime > 0.05")
            audio.evaluate("audio => { audio.pause(); audio.currentTime = 0.5; }")
            page.wait_for_function(
                "Math.abs((document.querySelector('audio')?.currentTime ?? 0) - 0.5) < 0.05"
            )
            assert audio.evaluate("audio => audio.currentTime") == pytest.approx(0.5, abs=0.05)
            checks.append(
                "The saved report plays synthetic source audio over authenticated HTTP "
                "and seeks it."
            )

            page.get_by_role("tab", name="Sound", exact=True).click()
            measurement_summary = (
                page.locator("details").filter(has_text="Sound of the recording").locator("summary")
            )
            expect(measurement_summary).to_be_visible()
            measurement_url = re.compile(
                re.escape(
                    f"{backend.origin}/v1/conversation/recordings/"
                    f"{backend.account.recording_id}/measurements"
                )
            )
            with page.expect_response(measurement_url) as measurement_info:
                measurement_summary.click()
            measurement_response = measurement_info.value
            assert measurement_response.status == 200
            assert measurement_response.header_value("cache-control") == "private, no-store"
            measurements = measurement_response.json()
            assert measurements["availability"] == "available"
            assert measurements["checkpoint"]["stage"] == "C1"
            assert measurements["source"]["recording_id"] == str(backend.account.recording_id)
            channel = measurements["audioatlas"]["channels"][0]
            assert channel["level"]["status"] == "available"
            assert channel["pitch"]["status"] == "available"
            level = float(channel["level"]["value"])
            pitch = float(channel["pitch"]["value"])
            assert abs(_metric_value(page, "Typical recorded level", "dBFS") - level) < 0.051
            assert abs(_metric_value(page, "Typical pitch estimate", "Hz") - pitch) < 0.051
            checks.append(
                "The report displays saved C1 level and pitch from the private API response."
            )

            pitch_button = page.get_by_role("button", name="Pitch estimate", exact=True)
            pitch_button.click()
            expect(pitch_button).to_have_attribute("aria-pressed", "true")
            expect(
                page.get_by_role(
                    "img", name=re.compile("Pitch estimate over the decoded recording")
                )
            ).to_be_visible()
            checks.append(
                "The saved measurement chart switches from sound level to pitch estimate."
            )

            page.get_by_role("tab", name="Sales factors", exact=True).click()
            factors = page.get_by_role("region", name="Sales factors")
            expect(factors.get_by_role("heading", name="Explore the sales factors")).to_be_visible()
            factor_details = factors.locator("details")
            expect(factor_details).to_have_count(8)
            factor_details.first.locator("summary").click()
            expect(factor_details.first.locator("p")).to_be_visible()
            checks.append(
                "The report exposes all eight saved sales factors with bounded observations."
            )

            page.get_by_role("tab", name="Transcript", exact=True).click()
            transcript = page.locator("details").filter(has_text="Read full transcript")
            expect(transcript.locator("summary")).to_be_visible()
            transcript.locator("summary").click()
            expect(transcript.get_by_role("search")).to_be_visible()
            expect(transcript.locator("button[data-segment-id]")).to_have_count(1)
            expect(transcript.get_by_text("Hello buyer", exact=True)).to_be_visible()
            checks.append("The report exposes the one source-bound synthetic transcript segment.")
            page.screenshot(path=str(evidence / "authenticated-call-studio.png"), full_page=True)
            page.screenshot(
                path=str(evidence / "authenticated-report-measurements.png"), full_page=True
            )

            cookies = context.cookies(backend.origin)
            session_cookie = next(
                item for item in cookies if item["name"] == backend.session_cookie_name
            )
            assert session_cookie["domain"] == urlsplit(backend.origin).hostname
            assert session_cookie["path"] == "/"
            assert session_cookie["httpOnly"] is True
            assert session_cookie["sameSite"] == "Lax"
            assert session_cookie["secure"] is False
            checks.append("Password login issued a same-origin host-only session cookie.")

            denied = page.evaluate(
                """
                async (tenantId) => {
                  const response = await fetch('/v1/context', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {'content-type': 'application/json', 'accept': 'application/json'},
                    body: JSON.stringify({tenant_id: tenantId}),
                  });
                  return {status: response.status, body: await response.json()};
                }
                """,
                str(backend.account.foreign_tenant_id),
            )
            assert denied["status"] == 403
            checks.append("Selecting a tenant without membership is denied by the server.")

            before_logout = len(network)
            logged_out = page.evaluate(
                """
                async () => {
                  const response = await fetch('/v1/auth/logout', {
                    method: 'POST',
                    credentials: 'same-origin',
                  });
                  return response.status;
                }
                """
            )
            assert logged_out == 204
            assert not any(
                item["name"] == backend.session_cookie_name
                for item in context.cookies(backend.origin)
            )
            unauthorized_measurements = page.evaluate(
                """
                async (recordingId) => {
                  const response = await fetch(
                    `/v1/conversation/recordings/${recordingId}/measurements`,
                    {credentials: 'same-origin', cache: 'no-store'},
                  );
                  return {
                    status: response.status,
                    cacheControl: response.headers.get('cache-control'),
                  };
                }
                """,
                str(backend.account.recording_id),
            )
            assert unauthorized_measurements["status"] == 401
            unauthorized_source = page.evaluate(
                """
                async (recordingId) => {
                  const response = await fetch(
                    `/v1/conversation/recordings/${recordingId}/source`,
                    {credentials: 'same-origin', cache: 'no-store'},
                  );
                  return {status: response.status};
                }
                """,
                str(backend.account.recording_id),
            )
            assert unauthorized_source["status"] == 401
            checks.append(
                "After logout, saved measurements and source playback return 401; "
                "the authorized read was private/no-store."
            )
            with _navigation_window(page, navigation_windows):
                page.reload(wait_until="networkidle")
                expect(
                    page.get_by_role("heading", name="Sign in or create your account", exact=True)
                    .or_(page.get_by_role("link", name="Sign in with AC"))
                    .first
                ).to_be_visible()
            expect(page.locator(".recording-history-item")).to_have_count(0)
            assert not any(
                item["path"] == "/v1/conversation/recordings" for item in network[before_logout:]
            )
            checks.append("Logout clears the session and anonymous reload cannot read history.")
            assert any(
                item["method"] == "POST"
                and item["path"] == "/v1/auth/password/login"
                and item["status"] == 200
                for item in network
            )
            assert any(
                item["method"] == "GET"
                and item["path"] == "/v1/me/workspaces"
                and item["status"] == 200
                for item in network
            )
            assert any(
                item["method"] == "GET"
                and item["path"] == "/v1/me/sales-xray-workspaces"
                and item["status"] == 200
                for item in network
            )
            assert any(
                item["method"] == "POST" and item["path"] == "/v1/context" and item["status"] == 200
                for item in network
            )
            assert any(
                item["method"] == "POST" and item["path"] == "/v1/context" and item["status"] == 403
                for item in network
            )
            assert any(
                item["method"] == "POST"
                and item["path"] == "/v1/auth/logout"
                and item["status"] == 204
                for item in network
            )
            assert any(
                item["method"] == "GET"
                and item["path"].endswith("/measurements")
                and item["status"] == 200
                and item["cache_control"] == "private, no-store"
                for item in network
            )
            assert any(
                item["method"] == "GET"
                and item["path"].endswith("/measurements")
                and item["status"] == 401
                for item in network
            )
            assert any(
                item["method"] == "GET"
                and item["path"].endswith("/source")
                and item["status"] in (200, 206)
                and item["content_type"].startswith("audio/wav")
                and item["cache_control"] == "private, no-store"
                for item in network
            )
            assert any(
                item["method"] == "GET"
                and item["path"].endswith("/source")
                and item["status"] == 401
                for item in network
            )
            assert not external
            assert not browser_errors
            proof["static_response_errors"] = [
                item
                for item in network
                if item["path"].startswith("/_next/static/") and item["status"] not in (200, 304)
            ]
            assert not proof["static_response_errors"]
            # Next's navigation probe and a completed authentication response can
            # be cancelled when a full document navigation replaces the page.
            # Preserve every event in the receipt; only accept API
            # cancellations after their exact success status and session effects
            # have independently passed above. Other failures still fail proof.
            accepted_aborts = {
                "HEAD /: net::ERR_ABORTED",
                "HEAD /login/: net::ERR_ABORTED",
                "HEAD /calls/: net::ERR_ABORTED",
                "HEAD /account/: net::ERR_ABORTED",
                "HEAD /dashboard/: net::ERR_ABORTED",
                "HEAD /analysis/new/: net::ERR_ABORTED",
                "HEAD /analysis/calls/: net::ERR_ABORTED",
                "HEAD /prospects/: net::ERR_ABORTED",
            }
            for method, path, status in (
                ("POST", "/v1/auth/password/login", 200),
                ("POST", "/v1/auth/logout", 204),
                ("GET", "/v1/me/sales-xray-profile", 200),
                (
                    "GET",
                    f"/v1/conversation/recordings/{backend.account.recording_id}/measurements",
                    401,
                ),
                (
                    "GET",
                    f"/v1/conversation/recordings/{backend.account.recording_id}/source",
                    401,
                ),
            ):
                if any(
                    item["method"] == method and item["path"] == path and item["status"] == status
                    for item in network
                ):
                    accepted_aborts.add(f"{method} {path}: net::ERR_ABORTED")
            # Next probes each nav tab's page with HEAD; a navigation cancels the probes
            # still in flight. Accept that for any exported page path (new tabs such as
            # /leads/, /chats/ and /coaching/ add probes); every other failure stays fatal.
            page_probe = re.compile(r"HEAD /(?:[a-z0-9_-]+/)*: net::ERR_ABORTED")
            accepted_aborts.update(
                failure for failure in request_failures if page_probe.fullmatch(failure)
            )
            # A cancelled probe is only accepted as a cancellation: any probe the server
            # answered must not be a server error (a real 5xx still fails the proof).
            proof["page_probe_server_errors"] = [
                f"{item['method']} {item['path']}: {item['status']}"
                for item in network
                if item["method"] == "HEAD"
                and isinstance(item["status"], int)
                and item["status"] >= 500
            ]
            assert not proof["page_probe_server_errors"]
            proof["navigation_cancellations"] = [
                failure for failure in request_failures if failure in accepted_aborts
            ]
            # Only this optional widget read may abort when the independently
            # verified disabled entry selects CallStudio. Every completed read
            # must still succeed, and the explicit real-browser probe above
            # must prove the exact response contract before accepting an abort.
            availability_path = "/v1/conversation/acquisition/availability"
            assert all(
                item["status"] == 200 for item in network if item["path"] == availability_path
            )
            unmount_aborts = {f"GET {availability_path}: net::ERR_ABORTED"}
            proof["component_unmount_cancellations"] = [
                failure for failure in request_failures if failure in unmount_aborts
            ]
            # The page cancels its own API reads when it navigates: a document
            # navigation (logout reloads the page) ends every read in flight, and
            # a route change or an in-place workspace switch unmounts readers that
            # abort theirs. Background reads such as the shell's idle warm-up of the
            # Calls list, about 1.5 s after each load, can be in flight then
            # (wb-ci 39543483308, 21 Oct). A cancelled GET changed nothing: accept
            # it only next to a main-frame navigation and only where no answer
            # for that address was a server error. Writes and other failures stay
            # fatal.
            server_errors = {
                _address(item)
                for item in network
                if isinstance(item["status"], int) and item["status"] >= 500
            }
            proof["server_error_addresses"] = sorted(server_errors)
            cancelled_reads: list[dict[str, Any]] = []
            proof["navigation_cancelled_reads"] = cancelled_reads
            verified_chunks: list[dict[str, Any]] = []
            unexpected_failures: list[str] = []
            proof["verified_static_asset_cancellations"] = verified_chunks
            for failure in failure_details:
                if failure["summary"] in accepted_aborts | unmount_aborts:
                    continue
                cancelled = _navigation_cancelled_read(
                    failure,
                    origin=backend.origin,
                    navigations=navigations + workspace_switches,
                    server_errors=server_errors,
                    windows=navigation_windows,
                )
                if cancelled is not None:
                    cancelled_reads.append(cancelled)
                    continue
                verified = _verify_cancelled_chunk(
                    failure,
                    origin=backend.origin,
                    exported=ROOT / "apps/sales-xray-web/out",
                    http=context.request,
                    windows=navigation_windows,
                    navigations=navigations,
                )
                if verified is None:
                    unexpected_failures.append(failure["summary"])
                else:
                    verified_chunks.append(verified)
            proof["unexpected_request_failures"] = unexpected_failures
            # More than one page that never comes to rest is a page that keeps asking.
            assert sum(not item["at_rest"] for item in rests) <= 1, json.dumps(rests)
            # A string: pytest shortens every other message in its middle.
            assert not unexpected_failures, json.dumps(
                [
                    {
                        **{key: failure[key] for key in ("summary", "query", "resource_type")},
                        "failed_at": round(failure["failed_at"], 2),
                        "answers": [
                            item["status"]
                            for item in network
                            if _address(item) == _address(failure)
                        ],
                        "navigations": [
                            [item["path"], round(item["at"] - failure["failed_at"], 2)]
                            for item in navigations + workspace_switches
                            if abs(item["at"] - failure["failed_at"]) < 10
                        ],
                    }
                    for failure in failure_details
                    if failure["summary"] in unexpected_failures
                ],
                indent=1,
            )
            proof["passed"] = True
        finally:
            if not proof["passed"]:
                proof["failure_visible_text"] = page.locator("body").inner_text()[:12000]
                page.screenshot(path=str(evidence / "failure.png"), full_page=True)
            receipt_path.write_text(
                json.dumps(proof, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )


@pytest.mark.e2e
def test_standalone_sales_xray_password_workspace_and_logout_browser_proof(
    standalone_backend: StandaloneBackend,
    tmp_path: Path,
) -> None:
    _exercise_browser(
        standalone_backend,
        _evidence_dir(tmp_path),
    )


@pytest.mark.e2e
def test_standalone_sign_in_opens_the_only_company(company_backend: StandaloneBackend) -> None:
    origin, account = company_backend.origin, company_backend.account
    with sync_playwright() as playwright, ExitStack() as cleanup:
        browser = playwright.chromium.launch(headless=True)
        cleanup.callback(browser.close)
        context = browser.new_context(
            viewport={"width": 1365, "height": 1000}, service_workers="block"
        )
        cleanup.callback(context.close)
        context.route(
            "**/*",
            lambda route: (
                route.continue_() if route.request.url.startswith(origin + "/") else route.abort()
            ),
        )
        page = context.new_page()
        page.goto(origin + "/login/")
        page.get_by_role("button", name="Use my existing password", exact=True).click()
        page.get_by_label("Email address").fill(account.email)
        page.get_by_label("Password", exact=True).fill(account.password)
        page.get_by_role("button", name="Sign in").click()
        expect(page).to_have_url(origin + "/dashboard/")
        expect(
            page.get_by_role(
                "button",
                name="Current workspace: Synthetic second Sales XRay workspace",
                exact=True,
            )
        ).to_be_visible()
        response = context.request.get(origin + "/v1/me/sales-xray-workspaces")
        assert response.status == 200
        assert response.headers["x-sx-companies-only"] == "1"
        directory = response.json()
        assert directory["selected_tenant_id"] == str(account.second_tenant_id)
        (company,) = directory["workspaces"]
        assert company["kind"] == "organisation"
        assert company["tenant_id"] == directory["selected_tenant_id"]
        assert company["sales_xray_enabled"] is True
        recordings = origin + "/v1/conversation/recordings"
        assert context.request.get(recordings).json() == {"recordings": []}
        assert context.request.get(f"{recordings}/{account.recording_id}").status == 404
        assert (
            page.evaluate("async () => (await fetch('/v1/auth/logout', {method:'POST'})).status")
            == 204
        )
        assert context.request.get(recordings).status == 401
