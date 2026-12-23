"""Supervised hosted conversation worker; no HTTP listener or API identity.

Run explicitly with a digest-pinned, non-secret service manifest. The separate
native helper owns its container runtime. Provider identities are opened only
by their bounded children. SIGTERM drains accepted work before disposing the DB.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import os
import re
import signal
import sys
from collections.abc import Mapping, Sequence
from contextlib import suppress
from pathlib import Path

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from ac_platform.application.heartbeat import Heartbeat
from ac_platform.application.logging_setup import configure_logging
from ac_platform.conversation_intelligence.hosted_runtime import PinnedApprovalLoader
from ac_platform.conversation_intelligence.inference_broker import InfisicalLauncher
from ac_platform.conversation_intelligence.provider_lanes import configure_provider_lanes
from ac_platform.conversation_intelligence.reporting_runtime import (
    compose_hosted_reporting,
    validate_bootstrap_approval,
)
from ac_platform.conversation_intelligence.runner import (
    ConversationWorkerRunnerSummary,
    PipelinedConversationWorkerRunner,
)
from ac_platform.conversation_intelligence.service_config import (
    ProviderHubLauncherConfig,
    WorkerServiceConfig,
    load_database_url,
    load_service_config,
    verify_installed_release,
)
from ac_platform.conversation_intelligence.stage_handoff import committed_work_listener
from ac_platform.conversation_intelligence.storage import PrivateLocalRecordingStorage
from ac_platform.conversation_intelligence.worker import HostedConversationWorker
from ac_platform.provider_hub.classic import HubLauncher

# Named in full: run with ``python -m``, this module's own name is ``__main__``.
_LOGGER = logging.getLogger("ac_platform.conversation_intelligence.service")
_INSTALLED_RELEASE = Path("/app/.ac-release-id")
_ALLOWED_ENV = frozenset(
    {
        "PATH",
        "LANG",
        "LC_ALL",
        "TZ",
        "HOME",
        "HOSTNAME",
        "TMPDIR",
        "TERM",
        "PYTHONDONTWRITEBYTECODE",
        "PYTHONUNBUFFERED",
        "PYTHONUTF8",
        "GPG_KEY",
        "PYTHON_VERSION",
        "PYTHON_SHA256",
        "PYTHON_PIP_VERSION",
        "PYTHON_GET_PIP_SHA256",
        "PYTHON_GET_PIP_URL",
        "PYTHON_SETUPTOOLS_VERSION",
    }
)
_SAFE_FAILURE_CODE = re.compile(r"^worker_[a-z0-9_]+$")


def safe_failure_code(error: BaseException) -> str | None:
    """Return only stable internal codes; never echo provider/DB payloads."""

    candidate = str(error).strip()
    if _SAFE_FAILURE_CODE.fullmatch(candidate):
        return candidate
    return None


def error_classes(error: BaseException) -> str:
    """An error's class name, for a group with those of its errors; never a text."""
    name = type(error).__name__
    if isinstance(error, BaseExceptionGroup):
        return f"{name}({', '.join(error_classes(item) for item in error.exceptions)})"
    return name


def validate_service_environment(environment: Mapping[str, str]) -> None:
    # A dedicated service must not inherit the API/ordinary queue worker's env.
    # Reject rather than forwarding or silently retaining unrelated secrets.
    if any(key not in _ALLOWED_ENV for key in environment):
        raise ValueError("worker_environment_not_isolated")


def configured_launchers(
    config: WorkerServiceConfig,
) -> dict[str, InfisicalLauncher | HubLauncher]:
    return {
        item.credential_ref: HubLauncher(
            provider_id=item.provider_id,
            credential_ref=item.credential_ref,
            master_key_file=Path(item.master_key_file),
        )
        if isinstance(item, ProviderHubLauncherConfig)
        else InfisicalLauncher(
            executable=item.executable,
            provider_id=item.provider_id,
            project_ref=item.project_ref,
            environment_ref=item.environment_ref,
            secret_path_ref=item.secret_path_ref,
            token_file_ref=item.token_file_ref,
        )
        for item in config.providers
    }


def validate_bootstrap_configuration(config: WorkerServiceConfig) -> None:
    """Validate the pinned inert approval before entering bootstrap idle mode."""

    if not config.bootstrap_only:
        raise ValueError("worker_bootstrap_mode_required")
    bundle = PinnedApprovalLoader(
        Path(config.sales_xray_approval_path),
        config.sales_xray_approval_sha256,
        config.environment,
        config.operations_tenant_id,
    )()
    validate_bootstrap_approval(bundle)


async def run_service(
    config: WorkerServiceConfig, stop: asyncio.Event, heartbeat: Heartbeat | None = None
) -> ConversationWorkerRunnerSummary:
    """Compose bounded local and provider consumers with durable stage handoffs."""
    if config.bootstrap_only:
        validate_bootstrap_configuration(config)
        await stop.wait()
        return ConversationWorkerRunnerSummary()

    from ac_platform.conversation_intelligence.native_runtime import SocketNativeRuntime

    launchers = configured_launchers(config)
    native = SocketNativeRuntime(
        socket_path=Path(config.native_socket_path),
        workspace_root=Path(config.sales_xray_scratch_root),
        expected_image_ref=config.native_image_ref,
    )
    # All validation above is inert. No API Settings or dotenv loading occurs.
    database_url = load_database_url(Path(config.database_url_file))
    engine = create_async_engine(
        database_url,
        echo=False,
        hide_parameters=True,
        # One connection per provider consumer (held across its provider
        # call), plus one the local consumer and the gold reader share.
        pool_size=config.provider_consumers + 1,
        max_overflow=0,
        pool_timeout=10,
        pool_pre_ping=True,
        connect_args={"connect_timeout": 10},
    )
    try:
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        org_lane_cap = (
            config.max_lanes_per_org
            if config.max_lanes_per_org < config.provider_consumers
            else None
        )
        reporting = compose_hosted_reporting(
            config, sessions, launchers=launchers, org_lane_cap=org_lane_cap
        )
        if reporting is None:
            raise ValueError("worker_reporting_configuration_required")
        async with sessions.begin() as database:
            await configure_provider_lanes(
                database,
                provider_consumers=config.provider_consumers,
                max_lanes_per_org=config.max_lanes_per_org,
            )
        offline = HostedConversationWorker(
            sessions,
            storage=reporting.storage,
            scratch=PrivateLocalRecordingStorage(Path(config.sales_xray_scratch_root)),
            environment=config.environment,
            native_runtime=native,
        )
        from ac_platform.conversation_intelligence.gold_review_job import run_gold_reader

        gold_reader = asyncio.create_task(
            run_gold_reader(sessions, config.operations_tenant_id, stop), name="gold-review-reader"
        )
        try:
            async with committed_work_listener(database_url) as wakeups:
                runner = PipelinedConversationWorkerRunner(
                    reporting.retention,
                    offline,
                    reporting.plans,
                    reporting.inference,
                    wakeups=wakeups,
                    provider_consumers=config.provider_consumers,
                    heartbeat=heartbeat,
                )
                return await runner.run(stop)
        finally:
            gold_reader.cancel()
            with suppress(asyncio.CancelledError):
                await gold_reader
    finally:
        await engine.dispose()


async def serve(
    config: WorkerServiceConfig, heartbeat: Heartbeat | None = None
) -> ConversationWorkerRunnerSummary:
    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    installed: list[signal.Signals] = []
    # It also beats while the worker starts, waits for its approval or finishes accepted work.
    beat = None if heartbeat is None else asyncio.create_task(heartbeat.run(), name="heartbeat")
    try:
        for item in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(item, stop.set)
            installed.append(item)
        return await run_service(config, stop, heartbeat)
    finally:
        if beat is not None:
            beat.cancel()
            await asyncio.gather(beat, return_exceptions=True)
        for item in installed:
            loop.remove_signal_handler(item)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Dedicated Sales Xray hosted worker")
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--sha256", required=True)
    action = parser.add_mutually_exclusive_group()
    action.add_argument(
        "--check", action="store_true", help="Validate references only; no dispatch"
    )
    action.add_argument(
        "--prepare-storage",
        action="store_true",
        help="Initialize new private roots through the storage adapter; no DB/provider execution",
    )
    parser.add_argument(
        "--heartbeat",
        type=Path,
        help="File this worker keeps young while it gets on, for a container's health check",
    )
    args = parser.parse_args(argv)
    try:
        config = load_service_config(args.config, args.sha256)
        verify_installed_release(config, _INSTALLED_RELEASE)
        if config.bootstrap_only:
            validate_bootstrap_configuration(config)
        else:
            configured_launchers(config)
        if args.check:
            print("worker_config_valid")
            return 0
        if sys.platform != "linux":
            raise ValueError("worker_linux_required")
        validate_service_environment(os.environ)
        os.umask(0o077)
        if args.prepare_storage:
            PrivateLocalRecordingStorage(Path(config.sales_xray_storage_root))
            PrivateLocalRecordingStorage(Path(config.sales_xray_scratch_root))
            print("worker_storage_prepared")
            return 0
        # This worker takes no settings from its environment, so the level is fixed.
        configure_logging("INFO")
        _LOGGER.info(
            "conversation_worker_started environment=%s provider_consumers=%d bootstrap_only=%s",
            config.environment,
            config.provider_consumers,
            config.bootstrap_only,
        )
        try:
            asyncio.run(serve(config, args.heartbeat and Heartbeat(args.heartbeat)))
        except Exception as error:
            _LOGGER.error("conversation_worker_failed error=%s", error_classes(error))
            raise
        print("worker_stopped")
        return 0
    except Exception as error:
        # Keep payloads/DSNs/provider bodies out of logs, but retain stable
        # admission/configuration codes so a restart loop is diagnosable.
        code = safe_failure_code(error)
        suffix = f":{code}" if code is not None else ""
        print(f"worker_service_failed{suffix}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
