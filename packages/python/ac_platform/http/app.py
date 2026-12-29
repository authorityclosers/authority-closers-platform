from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import cast

import structlog
from fastapi import FastAPI, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import text
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from ac_platform import __version__
from ac_platform.application.logging_setup import configure_logging
from ac_platform.application.loop_watchdog import DUMP_AFTER, LoopWatchdog, settle_startup_heap
from ac_platform.application.request_warmup import warmup
from ac_platform.application.settings import Settings, get_settings
from ac_platform.billing import renewal_stops
from ac_platform.billing.compose import compose_billing
from ac_platform.conversation_intelligence.hosted_runtime import compose_hosted_intake
from ac_platform.conversation_intelligence.internal_tester import (
    InternalTesterPolicy,
    tester_rate_limit_resolver,
)
from ac_platform.db.session import engine, session_factory
from ac_platform.http.auth import install_identity_http
from ac_platform.http.billing import install_billing_http, install_billing_webhook_http
from ac_platform.http.conversation import install_conversation_http
from ac_platform.http.conversation_acquisition_runtime import (
    compose_acquisition,
    install_acquisition_runtime,
)
from ac_platform.http.conversation_admin import install_conversation_admin_http
from ac_platform.http.conversation_execution_control import install_execution_control_http
from ac_platform.http.conversation_insights import install_insights_routes
from ac_platform.http.conversation_intake import ConversationIntakeRuntime
from ac_platform.http.conversation_minutes import install_minutes_routes
from ac_platform.http.conversation_reviews import install_conversation_review_http
from ac_platform.http.identity_provider import OAuthIdentityProvider, create_google_provider
from ac_platform.http.identity_provider_apple import AppleSignInProvider
from ac_platform.http.identity_provider_facebook import FacebookLoginProvider
from ac_platform.http.learning import (
    ActivityMediaResolver,
    MediaDescriptorResolver,
    PolicyResolver,
    install_learning_http,
)
from ac_platform.http.media import install_media_http
from ac_platform.http.media_delivery import install_media_delivery_http
from ac_platform.http.native_devices import install_native_devices_http
from ac_platform.http.operations import install_operations_http
from ac_platform.http.organisation_domains import install_organisation_domains_http
from ac_platform.http.planning import install_planning_http
from ac_platform.http.plans import install_plans_http
from ac_platform.http.platform_organisations import install_platform_organisations_http
from ac_platform.http.problem import problem_response, register_problem_handlers
from ac_platform.http.rate_limits import RateLimitMiddleware
from ac_platform.http.request_context import request_context_middleware
from ac_platform.http.request_limits import RequestBodyLimitMiddleware
from ac_platform.http.reviewer_auth import install_reviewer_identity_http
from ac_platform.http.routes import RouteContext, discover_routes, install_routes
from ac_platform.http.sales_xray_profile import install_sales_xray_profile_http
from ac_platform.http.sales_xray_workspaces import install_sales_xray_workspaces_http
from ac_platform.http.staff_billing import install_staff_billing_http
from ac_platform.http.studio_media import install_studio_media_http
from ac_platform.http.studio_video_bytes import StudioVideoByteTransport
from ac_platform.http.surfaces import CoachSurfaceMiddleware
from ac_platform.http.whole_text import WholeTextMiddleware
from ac_platform.identity.sign_in_methods import register_pulse_issuer
from ac_platform.media.runtime import MediaRuntime, create_default_media_runtime
from ac_platform.media.studio_video_completion import StudioVideoCompletion
from ac_platform.pulse.oidc import PulseClient, PulseSignInProvider

logger = structlog.get_logger()
settings = get_settings()
_DEPLOYMENT_ENVIRONMENTS = {"staging", "production"}
_MEDIA_RUNTIME_INJECTION_ENVIRONMENTS = {"local", "test"}
# Long-running servers (not tests or a laptop).
_LONG_RUNNING_ENVIRONMENTS = {"development", "staging", "production"}


def _google_provider_from_settings(settings: Settings) -> OAuthIdentityProvider:
    if not settings.google_oauth_configured:
        raise RuntimeError(
            "staging and production application composition requires a configured Google OAuth pair"
        )
    client_secret = settings.google_oauth_client_secret
    client_id = settings.google_oauth_client_id
    if client_secret is None or client_id is None:
        raise RuntimeError("validated Google OAuth settings are incomplete")
    return create_google_provider(
        client_id=client_id,
        client_secret=client_secret.get_secret_value(),
    )


def _extra_sign_in_providers(settings: Settings) -> dict[str, OAuthIdentityProvider]:
    """Facebook, Apple and Pulse for Sales XRay, each only once all its settings exist.

    A provider whose settings are present but invalid stays off with a log line;
    it never stops the API from starting.
    """

    providers: dict[str, OAuthIdentityProvider] = {}
    facebook_secret = settings.facebook_login_app_secret
    if settings.facebook_login_configured and facebook_secret is not None:
        try:
            providers["facebook"] = FacebookLoginProvider(
                app_id=settings.facebook_login_app_id or "",
                app_secret=facebook_secret.get_secret_value(),
                graph_version=settings.facebook_login_graph_version,
            )
        except ValueError:
            logger.warning("facebook_login_settings_invalid")
    apple_key = settings.apple_sign_in_private_key
    if settings.apple_sign_in_configured and apple_key is not None:
        try:
            providers["apple"] = AppleSignInProvider(
                service_id=settings.apple_sign_in_service_id or "",
                team_id=settings.apple_sign_in_team_id or "",
                key_id=settings.apple_sign_in_key_id or "",
                private_key=apple_key.get_secret_value(),
            )
        except ValueError:
            logger.warning("apple_sign_in_settings_invalid")
    pulse_secret = settings.pulse_client_secret
    if settings.pulse_configured and pulse_secret is not None:
        try:
            pulse = PulseSignInProvider(
                PulseClient(
                    issuer=settings.pulse_issuer or "",
                    client_id=settings.pulse_client_id or "",
                    client_secret=pulse_secret.get_secret_value(),
                )
            )
            register_pulse_issuer(pulse.issuer)
            providers["pulse"] = pulse
        except ValueError:
            logger.warning("pulse_sign_in_settings_invalid")
    return providers


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    server = settings.environment in _LONG_RUNNING_ENVIRONMENTS
    if server:
        configure_logging(settings.log_level)
    logger.info(
        "application_started", release_id=settings.release_id, environment=settings.environment
    )
    # Say what blocks the event loop, and where (24 Oct 2026). The servers also freeze
    # their startup objects out of full collections and dump the stacks of a stall of
    # 3 s or more (26 Oct 2026: a 3.7 s stall that nothing could name).
    await warmup(application, settings.metrics_store_root)
    if server:
        logger.info("startup_heap_frozen", objects=settle_startup_heap())
    watchdog = LoopWatchdog(dump_after=DUMP_AFTER if server else None)
    watchdog.start()
    yield
    await watchdog.stop()
    await engine.dispose()


def create_app(
    *,
    identity_provider: OAuthIdentityProvider | None = None,
    media_runtime: MediaRuntime | None = None,
    conversation_intake_runtime: ConversationIntakeRuntime | None = None,
) -> FastAPI:
    # Provider activation is closed in this slice.  There is no immutable
    # externally attested activation boundary, inbox-first/quick-ACK webhook
    # worker, or reviewed app delivery handler in the shipped composition.
    # Dependency injection therefore remains a local/test seam only.
    if settings.environment not in _MEDIA_RUNTIME_INJECTION_ENVIRONMENTS:
        if media_runtime is not None:
            raise RuntimeError("non-local application composition rejects injected media runtimes")
        if settings.media_provider_enabled:
            raise RuntimeError(
                "non-local application composition rejects enabled media provider settings"
            )
    elif media_runtime is not None and media_runtime.environment != settings.environment:
        raise RuntimeError(
            "local/test media runtime injection must match the application environment"
        )
    configured_identity_provider: OAuthIdentityProvider | None
    if settings.environment in _DEPLOYMENT_ENVIRONMENTS:
        if identity_provider is not None:
            raise RuntimeError(
                "staging and production application composition rejects injected identity providers"
            )
        configured_identity_provider = _google_provider_from_settings(settings)
    else:
        configured_identity_provider = identity_provider
        if configured_identity_provider is None and settings.google_oauth_configured:
            configured_identity_provider = _google_provider_from_settings(settings)
    application = FastAPI(
        title="Authority Closers Platform API",
        version=__version__,
        docs_url="/docs" if settings.environment not in {"staging", "production"} else None,
        openapi_url=(
            "/openapi.json" if settings.environment not in {"staging", "production"} else None
        ),
        redoc_url=None,
        lifespan=lifespan,
    )
    register_problem_handlers(application)
    require_actor = install_identity_http(
        application,
        settings=settings,
        sessions=session_factory,
        provider=configured_identity_provider,
        extra_providers=_extra_sign_in_providers(settings),
    )
    ctx = RouteContext(settings=settings, require_actor=require_actor, sessions=session_factory)
    install_native_devices_http(
        application, settings=settings, require_actor=require_actor, sessions=session_factory
    )
    routes = discover_routes()
    install_routes(application, ctx, routes, stop=200)
    install_organisation_domains_http(application, settings=settings, require_actor=require_actor)
    install_routes(application, ctx, routes, start=200, stop=500)
    if conversation_intake_runtime is not None and settings.environment not in {"local", "test"}:
        raise RuntimeError(
            "Hosted conversation intake requires its reviewed deployment composition."
        )
    if conversation_intake_runtime is not None and settings.sales_xray_enabled:
        raise RuntimeError("Use one explicit conversation runtime composition.")
    try:
        resolved_conversation = conversation_intake_runtime or compose_hosted_intake(settings)
    except (ValueError, OSError):
        # A stale Sales Xray approval disables this capability, not the LMS/API.
        # No demo or less restricted provider runtime is used as a fallback.
        resolved_conversation = None
        logger.warning("sales_xray_composition_unavailable")
    application.state.sales_xray_intake_configured = resolved_conversation is not None
    install_sales_xray_profile_http(
        application,
        settings=settings,
        require_actor=require_actor,
        intake=resolved_conversation,
    )
    install_sales_xray_workspaces_http(
        application,
        settings=settings,
        require_actor=require_actor,
        intake=resolved_conversation,
    )
    tester_policy = (
        None
        if resolved_conversation is None or resolved_conversation.authority is None
        else InternalTesterPolicy(
            resolved_conversation.authority.loader,
            settings.environment,
        )
    )
    application.state.internal_tester_policy = tester_policy
    try:
        resolved_acquisition = compose_acquisition(settings, resolved_conversation)
    except (ValueError, OSError):
        resolved_acquisition = None
        logger.warning("sales_xray_acquisition_unavailable")
    application.state.sales_xray_acquisition_configured = resolved_acquisition is not None
    install_acquisition_runtime(
        application,
        settings=settings,
        sessions=session_factory,
        require_actor=require_actor,
        runtime=resolved_acquisition,
    )
    install_conversation_http(
        application,
        settings=settings,
        require_actor=require_actor,
        intake_runtime=resolved_conversation,
    )
    install_conversation_admin_http(
        application,
        settings=settings,
        require_actor=require_actor,
        intake=resolved_conversation,
        # Recovery reads use the resolved hosted composition.  The old private
        # draft importer remains an explicit test-only seam and is not enabled
        # by passing the raw caller-supplied runtime here.
        recovery_storage=resolved_conversation.storage if resolved_conversation else None,
    )
    # The company view (AUT-1798): Sales Xray Insights and its Admin counterpart.
    install_insights_routes(
        application,
        settings=settings,
        require_actor=require_actor,
        intake=resolved_conversation,
        acquisition_intake=resolved_acquisition.intake if resolved_acquisition else None,
    )
    # Analysis minutes given, used and left (owner, 18 Nov 2026): reads of the ledger.
    install_minutes_routes(
        application,
        settings=settings,
        require_actor=require_actor,
        intake=resolved_acquisition.intake if resolved_acquisition else None,
    )
    install_execution_control_http(
        application, settings=settings, sessions=session_factory, require_actor=require_actor
    )
    install_conversation_review_http(
        application,
        settings=settings,
        require_actor=require_actor,
        require_reviewer=install_reviewer_identity_http(
            application,
            settings=settings,
            sessions=session_factory,
        ),
        storage=resolved_conversation.storage if resolved_conversation else None,
    )
    install_routes(application, ctx, routes, start=500, stop=1400)
    install_platform_organisations_http(application, settings=settings, require_actor=require_actor)
    install_staff_billing_http(application, settings=settings, require_actor=require_actor)
    install_routes(application, ctx, routes, start=1400, stop=1500)
    # Static planning paths are registered before the dynamic
    # /v1/learning/{program_id} route so they cannot be parsed as UUIDs.
    install_planning_http(
        application,
        settings=settings,
        require_actor=require_actor,
        legacy_analytics_enabled=False,
    )
    # Learner telemetry is present as a fail-closed API boundary only.  A
    # verified server consent resolver and explicit retention policy must be
    # composed by a later controlled promotion before any row is stored.
    install_routes(application, ctx, routes, start=1500, stop=1700)
    resolved_media_runtime = media_runtime or create_default_media_runtime(settings)
    application.state.organisation_avatar_runtime = (
        resolved_media_runtime.organisation_avatar_runtime
        or resolved_media_runtime.filesystem_avatar_runtime
        or resolved_media_runtime.local_avatar_runtime
    )
    install_learning_http(
        application,
        settings=settings,
        require_actor=require_actor,
        activity_media_resolver=cast(
            ActivityMediaResolver | None, resolved_media_runtime.activity_media_resolver
        ),
        media_descriptor_resolver=cast(
            MediaDescriptorResolver | None, resolved_media_runtime.media_descriptor_resolver
        ),
        policy_resolver=(
            cast(PolicyResolver, resolved_media_runtime.playback_policy_resolver)
            if resolved_media_runtime.learning_playback_composed
            else None
        ),
    )
    install_routes(application, ctx, routes, start=1700)
    install_media_http(
        application,
        settings=settings,
        sessions=session_factory,
        require_actor=require_actor,
        runtime=resolved_media_runtime,
    )
    studio_video_runtime = resolved_media_runtime.studio_video_runtime
    studio_video_transport: StudioVideoByteTransport | None = None
    studio_video_max_source_bytes: int | None = None
    studio_service = resolved_media_runtime.service
    studio_completion: StudioVideoCompletion | None = None
    if studio_video_runtime is not None:
        studio_video_runtime.validate()
        if (
            studio_video_runtime.settings is not settings
            or studio_video_runtime.sessions is not session_factory
            or studio_video_runtime.service.storage is not studio_video_runtime.storage
        ):
            raise RuntimeError(
                "Studio video runtime must share the application's settings and session factory"
            )
        studio_service = studio_video_runtime.service
        studio_completion = studio_video_runtime.completion
        studio_video_max_source_bytes = studio_video_runtime.max_source_bytes
        studio_video_transport = StudioVideoByteTransport(
            storage=studio_video_runtime.storage,
            require_actor=require_actor,
            settings=settings,
        )
    # Deliberately expose one bounded worker without scheduling it in the HTTP
    # process. A reviewed local runner can invoke run_once explicitly.
    application.state.studio_video_worker = (
        None if studio_video_runtime is None else studio_video_runtime.worker
    )
    install_studio_media_http(
        application,
        settings=settings,
        require_actor=require_actor,
        service=studio_service,
        byte_transport=studio_video_transport,
        video_completion=studio_completion,
        video_upload_max_source_bytes=studio_video_max_source_bytes,
        studio_video_runtime=studio_video_runtime,
    )
    delivery_factory = resolved_media_runtime.authenticated_delivery_handler_factory
    if delivery_factory is not None:
        if resolved_media_runtime.media_cors_policy is None:
            raise RuntimeError("authenticated media delivery requires its exact-origin policy")
        install_media_delivery_http(
            application,
            cors_policy=resolved_media_runtime.media_cors_policy,
            require_actor=require_actor,
            authenticated_handler_factory=delivery_factory,
        )
    install_operations_http(
        application,
        settings=settings,
        sessions=session_factory,
        require_actor=require_actor,
        tester_policy=tester_policy,
        intake=resolved_conversation,
    )
    # Billing (ADR 0052): composed only when switched on; otherwise the C1
    # routes are absent and the screens show "Not on sale yet".
    billing = compose_billing(settings)
    application.state.billing_configured = billing is not None
    install_billing_http(
        application, settings=settings, require_actor=require_actor, commands=billing
    )
    install_billing_webhook_http(application, sessions=session_factory, commands=billing)
    if billing is not None:
        renewal_stops.attach(application, session_factory, settings.environment, billing.service)
    install_plans_http(application, sessions=session_factory)
    # Inside the body-size limit, which bounds a body and hands it over whole: half an emoji
    # leaves a JSON body before any route reads it (whole_text.py).
    application.add_middleware(WholeTextMiddleware)
    application.add_middleware(
        RequestBodyLimitMiddleware,
        local_avatar_upload_enabled=settings.environment == "local"
        and settings.media_local_avatar_enabled,
        filesystem_avatar_upload_enabled=(
            resolved_media_runtime.filesystem_avatar_runtime is not None
        ),
        studio_video_upload_max_bytes=studio_video_max_source_bytes,
        conversation_upload_max_bytes=resolved_conversation.storage.max_bytes
        if resolved_conversation
        else None,
        acquisition_upload_max_bytes=resolved_acquisition.intake.storage.max_bytes
        if resolved_acquisition
        else None,
    )
    application.add_middleware(
        RateLimitMiddleware,
        trusted_proxy_addresses=settings.rate_limit_trusted_proxy_addresses,
        exemption=(
            None
            if tester_policy is None
            else tester_rate_limit_resolver(
                settings=settings,
                sessions=session_factory,
                policy=tester_policy,
            )
        ),
    )
    application.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.allowed_hosts)
    application.add_middleware(CoachSurfaceMiddleware, settings=settings)
    if settings.environment in {"local", "test", "development"}:
        application.add_middleware(
            CORSMiddleware,
            allow_origins=settings.allowed_origins,
            allow_credentials=True,
            allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
            allow_headers=[
                "authorization",
                "content-type",
                "idempotency-key",
                "if-match",
                "x-request-id",
                "x-playback-token",
                "x-analysis-quote",
            ],
            expose_headers=[
                "etag",
                "x-request-id",
                "x-ac-release-id",
                "x-ac-workspace-left",
                "x-ac-workspace-left-name",
            ],
            max_age=600,
        )

    @application.middleware("http")
    async def request_context(request: Request, call_next) -> Response:  # type: ignore[no-untyped-def]
        return await request_context_middleware(
            request,
            call_next,
            release_id=settings.release_id,
            environment=settings.environment,
        )

    @application.get("/health/live", tags=["operations"])
    async def live() -> dict[str, str]:
        return {"status": "alive", "release_id": settings.release_id}

    @application.get("/health/ready", tags=["operations"])
    async def ready(request: Request) -> Response:
        try:
            async with engine.connect() as connection:
                await connection.execute(text("SELECT 1"))
        except Exception:
            logger.exception("readiness_database_failed")
            return problem_response(
                request=request,
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                code="not_ready",
                title="Service is not ready",
                detail="A critical dependency is unavailable.",
            )
        return JSONResponse({"status": "ready", "release_id": settings.release_id})

    return application


app = create_app()
