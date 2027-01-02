"""AC session/tenant-bound recording commands on the existing transaction and outbox."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import SessionTransactionOrigin

from ac_platform.audit.service import AuditRepository
from ac_platform.conversation_intelligence.acquisition_usage import (
    ALLOWANCE_SECONDS,
    TRIAL_ALLOWANCE_INSUFFICIENT_MESSAGE,
    acquisition_seconds,
)
from ac_platform.conversation_intelligence.async_io import join_thread
from ac_platform.conversation_intelligence.checkpoints import Checkpoint, content_hash
from ac_platform.conversation_intelligence.contracts import RecordingIntent, RunIntent
from ac_platform.conversation_intelligence.entitlements import (
    BudgetAccount,
    ExecutionPermission,
    MinuteAccount,
    Quote,
    reserve,
)
from ac_platform.conversation_intelligence.minute_account_admin import audited_admin_grant_seconds
from ac_platform.conversation_intelligence.models import (
    ConversationBudgetAccount,
    ConversationCheckpoint,
    ConversationCommand,
    ConversationInferenceTask,
    ConversationMinuteAccount,
    ConversationPermission,
    ConversationQuote,
    ConversationRecording,
    ConversationReportDraft,
    ConversationReview,
    ConversationReviewFeedback,
    ConversationRun,
)
from ac_platform.conversation_intelligence.processing_actor import (
    ConversationActor,
    ProcessingActor,
)
from ac_platform.conversation_intelligence.provider_call import in_provider_call
from ac_platform.conversation_intelligence.sensitive_segments import withhold
from ac_platform.conversation_intelligence.sensitive_segments_store import withheld_plan_for
from ac_platform.conversation_intelligence.signals import NATIVE_SOURCE_SHA256, _feature_metadata
from ac_platform.conversation_intelligence.source_objects import (
    lock_source_object,
    reference_source_object,
    resolve_source_key,
)
from ac_platform.conversation_intelligence.storage import (
    ObjectKey,
    ObjectKind,
    RecordingObjectStorage,
    SourceAudioKey,
    StorageError,
)
from ac_platform.conversation_intelligence.worker_account_gate import is_account_profile_hold
from ac_platform.identity.company import active_company_login
from ac_platform.identity.models import Person
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.outbox.models import Job
from ac_platform.outbox.repository import JobRepository

if TYPE_CHECKING:
    from ac_platform.conversation_intelligence.authority import ConversationAuthority

from ac_platform.tenancy.models import Membership, Organisation, Tenant

LOCAL_JOB = "conversation.inspect_local.v1"
DELETE_JOB = "conversation.erase_local.v1"
AUDIOATLAS_RECIPE = "audioatlas-48000-v1"
AUDIOATLAS_HOSTED_RECIPE = "audioatlas-16000-v1"
AUDIOATLAS_RECIPES = {AUDIOATLAS_RECIPE: 48000, AUDIOATLAS_HOSTED_RECIPE: 16000}


class ConversationError(ValueError):
    status = 422


class ConversationDenied(ConversationError):
    status = 403


class ConversationNotFound(ConversationError):
    status = 404


class ConversationConflict(ConversationError):
    status = 409


class BudgetCapReached(ConversationConflict):
    """The AI budget cap is reached. A scheduled call waits (budget_cap_reached) and
    continues by itself once the cap is raised or open holds settle (owner, 19 Oct 2026)."""


def utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


class ConversationApplication:
    def __init__(
        self,
        database: AsyncSession,
        *,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.database = database
        self.clock = clock

    async def admit(
        self,
        actor: ConversationActor,
        *,
        shared_identity_locks: bool = False,
        identity_locks: bool = True,
    ) -> datetime:
        """Checks the actor is current. ``identity_locks=False`` (only the worker's provider
        call) reads the person and session without locking them, so a long call never holds
        that person's own requests; every other caller keeps the canonical locks."""
        tx = self.database.get_transaction()
        sync_tx = tx.sync_transaction if tx is not None else None
        if sync_tx is None or sync_tx.origin is not SessionTransactionOrigin.BEGIN:
            raise ConversationError("A caller-owned transaction is required.")
        if actor.tenant_id is None:
            raise ConversationDenied("Select your AC workspace.")
        if isinstance(actor, ProcessingActor):
            from ac_platform.conversation_intelligence.guest_ownership import admit_processing_actor

            now = utc(self.clock())
            await admit_processing_actor(
                self.database, actor, now, lock_person=identity_locks and not in_provider_call()
            )
            return now
        from ac_platform.conversation_intelligence.key_upload import (
            KeyUploadActor,
            admit_key_upload,
        )

        if isinstance(actor, KeyUploadActor):
            # A seller acting through an organisation's API key (API gap 2): the key, its
            # maker and the seller are read again instead of a sign-in session.
            now = utc(self.clock())
            await admit_key_upload(
                self.database, actor, now, lock=identity_locks and not in_provider_call()
            )
            return now
        # The same person/session locks as existing AC commands serialize revocation
        # and idempotency. Never trust a previously hydrated actor as current authority.
        person_query = (
            select(Person)
            .where(Person.id == actor.person_id)
            .execution_options(populate_existing=True)
        )
        session_query = (
            select(IdentitySession)
            .where(
                IdentitySession.id == actor.session_id,
                IdentitySession.person_id == actor.person_id,
            )
            .execution_options(populate_existing=True)
        )
        if identity_locks and not in_provider_call():
            person_query = person_query.with_for_update(read=shared_identity_locks)
            session_query = session_query.with_for_update(read=shared_identity_locks)
        person = await self.database.scalar(person_query)
        session = await self.database.scalar(session_query)
        tenant = await self.database.scalar(
            select(Tenant)
            .where(Tenant.id == actor.tenant_id)
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
        member = await self.database.scalar(
            select(Membership)
            .where(
                Membership.tenant_id == actor.tenant_id,
                Membership.person_id == actor.person_id,
            )
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
        now = utc(self.clock())
        # A company-only request can project an earlier account selection.
        # Bind both ends of that projection to this still-current session.
        projected = bool(
            session
            and not session.company_platform
            and actor.company_projection == (session.selected_tenant_id, actor.tenant_id)
            and await self.database.get(Organisation, actor.tenant_id)
        )
        issued = bool(
            session
            and actor.company_login
            and session.company_login_id
            and await active_company_login(
                self.database, actor.tenant_id, actor.person_id, login_id=session.company_login_id
            )
        )
        if (
            person is None
            or person.status != "active"
            or (person.email_verified_at is None and not issued)
            or session is None
            or session.revoked_at is not None
            or utc(session.expires_at) <= now
            or (session.selected_tenant_id != actor.tenant_id and not projected)
            or tenant is None
            or tenant.status != "active"
            or member is None
            or member.status != "active"
            or member.role == "processing"
            or member.ended_at is not None
        ):
            raise ConversationDenied("A current AC workspace session is required.")
        return now

    async def _recording(
        self, actor: ConversationActor, recording_id: UUID, *, shared: bool = False
    ) -> ConversationRecording:
        recording = await self.database.scalar(
            select(ConversationRecording)
            .where(
                ConversationRecording.id == recording_id,
                ConversationRecording.tenant_id == actor.tenant_id,
                ConversationRecording.person_id == actor.person_id,
            )
            # Shared while the worker's provider call re-checks (provider_call.py), so a
            # nested call never upgrades the lock its scope already holds.
            .with_for_update(read=shared or in_provider_call())
            .execution_options(populate_existing=True)
        )
        if recording is None:
            raise ConversationNotFound("Recording not found.")
        if isinstance(actor, ProcessingActor):
            from ac_platform.conversation_intelligence.guest_models import (
                ConversationGuestSubmission,
            )

            binding = await self.database.scalar(
                select(ConversationGuestSubmission).where(
                    ConversationGuestSubmission.recording_id == recording.id,
                    ConversationGuestSubmission.tenant_id == actor.tenant_id,
                    ConversationGuestSubmission.processing_lease_id == actor.processing_lease_id,
                )
            )
            if binding is None or binding.source_sha256 != recording.source_sha256:
                raise ConversationNotFound("Recording not found.")
        return recording

    async def _permission(
        self,
        actor: ConversationActor,
        permission_id: UUID,
        sha: str,
        now: datetime,
    ) -> ConversationPermission:
        permission = await self.database.scalar(
            select(ConversationPermission)
            .where(
                ConversationPermission.id == permission_id,
                ConversationPermission.tenant_id == actor.tenant_id,
                ConversationPermission.person_id == actor.person_id,
                ConversationPermission.source_sha256 == sha,
            )
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
        if (
            permission is None
            or permission.revoked_at is not None
            or permission.provider != "local"
            or utc(permission.expires_at) <= now
            or utc(permission.retention_until) <= now
            or not permission.permission_reference
            or not permission.retention_reference
        ):
            raise ConversationDenied("Current permission for this exact recording is required.")
        return permission

    @staticmethod
    def _view(recording: ConversationRecording) -> dict[str, Any]:
        return {
            "id": str(recording.id),
            "state": recording.state,
            "source_revision": str(recording.source_revision),
            "source_sha256": recording.source_sha256,
            "source_bytes": recording.source_bytes,
            "content_type": recording.content_type,
            "created_at": utc(recording.created_at).isoformat(),
        }

    @staticmethod
    def command_key(actor: ConversationActor, key: str) -> str:
        if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", key):
            raise ConversationError("A valid Idempotency-Key is required.")
        if isinstance(actor, ProcessingActor):
            return (
                f"guest:{actor.processing_lease_id.hex}:{hashlib.sha256(key.encode()).hexdigest()}"
            )
        return key

    async def _replay(
        self,
        actor: ConversationActor,
        key: str,
        action: str,
        intent: dict[str, Any],
    ) -> ConversationCommand | None:
        key = self.command_key(actor, key)
        command = await self.database.scalar(
            select(ConversationCommand).where(
                ConversationCommand.tenant_id == actor.tenant_id,
                ConversationCommand.person_id == actor.person_id,
                ConversationCommand.key == key,
            )
        )
        if command is not None and (
            command.action != action or command.intent_sha256 != content_hash(intent)
        ):
            raise ConversationConflict("The request key belongs to a different command.")
        return command

    async def _receipt(
        self,
        actor: ConversationActor,
        key: str,
        action: str,
        intent: dict[str, Any],
        result_id: UUID,
        now: datetime,
        *,
        resource_type: str = "conversation_recording",
    ) -> None:
        digest = content_hash(intent)
        if isinstance(actor, ProcessingActor):
            audit = await AuditRepository(self.database).append(
                tenant_id=actor.tenant_id,
                actor_person_id=actor.person_id,
                actor_type="system",
                action=f"conversation.{action}",
                resource_type=resource_type,
                resource_id=result_id,
                payload={
                    "intent_sha256": digest,
                    "processing_lease_id": str(actor.processing_lease_id),
                },
                now=now,
            )
        else:
            audit = await AuditRepository(self.database).append_for_actor(
                actor,
                action=f"conversation.{action}",
                resource_type=resource_type,
                resource_id=result_id,
                payload={"intent_sha256": digest},
                now=now,
            )
        self.database.add(
            ConversationCommand(
                id=uuid4(),
                tenant_id=actor.tenant_id,
                person_id=actor.person_id,
                key=self.command_key(actor, key),
                action=action,
                intent_sha256=digest,
                result_id=result_id,
                audit_event_id=audit.id,
                created_at=now,
            )
        )
        await self.database.flush()

    async def register(
        self,
        actor: ConversationActor,
        intent: RecordingIntent,
        *,
        key: str,
    ) -> dict[str, Any]:
        now = await self.admit(actor)
        payload = intent.model_dump(mode="json")
        await self._permission(actor, intent.permission_reference, intent.source_sha256, now)
        replay = await self._replay(actor, key, "register", payload)
        if replay is not None and replay.result_id is not None:
            return self._view(await self._recording(actor, replay.result_id))
        if isinstance(actor, ProcessingActor):
            from ac_platform.conversation_intelligence.guest_models import (
                ConversationGuestSubmission,
            )
            from ac_platform.conversation_intelligence.guest_ownership import admit_processing_actor

            usage = await admit_processing_actor(self.database, actor, now)
            if usage.source_sha256 != intent.source_sha256:
                raise ConversationDenied("The recording differs from its reserved source.")
            if (
                await self.database.get(
                    ConversationGuestSubmission, (actor.tenant_id, usage.submission_id)
                )
                is not None
            ):
                raise ConversationConflict("This upload already owns a recording.")
        recording = ConversationRecording(
            id=uuid4(),
            tenant_id=actor.tenant_id,
            person_id=actor.person_id,
            permission_id=intent.permission_reference,
            request_key=self.command_key(actor, key),
            intent_sha256=content_hash(payload),
            source_sha256=intent.source_sha256,
            source_bytes=intent.source_bytes,
            content_type=intent.content_type,
            source_revision=1,
            generation=1,
            state="awaiting_upload",
            created_at=now,
            brain4_auto_eligible=True,
        )
        self.database.add(recording)
        await self.database.flush()
        if isinstance(actor, ProcessingActor):
            from ac_platform.conversation_intelligence.guest_ownership import (
                link_registered_recording,
            )

            await link_registered_recording(self.database, actor, recording, now)
        await self._receipt(actor, key, "register", payload, recording.id, now)
        return self._view(recording)

    async def get(
        self,
        actor: ConversationActor,
        recording_id: UUID,
        *,
        shared_identity_locks: bool = False,
        identity_locks: bool = True,
        shared_recording: bool = False,
    ) -> dict[str, Any]:
        now = await self.admit(
            actor, shared_identity_locks=shared_identity_locks, identity_locks=identity_locks
        )
        recording = await self._recording(actor, recording_id, shared=shared_recording)
        if recording.state in {"deleting", "deleted"}:
            raise ConversationNotFound("Recording not found.")
        await self._permission(actor, recording.permission_id, recording.source_sha256, now)
        return self._view(recording)

    async def store_source(
        self,
        actor: ConversationActor,
        recording_id: UUID,
        *,
        chunks: Iterable[bytes],
        storage: RecordingObjectStorage,
    ) -> dict[str, Any]:
        """Private intake port; the HTTP upload transport is separately configured."""
        now = await self.admit(actor)
        recording = await self._recording(actor, recording_id)
        await self._permission(actor, recording.permission_id, recording.source_sha256, now)
        if recording.state not in {"awaiting_upload", "ready"}:
            raise ConversationConflict("This recording no longer accepts media.")
        permission_row = await self.database.get(ConversationPermission, recording.permission_id)
        if permission_row is not None and permission_row.permission_reference.startswith(
            "intake-consent-v1:"
        ):
            from ac_platform.conversation_intelligence.intake import require_intake_acceptance

            quoted = await self.database.get(
                ConversationQuote, UUID(permission_row.permission_reference.split(":", 1)[1])
            )
            if quoted is None or quoted.revoked_at is not None:
                raise ConversationDenied("This recording's quote is unavailable.")
            await require_intake_acceptance(self, actor, quoted)
        # HTTP/canary callers hold the storage-root fence until this transaction commits.
        source_key = await resolve_source_key(self.database, recording)
        if recording.state == "awaiting_upload":
            source_key = SourceAudioKey(recording.tenant_id, recording.source_sha256)
        shared = (
            await lock_source_object(self.database, recording, now)
            if isinstance(source_key, SourceAudioKey)
            else None
        )

        def write() -> None:
            try:
                storage.put(
                    source_key,
                    chunks,
                    expected_sha256=recording.source_sha256,
                    expected_bytes=recording.source_bytes,
                )
            except StorageError as error:
                if str(error) != "storage_object_exists" or shared is not None:
                    raise
                # A crash after publication but before commit is recoverable only
                # when the preexisting immutable object has the exact source hash/size.
                existing_size = sum(
                    len(block)
                    for block in storage.iter_bytes(
                        source_key,
                        expected_sha256=recording.source_sha256,
                    )
                )
                if existing_size != recording.source_bytes:
                    raise StorageError("storage_digest_mismatch") from None

        await join_thread(write)
        if shared is not None:
            await reference_source_object(self.database, recording, shared, now)
        recording.state = "ready"
        key = f"source:{recording.id}"
        payload = {"recording_id": str(recording.id), "source_sha256": recording.source_sha256}
        if await self._replay(actor, key, "source_stored", payload) is None:
            await self._receipt(actor, key, "source_stored", payload, recording.id, now)
        return self._view(recording)

    async def checkpoints(
        self, actor: ConversationActor, recording_id: UUID
    ) -> list[dict[str, Any]]:
        await self.get(actor, recording_id)
        assert actor.tenant_id is not None
        return await self.render_checkpoints(
            recording_id, tenant_id=actor.tenant_id, person_id=actor.person_id
        )

    async def render_checkpoints(
        self, recording_id: UUID, *, tenant_id: UUID, person_id: UUID
    ) -> list[dict[str, Any]]:
        """The post-authorization checkpoint list; every stage payload is withheld per marks."""

        rows = (
            await self.database.scalars(
                select(ConversationCheckpoint)
                .where(
                    ConversationCheckpoint.recording_id == recording_id,
                    ConversationCheckpoint.tenant_id == tenant_id,
                    ConversationCheckpoint.person_id == person_id,
                    ConversationCheckpoint.erased_at.is_(None),
                )
                .order_by(ConversationCheckpoint.created_at, ConversationCheckpoint.id)
                .limit(100)
            )
        ).all()
        plan = await withheld_plan_for(self.database, recording_id=recording_id)
        return [
            withhold({"id": str(row.id), "manifest": row.manifest, "payload": row.payload}, plan)
            for row in rows
        ]

    async def request_deletion(
        self,
        actor: ConversationActor,
        recording_id: UUID,
        *,
        key: str,
    ) -> dict[str, Any]:
        now = await self.admit(actor)
        recording = await self._recording(actor, recording_id)
        return await self._request_owned_deletion(actor, recording, key=key, now=now)

    async def _request_owned_deletion(
        self,
        actor: ConversationActor,
        recording: ConversationRecording,
        *,
        key: str,
        now: datetime,
    ) -> dict[str, Any]:
        """Internal port after current owner authorization and recording lock."""
        recording_id = recording.id
        intent = {"recording_id": str(recording_id)}
        replay = await self._replay(actor, key, "delete", intent)
        if replay is not None or recording.state in {"deleting", "deleted"}:
            return {"id": str(recording.id), "state": recording.state}
        # Revokes reads and fences any delayed worker BEFORE storage erasure.
        recording.state = "deleting"
        recording.generation += 1
        await JobRepository(self.database).enqueue(
            kind=DELETE_JOB,
            dedupe_key=f"conversation:erase:{recording.id}:{recording.generation}",
            tenant_id=recording.tenant_id,
            payload={"recording_id": str(recording.id), "generation": recording.generation},
            external_side_effect=False,
        )
        await self._receipt(actor, key, "delete", intent, recording.id, now)
        return {"id": str(recording.id), "state": recording.state}

    async def request_run(
        self,
        actor: ConversationActor,
        intent: RunIntent,
        *,
        key: str,
        authority: ConversationAuthority | None = None,
    ) -> dict[str, Any]:
        now = await self.admit(actor)
        authority_bundle = None
        if authority is not None:
            authority_bundle = await authority.admit(self, actor)
        recording = await self._recording(actor, intent.recording_id)
        await self._permission(actor, recording.permission_id, recording.source_sha256, now)
        if recording.state != "ready" or str(recording.source_revision) != intent.source_revision:
            raise ConversationConflict("The requested recording revision is not ready.")
        payload = intent.model_dump(mode="json")
        replay = await self._replay(actor, key, "run", payload)
        if replay is not None and replay.result_id is not None:
            return await self._run_view(actor, replay.result_id)
        quoted = await self.database.scalar(
            select(ConversationQuote)
            .where(
                ConversationQuote.id == intent.quote_id,
                ConversationQuote.tenant_id == actor.tenant_id,
                ConversationQuote.person_id == actor.person_id,
                ConversationQuote.recording_id == recording.id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if quoted is None or quoted.revoked_at is not None:
            raise ConversationDenied("An approved exact recording quote is required.")
        from ac_platform.conversation_intelligence.intake import require_intake_acceptance

        await require_intake_acceptance(self, actor, quoted)
        quote = Quote.from_dict(quoted.quote)
        permission = ExecutionPermission.from_dict(quoted.execution_permission)
        if (
            quote.quote_id != str(quoted.id)
            or quote.source.tenant_id != str(actor.tenant_id)
            or quote.source.recording_id != str(recording.id)
            or quote.source.source_sha256 != recording.source_sha256
            or quote.source.source_revision != intent.source_revision
            or quote.input_sha256 != recording.source_sha256
            or quote.account_id != str(actor.person_id)
            or quote.budget_scope_id != str(quoted.budget_scope_id)
            or quote.recipe_revision != intent.recipe_revision
            or intent.recipe_revision not in AUDIOATLAS_RECIPES
            or quote.provider_id != "local"
            or quote.max_cost_paise != 0
            or quote.operation != "inspect_audioatlas"
            or quote.provider_model != "audioatlas"
        ):
            raise ConversationDenied("This worker accepts only the approved local acoustic recipe.")
        # One global budget lock then one member allowance lock. Different members
        # cannot multiply the shared project spending cap by racing each other.
        budget_row = await self.database.scalar(
            select(ConversationBudgetAccount)
            .where(
                ConversationBudgetAccount.scope_id == quoted.budget_scope_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        minute_row = await self.database.scalar(
            select(ConversationMinuteAccount)
            .where(
                ConversationMinuteAccount.tenant_id == actor.tenant_id,
                ConversationMinuteAccount.person_id == actor.person_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if budget_row is None or minute_row is None:
            raise ConversationDenied("An explicit processing entitlement is required.")
        if authority is not None:
            assert authority_bundle is not None
            await authority.reconcile_existing_minute_account(self, actor, bundle=authority_bundle)
        # Canonical admission above already holds this person's lock, shared by
        # guest claims and account acquisition reservations. The older upload
        # path must also count those minutes instead of issuing a second pool.
        acquisition_used = await acquisition_seconds(
            self.database, tenant_id=recording.tenant_id, person_id=actor.person_id
        )
        account = MinuteAccount.from_dict(minute_row.snapshot)
        additional_allowance_seconds = 0
        if authority is not None:
            additional_allowance_seconds = await audited_admin_grant_seconds(
                self.database,
                account=account,
                tenant_id=recording.tenant_id,
                person_id=actor.person_id,
                operations_tenant_id=authority.operations_tenant_id,
            )
        if (
            not account.unlimited
            and acquisition_used
            and (
                acquisition_used
                + sum(item.committed_seconds for item in account.reservations)
                + quote.entitlement_seconds
                > ALLOWANCE_SECONDS + additional_allowance_seconds
            )
        ):
            raise ConversationDenied(TRIAL_ALLOWANCE_INSUFFICIENT_MESSAGE)
        identifier = uuid4()
        try:
            transition = reserve(
                account,
                BudgetAccount.from_dict(budget_row.snapshot),
                str(identifier),
                quote,
                permission,
                now_epoch=int(now.timestamp()),
            )
        except ValueError:
            raise ConversationConflict("The quote or reserved allowance is unavailable.") from None
        minute_row.snapshot, budget_row.snapshot = (
            transition.minutes.as_dict(),
            transition.budget.as_dict(),
        )
        minute_row.revision += 1
        budget_row.revision += 1
        job = await JobRepository(self.database).enqueue(
            kind=LOCAL_JOB,
            dedupe_key=f"conversation:inspect:{identifier}",
            tenant_id=recording.tenant_id,
            external_side_effect=False,
            payload={
                "run_id": str(identifier),
                "recording_id": str(recording.id),
                "generation": recording.generation,
                "quote_id": str(quoted.id),
            },
        )
        self.database.add(
            ConversationRun(
                id=identifier,
                tenant_id=recording.tenant_id,
                person_id=recording.person_id,
                recording_id=recording.id,
                request_key=self.command_key(actor, key),
                intent_sha256=content_hash(payload),
                recipe_revision=intent.recipe_revision,
                generation=recording.generation,
                state="queued",
                job_id=job.id,
                created_at=now,
            )
        )
        await self.database.flush()
        await self._receipt(actor, key, "run", payload, identifier, now)
        from ac_platform.conversation_intelligence.stage_handoff import notify_work

        await notify_work(self.database)
        return await self._run_view(actor, identifier)

    async def _run_view(self, actor: ConversationActor, run_id: UUID) -> dict[str, Any]:
        run = await self.database.scalar(
            select(ConversationRun).where(
                ConversationRun.id == run_id,
                ConversationRun.tenant_id == actor.tenant_id,
                ConversationRun.person_id == actor.person_id,
            )
        )
        if run is None:
            raise ConversationNotFound("Run not found.")
        if isinstance(actor, ProcessingActor):
            await self._recording(actor, run.recording_id)
        job = await self.database.get(Job, run.job_id)
        state = run.state
        if job is not None and job.status == "dead_letter" and state in {"queued", "running"}:
            state = "failed"
        receipt = None if job is None else job.provider_receipt
        marker = None if not isinstance(receipt, dict) else receipt.get("retained_reuse")
        retained_reuse = (
            isinstance(receipt, dict)
            and isinstance(marker, dict)
            and set(marker)
            == {
                "schema",
                "provider_calls",
                "source_recording_id",
                "source_run_id",
                "source_response_sha256",
            }
            and marker.get("schema") == "ac.sales-xray.retained-c2-reuse/1"
            and type(marker.get("provider_calls")) is int
            and marker.get("provider_calls") == 0
            and marker.get("source_recording_id") != str(run.recording_id)
            and marker.get("source_run_id") == receipt.get("raw_blob_id")
            and marker.get("source_run_id") != str(run.id)
            and marker.get("source_response_sha256") == receipt.get("response_sha256")
            and isinstance(marker.get("source_recording_id"), str)
            and isinstance(marker.get("source_run_id"), str)
            and isinstance(marker.get("source_response_sha256"), str)
            and len(marker["source_response_sha256"]) == 64
            and all(
                character in "0123456789abcdef" for character in marker["source_response_sha256"]
            )
        )
        return {
            "id": str(run.id),
            "recording_id": str(run.recording_id),
            "state": state,
            "execution_hold": "account_profile_required" if is_account_profile_hold(job) else None,
            "recipe_revision": run.recipe_revision,
            # Confirmed responses only; an ambiguous dispatch has no receipt.
            "provider_calls": int(job is not None and receipt is not None and not retained_reuse),
        }

    async def get_run(self, actor: ConversationActor, run_id: UUID) -> dict[str, Any]:
        await self.admit(actor)
        result = await self._run_view(actor, run_id)
        await self.get(actor, UUID(result["recording_id"]))
        return result

    async def publish_checkpoint(
        self,
        *,
        job_id: UUID,
        lease_token: UUID,
        recovery_generation: int,
        checkpoint: Checkpoint,
        payload: dict[str, Any],
        feature_blob_id: UUID | None = None,
        storage: RecordingObjectStorage | None = None,
    ) -> UUID:
        """Worker-only port: a hash alone never grants permission to publish content."""
        job = await JobRepository(self.database).lock_internal_lease(
            job_id,
            lease_token,
            kind=LOCAL_JOB,
            recovery_generation=recovery_generation,
        )
        recording_id = UUID(checkpoint.binding.recording_id)
        owner = await self.database.scalar(
            select(ConversationRecording.person_id).where(
                ConversationRecording.id == recording_id,
                ConversationRecording.tenant_id == job.tenant_id,
            )
        )
        if owner is None or job.tenant_id is None:
            raise ConversationConflict("Checkpoint publication was fenced.")
        from ac_platform.conversation_intelligence.guest_ownership import admit_processing_recording

        processing_usage = await admit_processing_recording(
            self.database, job.tenant_id, recording_id, utc(self.clock())
        )
        # Same identity-first lock order as interactive commands. Holding these
        # locks through commit also fences suspension and membership revocation.
        person = await self.database.scalar(
            select(Person)
            .where(Person.id == owner)
            .with_for_update(read=processing_usage is not None)
            .execution_options(populate_existing=True)
        )
        tenant = await self.database.scalar(
            select(Tenant)
            .where(Tenant.id == job.tenant_id)
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
        member = await self.database.scalar(
            select(Membership)
            .where(
                Membership.tenant_id == job.tenant_id,
                Membership.person_id == owner,
            )
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
        recording = await self.database.scalar(
            select(ConversationRecording)
            .where(
                ConversationRecording.id == recording_id,
                ConversationRecording.tenant_id == UUID(checkpoint.binding.tenant_id),
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        now = utc(self.clock())
        if (
            recording is None
            or job.tenant_id != recording.tenant_id
            or job.payload.get("recording_id") != str(recording.id)
            or job.payload.get("generation") != recording.generation
            or recording.state != "ready"
            or checkpoint.binding.source_sha256 != recording.source_sha256
            or checkpoint.binding.source_revision != str(recording.source_revision)
            or checkpoint.payload_sha256 != content_hash(payload)
            or checkpoint.stage not in {"C0", "C1"}
        ):
            raise ConversationConflict("Checkpoint publication was fenced.")
        permission = await self.database.scalar(
            select(ConversationPermission)
            .where(
                ConversationPermission.id == recording.permission_id,
            )
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
        if (
            permission is None
            or permission.revoked_at is not None
            or permission.provider != "local"
            or permission.source_sha256 != recording.source_sha256
            or utc(permission.expires_at) <= now
            or utc(permission.retention_until) <= now
            or member is None
            or member.status != "active"
            or member.ended_at is not None
            or (member.role == "processing" and processing_usage is None)
            or person is None
            or person.status != "active"
            or tenant is None
            or tenant.status != "active"
        ):
            raise ConversationDenied("Recording permission is no longer active.")
        run = await self.database.scalar(
            select(ConversationRun)
            .where(
                ConversationRun.job_id == job.id,
                ConversationRun.recording_id == recording.id,
                ConversationRun.tenant_id == recording.tenant_id,
                ConversationRun.generation == recording.generation,
                ConversationRun.state.in_(("queued", "running")),
            )
            .with_for_update()
        )
        if run is None or job.payload.get("run_id") != str(run.id):
            raise ConversationConflict("The run no longer accepts checkpoint publication.")
        if feature_blob_id is not None and checkpoint.stage != "C1":
            raise ConversationConflict("Feature storage does not belong to this run.")
        if (
            payload.get("source_sha256") != recording.source_sha256
            or payload.get("source_bytes") != recording.source_bytes
        ):
            raise ConversationConflict("Checkpoint payload does not match the source.")
        if checkpoint.stage == "C0" and (
            payload.get("content_type") != recording.content_type
            or payload.get("permission_reference") != str(recording.permission_id)
            or checkpoint.revision != "recording-v1"
            or json.loads(checkpoint.config_json) != {}
        ):
            raise ConversationConflict("Source checkpoint metadata does not match admission.")
        for stage, manifest_hash in checkpoint.parents:
            parent = await self.database.scalar(
                select(ConversationCheckpoint).where(
                    ConversationCheckpoint.recording_id == recording.id,
                    ConversationCheckpoint.stage == stage,
                    ConversationCheckpoint.manifest_sha256 == manifest_hash,
                    ConversationCheckpoint.erased_at.is_(None),
                )
            )
            if parent is None:
                raise ConversationConflict("The checkpoint parent is unavailable.")
        existing = await self.database.scalar(
            select(ConversationCheckpoint).where(
                ConversationCheckpoint.recording_id == recording.id,
                ConversationCheckpoint.cache_key == checkpoint.cache_key,
            )
        )
        if checkpoint.stage == "C1":
            decode_rate = AUDIOATLAS_RECIPES.get(checkpoint.revision)
            if (
                storage is None
                or feature_blob_id is None
                or (existing is None and feature_blob_id != run.id)
                or (existing is not None and feature_blob_id != existing.feature_blob_id)
                or decode_rate is None
                or checkpoint.revision != run.recipe_revision
                or json.loads(checkpoint.config_json)
                != {"decode_rate": decode_rate, "window_profile": "audioatlas-40ms-10ms"}
            ):
                raise ConversationConflict("A verified feature artifact is required.")
            try:
                meta = payload["acoustics"]
                expected = _feature_metadata(
                    decode_rate, payload["source_channels"], meta["sample_count"]
                )
                if (
                    payload["schema"] != "ac.sales-xray.signal-checkpoint/1"
                    or payload["stage"] != "C1"
                    or any(meta.get(k) != v for k, v in expected.items())
                    or meta["source_sha256"] != recording.source_sha256
                    or meta["feature_sha256"] != payload["feature_sha256"]
                    or payload["native_receipt"]["source_sha256"] != NATIVE_SOURCE_SHA256
                    or payload["native_receipt"]["rows"] != meta["rows"]
                    or payload["timebase"]["rate"] != decode_rate
                    or payload["timebase"]["clock"] != "decoded_audio_track"
                    or payload["timebase"]["silence_removed"] is not False
                    or payload["media_duration_ms"]
                    != round(meta["sample_count"] / decode_rate * 1000)
                ):
                    raise ValueError("inconsistent signal metadata")
                feature_key = ObjectKey(
                    recording.tenant_id, recording.id, feature_blob_id, ObjectKind.SIGNAL_FEATURES
                )
                retained_size = await join_thread(
                    lambda: sum(
                        len(block)
                        for block in storage.iter_bytes(
                            feature_key, expected_sha256=payload["feature_sha256"]
                        )
                    )
                )
                if retained_size != meta["header_bytes"] + meta["uncompressed_payload_bytes"]:
                    raise ValueError("inconsistent artifact size")
            except (KeyError, TypeError, ValueError, OverflowError):
                raise ConversationConflict(
                    "Signal source or retained artifact is invalid."
                ) from None
        if existing is not None:
            if (
                existing.manifest_sha256 != checkpoint.manifest_sha256
                or existing.erased_at is not None
            ):
                raise ConversationConflict("Conflicting immutable checkpoint output.")
            return existing.id
        row = ConversationCheckpoint(
            id=uuid4(),
            recording_id=recording.id,
            tenant_id=recording.tenant_id,
            person_id=recording.person_id,
            cache_key=checkpoint.cache_key,
            manifest_sha256=checkpoint.manifest_sha256,
            payload_sha256=checkpoint.payload_sha256,
            stage=checkpoint.stage,
            feature_blob_id=feature_blob_id,
            manifest=checkpoint.as_dict(),
            payload=payload,
            created_at=now,
        )
        self.database.add(row)
        await self.database.flush()
        return row.id

    async def finish_erasure(
        self,
        *,
        job_id: UUID,
        lease_token: UUID,
        recovery_generation: int,
    ) -> None:
        """Call only after the private adapter confirms all recording objects erased."""
        job = await JobRepository(self.database).lock_internal_lease(
            job_id,
            lease_token,
            kind=DELETE_JOB,
            recovery_generation=recovery_generation,
        )
        recording = await self.database.scalar(
            select(ConversationRecording)
            .where(
                ConversationRecording.id == UUID(job.payload["recording_id"]),
                ConversationRecording.tenant_id == job.tenant_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if (
            recording is None
            or recording.generation != job.payload["generation"]
            or recording.state not in {"deleting", "deleted"}
        ):
            raise ConversationConflict("Erasure was fenced.")
        from ac_platform.conversation_intelligence.source_object_models import (
            ConversationSourceReference,
        )

        reference = await self.database.get(ConversationSourceReference, recording.id)
        if reference is not None and reference.released_at is None:
            raise ConversationConflict("Source reference has not been released.")
        now = utc(self.clock())
        from ac_platform.conversation_intelligence.models import ConversationProcessingPlan

        for plan in (
            await self.database.scalars(
                select(ConversationProcessingPlan).where(
                    ConversationProcessingPlan.recording_id == recording.id,
                    ConversationProcessingPlan.erased_at.is_(None),
                )
            )
        ).all():
            plan.manifest, plan.erased_at, plan.state = None, now, "cancelled"
            plan.speaker_roles = None
            plan.progress = {}
        for task in (
            await self.database.scalars(
                select(ConversationInferenceTask).where(
                    ConversationInferenceTask.recording_id == recording.id,
                    ConversationInferenceTask.erased_at.is_(None),
                )
            )
        ).all():
            task.intent, task.erased_at = None, now
            if task.state in {"queued", "running"}:
                task.state = "cancelled"
        for draft in (
            await self.database.scalars(
                select(ConversationReportDraft).where(
                    ConversationReportDraft.recording_id == recording.id,
                    ConversationReportDraft.erased_at.is_(None),
                )
            )
        ).all():
            draft.payload, draft.transcript, draft.evidence_receipt = None, None, None
            draft.erased_at = now
        from ac_platform.conversation_intelligence.recovery_models import (
            ConversationRetainedC5Version,
        )

        for version in (
            await self.database.scalars(
                select(ConversationRetainedC5Version).where(
                    ConversationRetainedC5Version.recording_id == recording.id,
                    ConversationRetainedC5Version.erased_at.is_(None),
                )
            )
        ).all():
            version.c5_input = None
            version.original_quote = None
            version.original_attempt = None
            version.original_receipt = None
            version.correction = None
            version.proof = None
            version.payload = None
            version.erased_at = now
        for feedback in (
            await self.database.scalars(
                select(ConversationReviewFeedback).where(
                    ConversationReviewFeedback.recording_id == recording.id,
                    ConversationReviewFeedback.erased_at.is_(None),
                )
            )
        ).all():
            feedback.payload, feedback.erased_at = None, now
        for row in (
            await self.database.scalars(
                select(ConversationCheckpoint).where(
                    ConversationCheckpoint.recording_id == recording.id,
                )
            )
        ).all():
            row.payload, row.manifest, row.erased_at = None, None, now
        runs = (
            await self.database.scalars(
                select(ConversationRun).where(
                    ConversationRun.recording_id == recording.id,
                )
            )
        ).all()
        for run in runs:
            if run.state in {"queued", "running"}:
                run.state = "cancelled"
            for review in (
                await self.database.scalars(
                    select(ConversationReview).where(
                        ConversationReview.run_id == run.id,
                    )
                )
            ).all():
                review.proposal, review.erased_at = None, now
        from ac_platform.conversation_intelligence.submission_labels import (
            erase_submission_labels_for_recording,
        )

        await erase_submission_labels_for_recording(
            self.database, tenant_id=recording.tenant_id, recording_id=recording.id
        )
        from ac_platform.conversation_intelligence.report_saves import (
            erase_report_saves_for_recording,
        )

        await erase_report_saves_for_recording(
            self.database, tenant_id=recording.tenant_id, recording_id=recording.id
        )
        from ac_platform.conversation_intelligence.speaker_map_store import (
            erase_speaker_maps_for_recording,
        )

        await erase_speaker_maps_for_recording(
            self.database, tenant_id=recording.tenant_id, recording_id=recording.id
        )
        from ac_platform.conversation_intelligence.prospect_store import (
            end_prospect_memberships_for_recording,
        )

        await end_prospect_memberships_for_recording(
            self.database, tenant_id=recording.tenant_id, recording_id=recording.id, now=now
        )
        from ac_platform.conversation_intelligence.call_metrics_models import (
            ConversationCallMetrics,
        )

        for metrics in (
            await self.database.scalars(
                select(ConversationCallMetrics).where(
                    ConversationCallMetrics.tenant_id == recording.tenant_id,
                    ConversationCallMetrics.recording_id == recording.id,
                    ConversationCallMetrics.erased_at.is_(None),
                )
            )
        ).all():
            metrics.summary, metrics.outcome_kind, metrics.erased_at = None, None, now
        from ac_platform.conversation_intelligence.pointer_review import (
            erase_pointer_reviews_for_recording,
        )

        # Every saved AI pointer review version goes with its call (AUT-2010).
        await erase_pointer_reviews_for_recording(self.database, recording.id, now)
        from ac_platform.call_data.engine import erase_call_data_for_recording

        # Every call object and decision goes with its call (call data engine, 19 Oct).
        await erase_call_data_for_recording(self.database, recording.id, now)
        from ac_platform.one_pass.store import erase_one_pass_for_recording

        # Every one-pass transcript and result goes with its call (one-pass trial, 21 Oct).
        await erase_one_pass_for_recording(self.database, recording.id, now)
        recording.state, recording.deleted_at = "deleted", now
        # Flush all retention clears before acknowledging the deletion job so
        # the durable erasure is visible before the worker lease is completed.
        await self.database.flush()
        await JobRepository(self.database).complete(job_id, lease_token)
