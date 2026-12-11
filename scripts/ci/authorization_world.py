"""Deterministic fictional resources for the authorization gate.

Each builder adds rows the way the real services leave them, keyed by the
world (``academy``, ``organisation`` and their ``foreign_`` twins) and, where
a resource belongs to one person, by ``person:<name>``.  Nothing here is
real: names, hashes and tokens are derived from fixed labels.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any
from uuid import UUID

from scripts.ci.authorization_fixtures import (
    ACADEMY_TENANT,
    SESSIONS,
    FOREIGN_ACADEMY_TENANT,
    FOREIGN_ORGANISATION_TENANT,
    NOW,
    ORGANISATION_TENANT,
    person_id,
    session_id,
)
from scripts.ci.authorization_gate import stable_token, stable_uuid

ORGANISATION_PEOPLE = {
    "organisation": ("owner", "admin", "member"),
    "foreign_organisation": ("foreign_owner",),
}
ACADEMY_PEOPLE = {
    "academy": ("owner", "admin", "learner"),
    "foreign_academy": ("foreign_owner", "foreign_learner"),
}
ORGANISATION_TENANTS = {
    "organisation": ORGANISATION_TENANT,
    "foreign_organisation": FOREIGN_ORGANISATION_TENANT,
}
ACADEMY_TENANTS = {"academy": ACADEMY_TENANT, "foreign_academy": FOREIGN_ACADEMY_TENANT}


def _hex(label: str) -> str:
    return stable_uuid(label).hex * 2


def _person_resources(resources: dict[str, dict[str, Any]], name: str) -> dict[str, Any]:
    return resources.setdefault(f"person:{name}", {})


async def seed_sales_xray(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    """One direct account upload per organisation person, with run and report."""

    from ac_platform.conversation_intelligence.acquisition_models import (
        ConversationAcquisitionUsage,
    )
    from ac_platform.conversation_intelligence.bulk_import_models import (
        ConversationRecordingImport,
    )
    from ac_platform.conversation_intelligence.guest_models import (
        ConversationGuestSubmission,
        ConversationProcessingLease,
        ConversationProcessingPrincipal,
    )
    from ac_platform.conversation_intelligence.models import (
        ConversationCheckpoint,
        ConversationPermission,
        ConversationProcessingPlan,
        ConversationQuote,
        ConversationRecording,
        ConversationReportDraft,
        ConversationReviewAssignment,
        ConversationReviewInvitation,
        ConversationRun,
    )
    from ac_platform.conversation_intelligence.prospect_models import (
        ConversationProspect,
        ConversationProspectMembership,
    )
    from ac_platform.identity.models import Person
    from ac_platform.outbox.models import Job
    from ac_platform.tenancy.models import Membership

    from ac_platform.conversation_intelligence.models import ConversationBudgetAccount

    db.add(
        ConversationBudgetAccount(
            scope_id=stable_uuid("budget-scope"), snapshot={"schema": "authorization-gate"}, revision=1
        )
    )
    await db.flush()
    for world, people in ORGANISATION_PEOPLE.items():
        tenant = ORGANISATION_TENANTS[world]
        processing = stable_uuid(f"person:processing:{world}")
        db.add(Person(id=processing, display_name="Gate processing", status="active"))
        await db.flush()
        db.add(Membership(tenant_id=tenant, person_id=processing, role="processing"))
        await db.flush()
        principal = ConversationProcessingPrincipal(
            id=stable_uuid(f"principal:{world}"),
            tenant_id=tenant,
            person_id=processing,
            operator_reference="authorization-gate",
            created_at=NOW,
        )
        db.add(principal)
        reviewer = stable_uuid(f"person:reviewer:{world}")
        db.add(
            Person(
                id=reviewer,
                email=f"reviewer-{world.replace('_', '-')}@example.test",
                display_name="Gate reviewer",
                email_verified_at=NOW,
            )
        )
        await db.flush()
        resources[world]["reviewer_person_id"] = reviewer
        binding = {"tenant_id": tenant, "person_id": processing}
        for name in people:
            label = f"{world}:{name}"
            ids = {
                key: stable_uuid(f"{key}:{label}")
                for key in (
                    "submission",
                    "usage",
                    "lease",
                    "permission",
                    "recording",
                    "job",
                    "run",
                    "report",
                    "quote",
                    "plan",
                    "checkpoint",
                    "prospect",
                    "assignment",
                    "batch",
                )
            }
            source = _hex(f"source:{label}")
            db.add(
                ConversationAcquisitionUsage(
                    id=ids["usage"],
                    tenant_id=tenant,
                    person_id=person_id(name),
                    visitor_id=None,
                    submission_id=ids["submission"],
                    source_sha256=source,
                    duration_evidence_sha256=_hex(f"duration:{label}"),
                    reserved_seconds=90,
                    policy_revision="authorization-gate-v1",
                    created_at=NOW,
                )
            )
            db.add(
                ConversationPermission(
                    id=ids["permission"],
                    **binding,
                    source_sha256=source,
                    provider="local",
                    permission_reference="authorization-gate",
                    retention_reference="authorization-gate",
                    created_at=NOW,
                    expires_at=NOW + timedelta(days=3650),
                    retention_until=NOW + timedelta(days=3650),
                )
            )
            await db.flush()
            db.add(
                ConversationProcessingLease(
                    id=ids["lease"],
                    principal_id=principal.id,
                    **binding,
                    usage_id=ids["usage"],
                    created_at=NOW,
                    expires_at=NOW + timedelta(days=3650),
                )
            )
            db.add(
                ConversationRecording(
                    id=ids["recording"],
                    **binding,
                    permission_id=ids["permission"],
                    request_key=str(ids["submission"]),
                    intent_sha256=_hex(f"intent:{label}"),
                    source_sha256=source,
                    source_bytes=1024,
                    content_type="audio/mpeg",
                    source_revision=1,
                    generation=1,
                    state="ready",
                    created_at=NOW,
                )
            )
            await db.flush()
            db.add(
                ConversationGuestSubmission(
                    **binding,
                    submission_id=ids["submission"],
                    recording_id=ids["recording"],
                    processing_lease_id=ids["lease"],
                    usage_id=ids["usage"],
                    source_sha256=source,
                    created_at=NOW,
                )
            )
            db.add(
                Job(
                    id=ids["job"],
                    tenant_id=tenant,
                    kind="conversation.analysis",
                    dedupe_key=f"authorization-gate:{label}",
                    payload={"recording_id": str(ids["recording"])},
                )
            )
            await db.flush()
            db.add(
                ConversationRun(
                    id=ids["run"],
                    **binding,
                    recording_id=ids["recording"],
                    request_key=f"run:{ids['submission']}",
                    intent_sha256=_hex(f"run-intent:{label}"),
                    recipe_revision="authorization-gate-v1",
                    generation=1,
                    state="completed",
                    job_id=ids["job"],
                    created_at=NOW,
                    completed_at=NOW,
                )
            )
            await db.flush()
            db.add(
                ConversationReportDraft(
                    id=ids["report"],
                    **binding,
                    recording_id=ids["recording"],
                    run_id=ids["run"],
                    source_revision=1,
                    source_sha256=source,
                    report_sha256=_hex(f"report:{label}"),
                    transcript_sha256=_hex(f"transcript:{label}"),
                    profile_sha256=_hex(f"profile:{label}"),
                    evidence_receipt_sha256=_hex(f"receipt:{label}"),
                    payload={"schema": "authorization-gate", "sections": []},
                    transcript={"segments": []},
                    evidence_receipt={},
                    created_at=NOW,
                )
            )
            await db.flush()
            db.add(
                ConversationQuote(
                    id=ids["quote"],
                    **binding,
                    recording_id=ids["recording"],
                    budget_scope_id=stable_uuid("budget-scope"),
                    quote={"schema": "authorization-gate"},
                    execution_permission={},
                )
            )
            db.add(
                ConversationProcessingPlan(
                    id=ids["plan"],
                    **binding,
                    recording_id=ids["recording"],
                    processing_lease_id=ids["lease"],
                    generation=1,
                    plan_sha256=_hex(f"plan:{label}"),
                    manifest={},
                    state="completed",
                    progress={},
                    next_check_at=NOW + timedelta(days=3650),
                    created_at=NOW,
                    expires_at=NOW + timedelta(days=3650),
                )
            )
            db.add(
                ConversationCheckpoint(
                    id=ids["checkpoint"],
                    **binding,
                    recording_id=ids["recording"],
                    cache_key=_hex(f"cache:{label}")[:64],
                    manifest_sha256=_hex(f"manifest:{label}"),
                    payload_sha256=_hex(f"payload:{label}"),
                    stage="C1",
                    manifest={},
                    payload={},
                    created_at=NOW,
                )
            )
            db.add(
                ConversationProspect(
                    id=ids["prospect"],
                    tenant_id=tenant,
                    display_name=f"Gate prospect for {name}",
                    created_by_person_id=person_id(name),
                    owner_person_id=person_id(name),
                    created_at=NOW,
                    updated_at=NOW,
                    revision=1,
                )
            )
            await db.flush()
            db.add(
                ConversationProspectMembership(
                    id=stable_uuid(f"prospect-membership:{label}"),
                    tenant_id=tenant,
                    prospect_id=ids["prospect"],
                    submission_id=ids["submission"],
                    linked_by_person_id=person_id(name),
                    created_at=NOW,
                )
            )
            db.add(
                ConversationReviewAssignment(
                    id=ids["assignment"],
                    **binding,
                    recording_id=ids["recording"],
                    run_id=ids["run"],
                    reviewer_id=reviewer,
                    creator_id=person_id(name),
                    report_id=ids["report"],
                    assignment={"lenses": ["structure"]},
                    assignment_sha256=_hex(f"assignment:{label}"),
                    created_at=NOW,
                    expires_at=NOW + timedelta(days=3650),
                )
            )
            db.add(
                ConversationRecordingImport(
                    id=ids["batch"],
                    tenant_id=tenant,
                    uploader_person_id=person_id(name),
                    uploader_session_id=session_id(f"{name}@{world}"),
                    manifest_sha256=_hex(f"import:{label}"),
                    policy_sha256=_hex(f"import-policy:{label}"),
                    total_files=1,
                    total_bytes=1024,
                    created_at=NOW,
                    expires_at=NOW + timedelta(days=3650),
                )
            )
            await db.flush()
            legacy = await _legacy_recording(db, tenant, name, label, source)
            invitation = ConversationReviewInvitation(
                id=stable_uuid(f"invitation:{label}"),
                **binding,
                recording_id=ids["recording"],
                run_id=ids["run"],
                report_id=ids["report"],
                invited_email=f"reviewer-{world.replace('_', '-')}@example.test",
                token_hash=stable_uuid(f"invitation-token:{label}").bytes * 2,
                encrypted_token=stable_token(f"invitation-encrypted:{label}"),
                allowed_lenses=["structure"],
                creator_id=person_id(name),
                created_at=NOW,
                expires_at=NOW + timedelta(days=3650),
            )
            db.add(invitation)
            await db.flush()
            owned = {
                "invitation_id": invitation.id,
                **legacy,
                "submission_id": ids["submission"],
                "recording_id": ids["recording"],
                "run_id": ids["run"],
                "job_id": ids["job"],
                "quote_id": ids["quote"],
                "prospect_id": ids["prospect"],
                "assignment_id": ids["assignment"],
                "batch_id": ids["batch"],
                "report_id": ids["report"],
            }
            _person_resources(resources, name).update(owned)
            # The world default is the last (least privileged) person's upload.
            resources[world].update(owned)


async def _legacy_recording(db: Any, tenant: UUID, name: str, label: str, source: str) -> dict[str, Any]:
    """A recording, run and report the person owns directly (pre-acquisition routes)."""

    from ac_platform.conversation_intelligence.models import (
        ConversationCheckpoint,
        ConversationPermission,
        ConversationRecording,
        ConversationReportDraft,
        ConversationRun,
    )
    from ac_platform.outbox.models import Job

    owner = {"tenant_id": tenant, "person_id": person_id(name)}
    ids = {key: stable_uuid(f"legacy-{key}:{label}") for key in ("permission", "recording", "job", "run", "report", "checkpoint")}
    db.add(
        ConversationPermission(
            id=ids["permission"],
            **owner,
            source_sha256=source,
            provider="local",
            permission_reference="authorization-gate",
            retention_reference="authorization-gate",
            created_at=NOW,
            expires_at=NOW + timedelta(days=3650),
            retention_until=NOW + timedelta(days=3650),
        )
    )
    await db.flush()
    db.add(
        ConversationRecording(
            id=ids["recording"],
            **owner,
            permission_id=ids["permission"],
            request_key=f"legacy:{label}",
            intent_sha256=_hex(f"legacy-intent:{label}"),
            source_sha256=source,
            source_bytes=1024,
            content_type="audio/mpeg",
            source_revision=1,
            generation=1,
            state="ready",
            created_at=NOW,
        )
    )
    db.add(
        Job(
            id=ids["job"],
            tenant_id=tenant,
            kind="conversation.analysis",
            dedupe_key=f"authorization-gate:legacy:{label}",
            payload={"recording_id": str(ids["recording"])},
        )
    )
    await db.flush()
    db.add(
        ConversationRun(
            id=ids["run"],
            **owner,
            recording_id=ids["recording"],
            request_key=f"legacy-run:{label}",
            intent_sha256=_hex(f"legacy-run-intent:{label}"),
            recipe_revision="authorization-gate-v1",
            generation=1,
            state="completed",
            job_id=ids["job"],
            created_at=NOW,
            completed_at=NOW,
        )
    )
    await db.flush()
    db.add(
        ConversationReportDraft(
            id=ids["report"],
            **owner,
            recording_id=ids["recording"],
            run_id=ids["run"],
            source_revision=1,
            source_sha256=source,
            report_sha256=_hex(f"legacy-report:{label}"),
            transcript_sha256=_hex(f"legacy-transcript:{label}"),
            profile_sha256=_hex(f"legacy-profile:{label}"),
            evidence_receipt_sha256=_hex(f"legacy-receipt:{label}"),
            payload={"schema": "authorization-gate", "sections": []},
            transcript={"segments": []},
            evidence_receipt={},
            created_at=NOW,
        )
    )
    db.add(
        ConversationCheckpoint(
            id=ids["checkpoint"],
            **owner,
            recording_id=ids["recording"],
            cache_key=_hex(f"legacy-cache:{label}")[:64],
            manifest_sha256=_hex(f"legacy-manifest:{label}"),
            payload_sha256=_hex(f"legacy-payload:{label}"),
            stage="C2",
            manifest={},
            payload={
                "revision": _hex(f"transcript-revision:{label}")[:64],
                "segments": [{"id": "seg-1", "text": "Gate transcript segment"}],
            },
            created_at=NOW,
        )
    )
    await db.flush()
    return {
        "legacy_recording_id": ids["recording"],
        "legacy_run_id": ids["run"],
        "transcript_revision": _hex(f"transcript-revision:{label}")[:64],
    }


async def seed_media(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    """One ready video asset and one open upload intent per academy person."""

    from ac_platform.media.models import MediaAsset, MediaUploadIntent, MediaVersion

    for world, people in ACADEMY_PEOPLE.items():
        tenant = ACADEMY_TENANTS[world]
        for name in people:
            label = f"{world}:{name}"
            asset_id = stable_uuid(f"asset:{label}")
            version_id = stable_uuid(f"media-version:{label}")
            upload_id = stable_uuid(f"upload:{label}")
            db.add(
                MediaAsset(
                    id=asset_id,
                    tenant_id=tenant,
                    owner_person_id=person_id(name),
                    purpose="video",
                    state="expected",
                )
            )
            await db.flush()
            db.add(
                MediaVersion(
                    id=version_id,
                    tenant_id=tenant,
                    asset_id=asset_id,
                    version_number=1,
                    purpose="video",
                    state="ready",
                    content_type="video/mp4",
                    declared_bytes=1000,
                    actual_bytes=1000,
                    object_key=f"private-gate/{label}",
                    duration_seconds=10,
                    width=1920,
                    height=1080,
                )
            )
            await db.flush()
            asset = await db.get(MediaAsset, asset_id)
            asset.current_version_id, asset.state = version_id, "ready"
            db.add(
                MediaUploadIntent(
                    id=upload_id,
                    tenant_id=tenant,
                    actor_person_id=person_id(name),
                    asset_id=asset_id,
                    version_id=version_id,
                    filename="gate.mp4",
                    object_key=f"private-gate/{label}",
                    content_type="video/mp4",
                    declared_bytes=1000,
                    max_bytes=1000,
                    state="expected",
                    request_fingerprint=_hex(f"fingerprint:{label}")[:64],
                    expires_at=NOW + timedelta(days=3650),
                )
            )
            await db.flush()
            owned = {"asset_id": asset_id, "media_version_id": version_id, "upload_id": upload_id}
            _person_resources(resources, name).update(owned)
            resources[world].update(owned)


async def seed_community(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    """Public usernames so profile, search and connection routes resolve."""

    from ac_platform.community.models import CohorvaPublicProfile

    for world, people in ACADEMY_PEOPLE.items():
        for name in people:
            username = f"gate_{name.replace('_', '')}"
            claimed = next((key for key, (who, _) in SESSIONS.items() if who == name), None)
            db.add(
                CohorvaPublicProfile(
                    person_id=person_id(name),
                    username=username,
                    claim_source="account_claim" if claimed else "legacy_0027",
                    claimed_session_id=session_id(claimed) if claimed else None,
                    legacy_profile_count=0 if claimed else 1,
                    created_at=NOW,
                )
            )
            _person_resources(resources, name)["own_username"] = username
            resources[world]["username"] = username
    await db.flush()
    for world, people in ACADEMY_PEOPLE.items():
        for name in people:
            other = next(peer for peer in people if peer != name)
            _person_resources(resources, name)["username"] = f"gate_{other.replace('_', '')}"


async def seed_organisation(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    """Pending invites per organisation, addressed to a not-yet-member."""

    from ac_platform.tenancy.models import OrganisationInvite

    for world, tenant in ORGANISATION_TENANTS.items():
        invite_id = stable_uuid(f"invite:{world}")
        db.add(
            OrganisationInvite(
                id=invite_id,
                tenant_id=tenant,
                email_normalized=f"invitee-{world.replace('_', '-')}@example.test",
                role="member",
                status="pending",
                invited_by_person_id=person_id(
                    "owner" if world == "organisation" else "foreign_owner"
                ),
                command_id=stable_uuid(f"invite-command:{world}"),
                created_at=NOW,
            )
        )
        resources[world]["invite_id"] = invite_id
    for world, people in ORGANISATION_PEOPLE.items():
        other = next(name for name in ORGANISATION_TENANTS if name != world)
        for name in people:
            own = stable_uuid(f"own-invite:{world}:{name}")
            db.add(
                OrganisationInvite(
                    id=own,
                    tenant_id=ORGANISATION_TENANTS[other],
                    email_normalized=f"{name.replace('_', '-')}@example.test",
                    role="member",
                    status="pending",
                    invited_by_person_id=person_id("owner" if other == "organisation" else "foreign_owner"),
                    command_id=stable_uuid(f"own-invite-command:{world}:{name}"),
                    created_at=NOW,
                )
            )
            _person_resources(resources, name)["own_invite_id"] = own
    await db.flush()


async def seed_learning(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    """Publish the academy course and enrol its learner through the real command."""

    from dataclasses import replace

    from ac_platform.catalog.models import ProgramVersion
    from ac_platform.catalog.services import CatalogService, SqlAlchemyCatalogStore
    from ac_platform.enrollment.services import (
        AsyncEnrollmentApplication,
        ManualEnrollmentGrantCommand,
        SqlAlchemyEnrollmentRepository,
    )
    from ac_platform.kernel.authz import ActorContext

    def publish(sync: Any) -> None:
        catalog = CatalogService(SqlAlchemyCatalogStore(sync))
        for world, tenant in ACADEMY_TENANTS.items():
            version_id = resources[world]["version_id"]
            version = catalog.get_version(version_id, tenant_id=tenant)
            row = sync.get(ProgramVersion, version_id)
            row.content_digest = catalog._canonical_content_digest(version)  # noqa: SLF001
            row.content_source_ref = "authorization-gate:fixture"
            row.content_reviewed_by = "Authorization gate fixture review"
            row.content_reviewed_at = NOW
            row.release_id = "0" * 40
            row.content_seed_kind = "reviewed"
            sync.flush()
            catalog.publish_version(version_id, tenant_id=tenant)

    await db.run_sync(publish)

    def drafts_and_global(sync: Any) -> None:
        catalog = CatalogService(SqlAlchemyCatalogStore(sync))
        for world, tenant in ACADEMY_TENANTS.items():
            draft = catalog.create_version(
                resources[world]["program_id"],
                tenant_id=tenant,
                version_id=stable_uuid(f"draft-version:{world}"),
                supersedes_version_id=resources[world]["version_id"],
            )
            module = catalog.add_module(
                draft.id, tenant_id=tenant, title="Draft module", module_id=stable_uuid(f"draft-module:{world}")
            )
            activity = catalog.add_activity(
                module.id,
                tenant_id=tenant,
                kind="VIDEO",
                title="Draft activity",
                activity_id=stable_uuid(f"draft-activity:{world}"),
            )
            resources[world].update(
                draft_version_id=draft.id, draft_module_id=module.id, draft_activity_id=activity.id
            )
        program = catalog.create_program(
            tenant_id=None,
            slug="gate-global-course",
            title="Gate global course",
            scope="global",
            program_id=stable_uuid("program:global"),
        )
        version = catalog.create_version(program.id, tenant_id=None, version_id=stable_uuid("version:global"))
        module = catalog.add_module(version.id, tenant_id=None, title="Global module", module_id=stable_uuid("module:global"))
        catalog.add_activity(module.id, tenant_id=None, kind="VIDEO", title="Global activity", activity_id=stable_uuid("activity:global"))
        snapshot = catalog.get_version(version.id, tenant_id=None)
        row = sync.get(ProgramVersion, version.id)
        row.content_digest = catalog._canonical_content_digest(snapshot)  # noqa: SLF001
        row.content_source_ref = "authorization-gate:fixture"
        row.content_reviewed_by = "Authorization gate fixture review"
        row.content_reviewed_at = NOW
        row.release_id = "0" * 40
        row.content_seed_kind = "reviewed"
        sync.flush()
        catalog.publish_version(version.id, tenant_id=None)
        for world in ACADEMY_TENANTS:
            resources[world]["slug"] = program.slug
            resources[world]["global_program_id"] = program.id

    await db.run_sync(drafts_and_global)
    for world, tenant, granter, learner in (
        ("academy", ACADEMY_TENANT, "owner", "learner"),
        ("foreign_academy", FOREIGN_ACADEMY_TENANT, "foreign_owner", "foreign_learner"),
    ):
        actor = ActorContext(
            person_id(granter),
            session_id(f"{granter}@{world}"),
            tenant,
            frozenset({"enrollment_grant"}),
        )
        version_id = resources[world]["version_id"]
        policy = await SqlAlchemyEnrollmentRepository(db).load_manual_grant_policy(
            actor_person_id=actor.person_id,
            subject_person_id=person_id(learner),
            tenant_id=tenant,
            program_version_id=version_id,
            now=NOW,
        )
        result = await AsyncEnrollmentApplication(db).grant_manual(
            ManualEnrollmentGrantCommand(
                actor_person_id=actor.person_id,
                subject_person_id=person_id(learner),
                tenant_id=tenant,
                program_version_id=version_id,
                idempotency_key=f"authorization-gate:{world}:{learner}",
                reason="Authorization gate fixture enrolment",
                policy=policy,
            ),
            actor=replace(actor),
        )
        resources[world]["enrollment_id"] = result.enrollment_id
        _person_resources(resources, learner)["enrollment_id"] = result.enrollment_id
        await _learning_records(db, world, tenant, learner, result.enrollment_id, resources)


async def _learning_records(
    db: Any, world: str, tenant: UUID, learner: str, enrollment_id: UUID, resources: dict[str, dict[str, Any]]
) -> None:
    """Evidence awaiting review and a completion certificate for the enrolled learner."""

    from ac_platform.certificates.models import CompletionSnapshot, CourseCompletionCertificate
    from ac_platform.learning.models import EvidenceSubmission, LearningEvidence

    base = resources[world]
    evidence_id = stable_uuid(f"evidence:{world}")
    submission_id = stable_uuid(f"evidence-submission:{world}")
    scope = {
        "tenant_id": tenant,
        "person_id": person_id(learner),
        "enrollment_id": enrollment_id,
        "program_version_id": base["version_id"],
        "program_id": base["program_id"],
        "program_scope": "tenant",
        "program_owner_key": tenant,
    }
    db.add(
        LearningEvidence(
            id=evidence_id,
            **scope,
            module_id=base["module_id"],
            activity_id=base["activity_id"],
            evidence_type="reflection",
            activity_version="1",
            policy_version="1",
            idempotency_key=f"authorization-gate:evidence:{world}",
            payload={"text": "Gate reflection"},
            captured_at=NOW,
        )
    )
    await db.flush()
    db.add(
        EvidenceSubmission(
            id=submission_id,
            evidence_id=evidence_id,
            **scope,
            module_id=base["module_id"],
            activity_id=base["activity_id"],
            submitted_by_person_id=person_id(learner),
            idempotency_key=f"authorization-gate:submission:{world}",
            status="awaiting_review",
            submitted_at=NOW,
        )
    )
    snapshot_id = stable_uuid(f"completion-snapshot:{world}")
    db.add(
        CompletionSnapshot(
            id=snapshot_id,
            **{key: value for key, value in scope.items() if key != "program_owner_key"},
            program_tenant_id=tenant,
            program_owner_key=tenant,
            predicate_version="1",
            required_activity_count=1,
            completed_activity_count=1,
            is_complete=True,
            required_activity_ids=[str(base["activity_id"])],
            completed_activity_ids=[str(base["activity_id"])],
            module_results=[],
            snapshot_hash=_hex(f"snapshot:{world}")[:64],
            captured_at=NOW,
        )
    )
    await db.flush()
    certificate_id = stable_uuid(f"certificate:{world}")
    db.add(
        CourseCompletionCertificate(
            id=certificate_id,
            **{key: value for key, value in scope.items() if key != "program_owner_key"},
            program_tenant_id=tenant,
            program_owner_key=tenant,
            certificate_type="course-completion",
            original_completion_snapshot_id=snapshot_id,
            issued_at=NOW,
        )
    )
    await db.flush()
    base.update(evidence_submission_id=submission_id, certificate_id=certificate_id)
    _person_resources(resources, learner).update(
        evidence_submission_id=submission_id, certificate_id=certificate_id
    )


async def seed_people_extras(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    """Profile photos, a second enrollable learner, and live password challenges."""

    from ac_platform.identity.google_profile_models import PersonGoogleProfile
    from ac_platform.identity.models import EmailChallenge, EmailChallengeKind, Person
    from ac_platform.identity.password_auth import PasswordIdentityService, decrypt_challenge_token
    from ac_platform.tenancy.models import Membership
    from scripts.ci.authorization_fixtures import PEOPLE

    for name in PEOPLE:
        db.add(
            PersonGoogleProfile(
                person_id=person_id(name),
                given_name=name.title(),
                photo_jpeg=b"\xff\xd8\xff\xe0gate-photo\xff\xd9",
                photo_fetched_at=NOW,
                claims_updated_at=NOW,
            )
        )
    for world, tenant in ACADEMY_TENANTS.items():
        extra = stable_uuid(f"person:learner-two:{world}")
        db.add(Person(id=extra, email=f"learner-two-{world.replace('_', '-')}@example.test", email_verified_at=NOW))
        await db.flush()
        db.add(Membership(tenant_id=tenant, person_id=extra, role="learner"))
        resources[world]["learner_two_person_id"] = extra
    await db.flush()
    secret = resources["_secrets"]["email_challenge_secret"]
    identity = PasswordIdentityService(db, token_secret=secret)
    registration = await identity.register(
        email="password-fixture@example.test",
        first_name="Password Fixture",
        whatsapp_number="+15550100009",
        password="Gate-Fixture-Password-2026!",
        consent_version="2026-01",
        now=NOW,
    )
    verification = await db.get(EmailChallenge, registration.challenge.challenge_id)
    reset = await identity.begin_reset(email="learner@example.test", now=NOW)
    reset_row = await db.get(EmailChallenge, reset.challenge_id) if reset else None
    for world in ACADEMY_TENANTS:
        resources[world]["verification_token"] = decrypt_challenge_token(
            secret, verification.encrypted_token, kind=EmailChallengeKind.VERIFICATION, person_id=verification.person_id
        )
        if reset_row is not None:
            resources[world]["reset_token"] = decrypt_challenge_token(
                secret, reset_row.encrypted_token, kind=EmailChallengeKind.PASSWORD_RESET, person_id=reset_row.person_id
            )


async def seed_synthetic(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    from ac_platform.conversation_intelligence.synthetic_import_models import (
        ConversationSandboxOrganisation,
        ConversationSyntheticRecord,
    )

    for world, tenant in ORGANISATION_TENANTS.items():
        owner = "owner" if world == "organisation" else "foreign_owner"
        db.add(
            ConversationSandboxOrganisation(
                tenant_id=tenant,
                approved_by_person_id=person_id(owner),
                approval_reference="authorization-gate",
                created_at=NOW,
            )
        )
        await db.flush()
        db.add(
            ConversationSyntheticRecord(
                tenant_id=tenant,
                kind="call",
                synthetic_key="syn-gate-biz-call-1",
                revision=1,
                business_id="syn-gate-biz",
                imported_by_person_id=person_id(owner),
                payload_sha256=_hex(f"synthetic:{world}")[:64],
                payload={"call_id": "syn-gate-biz-call-1", "business_id": "syn-gate-biz"},
                occurred_at=NOW,
                imported_at=NOW,
            )
        )
        resources[world]["call_id"] = "syn-gate-biz-call-1"
    await db.flush()


async def seed_practice(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    """Issue one attempt through the real engine; its focus run stays open."""

    from ac_platform.kernel.authz import ActorContext
    from ac_platform.practice.application import PracticeApplication
    from ac_platform.practice.focus_models import PracticeFocusRun

    for world, tenant, learner, session in (
        ("academy", ACADEMY_TENANT, "learner", "learner@academy"),
    ):
        engine = PracticeApplication(
            db, academy_tenant_id=tenant, environment="test", preview_enabled=True, clock=lambda: NOW
        )
        actor = ActorContext(person_id(learner), session_id(session), tenant)
        issued = await engine.issue(actor, set_id="india-daily-english", key="gate-practice-attempt")
        attempt_id = UUID(str(issued["attempt"]["id"] if "attempt" in issued else issued["id"]))
        run_id = stable_uuid(f"focus-run:{world}")
        db.add(
            PracticeFocusRun(
                id=run_id,
                tenant_id=tenant,
                person_id=person_id(learner),
                attempt_id=attempt_id,
                state="running",
                started_at=NOW,
                exit_cost=0,
                completion_restore=0,
            )
        )
        await db.flush()
        resources[world].update(attempt_id=attempt_id, focus_run_id=run_id)
        _person_resources(resources, learner).update(attempt_id=attempt_id, focus_run_id=run_id)


async def seed_billing(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    from ac_platform.billing.models import BillingAccount

    from ac_platform.billing.invoice_models import BillingCreditNote, BillingInvoice
    from ac_platform.billing.order_models import (
        BillingOrder,
        BillingPaymentEvent,
        BillingRefundEvent,
        BillingSubscription,
    )

    for world, tenant in ORGANISATION_TENANTS.items():
        owner = "owner" if world == "organisation" else "foreign_owner"
        ids = {key: stable_uuid(f"billing-{key}:{world}") for key in ("account", "subscription", "order", "payment", "refund", "invoice", "credit_note")}
        db.add(BillingAccount(id=ids["account"], tenant_id=tenant, person_id=None, kind="organisation", created_at=NOW))
        await db.flush()
        money = {"amount_minor": 100_000, "currency": "INR", "gst_inclusive": True}
        db.add(
            BillingSubscription(
                id=ids["subscription"],
                account_id=ids["account"],
                mode="test",
                provider="fake",
                plan_key="gate_team",
                plan_name="Gate team",
                plan_revision=1,
                interval="month",
                seats=5,
                included_minutes=600,
                renewal_needs_customer_approval=False,
                created_by_person_id=person_id(owner),
                created_at=NOW,
                **money,
            )
        )
        await db.flush()
        db.add(
            BillingOrder(
                id=ids["order"],
                account_id=ids["account"],
                kind="subscription",
                mode="test",
                provider="fake",
                order_ref=f"gate-{world[:12]}",
                subscription_id=ids["subscription"],
                plan_key="gate_team",
                plan_name="Gate team",
                plan_revision=1,
                interval="month",
                seats=5,
                minutes=600,
                created_by_person_id=person_id(owner),
                created_at=NOW,
                expires_at=NOW + timedelta(days=3650),
                **money,
            )
        )
        await db.flush()
        db.add(
            BillingPaymentEvent(
                id=ids["payment"],
                provider="fake",
                provider_event_id=f"gate-payment-{world}",
                kind="payment.captured",
                source="webhook",
                order_id=ids["order"],
                payment_ref=f"pay-gate-{world[:8]}",
                amount_minor=100_000,
                currency="INR",
                state="completed",
            )
        )
        await db.flush()
        tax = {"currency": "INR", "taxable_minor": 84_746, "cgst_minor": 7_627, "sgst_minor": 7_627, "igst_minor": 0, "total_minor": 100_000, "place_of_supply": "27", "details": {}, "created_at": NOW}
        db.add(
            BillingInvoice(
                id=ids["invoice"],
                account_id=ids["account"],
                financial_year="2025-26",
                sequence=1 if world == "organisation" else 2,
                number=f"GATE-INV-{1 if world == 'organisation' else 2}",
                order_id=ids["order"],
                payment_event_id=ids["payment"],
                provider="fake",
                payment_ref=f"pay-gate-{world[:8]}",
                **tax,
            )
        )
        db.add(
            BillingRefundEvent(
                id=ids["refund"],
                order_id=ids["order"],
                payment_ref=f"pay-gate-{world[:8]}",
                state="refunded",
                amount_minor=100_000,
                currency="INR",
                reason="Authorization gate fixture refund",
                actor_type="person",
                actor_person_id=person_id(owner),
                payment_event_id=ids["payment"],
            )
        )
        await db.flush()
        db.add(
            BillingCreditNote(
                id=ids["credit_note"],
                account_id=ids["account"],
                financial_year="2025-26",
                sequence=1 if world == "organisation" else 2,
                number=f"GATE-CN-{1 if world == 'organisation' else 2}",
                invoice_id=ids["invoice"],
                refund_event_id=ids["refund"],
                refund_ref=f"rfnd-gate-{world[:8]}",
                **tax,
            )
        )
        await db.flush()
        resources[world].update(
            account_id=ids["account"],
            subscription_id=ids["subscription"],
            order_id=ids["order"],
            payment_id=ids["payment"],
            invoice_id=ids["invoice"],
            credit_note_id=ids["credit_note"],
        )


async def seed_studio_uploads(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    from ac_platform.media.models import StudioVideoUpload

    for world, tenant in ACADEMY_TENANTS.items():
        upload_id = stable_uuid(f"studio-upload:{world}")
        db.add(StudioVideoUpload(upload_id=upload_id, tenant_id=tenant, program_id=resources[world]["program_id"], created_at=NOW))
        resources[world]["studio_upload_id"] = upload_id
    await db.flush()


async def seed_resources(db: Any, resources: dict[str, dict[str, Any]]) -> None:
    await seed_sales_xray(db, resources)
    await seed_media(db, resources)
    await seed_community(db, resources)
    await seed_organisation(db, resources)
    await seed_learning(db, resources)
    await seed_people_extras(db, resources)
    await seed_synthetic(db, resources)
    await seed_practice(db, resources)
    await seed_studio_uploads(db, resources)
    await seed_billing(db, resources)
    from ac_platform.app_updates.catalogue import CURRENT_ARTIFACT_RELEASES

    releases = CURRENT_ARTIFACT_RELEASES.available(NOW + timedelta(days=3650))
    for world in ("academy", "foreign_academy", "organisation", "foreign_organisation"):
        resources[world]["release_id"] = releases[0].id if releases else "none"
        resources[world]["set_id"] = "india-daily-english"
        resources[world]["kind"] = "call"
        resources[world]["provider"] = "fake"
        resources[world]["cursor"] = "0"
        resources[world]["revision"] = _hex("coaching-revision")[:64]
        resources[world]["topic_id"] = "gate-topic"
        resources[world]["review_id"] = stable_uuid("coaching-review")
