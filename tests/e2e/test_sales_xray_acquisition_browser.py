"""Compiled Next UI -> actual cookie HTTP/PG -> offline C1 -> synthetic broker.

Only Cloudflare's widget JavaScript and verification, the native socket and
provider network are replaced by explicit test adapters. No AC API response is
intercepted. Original test audio, workers, ownership, quota and C6 are real local
components. Never run this harness against an external database or host.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import re
import secrets
import subprocess
import tempfile
import zipfile
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import uvicorn
from playwright.async_api import TimeoutError as PlaywrightTimeoutError
from playwright.async_api import async_playwright, expect
from pydantic import SecretStr
from sqlalchemy import select

from ac_platform.billing.models import OrganisationTrialClaim
from ac_platform.conversation_intelligence import signals
from ac_platform.conversation_intelligence.acquisition_challenge import UploadChallenge
from ac_platform.conversation_intelligence.acquisition_models import (
    ConversationAcquisitionSettlement,
    ConversationAcquisitionUsage,
)
from ac_platform.conversation_intelligence.acquisition_reports import AcquisitionReports
from ac_platform.conversation_intelligence.broker_router import FixedProviderRouter, ProviderRoute
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.limits import TRIAL_SECONDS
from ac_platform.conversation_intelligence.models import (
    ConversationInferenceTask,
    ConversationProcessingPlan,
)
from ac_platform.conversation_intelligence.native_runtime import SocketNativeRuntime
from ac_platform.conversation_intelligence.processing_plan import ProcessingPlanScheduler
from ac_platform.identity.models import Person
from ac_platform.identity.sales_xray_profile_models import SalesXrayProfile
from ac_platform.outbox.models import Job
from ac_platform.providers import FakeEmailAdapter
from ac_platform.tenancy.models import Membership, Organisation
from ac_platform.worker import DurableWorker, build_default_dispatcher
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_processing_plan_postgresql import _make_due
from tests.database.test_conversation_reporting_pipeline_postgresql import ReportingBroker
from tests.database.test_conversation_submission_http_postgresql import _setup
from tests.database.test_conversation_worker_postgresql import (
    OfflineConversationWorker,
    _reconcile,
    _wav_one_second_48k,
)

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "apps/sales-xray-web"
API_ORIGIN = "http://127.0.0.1:18116"
ORIGIN = "http://127.0.0.1:18117"
PREFIX = "/v1/conversation/acquisition"


@pytest.fixture
def postgres_harness() -> Any:
    yield from _postgres_harness.__wrapped__()


def _with_view(url: str, view: str) -> str:
    """The same report address opened on one explicit view (16 Oct: links only)."""
    from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

    parts = urlsplit(url)
    query = [(key, value) for key, value in parse_qsl(parts.query) if key != "view"]
    return urlunsplit(parts._replace(query=urlencode([*query, ("view", view)])))


async def _pick(page: Any, picker: Any, key: str) -> None:
    """Choose a row in the shared picker (it replaced the native selects, 31 Oct)."""
    await picker.click()
    await page.locator(f'[role="option"][data-key="{key}"]').click()


async def _prepare_member(setup: Any, email: str) -> UUID:
    """Use the approved synthetic processing tenant for the company and a separate public tenant."""
    public = await seed(setup.engine)
    setup.settings.public_learner_tenant_id = public.tenant_id
    policy = setup.runtime.policy
    setup.runtime = replace(
        setup.runtime, policy=replace(policy, tenant_ids=policy.tenant_ids | {public.tenant_id})
    )
    state = setup.state
    member_id, command_id = uuid4(), uuid4()
    async with setup.sessions() as database, database.begin():
        owner = await database.get(Membership, (state.tenant_id, state.person_id))
        assert owner is not None
        owner.role = "owner"
        database.add(
            Organisation(
                tenant_id=state.tenant_id,
                created_by_person_id=state.person_id,
                creation_command_id=command_id,
                domain_verification_token=secrets.token_urlsafe(32),
            )
        )
        database.add(
            OrganisationTrialClaim(
                creator_person_id=state.person_id,
                tenant_id=state.tenant_id,
                creation_command_id=command_id,
                policy="organisation-v1",
                created_at=state.now,
            )
        )
        database.add(
            Person(
                id=member_id,
                email=email,
                email_verified_at=state.now,
                consent_version="browser-account-consent-v1",
                consented_at=state.now,
            )
        )
        await database.flush()
        database.add(Membership(tenant_id=state.tenant_id, person_id=member_id, role="member"))
    return member_id


async def _close_account(page: Any) -> None:
    await page.set_viewport_size({"width": 1440, "height": 1000})
    await page.goto(ORIGIN + "/settings/security", wait_until="domcontentloaded")
    await page.get_by_role("button", name="Delete account", exact=True).click()
    panel = page.get_by_role("region", name="Delete account", exact=True)
    await expect(panel).to_contain_text("Your company keeps calls on its leads.")
    confirm = panel.get_by_role("button", name="Delete my account", exact=True)
    await expect(confirm).to_be_disabled()
    await panel.get_by_label("Type DELETE to confirm").fill("DELETE")
    async with page.expect_response(
        lambda r: r.url.endswith("/v1/me/account-deletion") and r.request.method == "POST"
    ) as deletion:
        await confirm.click()
    closed = await deletion.value
    assert closed.status == 200
    await expect(page).to_have_url(ORIGIN + "/account-closed")
    assert (await page.context.request.get(ORIGIN + "/v1/me/workspaces")).status == 401


def test_compiled_account_required_upload_profile_otp_report_relogin_and_deletion(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, record_property: Any
) -> None:
    _compiled_journey(
        postgres_harness, tmp_path, monkeypatch, record_property, companies_only=False
    )


def test_compiled_company_member_call_and_account(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, record_property: Any
) -> None:
    _compiled_journey(postgres_harness, tmp_path, monkeypatch, record_property, companies_only=True)


def test_compiled_first_sign_in_without_company_stops_before_upload(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, record_property: Any
) -> None:
    _compiled_journey(
        postgres_harness,
        tmp_path,
        monkeypatch,
        record_property,
        companies_only=True,
        no_company=True,
    )


async def _publish_visitor_report(case: dict[str, Any]) -> None:
    # Reuse the pre-account-first fixture, including its original audio and transcript.
    from ac_platform.conversation_intelligence.application import ConversationApplication
    from ac_platform.conversation_intelligence.checkpoints import content_hash
    from ac_platform.conversation_intelligence.retained_c5_recovery import (
        RetainedC5Correction,
        RetainedC5CorrectionIntent,
        RetainedC5RecoveryService,
    )
    from ac_platform.kernel.authz import ActorContext

    setup = case["setup"]
    state = setup.state
    actor = ActorContext(
        state.person_id, state.session_id, state.tenant_id, frozenset({"admin_surface"})
    )
    quote = RetainedC5Correction(
        path="/strengths/0/evidence/0/quote",
        old_sha256=hashlib.sha256(b"Wrong quote").hexdigest(),
        new_text="Buyer asks about price and timing.",
        source_segment_ids=("seg-1",),
        rationale="Use the exact quote in the synthetic transcript.",
    )
    async with setup.sessions() as database, database.begin():
        recovery = RetainedC5RecoveryService(
            ConversationApplication(database),
            operations_tenant_id=state.tenant_id,
            recording_tenant_ids=(state.tenant_id,),
        )
        result = await recovery.revalidate(
            actor,
            case["run_id"],
            original_raw_sha256=case["raw_sha256"],
            key="browser-visitor-report",
            storage=setup.runtime.storage,
            correction=RetainedC5CorrectionIntent(
                original_raw_sha256=case["raw_sha256"],
                corrections=(quote,),
                correction_payload_sha256=content_hash([quote.model_dump(mode="json")]),
            ),
        )
        assert result["report"] is not None


async def _visit_report(case: dict[str, Any]) -> None:
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(headless=True)
        try:
            context = await browser.new_context(service_workers="block")
            await context.route(
                "**/*",
                lambda route: (
                    route.continue_()
                    if route.request.url.startswith(ORIGIN + "/")
                    else route.abort()
                ),
            )
            await context.add_cookies(
                [
                    {
                        "name": "ac_xray_guest",
                        "value": case["setup"].guest.token,
                        "url": ORIGIN,
                        "httpOnly": True,
                        "sameSite": "Lax",
                    }
                ]
            )
            page = await context.new_page()
            errors: list[str] = []
            page.on("pageerror", lambda error: errors.append(type(error).__name__))
            await page.goto(ORIGIN + "/analysis/new")
            await expect(
                page.get_by_role("heading", name="Add a call to review", exact=True)
            ).to_be_visible()
            assert (await context.request.get(ORIGIN + "/v1/me/workspaces")).status == 401
            session = await context.request.get(ORIGIN + PREFIX + "/session")
            assert session.status == 200 and (await session.json())["state"] == "guest"
            submission = str(case["submission_id"])
            path = ORIGIN + PREFIX + "/submissions/" + submission
            async with page.expect_response(path + "/report") as read:
                await page.goto(ORIGIN + "/analysis/new?call=" + submission)
            response = await read.value
            assert response.status == 200
            body = await response.json()
            assert body["submission_id"] == submission
            assert body["source_sha256"] == hashlib.sha256(case["source_bytes"]).hexdigest()
            assert body["report"]["access"] == "guest_preview"
            report = page.get_by_role("region", name="Sales call report")
            await expect(report).to_be_visible(timeout=20000)
            await page.reload()
            await expect(report).to_be_visible(timeout=20000)
            assert (await context.request.get(ORIGIN + "/v1/me/workspaces")).status == 401
            assert not errors
        finally:
            await browser.close()


@pytest.mark.parametrize("companies_only", [False, True], ids=["personal", "company"])
def test_compiled_visitor_report(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    record_property: Any,
    companies_only: bool,
) -> None:
    _compiled_journey(
        postgres_harness,
        tmp_path,
        monkeypatch,
        record_property,
        companies_only=companies_only,
        visitor=True,
    )


def _compiled_journey(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    record_property: Any,
    *,
    companies_only: bool,
    visitor: bool = False,
    no_company: bool = False,
) -> None:
    evidence = os.environ.get("AC_SALES_XRAY_ACQUISITION_BROWSER_EVIDENCE_DIR")
    node = os.environ.get("AC_SALES_XRAY_TEST_NODE")
    if not evidence or not node:
        pytest.skip("Opt in with a fresh external receipt directory and Node path.")
    receipt = Path(evidence) / "company" if companies_only else Path(evidence)
    if no_company:
        receipt = receipt / "no-company"
    receipt.mkdir(parents=True, exist_ok=True)
    if not (WEB / ".next/BUILD_ID").is_file():
        pytest.fail("Build the actual Next app with API origin 127.0.0.1:18116 first.")

    async def exercise() -> None:
        import ac_platform.http.app as app_module

        case = None
        if visitor:
            from tests.database.test_conversation_retained_c5_recovery_postgresql import (
                _seed_guest_retained_case,
            )

            case = await _seed_guest_retained_case(postgres_harness, tmp_path)
            setup = case["setup"]
        else:
            setup = await _setup(postgres_harness, tmp_path, gemini=True, separate_operations=True)
        email = f"browser-{uuid4().hex}@example.test"
        # Provider authority, identity audits and billing agree on one operations
        # tenant, distinct from the public learner tenant that owns the trial.
        operations_tenant_id = setup.settings.operations_tenant_id
        assert operations_tenant_id != setup.state.tenant_id
        server: uvicorn.Server | None = None
        serving = None
        web = None
        try:
            member = None
            if case is not None:
                await _publish_visitor_report(case)
            elif companies_only and not no_company:
                member = await _prepare_member(setup, email)
            secret_file = tmp_path / "challenge.secret"
            secret_file.write_text(secrets.token_urlsafe(32), encoding="ascii")
            secret_file.chmod(0o600)
            configured = setup.settings.model_copy(
                update={
                    "sales_xray_app_url": ORIGIN,
                    "sales_xray_companies_only": companies_only,
                    "sales_xray_acquisition_enabled": True,
                    "sales_xray_acquisition_policy_revision": "guest-processing-v1",
                    "sales_xray_challenge_secret_file": str(secret_file),
                    "sales_xray_challenge_site_key": "synthetic-browser-key",
                    "sales_xray_native_socket_path": str(
                        Path(tempfile.gettempdir()) / "ac-xray-browser.sock"
                    ),
                    "sales_xray_native_image_ref": "sha256:" + "a" * 64,
                    "operations_tenant_id": operations_tenant_id,
                    "learner_consent_version": "browser-account-consent-v1",
                    "email_challenge_secret": SecretStr(secrets.token_urlsafe(32)),
                    "external_side_effects_hold": False,
                }
            )
            # model_copy does not parse URL values; parse the non-secret update
            # through the existing Settings type before composing the real app.
            from pydantic import HttpUrl

            configured.sales_xray_app_url = HttpUrl(ORIGIN)
            monkeypatch.setattr(app_module, "settings", configured)
            monkeypatch.setattr(app_module, "session_factory", setup.sessions)

            # The HTTP request writes the canonical outbox event. This explicit
            # fake adapter lets the browser receive that real queued code
            # without contacting an email provider.
            mail_adapter = FakeEmailAdapter()
            email_worker = DurableWorker(
                setup.sessions,
                dispatcher=build_default_dispatcher(configured, provider=mail_adapter),
                settings=configured,
            )

            def native(self: Any, source: Path, outdir: Path, *, job_id: UUID, rate: Any):
                return signals.validate_media(source, outdir, rate=rate)

            async def challenge(self: Any, token: str):
                assert token == "synthetic-browser-challenge"  # noqa: S105 -- test-only response

            monkeypatch.setattr(SocketNativeRuntime, "validate_source", native)
            monkeypatch.setattr(UploadChallenge, "verify", challenge)

            # Exercise the compiled UI against the exact retained-C5 response
            # shape while keeping the report and detailed overview produced by
            # the real synthetic pipeline. This is a test-only server adapter,
            # not an API response interception or provider/customer fixture.
            original_report = AcquisitionReports.report

            async def recovered_report(
                self: AcquisitionReports,
                submission_id: UUID,
                *,
                token: str | None = None,
                actor: Any = None,
                shared_identity_locks: bool = False,
                allow_organisation_read: bool = False,
            ) -> dict[str, Any]:
                result = await original_report(
                    self,
                    submission_id,
                    token=token,
                    actor=actor,
                    shared_identity_locks=shared_identity_locks,
                    allow_organisation_read=allow_organisation_read,
                )
                report = result.get("report")
                if not isinstance(report, dict):
                    raise AssertionError("synthetic report projection is missing")
                content = report.get("content")
                if not isinstance(content, dict):
                    raise AssertionError("synthetic report content is missing")
                overview = content.get("overview")
                if not isinstance(overview, dict):
                    raise AssertionError("synthetic canonical overview is missing")
                overview["business_impact"] = {
                    "status": "insufficient_data",
                    "missing_inputs": [
                        "Comparable conversion history",
                        "Lead volume",
                    ],
                }
                result["recovery"] = {
                    "version": 1,
                    "validation_state": "revalidated",
                    "provider_calls": 0,
                    "human_approved": False,
                    "official_score": False,
                }
                return result

            if not visitor:
                monkeypatch.setattr(AcquisitionReports, "report", recovered_report)
            application = app_module.create_app(conversation_intake_runtime=setup.runtime)
            assert application.state.sales_xray_acquisition_configured
            server = uvicorn.Server(
                uvicorn.Config(
                    application,
                    host="127.0.0.1",
                    port=18116,
                    access_log=False,
                    log_level="critical",
                    lifespan="off",
                )
            )
            serving = asyncio.create_task(server.serve())
            async with httpx.AsyncClient() as client:
                for _ in range(100):
                    if server.started:
                        break
                    await asyncio.sleep(0.05)
                assert server.started
                # A fixed test-only local process. No shell, secrets or live config.
                web = await asyncio.to_thread(
                    subprocess.Popen,
                    [
                        node,
                        "node_modules/next/dist/bin/next",
                        "start",
                        "--hostname",
                        "127.0.0.1",
                        "--port",
                        "18117",
                    ],
                    cwd=WEB,
                    env={
                        **{
                            key: os.environ[key]
                            for key in ("PATH", "SystemRoot", "WINDIR", "TEMP", "TMP")
                            if key in os.environ
                        },
                        "AC_CONVERSATION_API_ORIGIN": API_ORIGIN,
                        "NODE_ENV": "production",
                    },
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                )
                for _ in range(100):
                    try:
                        ready = await client.get(ORIGIN + "/health", timeout=2)
                        if ready.status_code == 200:
                            break
                    except httpx.HTTPError:
                        pass
                    await asyncio.sleep(0.2)
                else:
                    pytest.fail("The compiled local UI did not become ready.")
                landing = await client.get(ORIGIN, follow_redirects=False)
                assert landing.status_code == 307
                assert landing.headers["location"] == "/dashboard"

            if case is not None:
                await asyncio.to_thread(lambda: asyncio.run(_visit_report(case)))
                return

            data = _wav_one_second_48k()
            broker = ReportingBroker(data)
            router = FixedProviderRouter(
                {
                    provider: ProviderRoute(provider, f"ref:credential:{provider}", broker)
                    for provider in ("elevenlabs", "gemini")
                },
                authority=setup.authority,
            )
            worker = ConversationInferenceWorker(
                setup.sessions, setup.runtime.storage, router, authority=setup.authority
            )
            scheduler = ProcessingPlanScheduler(setup.sessions, setup.authority)
            database_loop = asyncio.get_running_loop()

            async def db(operation):
                return await asyncio.wrap_future(
                    asyncio.run_coroutine_threadsafe(operation, database_loop)
                )

            await db(_reconcile(setup.sessions, setup.state))
            assert await db(email_worker.prepare())

            async def deliver_email_code(*, message_start: int) -> str:
                for _ in range(8):
                    await db(email_worker.run_once())
                    matches = [
                        message
                        for message in mail_adapter.sent_messages[message_start:]
                        if message.template == "identity-email-login-code"
                        and message.to.casefold() == email.casefold()
                    ]
                    if matches:
                        code = matches[-1].variables.get("code")
                        assert isinstance(code, str) and len(code) == 6 and code.isdigit()
                        return code
                    await asyncio.sleep(0.05)
                raise AssertionError("The real local email outbox did not deliver a login code.")

            async def authenticate_with_email_code(target: Any) -> dict[str, Any]:
                await target.get_by_label("Email address").fill(email)
                await target.get_by_role("checkbox").check()
                before = len(mail_adapter.sent_messages)
                async with target.expect_response(
                    lambda response: (
                        response.url.endswith("/v1/auth/email-code/request")
                        and response.request.method == "POST"
                    )
                ) as request_response:
                    await target.get_by_role("button", name="Send sign-in code", exact=True).click()
                requested = await request_response.value
                assert requested.status == 202
                request_body = requested.request.post_data_json
                assert request_body["surface"] == "sales_xray"
                assert request_body["return_path"] == "/"
                assert request_body["consent"] is True
                assert request_body["consent_version"] == "browser-account-consent-v1"
                assert request_body["age_attested"] is True
                await expect(
                    target.get_by_role("heading", name="Check your email.", exact=True)
                ).to_be_visible()
                try:
                    code = await deliver_email_code(message_start=before)
                except AssertionError:
                    # A recently consumed challenge remains inside the actual
                    # resend cooldown. Let the UI-supplied server timer expire,
                    # then perform a real resend through the same browser.
                    resend = target.get_by_role("button", name=re.compile(r"^Resend code"))
                    await expect(resend).to_be_enabled(timeout=70_000)
                    before = len(mail_adapter.sent_messages)
                    await resend.click()
                    code = await deliver_email_code(message_start=before)
                async with target.expect_response(
                    lambda response: (
                        response.url.endswith("/v1/auth/email-code/verify")
                        and response.request.method == "POST"
                    )
                ) as verify_response:
                    # The sixth digit verifies by itself (owner, 23 Oct 2026: a
                    # progressive sign-in); "Verify and continue" stays for a
                    # code typed short.
                    await target.get_by_label("Sign-in code").fill(code)
                verified = await verify_response.value
                assert verified.status == 200
                verify_body = verified.request.post_data_json
                assert verify_body["surface"] == "sales_xray"
                assert verify_body["return_path"] == "/"
                assert verify_body["code"] == code
                payload = await verified.json()
                assert payload["authenticated"] is True
                return payload

            async def browser_exercise():
                async with async_playwright() as playwright:
                    browser = await playwright.chromium.launch(headless=True)
                    context = await browser.new_context(
                        viewport={"width": 1440, "height": 1000}, reduced_motion="reduce"
                    )
                    page = await context.new_page()
                    network = []
                    requests = []
                    external_mutating_requests = []
                    source_request_hashes = []
                    errors = []
                    plan_posts = []
                    plan_accepted = asyncio.Event()
                    journey_checks: dict[str, Any] = {}

                    def record_response(response):
                        if response.url.startswith(ORIGIN + "/v1/"):
                            if response.url.endswith("/plan") and response.request.method == "POST":
                                plan_posts.append(response)
                                if response.ok:
                                    plan_accepted.set()
                            network.append(
                                {
                                    "path": response.url.split(ORIGIN)[-1],
                                    "method": response.request.method,
                                    "status": response.status,
                                }
                            )

                    def record_request(request):
                        if not request.url.startswith(ORIGIN + "/v1/"):
                            if request.method in {"POST", "PUT", "PATCH"}:
                                external_mutating_requests.append(request.method)
                            return
                        path = request.url.split("?", 1)[0]
                        if path.endswith("/source") and request.method == "PUT":
                            source_request_hashes.append(
                                hashlib.sha256(request.post_data_buffer or b"").hexdigest()
                            )
                        requests.append(
                            {
                                "path": request.url.split(ORIGIN)[-1],
                                "method": request.method,
                            }
                        )

                    page.on("response", record_response)
                    page.on("request", record_request)
                    page.on("pageerror", lambda error: errors.append(type(error).__name__))
                    await page.route(
                        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
                        lambda route: route.fulfill(
                            content_type="text/javascript",
                            body=(
                                "window.turnstile={render:function(el,options){setTimeout(function(){"
                                "options.callback('synthetic-browser-challenge')},20);"
                                "return 'synthetic-widget'},remove:function(){}};"
                            ),
                        ),
                    )
                    await page.goto(ORIGIN, wait_until="domcontentloaded")
                    await expect(
                        page.get_by_role(
                            "heading", name="Sign in or create your account", exact=True
                        )
                    ).to_be_visible()
                    # Signed out, the app is one sign-in page (26 Dec 2026). A
                    # call may still be chosen first, at its own address.
                    await page.goto(ORIGIN + "/analysis/new", wait_until="domcontentloaded")
                    await expect(
                        page.get_by_role("heading", name="Add a call to review", exact=True)
                    ).to_be_visible()
                    await page.screenshot(path=str(receipt / "upload-desktop.png"), full_page=True)
                    browse = page.get_by_role("button", name="Choose a file", exact=True)
                    await expect(browse).to_be_enabled(timeout=15_000)
                    async with page.expect_file_chooser() as chooser:
                        await browse.click()
                    await (await chooser.value).set_files(
                        {"name": "Synthetic test call.wav", "mimeType": "audio/wav", "buffer": data}
                    )
                    # The account-first gate may open directly on file select or
                    # behind the primary action. The filename must remain visible
                    # through authentication and profile; this test never selects
                    # another file before the upload.
                    email_input = page.get_by_label("Email address", exact=True)
                    analyse_button = page.get_by_role("button", name="Analyse my call", exact=True)
                    # File selection crosses React state and the asynchronous
                    # workspace check. Wait for the account-first gate or the
                    # ready-page action before deciding which path is active;
                    # an immediate is_visible() can observe the loading shell.
                    await expect(email_input.or_(analyse_button)).to_be_visible(timeout=15_000)
                    if not await email_input.is_visible():
                        await analyse_button.click()
                    await expect(email_input).to_be_visible()
                    await expect(
                        page.get_by_text("Synthetic test call.wav", exact=False).first
                    ).to_be_visible()
                    journey_checks["selected_filename_in_auth_modal"] = True

                    def source_or_plan_write(item: dict[str, str]) -> bool:
                        path = item["path"].split("?", 1)[0]
                        return item["method"] in {"POST", "PUT", "PATCH"} and (
                            path.endswith("/source")
                            or path.endswith("/plan")
                            or "/upload" in path
                            or path.endswith("/submissions")
                        )

                    assert not any(source_or_plan_write(item) for item in requests)
                    assert plan_posts == [] and broker.calls == 0
                    journey_checks["pre_auth_source_or_plan_writes"] = sum(
                        source_or_plan_write(item) for item in requests
                    )
                    journey_checks["pre_auth_provider_calls"] = broker.calls
                    journey_checks["pre_auth_external_mutations"] = len(external_mutating_requests)
                    assert source_request_hashes == []

                    async def assert_no_usage_before_auth():
                        async with setup.sessions() as diagnostic_db:
                            assert (
                                await diagnostic_db.scalar(
                                    select(ConversationAcquisitionUsage.id).limit(1)
                                )
                                is None
                            )

                    await db(assert_no_usage_before_auth())

                    authenticated = await authenticate_with_email_code(page)
                    if no_company:
                        assert authenticated["account_created"] is True
                        assert authenticated["profile_complete"] is False
                        await expect(
                            page.get_by_role("heading", name="Connect your company", exact=True)
                        ).to_be_visible()
                        await expect(
                            page.get_by_role("link", name="Join with an invitation", exact=True)
                        ).to_have_attribute("href", "/organisation/invites")
                        await expect(page.get_by_label("Selected audio file")).to_have_count(0)
                        await expect(analyse_button).to_have_count(0)
                        directory = await context.request.get(
                            ORIGIN + "/v1/me/sales-xray-workspaces"
                        )
                        assert directory.status == 200
                        assert directory.headers["x-sx-companies-only"] == "1"
                        assert await directory.json() == {
                            "selected_tenant_id": None,
                            "workspaces": [],
                        }
                        await db(assert_no_usage_before_auth())
                        assert not any(source_or_plan_write(item) for item in requests)
                        assert (
                            source_request_hashes == [] and plan_posts == [] and broker.calls == 0
                        )
                        assert external_mutating_requests == [] and not errors
                        await context.close()
                        await browser.close()
                        return
                    if companies_only:
                        assert authenticated["account_created"] is False
                        assert authenticated["person_id"] == str(member)
                    else:
                        assert authenticated["account_created"] is True
                    assert authenticated["profile_complete"] is False
                    journey_checks["email_otp_verified"] = any(
                        message.template == "identity-email-login-code"
                        and message.to.casefold() == email.casefold()
                        for message in mail_adapter.sent_messages
                    )
                    journey_checks["account_created_before_profile"] = bool(
                        authenticated["account_created"] and not authenticated["profile_complete"]
                    )
                    owner_person_id = UUID(authenticated["person_id"])
                    directory = await context.request.get(ORIGIN + "/v1/me/sales-xray-workspaces")
                    assert directory.status == 200
                    choices = await directory.json()
                    assert choices["selected_tenant_id"] == str(setup.state.tenant_id)
                    (workspace,) = choices["workspaces"]
                    assert workspace["kind"] == ("organisation" if companies_only else "personal")
                    assert workspace["tenant_id"] == choices["selected_tenant_id"]
                    selected_profile_file = page.get_by_label("Selected audio file")
                    await expect(selected_profile_file).to_contain_text("Synthetic test call.wav")
                    await expect(
                        page.get_by_role(
                            "heading", name="A few details before we review your call."
                        )
                    ).to_be_visible()
                    journey_checks["pre_profile_source_or_plan_writes"] = sum(
                        source_or_plan_write(item) for item in requests
                    )

                    await page.get_by_label("Full name").fill("Synthetic Browser Learner")
                    await _pick(page, page.get_by_label("Country or region"), "US")
                    await page.get_by_label("Mobile number").fill("+12025550123")
                    async with page.expect_response(
                        lambda response: (
                            response.url.endswith("/v1/me/sales-xray-profile")
                            and response.request.method == "PUT"
                        )
                    ) as profile_response:
                        # Owner 18 Oct: with a file selected the button says what
                        # happens next (the upload continues after Save).
                        await page.get_by_role(
                            "button", name="Save and analyse my call", exact=True
                        ).click()
                    saved_profile = await profile_response.value
                    assert saved_profile.status == 200
                    # The UI completes its read and unmounts the profile form,
                    # whose abort controller can discard Chromium's response
                    # body handle. Verify the actual 200 write above, then read
                    # canonical state with the same authenticated browser.
                    profile_read = await context.request.get(ORIGIN + "/v1/me/sales-xray-profile")
                    assert profile_read.status == 200
                    profile_payload = await profile_read.json()
                    assert profile_payload["profile_complete"] is True
                    assert profile_payload["name"] == "Synthetic Browser Learner"
                    assert profile_payload["phone_number_e164"] == "+12025550123"
                    assert profile_payload["phone_verified"] is False
                    session_read = await context.request.get(ORIGIN + PREFIX + "/session")
                    assert session_read.status == 200
                    assert (await session_read.json()) == {
                        "state": "account",
                        # A new account's trial, three hours (owner, 13 Nov 2026).
                        "allowance": {
                            "allowance_seconds": TRIAL_SECONDS,
                            "committed_seconds": 0,
                            "available_seconds": TRIAL_SECONDS,
                        },
                    }
                    await expect(
                        page.get_by_role("button", name="Analyse my call", exact=True)
                    ).to_be_visible(timeout=20_000)
                    await expect(
                        page.get_by_text("Synthetic test call.wav", exact=True).first
                    ).to_be_visible()
                    assert not any(source_or_plan_write(item) for item in requests)
                    assert plan_posts == [] and broker.calls == 0
                    assert source_request_hashes == []
                    journey_checks["profile_complete_before_upload"] = bool(
                        profile_payload["profile_complete"]
                    )
                    journey_checks["selected_filename_through_profile"] = True

                    async def assert_verified_account_profile():
                        async with setup.sessions() as diagnostic_db:
                            person = await diagnostic_db.get(Person, owner_person_id)
                            profile = await diagnostic_db.scalar(
                                select(SalesXrayProfile).where(
                                    SalesXrayProfile.person_id == owner_person_id
                                )
                            )
                            assert person is not None and person.email_verified_at is not None
                            assert person.consent_version == "browser-account-consent-v1"
                            assert profile is not None
                            assert profile.phone_number_e164 == "+12025550123"
                            assert profile.phone_verified_at is None

                    await db(assert_verified_account_profile())

                    await page.get_by_role("checkbox").last.check()
                    journey_checks[
                        "selected_filename_visible_before_upload"
                    ] = await page.get_by_text(
                        "Synthetic test call.wav", exact=True
                    ).first.is_visible()
                    assert journey_checks["selected_filename_visible_before_upload"] is True
                    async with page.expect_response(
                        lambda response: (
                            response.url.endswith("/source") and response.request.method == "PUT"
                        )
                    ) as upload_response:
                        await page.get_by_role("button", name="Analyse my call", exact=True).click()
                    uploaded_response = await upload_response.value
                    if uploaded_response.status != 202:
                        try:
                            problem = await uploaded_response.json()
                        except (ValueError, TypeError):
                            problem = {}
                        if not isinstance(problem, dict):
                            problem = {}
                        detail = problem.get("detail")
                        detail = " ".join(detail.split())[:240] if isinstance(detail, str) else None
                        pytest.fail(
                            "source upload failed: "
                            f"status={uploaded_response.status}, "
                            f"code={problem.get('code')!r}, "
                            f"title={problem.get('title')!r}, "
                            f"detail={detail!r}"
                        )
                    uploaded = await uploaded_response.json()
                    submission_id = uploaded["submission_id"]
                    expected_source_hash = hashlib.sha256(data).hexdigest()
                    assert source_request_hashes == [expected_source_hash]
                    journey_checks["uploaded_source_request_hash_matches_selected_bytes"] = (
                        source_request_hashes == [expected_source_hash]
                    )
                    await db(_reconcile(setup.sessions, setup.state))
                    local = OfflineConversationWorker(
                        setup.sessions,
                        storage=setup.runtime.storage,
                        scratch=setup.runtime.scratch,
                        environment="test",
                    )
                    assert await db(local.run_once())
                    # The upload may be accepted automatically, or the UI may
                    # enable its explicit Continue action. Wait for either outcome.
                    continue_button = page.get_by_role(
                        "button", name="Continue analysis", exact=True
                    )

                    async def latest_plan_state():
                        async with setup.sessions() as diagnostic_db:
                            return await diagnostic_db.scalar(
                                select(ConversationProcessingPlan.state)
                                .where(
                                    ConversationProcessingPlan.recording_id
                                    == UUID(uploaded["recording_id"])
                                )
                                .order_by(ConversationProcessingPlan.created_at.desc())
                                .limit(1)
                            )

                    accepted_plan_states = {"active", "completed"}
                    continue_enabled = False

                    async def is_continue_enabled() -> bool:
                        if await continue_button.count() == 0:
                            return False
                        try:
                            return await continue_button.is_enabled(timeout=250)
                        except PlaywrightTimeoutError:
                            return False

                    try:
                        async with asyncio.timeout(120):
                            while not plan_accepted.is_set():
                                plan_state = await db(latest_plan_state())
                                if plan_state in accepted_plan_states:
                                    break
                                if await is_continue_enabled():
                                    continue_enabled = True
                                    break
                                await asyncio.sleep(0.25)
                    except TimeoutError:
                        plan_state = await db(latest_plan_state())
                        continue_enabled = await is_continue_enabled()
                        if (
                            not plan_accepted.is_set()
                            and plan_state not in accepted_plan_states
                            and not continue_enabled
                        ):
                            pytest.fail(
                                "Neither plan acceptance nor enabled Continue analysis "
                                f"appeared within 120 seconds; plan_state={plan_state!r}"
                            )

                    # Recheck canonical state immediately before acting. The start
                    # request can commit even when its browser response is lost.
                    plan_state = await db(latest_plan_state())
                    accepted = plan_accepted.is_set() or plan_state in accepted_plan_states
                    if not accepted and continue_enabled:
                        assert broker.calls == 0
                        async with page.expect_response(
                            lambda response: (
                                response.url.endswith("/plan") and response.request.method == "POST"
                            )
                        ):
                            await continue_button.click()

                    async def latest_plan_id():
                        async with setup.sessions() as diagnostic_db:
                            row = await diagnostic_db.scalar(
                                select(ConversationProcessingPlan)
                                .where(
                                    ConversationProcessingPlan.recording_id
                                    == UUID(uploaded["recording_id"])
                                )
                                .order_by(ConversationProcessingPlan.created_at.desc())
                                .limit(1)
                            )
                            return None if row is None else row.id

                    async def latest_plan_and_job_states():
                        async with setup.sessions() as diagnostic_db:
                            plan_state = await diagnostic_db.scalar(
                                select(ConversationProcessingPlan.state)
                                .where(
                                    ConversationProcessingPlan.recording_id
                                    == UUID(uploaded["recording_id"])
                                )
                                .order_by(ConversationProcessingPlan.created_at.desc())
                                .limit(1)
                            )
                            job_states = list(
                                (
                                    await diagnostic_db.scalars(
                                        select(Job.status)
                                        .join(
                                            ConversationInferenceTask,
                                            Job.id == ConversationInferenceTask.job_id,
                                        )
                                        .where(
                                            ConversationInferenceTask.recording_id
                                            == UUID(uploaded["recording_id"]),
                                            ConversationInferenceTask.erased_at.is_(None),
                                        )
                                        .order_by(ConversationInferenceTask.created_at.desc())
                                        .limit(10)
                                    )
                                ).all()
                            )
                            return plan_state, job_states

                    report_region = page.get_by_role("region", name="Sales call report")
                    try:
                        async with asyncio.timeout(90):
                            while not await report_region.is_visible():
                                await db(worker.run_once())
                                plan_id = await db(latest_plan_id())
                                if plan_id is not None:
                                    await db(_make_due(setup, plan_id))
                                await db(scheduler.step())
                                await asyncio.sleep(0.25)
                    except TimeoutError:
                        pass
                    if not await report_region.is_visible():
                        plan_state, job_states = await db(latest_plan_and_job_states())
                        pytest.fail(
                            "Sales call report did not become visible within 90 seconds; "
                            f"plan_state={plan_state!r}, job_states={job_states!r}"
                        )
                    recovered_response = await context.request.get(
                        ORIGIN + PREFIX + f"/submissions/{submission_id}/report"
                    )
                    assert recovered_response.status == 200
                    recovered_payload = await recovered_response.json()
                    assert recovered_payload["recovery"] == {
                        "version": 1,
                        "validation_state": "revalidated",
                        "provider_calls": 0,
                        "human_approved": False,
                        "official_score": False,
                    }
                    assert recovered_payload["report"]["content"]["overview"][
                        "business_impact"
                    ] == {
                        "status": "insufficient_data",
                        "missing_inputs": [
                            "Comparable conversion history",
                            "Lead volume",
                        ],
                    }

                    async def assert_single_settlement():
                        async with setup.sessions() as diagnostic_db:
                            usage_rows = list(
                                (
                                    await diagnostic_db.scalars(
                                        select(ConversationAcquisitionUsage).where(
                                            ConversationAcquisitionUsage.person_id
                                            == owner_person_id
                                        )
                                    )
                                ).all()
                            )
                            assert len(usage_rows) == 1
                            usage = usage_rows[0]
                            assert usage.tenant_id == setup.state.tenant_id
                            assert usage.visitor_id is None
                            assert usage.submission_id == UUID(submission_id)
                            assert usage.source_sha256 == hashlib.sha256(data).hexdigest()
                            settlement = await diagnostic_db.get(
                                ConversationAcquisitionSettlement, usage.id
                            )
                            assert settlement is not None
                            assert settlement.kind == "completed"
                            assert settlement.charged_seconds == usage.reserved_seconds == 1
                            return {
                                "acquisition_usage_count": len(usage_rows),
                                "settlement_count": int(settlement is not None),
                                "charged_seconds": settlement.charged_seconds,
                            }

                    journey_checks.update(await db(assert_single_settlement()))
                    assert broker.routes == ["elevenlabs", "gemini", "gemini"]
                    await page.screenshot(path=str(receipt / "report-desktop.png"), full_page=True)
                    report_view = page.get_by_role("button", name="Report view", exact=True)
                    details_view = page.get_by_role("button", name="Details view", exact=True)
                    # Intended default: a bound report URL without view= opens
                    # on the three-part Report (15 Oct), whatever the viewport width.
                    # 16 Oct owner: the old Details and Document views are not offered.
                    await expect(report_view).to_have_attribute("aria-pressed", "true")
                    await expect(details_view).to_have_count(0)
                    report_nav = page.get_by_role(
                        "navigation", name="Explore your sales report", exact=True
                    )
                    await expect(report_nav.get_by_role("link")).to_have_count(3)
                    await expect(
                        report_nav.get_by_role("link", name="Overview & Score", exact=True)
                    ).to_have_count(1)
                    # 19 Oct owner: Prospect is its own view, next to Report and Coaching.
                    await expect(
                        page.get_by_role("button", name="Prospect's Information view", exact=True)
                    ).to_have_count(1)
                    # An explicit Details link still opens every original section.
                    await page.goto(_with_view(page.url, "tabs"), wait_until="domcontentloaded")
                    assert "view=tabs" in page.url
                    await expect(
                        page.get_by_role("tab", name="Raw data", exact=True)
                    ).to_have_count(1)
                    await page.get_by_role("tab", name="Moments", exact=True).click()
                    assert (
                        await page.locator("audio").get_attribute("src")
                        == PREFIX + f"/submissions/{submission_id}/source"
                    )
                    replay = await context.request.get(
                        ORIGIN + PREFIX + f"/submissions/{submission_id}/source",
                        headers={"Range": "bytes=0-31"},
                    )
                    assert replay.status == 206 and len(await replay.body()) == 32
                    await page.reload(wait_until="domcontentloaded")
                    await expect(
                        page.get_by_role("region", name="Sales call report")
                    ).to_be_visible(timeout=20000)
                    assert broker.calls == 3
                    await page.set_viewport_size({"width": 390, "height": 844})
                    await page.screenshot(path=str(receipt / "report-mobile.png"), full_page=True)
                    assert await page.evaluate(
                        "document.documentElement.scrollWidth <= window.innerWidth"
                    )
                    await page.pdf(path=str(receipt / "report-print.pdf"), print_background=True)

                    fresh = await browser.new_context(viewport={"width": 1440, "height": 1000})
                    library_page = await fresh.new_page()
                    library_page.on("response", record_response)
                    library_page.on("pageerror", lambda error: errors.append(type(error).__name__))
                    library_page.on("request", record_request)
                    await library_page.goto(ORIGIN + "/login", wait_until="domcontentloaded")
                    reauthenticated = await authenticate_with_email_code(library_page)
                    assert reauthenticated["account_created"] is False
                    assert reauthenticated["profile_complete"] is True
                    assert reauthenticated["person_id"] == str(owner_person_id)
                    journey_checks["relogin_existing_account"] = bool(
                        not reauthenticated["account_created"]
                        and reauthenticated["person_id"] == str(owner_person_id)
                    )
                    # OTP's response precedes the login component's confirmed
                    # document navigation. Observe that navigation before this
                    # fresh context requests the saved-call library.
                    await library_page.wait_for_url(
                        ORIGIN + "/dashboard", wait_until="domcontentloaded", timeout=20000
                    )
                    await library_page.goto(ORIGIN + "/calls", wait_until="domcontentloaded")
                    assert (
                        await library_page.evaluate("localStorage.getItem('ac.xray.submission.v1')")
                        is None
                    )
                    await (
                        library_page.get_by_role(
                            "complementary", name="Sales XRay navigation", exact=True
                        )
                        .get_by_role("link", name="Calls", exact=True)
                        .click()
                    )
                    # The calls page has one page heading, its name (calls-page-name.ts,
                    # "Calls" again since 20 Nov 2026), whichever link opened it.
                    await expect(
                        library_page.get_by_role("heading", name="Calls", exact=True, level=1)
                    ).to_be_visible()
                    # Reports V4 (Dipak's spec, 13 Nov 2026): the page opens on Main,
                    # whose recent reports hold this call's card; the card's link opens
                    # its report. Match the visible link only: while the link re-renders
                    # the page, an earlier copy can sit in React's hidden container for
                    # a few frames (a strict-mode error otherwise; wb-ci 39543912132).
                    saved_call = library_page.locator(
                        f'[data-report-card="{submission_id}"] a'
                    ).filter(visible=True)
                    await expect(saved_call).to_be_visible(timeout=20000)
                    await library_page.screenshot(
                        path=str(receipt / "account-library-desktop.png"), full_page=True
                    )
                    listing = await fresh.request.get(ORIGIN + PREFIX + "/submissions")
                    assert listing.status == 200
                    assert [
                        row["submission_id"] for row in (await listing.json())["submissions"]
                    ] == [submission_id]
                    await library_page.set_viewport_size({"width": 320, "height": 844})
                    assert await library_page.evaluate(
                        "document.documentElement.scrollWidth <= window.innerWidth"
                    )
                    await library_page.screenshot(
                        path=str(receipt / "account-library-mobile.png"), full_page=True
                    )
                    await library_page.set_viewport_size({"width": 1440, "height": 1000})
                    await saved_call.focus()
                    await saved_call.press("Enter")
                    # A saved call opens as its story (26 Dec 2026); the whole report
                    # is one tap further, at its own address.
                    full_report = library_page.get_by_role(
                        "link", name="Full report", exact=True
                    ).first
                    await expect(full_report).to_be_visible(timeout=20000)
                    await library_page.screenshot(
                        path=str(receipt / "account-library-story.png"), full_page=True
                    )
                    await full_report.click()
                    await expect(
                        library_page.get_by_role("region", name="Sales call report")
                    ).to_be_visible(timeout=20000)
                    assert "/story" not in library_page.url
                    await library_page.goto(
                        _with_view(library_page.url, "tabs"), wait_until="domcontentloaded"
                    )
                    await library_page.get_by_role("tab", name="Moments", exact=True).click()
                    player = library_page.locator("audio")
                    await expect(player).to_have_count(1)
                    assert (
                        await player.get_attribute("src")
                        == PREFIX + f"/submissions/{submission_id}/source"
                    )
                    await library_page.wait_for_function(
                        "document.querySelector('audio')?.readyState >= 1"
                    )
                    assert await player.evaluate("audio => audio.duration") == pytest.approx(
                        1, abs=0.02
                    )
                    await player.evaluate("audio => audio.play()")
                    await library_page.wait_for_function(
                        "document.querySelector('audio').currentTime > 0"
                    )
                    await library_page.screenshot(
                        path=str(receipt / "account-library-report-playback.png"), full_page=True
                    )
                    assert broker.calls == 3
                    # A person records the call's outcome: saved through the real
                    # API into the disposable database, then read back after a
                    # full reload by the Report, the Document view and Word file.
                    await library_page.get_by_role("button", name="Report view", exact=True).click()
                    picture = library_page.locator('[data-xray-part="overview"]')
                    outcome = library_page.locator('[data-xray-part="outcome"]')
                    lost = picture.get_by_role("button", name="Lost", exact=True)
                    await expect(lost).to_be_visible(timeout=20000)
                    await lost.click()
                    await picture.get_by_label("Why was it lost?").fill("Chose another program.")
                    async with library_page.expect_response(
                        lambda response: (
                            response.url.endswith("/outcome") and response.request.method == "PUT"
                        )
                    ) as saved_outcome:
                        await picture.get_by_role("button", name="Mark as Lost", exact=True).click()
                    assert (await saved_outcome.value).status == 200
                    await expect(outcome).to_contain_text("Set by your team")
                    await library_page.reload(wait_until="domcontentloaded")
                    outcome = library_page.locator('[data-xray-part="outcome"]')
                    await expect(outcome).to_contain_text("Chose another program.", timeout=20000)

                    def outcome_block(text: str, start: str, end: str) -> str:
                        """The words of one numbered part, e.g. 1.1 up to 1.2.

                        A part with nothing to say is left out (6.2 appears only when
                        the prospect stated a position), so the block then ends at the
                        next numbered part that is shown.
                        """
                        flat = re.sub(r"\s+", " ", text)
                        begin = flat.find(start)
                        assert begin >= 0, start
                        stop = flat.find(end, begin + len(start))
                        if stop < 0:
                            following = re.search(r" \d\.\d+ [A-Z]", flat[begin + len(start) :])
                            assert following is not None, end
                            stop = begin + len(start) + following.start()
                        assert stop > begin, end
                        return flat[begin:stop]

                    # Final Call Outcome follows the person's record after a reload.
                    await expect(outcome).to_have_attribute("data-outcome", "lost")
                    report_outcome = re.sub(r"\s+", " ", await outcome.inner_text())
                    assert "Set by your team" in report_outcome, report_outcome[:80]
                    assert "Lost" in report_outcome and "Chose another program." in report_outcome
                    await expect(
                        picture.get_by_role("button", name="Lost", exact=True)
                    ).to_have_attribute("aria-pressed", "true")
                    await library_page.goto(
                        _with_view(library_page.url, "document"), wait_until="domcontentloaded"
                    )
                    document_region = library_page.get_by_role("region", name="Report document")
                    await expect(document_region).to_contain_text(
                        "Chose another program.", timeout=20000
                    )
                    document_text = await document_region.inner_text()
                    for start, end in (
                        ("1.1 Call Outcome", "1.2"),
                        ("6.1 Current Status", "6.2"),
                    ):
                        part = outcome_block(document_text, start, end)
                        assert "lost" in part.lower() and "Set by your team" in part, part
                    assert "Chose another program." in outcome_block(
                        document_text, "1.1 Call Outcome", "1.2"
                    )
                    async with library_page.expect_download() as word_file:
                        await library_page.get_by_role(
                            "button", name=re.compile("Word")
                        ).first.click()
                    word_path = await (await word_file.value).path()

                    def word_document_xml() -> str:
                        with zipfile.ZipFile(io.BytesIO(Path(word_path).read_bytes())) as archive:
                            return archive.read("word/document.xml").decode("utf-8")

                    word_text = re.sub(r"<[^>]+>", " ", await asyncio.to_thread(word_document_xml))
                    word_outcome = outcome_block(word_text, "1.1 Call Outcome", "1.2")
                    assert "lost" in word_outcome.lower(), word_outcome
                    assert "Set by your team" in word_outcome, word_outcome
                    assert "Chose another program." in word_outcome, word_outcome
                    journey_checks["outcome_persisted_report_document_word"] = True
                    report_actions = library_page.get_by_role(
                        "region", name="Sales call report", exact=True
                    ).get_by_role("group", name="Report actions", exact=True)
                    # Download and deletion live in the report's overflow menu.
                    await report_actions.get_by_label("More report actions", exact=True).click()
                    await report_actions.get_by_role(
                        "button", name="Delete call", exact=True
                    ).click()
                    await library_page.get_by_role(
                        "button", name="Delete recording and report", exact=True
                    ).click()
                    await expect(
                        library_page.get_by_text("Deletion requested.", exact=False)
                    ).to_be_visible()
                    account_menu = library_page.get_by_role("banner").get_by_role(
                        "button", name="Open Synthetic Browser Learner menu", exact=True
                    )
                    await expect(account_menu).to_be_visible()
                    await account_menu.click()
                    async with library_page.expect_response(
                        lambda response: (
                            response.url.endswith("/v1/auth/logout")
                            and response.request.method == "POST"
                        )
                    ) as logout:
                        await library_page.get_by_role(
                            "button", name="Sign out", exact=True
                        ).click()
                    assert (await logout.value).status == 204
                    await expect(
                        library_page.get_by_role(
                            "heading", name="Sign in or create your account", exact=True
                        )
                    ).to_be_visible()
                    assert (
                        await library_page.evaluate("localStorage.getItem('ac.xray.submission.v1')")
                        is None
                    )
                    assert (await fresh.request.get(ORIGIN + PREFIX + "/submissions")).status == 401
                    for suffix in ("report", "source"):
                        assert (
                            await fresh.request.get(
                                ORIGIN + PREFIX + f"/submissions/{submission_id}/{suffix}"
                            )
                        ).status == 401
                    await fresh.close()
                    stranger = await browser.new_context()
                    denied = await stranger.request.get(
                        ORIGIN + PREFIX + f"/submissions/{submission_id}/report"
                    )
                    assert denied.status in (401, 404)
                    await stranger.close()
                    # The first browser still has its own session after the second signs out.
                    await _close_account(page)
                    journey_checks["account_closed"] = True
                    journey_checks["external_mutations"] = len(external_mutating_requests)
                    assert external_mutating_requests == []
                    assert not errors
                    (receipt / "browser-network.json").write_text(
                        json.dumps(
                            {
                                "route": "/",
                                "compiled_build_id": (WEB / ".next/BUILD_ID").read_text().strip(),
                                "api_interceptions": 0,
                                "synthetic_provider_calls": broker.calls,
                                "provider_network_calls": 0,
                                "native_socket_simulated": True,
                                "challenge_simulated": True,
                                "http_receipts": network,
                                "http_requests": requests,
                                "journey_checks": journey_checks,
                                "page_errors": errors,
                                "passed": [
                                    "selected audio remains browser-local before authentication",
                                    "pre-auth requests contain no source upload or processing plan",
                                    "email OTP delivered through local outbox and verified",
                                    "existing member signs in before profile completion"
                                    if companies_only
                                    else "new canonical account exists before profile completion",
                                    "required account name and mobile profile completed",
                                    "no source transfer until authenticated profile is complete",
                                    "originally selected audio bytes upload only after "
                                    "profile completion",
                                    "selected filename stays visible through email OTP and profile",
                                    "uploaded source hash matches originally selected audio bytes",
                                    "inline upload consent",
                                    "native C1",
                                    "explicit provider plan after profile and upload consent",
                                    "C6 overview",
                                    "acquisition allowance settled exactly once",
                                    "private range playback",
                                    "reload without retranscription",
                                    "390px reflow",
                                    "print",
                                    "new browser context signs in again with email OTP",
                                    "new browser context discovers call in canonical "
                                    "account library",
                                    "library row opens retained report and actual audio plays",
                                    "rendered Sign out button returns204 and private endpoints401",
                                    "stranger denied",
                                    "deletion accepted",
                                    "account closed from settings",
                                ],
                            },
                            indent=2,
                        ),
                        encoding="utf-8",
                    )
                    # Independent mocked-chat context: the acquisition proof above
                    # still uses zero API interceptions. Retain mobile reconnect
                    # screenshots within the already-uploaded synthetic-only JUnit.
                    from tests.e2e.ask_dipak_recovery import prove_chat_recovery

                    recovery = await prove_chat_recovery(browser, ORIGIN)
                    record_property("ask_dipak_recovery", json.dumps(recovery))
                    await context.close()
                    await browser.close()

            # Psycopg uses the selector loop; Playwright subprocesses use the
            # platform default loop in a separate thread. All DB work remains
            # on its original loop, including the live ASGI server.
            await asyncio.to_thread(lambda: asyncio.run(browser_exercise()))
        finally:
            if web is not None:
                web.terminate()
                await asyncio.to_thread(web.wait, 15)
            if server is not None:
                server.should_exit = True
            if serving is not None:
                await serving
            await setup.engine.dispose()

    run(exercise())
