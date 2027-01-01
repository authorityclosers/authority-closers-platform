"""Run the HTTP suites with a separate learner tenant on a disposable database.

    python -m tests.company_workspaces leads

The default pytest run keeps the original fixtures. Explicit two-mode cases keep
their own parameters here as well. Each group runs whole modules.
"""

import argparse
from collections.abc import Iterator
from pathlib import Path

import pytest

# These suites register their own organisation and set up the team's roles.
TEAMS = {
    "leads": "lead_* leads_* leakage_* response_ladder* revenue_targets one_sale",
    "messages": """
        ai_memory ai_practice ai_repl* ai_writes* ai_worker_admission whatsapp_*
        integrations* money_* plivo_calls company_profile pulse_link
    """,
    "calls": """
        accounts_before_log api_recording_upload app_call_uploads auto_analysis_consent
        call_ai_http call_commitments_http call_data_http call_voicemail_truth capture_*
        company_call_pipeline founders_brain_* intake_spool missing_recordings
        recording_capture starts_beside_ai_steps upload_* waiting_person
        ask_*_practice early_transcript_http sandbox_coaching team_coaching
        *_data_change play_review_seed ac_test_data_delete sandbox_feed *_sales_import
        backfill_meta_campaign_attribution repair_import_answers synthetic_import
    """,
}

# Standalone account suites need the organisation and seller seeded as well.
ACCOUNTS = """
    conversation_account_library conversation_canary_visibility conversation_capture_source
    conversation_learner_plan_errors conversation_library_* conversation_local_retry
    conversation_processing_plan_profile_hold_view conversation_recording_uploads
    conversation_report_saves conversation_reporting_pipeline conversation_retry_http
    conversation_submission_* c2_outcome_reconciliation named_provider_stage_tester
    one_pass_http partial_results_http phone_audio_http stage_supplement
    prospect_*_safety prospect_fields prospect_library prospect_report_context
    ai_release2_features ask_*_chat ask_*_guidance call_coaching coaching_media
    coaching_speed founders_brain sales_xray_call_workspace sales_xray_ask_*
    feedback bug_reports bug_reporter_advanced bug_admin_tools ai_spend_http sales_xray_testers
    prospect_confirmation prospect_detected prospect_profile_edit prospect_tags
    coaching coaching_sharing call_outcomes
"""

PAIRED = [
    "tests/http/test_native_devices.py",
    "tests/unit/http/test_cross_app_handoff.py",
    "tests/unit/http/test_native_signin.py",
    "tests/unit/http/test_company_app.py",
    "tests/unit/http/test_learner_workspace.py",
    "tests/unit/http/test_auth_routes.py::"
    "test_google_login_selects_only_existing_public_learner_context",
    "tests/unit/http/test_company_sign_in.py",
    "tests/unit/http/test_conversation_learner_acquisition.py",
]


def suites(group: str) -> list[str]:
    patterns = ACCOUNTS if group == "accounts" else TEAMS[group]
    paths: set[str] = set()
    for pattern in patterns.split():
        matches = list(Path("tests/database").glob(f"test_{pattern}_postgresql.py"))
        if not matches:
            raise ValueError(f"No modules for {pattern}")
        paths.update(str(path) for path in matches if "_migration_" not in path.name)
    if group == "calls":
        paths = {
            path for path in paths if not Path(path).name.startswith(("test_lead_", "test_leads_"))
        }
    if group == "accounts":
        paths.update(
            (
                "tests/integration/test_me_plan_usage_postgresql.py",
                "tests/unit/http/test_conversation_speaker_map.py",
            )
        )
    return sorted(paths) + (PAIRED if group == "calls" else [])


class CompanyWorkspaces:
    def __init__(self, group: str) -> None:
        self.group = group

    def pytest_configure(self, config: pytest.Config) -> None:
        config.addinivalue_line("markers", "company_workspace: company and learner HTTP suites")

    @pytest.hookimpl(tryfirst=True)
    def pytest_collection_modifyitems(self, items: list[pytest.Item]) -> None:
        for item in items:
            item.add_marker(pytest.mark.company_workspace)

    @pytest.fixture(autouse=True)
    def company_workspace(self, request: pytest.FixtureRequest) -> Iterator[None]:
        from tests.database.test_conversation_submission_http_postgresql import COMPANY_FIXTURE

        assert request.node.get_closest_marker("company_workspace")
        registers_team = request.node.originalname in {
            "test_confirmation_denies_foreign_calls_prospects_and_unsafe_admission",
            "test_team_customer_reads_and_explicit_links_preserve_source_and_person_locks",
            "test_share_reaches_admins_only_and_revocation_is_immediate",
            "test_organisation_admins_read_a_teammates_outcome_read_only",
        }
        if request.node.originalname == "test_coaching_own_report_withholding_and_revocation":
            registers_team = request.node.callspec.params["organisation"]
        seller = (self.group == "accounts" and not registers_team) or (
            request.module.__name__.endswith(".test_upload_receives_first_postgresql")
            and request.node.originalname
            not in {
                "test_a_seller_sends_a_call_beside_each_part_of_their_other_calls_ai_step",
                "test_the_second_copy_of_a_call_waits_for_that_calls_ai_step_alone",
            }
        )
        token = COMPANY_FIXTURE.set("seller" if seller else "team")
        try:
            yield
        finally:
            COMPANY_FIXTURE.reset(token)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("group", choices=[*TEAMS, "accounts"])
    options, args = parser.parse_known_args()
    selected = suites(options.group)
    raise SystemExit(
        pytest.main(
            ["-m", "company_workspace", *selected, *args],
            plugins=[CompanyWorkspaces(options.group)],
        )
    )
