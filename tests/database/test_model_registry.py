from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import UniqueConstraint, create_engine, insert, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ac_platform.conversation_intelligence.guest_models import ConversationGuestSubmission
from ac_platform.db.models import model_metadata


def test_g1_model_registry_contains_every_migrated_table() -> None:
    expected = {
        "companion_devices",
        "companion_pairings",
        "companion_refresh_families",
        "companion_credentials",
        "persons",
        "coaching_share_revisions",
        "coaching_feedback",
        "coaching_learner_context",
        "password_credentials",
        "company_logins",
        "email_challenges",
        "email_login_codes",
        "sales_xray_profiles",
        "person_google_profiles",
        "reviewer_auth_challenges",
        "provider_identities",
        "sessions",
        "deletion_requests",
        "authentication_replays",
        "provider_authorization_transactions",
        "identity_command_idempotency",
        "tenants",
        "memberships",
        "organisations",
        "organisation_domain_settings",
        "organisation_invites",
        "organisation_seat_grants",
        "organisation_trial_claims",
        "billing_accounts",
        "billing_ledger_entries",
        "billing_credit_entries",
        "academy_public_profiles",
        "community_public_profiles",
        "academy_leaderboard_preferences",
        "app_update_read_receipts",
        "product_updates",
        "update_seen",
        "notifications",
        "capability_grants",
        "capability_revocations",
        "programs",
        "program_versions",
        "catalog_authoring_commands",
        "catalog_publish_commands",
        "modules",
        "module_prerequisites",
        "activities",
        "learner_version_pins",
        "enrollments",
        "command_idempotency",
        "enrollment_provenance",
        "entitlements",
        "activity_progress",
        "activity_drafts",
        "playback_sessions",
        "video_watch_intervals",
        "learning_evidence",
        "evidence_submissions",
        "evidence_corrections",
        "learning_progress_projections",
        "completion_snapshots",
        "course_completion_certificates",
        "certificate_events",
        "outbox_events",
        "jobs",
        "knowledge_chunk_acl",
        "knowledge_chunks",
        "knowledge_source_versions",
        "knowledge_sources",
        "knowledge_version_purposes",
        "provider_inbox",
        "audit_events",
        "learning_command_idempotency",
        "enrollment_eligibility_facts",
        "certificate_command_idempotency",
        "operations_recovery_state",
        "audit_chain_heads",
        "media_assets",
        "media_versions",
        "media_upload_intents",
        "studio_video_uploads",
        "media_renditions",
        "media_caption_tracks",
        "media_playback_grants",
        "media_resume_states",
        "media_webhook_inbox",
        "media_quota_usage",
        "activity_media_bindings",
        "learning_plan_items",
        "learning_next_action_projections",
        "analytics_events",
        "practice_profiles",
        "practice_set_versions",
        "practice_attempts",
        "practice_responses",
        "practice_feedback_acks",
        "practice_participations",
        "practice_reward_claims",
        "practice_ledger_entries",
        "practice_commands",
        "practice_focus_runs",
        "practice_focus_events",
        "conversation_permissions",
        "conversation_recordings",
        "conversation_source_objects",
        "conversation_source_references",
        "conversation_runs",
        "conversation_checkpoints",
        "conversation_minute_accounts",
        "conversation_budget_accounts",
        "conversation_quotes",
        "conversation_commands",
        "conversation_quote_acceptances",
        "conversation_reviews",
        "conversation_review_cursors",
        "conversation_review_assignments",
        "conversation_review_revocations",
        "conversation_review_feedback",
        "conversation_review_invitations",
        "conversation_review_invitation_revocations",
        "conversation_review_invitation_acceptances",
        "conversation_provider_configurations",
        "conversation_provider_activations",
        "conversation_report_drafts",
        "conversation_inference_tasks",
        "community_discovery_preferences",
        "community_connections",
        "community_connection_events",
        "community_blocks",
        "community_reports",
        "conversation_processing_plans",
        "conversation_plan_stage_authorizations",
        "conversation_processing_continuations",
        "conversation_execution_controls",
        "conversation_visitors",
        "conversation_visitor_claims",
        "conversation_acquisition_usage",
        "conversation_recording_imports",
        "conversation_recording_import_items",
        "conversation_sandbox_organisations",
        "conversation_synthetic_records",
        "conversation_review_labels",
        "conversation_insight_calls",
        "conversation_call_outcome_revisions",
        "conversation_pointer_reviews",
        "conversation_gold_reviewers",
        "conversation_gold_assignments",
        "conversation_gold_rows",
        "lead_email_oauth",
        "lead_email_mailboxes",
        "lead_email_templates",
        "lead_email_campaigns",
        "lead_email_subscriptions",
        "lead_email_messages",
        "lead_email_transitions",
        "lead_email_webhooks",
        "person_emails",
        "person_merges",
        "lead_desk_leads",
        "lead_desk_events",
        "lead_desk_reps",
        "lead_desk_availability",
        "lead_desk_sources",
        "lead_desk_settings",
        "lead_desk_devices",
        "lead_desk_meta_conversions",
        "lead_desk_meta_conversion_attempts",
        "lead_desk_whatsapp_numbers",
        "lead_desk_whatsapp_messages",
        "lead_desk_whatsapp_templates",
        "lead_desk_sla_breaches",
        "lead_desk_social_accounts",
        "lead_desk_social_messages",
        "lead_desk_ad_spend_days",
        "lead_desk_ai_replies",
        "lead_desk_ai_settings",
        "lead_desk_journey_versions",
        "lead_desk_conversions",
        "lead_desk_conversion_attempts",
        "lead_desk_pipelines",
        "lead_desk_meetings",
        "lead_desk_tasks",
        "lead_desk_task_reminders",
        "lead_desk_targets",
        "lead_desk_nudges",
        "lead_desk_digests",
        "lead_desk_duplicate_pairs",
        "lead_desk_duplicate_decisions",
        "lead_desk_merges",
        "integration_writes",
        "integration_lead_imports",
        "integration_lead_import_chunks",
        # Pulse (migration 0139).
        "person_pulse_profiles",
        "pulse_org_links",
        "pulse_org_members",
        "app_call_uploads",
        # Google Sheets and Drive (migration 0141).
        "lead_desk_google_connections",
        "lead_desk_sheet_rows",
        # Websites and their pages (migration 0145).
        "lead_desk_sites",
        "lead_desk_site_pages",
        "person_photos",
        "person_banners",
        "person_profile_details",
        "ai_feature_routes",
        "ai_provider_attempts",
        "ai_spend_settings",
        "analysis_pipeline_settings",
        "one_pass_runs",
        "conversation_brain4_reviews",
        "conversation_brain4_jobs",
        "call_ai_settings",
        "call_ai_decisions",
        "bug_reports",
        "bug_report_events",
        "feedback_responses",
        "bug_report_attachments",
        "bug_report_files",
        "bug_reporter_access",
        "lead_desk_deal_amounts",
        "lead_desk_revenue_targets",
        "sales_xray_tester_events",
        "conversation_report_saves",
        "sales_xray_ask_dipak_conversations",
        "sales_xray_ask_dipak_events",
        "sales_xray_ask_dipak_focus_events",
        "sales_xray_ask_dipak_call_checks",
        "sales_xray_ask_dipak_library_versions",
        "lead_desk_saved_views",
        "lead_desk_import_memory",
        "lead_desk_whatsapp_media",
        "lead_desk_whatsapp_campaigns",
        "lead_desk_whatsapp_campaign_leads",
        "lead_desk_whatsapp_campaign_messages",
        "lead_desk_tags",
        "lead_desk_lead_tags",
        "lead_desk_outreach_senders",
        "lead_desk_touches",
        "lead_desk_touch_replies",
        "lead_desk_touch_overrides",
        "bug_issues",
        "bug_issue_reports",
        "bug_issue_events",
        "fx_reference_rates",
        "metrics_pseudonym_keys",
        "lead_desk_chat_reads",
        "partner_webhook_endpoints",
        "partner_quote_facts",
        "partner_webhook_events",
        "partner_webhook_attempts",
        "call_data_settings",
        "call_data_runs",
        "call_objects",
        "call_object_decisions",
        "integration_api_keys",
        "integration_secrets",
        "integration_oauth_clients",
        "integration_oauth_grants",
        "integration_oauth_codes",
        "integration_oauth_tokens",
        "conversation_report_settings_versions",
        "conversation_report_settings_events",
        "conversation_budget_settings",
        "review_pipelines",
        "review_verdicts",
        "admin_staff_keys",
        "admin_offer_versions",
        "economics_settings",
        "partner_handover_recipients",
        "partner_lead_events",
        "partner_lead_attempts",
        "conversation_report_minute_events",
        "conversation_canary_submissions",
        "conversation_sensitive_segment_marks",
        "conversation_acquisition_settlements",
        "conversation_call_metrics",
        "conversation_processing_principals",
        "conversation_processing_leases",
        "conversation_guest_submissions",
        "conversation_analysis_settings",
        "conversation_provider_lane_state",
        "conversation_retained_c5_versions",
        "conversation_submission_label_revisions",
        "conversation_speaker_map_revisions",
        "conversation_prospects",
        "conversation_prospect_memberships",
        "conversation_prospect_field_revisions",
        "billing_provider_settings",
        "billing_orders",
        "billing_order_events",
        "billing_payment_events",
        "billing_command_idempotency",
        "billing_subscriptions",
        "billing_subscription_events",
        "billing_periods",
        "billing_refund_events",
        "billing_invoice_counters",
        "billing_buyer_tax_details",
        "billing_invoices",
        "billing_credit_notes",
        "plans",
        "plan_price_changes",
    }

    assert set(model_metadata().tables) == expected


@pytest.mark.parametrize(
    "table_name,column",
    [
        ("companion_pairings", "code_sha256"),
        ("companion_pairings", "poll_secret_sha256"),
        ("companion_credentials", "token_sha256"),
    ],
)
def test_sqlite_registry_creation_keeps_hash_length_checks(table_name: str, column: str) -> None:
    engine = create_engine("sqlite:///:memory:")
    try:
        metadata = model_metadata()
        metadata.create_all(engine)
        table = metadata.tables[table_name]
        now = datetime.now(UTC)
        values = {"id": uuid4(), "created_at": now, "expires_at": now}
        if table_name == "companion_pairings":
            values.update(
                name="Synthetic",
                platform="ios",
                state="pending",
                code_sha256="a" * 64,
                poll_secret_sha256="b" * 64,
            )
        else:
            values.update(family_id=uuid4(), kind="access", token_sha256="c" * 64)
        with engine.begin() as db, pytest.raises(IntegrityError, match="hash_length"):
            db.execute(insert(table).values(**(values | {column: "short"})))
    finally:
        engine.dispose()


@pytest.mark.parametrize("capture_source", [None, "chrome_tab"])
def test_submission_capture_source_round_trips_through_orm(capture_source: str | None) -> None:
    engine = create_engine("sqlite:///:memory:")
    try:
        model_metadata().create_all(engine)
        with Session(engine) as db:
            submission = ConversationGuestSubmission(
                tenant_id=uuid4(),
                submission_id=uuid4(),
                person_id=uuid4(),
                recording_id=uuid4(),
                processing_lease_id=uuid4(),
                usage_id=uuid4(),
                source_sha256="d" * 64,
                created_at=datetime.now(UTC),
                capture_source=capture_source,
            )
            db.add(submission)
            db.commit()
            db.expunge_all()
            stored = db.scalars(select(ConversationGuestSubmission)).one()
            assert stored.capture_source == capture_source
            with pytest.raises(IntegrityError, match="capture_source"), db.begin_nested():
                stored.capture_source = "inferred"
                db.flush()
    finally:
        engine.dispose()


def test_media_caption_supersession_target_is_uniquely_addressable() -> None:
    table = model_metadata().tables["media_caption_tracks"]
    unique_columns = {
        tuple(column.name for column in constraint.columns)
        for constraint in table.constraints
        if isinstance(constraint, UniqueConstraint)
    }

    assert ("tenant_id", "version_id", "id") in unique_columns


def test_media_upload_intent_model_keeps_fail_closed_checks() -> None:
    table = model_metadata().tables["media_upload_intents"]
    check_names = {constraint.name for constraint in table.constraints}

    assert "ck_media_upload_intents_request_fingerprint_sha256" in check_names
    assert "ck_media_upload_intents_state_supported" in check_names


def test_academy_public_profile_migration_is_forward_only() -> None:
    migration = (
        Path(__file__).parents[2]
        / "db"
        / "migrations"
        / "versions"
        / "20260910_0027_academy_public_profiles.py"
    ).read_text(encoding="utf-8")

    downgrade = migration.split("def downgrade() -> None:", 1)[1]
    assert "raise RuntimeError" in downgrade
    assert "drop_table" not in downgrade


def test_global_community_identity_migration_is_forward_only_and_collision_safe() -> None:
    migration = (
        Path(__file__).parents[2]
        / "db"
        / "migrations"
        / "versions"
        / "20260910_0028_global_community_identity.py"
    ).read_text(encoding="utf-8")

    downgrade = migration.split("def downgrade() -> None:", 1)[1]
    assert "raise RuntimeError" in downgrade
    assert "drop_table" not in downgrade
    assert "count(DISTINCT username) > 1" in migration
    assert "count(DISTINCT person_id) > 1" in migration
    assert "No username was selected or renamed" in migration


def test_app_update_receipts_are_unique_append_only_and_forward_only() -> None:
    table = model_metadata().tables["app_update_read_receipts"]
    unique_columns = {
        tuple(column.name for column in constraint.columns)
        for constraint in table.constraints
        if isinstance(constraint, UniqueConstraint)
    }
    assert ("tenant_id", "person_id", "release_id") in unique_columns
    indexes = {
        (index.name, tuple(column.name for column in index.columns)) for index in table.indexes
    }
    assert (
        "ix_app_update_read_receipts_learner_read_at",
        ("tenant_id", "person_id", "read_at"),
    ) in indexes

    migration = (
        Path(__file__).parents[2]
        / "db"
        / "migrations"
        / "versions"
        / "20260910_0029_app_update_read_receipts.py"
    ).read_text(encoding="utf-8")
    downgrade = migration.split("def downgrade() -> None:", 1)[1]
    assert "raise RuntimeError" in downgrade
    assert "drop_table" not in downgrade
    assert "BEFORE UPDATE OR DELETE" in migration
    assert "app_update_read_receipts_append_only" in migration


def test_job_failure_detail_is_nullable_json_and_forward_only() -> None:
    column = model_metadata().tables["jobs"].columns["failure_detail"]
    assert column.nullable is True
    assert type(column.type).__name__ == "JSON"

    migration = (
        Path(__file__).parents[2]
        / "db"
        / "migrations"
        / "versions"
        / "20260930_0061_job_failure_detail.py"
    ).read_text(encoding="utf-8")
    assert 'down_revision = "20260930_0060"' in migration
    assert (
        'op.add_column("jobs", sa.Column("failure_detail", sa.JSON(), nullable=True))' in migration
    )
    downgrade = migration.split("def downgrade() -> None:", 1)[1]
    assert 'raise RuntimeError("forward-only")' in downgrade
    assert "drop_column" not in downgrade
