"""Application-image probe for an isolated PostgreSQL restore drill.

This module is intentionally not a general database administration CLI.  It
accepts one database URL from the environment, validates that the host, role,
and database share a generated restore-drill token, and requires an explicit
acknowledgement before opening the connection.
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
import re
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import and_, func, select
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from ac_platform.application.asyncio_runtime import run_async
from ac_platform.http.auth import ROLE_PERMISSIONS
from ac_platform.identity.models import Person, PersonStatus
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.kernel.authz import ActorContext
from ac_platform.lead_desk.email import recovery as email_recovery
from ac_platform.lead_desk.email import runner as email_runner
from ac_platform.lead_desk.email.models import EmailMessage
from ac_platform.outbox import (
    RecoveryStateRepository,
    mark_database_restore,
    reconcile_operations,
)
from ac_platform.providers import DeliveryReceipt
from ac_platform.tenancy.models import (
    Membership,
    MembershipRole,
    MembershipStatus,
    Tenant,
    TenantStatus,
)
from ac_platform.worker import (
    ENROLLMENT_WELCOME_JOB,
    AllowlistedDispatcher,
    DurableWorker,
    PreparedDispatch,
    WorkerNotReadyError,
)

DATABASE_URL_ENV = "AC_RESTORE_DRILL_DATABASE_URL"
ACKNOWLEDGEMENT_ENV = "AC_RESTORE_DRILL_ACKNOWLEDGE"
ACKNOWLEDGEMENT_VALUE = "isolated-disposable-restore-drill-v1"
OPERATIONS_TENANT_ID_ENV = "AC_OPERATIONS_TENANT_ID"
MAX_RELEASE_SET_SIZE = 100
TOKEN_PATTERN = r"(?P<token>[0-9a-f]{12})"  # noqa: S105 - identity regex, not a secret
HOST_PATTERN = re.compile(rf"^ac-restore-drill-{TOKEN_PATTERN}$")
DATABASE_PATTERN = re.compile(rf"^ac_restore_drill_{TOKEN_PATTERN}$")
ROLE_PATTERN = re.compile(rf"^ac_restore_owner_{TOKEN_PATTERN}$")


class ProbeError(RuntimeError):
    """A safe, bounded failure from the recovery probe boundary."""


@dataclass(frozen=True, slots=True)
class ProbeTarget:
    """A URL proven to name one generated disposable restore target."""

    url: URL
    token: str


@dataclass(frozen=True, slots=True)
class ReconciliationSelection:
    job_ids: tuple[UUID, ...]
    outbox_event_ids: tuple[UUID, ...]
    actor_person_id: UUID
    tenant_id: UUID
    reason: str
    email_message_ids: tuple[UUID, ...] = ()


def validate_probe_target(raw_url: str | None, acknowledgement: str | None) -> ProbeTarget:
    """Reject every URL except the generated, token-matched drill identity."""

    if acknowledgement != ACKNOWLEDGEMENT_VALUE:
        raise ProbeError("explicit isolated restore-drill acknowledgement is required")
    if raw_url is None or not raw_url.strip():
        raise ProbeError("restore-drill database URL is required")
    try:
        url = make_url(raw_url)
    except ArgumentError as error:
        raise ProbeError("restore-drill database URL is invalid") from error
    if url.drivername != "postgresql+psycopg":
        raise ProbeError("restore-drill database driver is not allowed")
    if url.port != 5432 or url.query:
        raise ProbeError("restore-drill database endpoint is not canonical")
    if url.password is None or not url.password:
        raise ProbeError("restore-drill database password is required")
    host_match = HOST_PATTERN.fullmatch(url.host or "")
    database_match = DATABASE_PATTERN.fullmatch(url.database or "")
    role_match = ROLE_PATTERN.fullmatch(url.username or "")
    if host_match is None or database_match is None or role_match is None:
        raise ProbeError("database endpoint is not an isolated restore-drill identity")
    tokens = {
        host_match.group("token"),
        database_match.group("token"),
        role_match.group("token"),
    }
    if len(tokens) != 1:
        raise ProbeError("restore-drill database identities do not share one token")
    return ProbeTarget(url=url, token=tokens.pop())


def _selection_from_args(args: argparse.Namespace) -> ReconciliationSelection:
    job_ids = tuple(args.job_id or ())
    event_ids = tuple(args.outbox_event_id or ())
    email_ids = tuple(args.email_message_id or ())
    if not job_ids and not event_ids and not email_ids:
        raise ProbeError("selected reconciliation requires at least one record")
    if len(job_ids) + len(event_ids) + len(email_ids) > MAX_RELEASE_SET_SIZE:
        raise ProbeError("selected reconciliation exceeds the bounded set size")
    if (
        len(set(job_ids)) != len(job_ids)
        or len(set(event_ids)) != len(event_ids)
        or len(set(email_ids)) != len(email_ids)
    ):
        raise ProbeError("selected reconciliation contains duplicate IDs")
    if not args.acknowledge_selected_reconciliation:
        raise ProbeError("selected reconciliation acknowledgement is required")
    reason = args.reason.strip()
    if not reason or len(reason) > 500:
        raise ProbeError("selected reconciliation reason is invalid")
    return ReconciliationSelection(
        job_ids=job_ids,
        outbox_event_ids=event_ids,
        email_message_ids=email_ids,
        actor_person_id=args.actor_person_id,
        tenant_id=args.tenant_id,
        reason=reason,
    )


async def mark_and_prove(target: ProbeTarget, *, reason: str) -> dict[str, object]:
    """Use the sanctioned marker, then prove the held worker calls no provider."""

    normalized_reason = reason.strip()
    if not normalized_reason or len(normalized_reason) > 500:
        raise ProbeError("restore marker reason is invalid")
    engine = create_async_engine(target.url, pool_pre_ping=True)
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    try:
        async with sessions() as session, session.begin():
            state, held_outbox, held_jobs = await mark_database_restore(
                session,
                reason=normalized_reason,
            )
            marker = {
                "generation": state.generation,
                "status": state.status,
                "held_outbox": held_outbox,
                "held_jobs": held_jobs,
            }

        worker_proof = await _prove_worker_hold(sessions)
        email_proof = await _prove_email_hold(sessions)
        return {
            **({"email_hold_proof": email_proof} if email_proof is not None else {}),
            "action": "mark-and-prove",
            "restore_marker": marker,
            "worker_hold_proof": worker_proof,
        }
    finally:
        await engine.dispose()


async def _prove_worker_hold(sessions: Any) -> dict[str, object]:
    """Prove the hold without releasing it or invoking an external provider."""

    provider_calls = 0

    async def provider_must_not_be_called(_prepared: PreparedDispatch) -> DeliveryReceipt:
        nonlocal provider_calls
        provider_calls += 1
        raise ProbeError("provider dispatch was attempted while restore hold was active")

    worker = DurableWorker(
        sessions,
        dispatcher=AllowlistedDispatcher({ENROLLMENT_WELCOME_JOB: provider_must_not_be_called}),
        settings=SimpleNamespace(external_side_effects_hold=False),
        poll_interval=0,
    )
    ready = await worker.prepare()
    run_once_rejected = False
    try:
        await worker.run_once()
    except WorkerNotReadyError:
        run_once_rejected = True
    if ready or not run_once_rejected or provider_calls != 0:
        raise ProbeError("worker recovery hold proof failed")
    return {
        "worker_ready": ready,
        "run_once_rejected": run_once_rejected,
        "provider_calls": provider_calls,
    }


async def _prove_email_hold(sessions: Any) -> dict[str, int] | None:
    async with sessions() as db:
        if not await email_recovery.installed(db):
            return None
        counts = (
            select(EmailMessage.status, func.count())
            .where(EmailMessage.direction == "outbound")
            .group_by(EmailMessage.status)
        )
        before = dict((await db.execute(counts)).all())
    provider_calls = 0

    def provider_must_not_be_called(_request: httpx.Request) -> httpx.Response:
        nonlocal provider_calls
        provider_calls += 1
        raise ProbeError("lead email provider dispatch was attempted during restore hold")

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(provider_must_not_be_called)
    ) as client:
        processed = await email_runner.run_pass(
            sessions,
            client,
            environment="test",
            origin="https://app.salesxray.in",
            external_side_effects_hold=False,
        )
    async with sessions() as db:
        after = dict((await db.execute(counts)).all())
    active = sum(after.get(status, 0) for status in {"queued", "dispatching", "uncertain"})
    if before != after or active or processed or provider_calls:
        raise ProbeError("lead email restore hold proof failed")
    return {
        "active": active,
        "held": after.get("held", 0),
        "processed": processed,
        "provider_calls": provider_calls,
    }


async def prove_held(target: ProbeTarget) -> dict[str, object]:
    """Prove a pre-existing hold after a schema-only migration."""

    engine = create_async_engine(target.url, pool_pre_ping=True)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with sessions() as session, session.begin():
            state = await RecoveryStateRepository(session).require_held()
            recovery_state = {
                "generation": state.generation,
                "status": state.status,
            }
        email_proof = await _prove_email_hold(sessions)
        return {
            **({"email_hold_proof": email_proof} if email_proof is not None else {}),
            "action": "prove-held",
            "recovery_state": recovery_state,
            "worker_hold_proof": await _prove_worker_hold(sessions),
        }
    finally:
        await engine.dispose()


async def reconcile_selected(
    target: ProbeTarget,
    selection: ReconciliationSelection,
) -> dict[str, object]:
    """Release only the explicitly selected held set through repository policy."""

    engine = create_async_engine(target.url, pool_pre_ping=True)
    sessions: async_sessionmaker[AsyncSession] = async_sessionmaker(
        engine,
        expire_on_commit=False,
    )
    try:
        async with sessions() as session, session.begin():
            actor = await _resolve_control_actor(session, selection)
            events, jobs = await reconcile_operations(
                session,
                outbox_event_ids=selection.outbox_event_ids,
                job_ids=selection.job_ids,
                email_message_ids=selection.email_message_ids,
                actor=actor,
                reason=selection.reason,
                operations_tenant_id=selection.tenant_id,
            )
            state = await RecoveryStateRepository(session).get()
            if state is None:
                raise ProbeError("durable recovery state is missing after reconciliation")
            recovery = {"generation": state.generation, "status": state.status}
        return {
            "action": "reconcile-selected",
            "job_ids": [str(job.id) for job in jobs],
            "outbox_event_ids": [str(event.id) for event in events],
            # The host validates the exact legacy shape for job/outbox-only calls.
            **(
                {"email_message_ids": [str(value) for value in selection.email_message_ids]}
                if selection.email_message_ids
                else {}
            ),
            "recovery_state": recovery,
        }
    finally:
        await engine.dispose()


def _configured_operations_tenant_id() -> UUID:
    raw_value = os.getenv(OPERATIONS_TENANT_ID_ENV)
    if raw_value is None or not raw_value.strip():
        raise ProbeError("restore-drill operations control tenant is not configured")
    try:
        return UUID(raw_value.strip())
    except ValueError as error:
        raise ProbeError("restore-drill operations control tenant is invalid") from error


async def _resolve_control_actor(
    session: AsyncSession,
    selection: ReconciliationSelection,
) -> ActorContext:
    """Resolve one active persisted owner session for the exact control tenant."""

    operations_tenant_id = _configured_operations_tenant_id()
    if selection.tenant_id != operations_tenant_id:
        raise ProbeError("selected tenant is not the configured operations control tenant")
    persisted_session = await session.scalar(
        select(IdentitySession)
        .join(Person, Person.id == IdentitySession.person_id)
        .join(
            Membership,
            and_(
                Membership.person_id == IdentitySession.person_id,
                Membership.tenant_id == IdentitySession.selected_tenant_id,
            ),
        )
        .join(Tenant, Tenant.id == Membership.tenant_id)
        .where(
            IdentitySession.person_id == selection.actor_person_id,
            IdentitySession.selected_tenant_id == operations_tenant_id,
            IdentitySession.revoked_at.is_(None),
            IdentitySession.expires_at > func.now(),
            Person.status == PersonStatus.ACTIVE.value,
            Membership.status == MembershipStatus.ACTIVE.value,
            Membership.role == MembershipRole.OWNER.value,
            Tenant.status == TenantStatus.ACTIVE.value,
        )
        .order_by(IdentitySession.created_at.desc(), IdentitySession.id.desc())
        .limit(1)
        .with_for_update()
    )
    if persisted_session is None:
        raise ProbeError(
            "selected reconciliation actor is not an active persisted owner session "
            "for the operations control tenant"
        )
    permissions = ROLE_PERMISSIONS.get(MembershipRole.OWNER.value, frozenset())
    required_permissions = {"recovery_reconcile", "global_recovery_reconcile"}
    if not required_permissions.issubset(permissions):  # pragma: no cover - policy drift guard
        raise ProbeError("owner role no longer carries global recovery authority")
    return ActorContext(
        person_id=persisted_session.person_id,
        session_id=persisted_session.id,
        tenant_id=operations_tenant_id,
        permissions=permissions,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    marker = actions.add_parser("mark-and-prove")
    marker.add_argument("--reason", required=True)

    actions.add_parser("prove-held")

    reconcile = actions.add_parser("reconcile-selected")
    reconcile.add_argument("--job-id", action="append", type=UUID)
    reconcile.add_argument("--outbox-event-id", action="append", type=UUID)
    reconcile.add_argument("--email-message-id", action="append", type=UUID)
    reconcile.add_argument("--actor-person-id", required=True, type=UUID)
    reconcile.add_argument("--tenant-id", required=True, type=UUID)
    reconcile.add_argument("--reason", required=True)
    reconcile.add_argument("--acknowledge-selected-reconciliation", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        target = validate_probe_target(
            os.getenv(DATABASE_URL_ENV),
            os.getenv(ACKNOWLEDGEMENT_ENV),
        )
        # Worker/SQL libraries may log to standard streams.  Discard those
        # streams so the container emits exactly one fixed-shape safe JSON line.
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            if args.action == "mark-and-prove":
                result = run_async(mark_and_prove(target, reason=args.reason))
            elif args.action == "prove-held":
                result = run_async(prove_held(target))
            else:
                selection = _selection_from_args(args)
                result = run_async(reconcile_selected(target, selection))
        print(json.dumps(result, separators=(",", ":"), sort_keys=True))
        return 0
    except ProbeError as error:
        print(f"restore drill probe failed closed: {error}", file=sys.stderr)
        return 2
    except Exception as error:  # pragma: no cover - live dependency failure
        print(
            f"restore drill probe failed closed: unexpected {type(error).__name__}",
            file=sys.stderr,
        )
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
