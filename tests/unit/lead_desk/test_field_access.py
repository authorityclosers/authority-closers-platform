"""Synthetic, independent role/scope/purpose acceptance for the policy contract."""

from dataclasses import replace
from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID

import pytest

from ac_platform.lead_desk.field_access import (
    POLICY_VERSION,
    Action,
    ActorFacts,
    Denial,
    LeadAccessDenied,
    LeadFacts,
    Purpose,
    decide,
    project,
    project_page,
    require_action,
    require_fields,
    require_query_fields,
)

TENANT = UUID(int=101)
OTHER_TENANT = UUID(int=102)
PERSON = UUID(int=201)
OTHER_PERSON = UUID(int=202)
LEAD_ID = UUID(int=301)
ACTOR = ActorFacts(
    person_id=PERSON,
    tenant_id=TENANT,
    session_id=UUID(int=401),
    membership_person_id=PERSON,
    membership_tenant_id=TENANT,
    membership_role="member",
    person_active=True,
    session_active=True,
    membership_active=True,
    pii_permitted=True,
)
LEAD = LeadFacts(LEAD_ID, TENANT, PERSON, OTHER_PERSON)
VALUES: dict[str, object] = {
    "lead_id": LEAD_ID,
    "revision": 2,
    "name": "Sample Person",
    "phone": "+12025550101",
    "phone_last4": "0101",
    "email": "sample@example.invalid",
    "stage": "follow_up",
    "owner_person_id": OTHER_PERSON,  # canonical scope overrides this projection hint
    "owner_name": "Sample Seller",
    "owner_reason": "A private handoff reason",
    "next_action_note": "A private follow-up note",
    "next_action_at": datetime(2026, 12, 7, tzinfo=UTC),
    "won_amount": Decimal("120.50"),
    "payload": {"private": "raw source"},
    "source_ref": "upstream-private-ref",
    "fields": [{"value": "unreviewed typed data"}],
    "events": [{"body": "private event"}],
    "provider_token": "synthetic-never-forward",
    "future_pii": "unknown-column",
    "allowed_actions": ["assign", "export_full"],
}


@pytest.mark.parametrize(
    ("role", "basic", "full", "edit", "assign", "call"),
    [
        ("owner", True, True, True, True, True),
        ("admin", True, True, True, True, True),
        ("manager", True, False, True, True, True),
        ("member", True, False, True, False, True),
        ("viewer", False, False, False, False, False),
    ],
)
def test_existing_role_action_matrix(
    role: str, basic: bool, full: bool, edit: bool, assign: bool, call: bool
) -> None:
    actor = replace(ACTOR, membership_role=role)
    decision = decide(actor, LEAD)
    assert decision.permitted
    for action, expected in [
        (Action.VIEW, True),
        (Action.VIEW_PII, True),
        (Action.EXPORT_BASIC, basic),
        (Action.EXPORT_FULL, full),
        (Action.EDIT, edit),
        (Action.ASSIGN, assign),
        (Action.CALL, call),
        (Action.MESSAGE, call),
    ]:
        assert (action in decision.allowed_actions) is expected
        if expected:
            require_action(actor, LEAD, action)
        else:
            with pytest.raises(LeadAccessDenied):
                require_action(actor, LEAD, action)


@pytest.mark.parametrize("role", ["finance", "learner", "support", "agent", "", None])
def test_unrecognised_or_non_lead_roles_never_gain_access(role: str | None) -> None:
    result = decide(replace(ACTOR, membership_role=role), LEAD)
    assert result.denial == Denial.ROLE_DENIED
    assert not result.allowed_fields and not result.allowed_actions


@pytest.mark.parametrize("role", ["owner", "admin", "manager", "member", "viewer"])
@pytest.mark.parametrize("inactive", ["person_active", "session_active", "membership_active"])
def test_disabled_person_session_or_membership_denies_even_owner(role: str, inactive: str) -> None:
    actor = replace(ACTOR, membership_role=role, **{inactive: False})
    assert not decide(actor, LEAD).permitted
    with pytest.raises(LeadAccessDenied, match=r"^This lead is unavailable\.$"):
        project(actor, LEAD, VALUES)


def test_omitted_activity_facts_deny_and_logout_removes_access() -> None:
    minimal = ActorFacts(PERSON, TENANT, None, PERSON, TENANT, "owner")
    assert not decide(minimal, LEAD).permitted
    assert decide(replace(ACTOR, session_id=None), LEAD).denial == Denial.ACTOR_INACTIVE


@pytest.mark.parametrize("role", ["owner", "admin", "manager", "member", "viewer"])
def test_foreign_tenant_is_denied_despite_correct_ownership(role: str) -> None:
    actor = replace(ACTOR, membership_role=role)
    foreign = replace(LEAD, tenant_id=OTHER_TENANT)
    assert decide(actor, foreign).denial == Denial.TENANT_MISMATCH
    with pytest.raises(LeadAccessDenied):
        project(actor, foreign, VALUES)


@pytest.mark.parametrize(
    "actor",
    [
        replace(ACTOR, tenant_id=None),
        replace(ACTOR, membership_person_id=OTHER_PERSON),
        replace(ACTOR, membership_tenant_id=OTHER_TENANT),
        replace(ACTOR, membership_person_id=None),
        replace(ACTOR, membership_tenant_id=None),
    ],
)
def test_membership_must_bind_both_actor_and_selected_tenant(actor: ActorFacts) -> None:
    result = decide(actor, LEAD)
    assert result.denial == Denial.MEMBERSHIP_MISMATCH
    assert not result.allowed_fields and not result.allowed_actions


@pytest.mark.parametrize("role", ["owner", "admin", "manager", "viewer"])
def test_team_roles_can_read_other_owners_without_changing_viewer_role(role: str) -> None:
    actor = replace(ACTOR, membership_role=role)
    assert decide(actor, replace(LEAD, owner_person_id=OTHER_PERSON)).permitted
    assert decide(actor, replace(LEAD, owner_person_id=None)).permitted


def test_member_record_scope_includes_only_owned_and_self_created_unassigned() -> None:
    assert decide(ACTOR, LEAD).permitted
    assert not decide(ACTOR, replace(LEAD, owner_person_id=OTHER_PERSON)).permitted
    unassigned = replace(LEAD, owner_person_id=None, created_by_person_id=PERSON)
    assert decide(ACTOR, unassigned).permitted
    assert Action.EDIT not in decide(ACTOR, unassigned).allowed_actions
    assert Action.ASSIGN not in decide(ACTOR, unassigned).allowed_actions
    assert not decide(ACTOR, replace(unassigned, created_by_person_id=OTHER_PERSON)).permitted
    # Creating the lead does not let a seller read it after another seller takes it.
    assert not decide(ACTOR, replace(unassigned, owner_person_id=OTHER_PERSON)).permitted


@pytest.mark.parametrize("role", ["owner", "admin", "manager", "member", "viewer"])
def test_binned_record_is_unavailable_on_the_normal_lead_surface(role: str) -> None:
    result = decide(replace(ACTOR, membership_role=role), replace(LEAD, binned=True))
    assert result.denial == Denial.RECORD_DENIED


@pytest.mark.parametrize("role", ["owner", "admin", "manager", "member", "viewer"])
def test_view_projection_is_explicit_and_unknown_or_nested_fields_are_absent(role: str) -> None:
    result = project(replace(ACTOR, membership_role=role), LEAD, VALUES)
    assert dict(result.fields) == {
        "lead_id": LEAD_ID,
        "revision": 2,
        "name": "Sample Person",
        "phone": "+12025550101",
        "phone_last4": "0101",
        "email": "sample@example.invalid",
        "stage": "follow_up",
        "owner_person_id": PERSON,
        "owner_name": "Sample Seller",
        "owner_reason": "A private handoff reason",
        "next_action_note": "A private follow-up note",
        "next_action_at": datetime(2026, 12, 7, tzinfo=UTC),
        "won_amount": Decimal("120.50"),
    }
    assert result.policy_version == POLICY_VERSION
    assert result.allowed_actions == tuple(sorted(result.allowed_actions))
    assert VALUES["owner_person_id"] == OTHER_PERSON  # input was not rewritten


@pytest.mark.parametrize("role", ["owner", "admin", "manager", "member"])
def test_basic_export_has_no_contact_identifiers_free_text_or_staff_ids(role: str) -> None:
    result = project(
        replace(ACTOR, membership_role=role), LEAD, VALUES, purpose=Purpose.EXPORT_BASIC
    )
    assert dict(result.fields) == {
        "lead_id": LEAD_ID,
        "revision": 2,
        "stage": "follow_up",
        "next_action_at": datetime(2026, 12, 7, tzinfo=UTC),
        "won_amount": Decimal("120.50"),
    }


@pytest.mark.parametrize("role", ["owner", "admin"])
def test_full_export_is_explicit_and_still_never_contains_raw_payloads(role: str) -> None:
    result = project(
        replace(ACTOR, membership_role=role), LEAD, VALUES, purpose=Purpose.EXPORT_FULL
    )
    assert result.fields["phone"] == VALUES["phone"]
    assert "payload" not in result.fields
    assert "source_ref" not in result.fields
    assert "provider_token" not in result.fields


@pytest.mark.parametrize(
    ("role", "purpose"),
    [
        ("member", Purpose.EXPORT_FULL),
        ("manager", Purpose.EXPORT_FULL),
        ("viewer", Purpose.EXPORT_FULL),
        ("viewer", Purpose.EXPORT_BASIC),
        ("owner", "EXPORT_FULL"),
        ("owner", "reveal"),
        ("owner", "unknown"),
    ],
)
def test_unauthorised_or_unknown_purpose_is_not_downgraded(role: str, purpose: str) -> None:
    actor = replace(ACTOR, membership_role=role)
    assert decide(actor, LEAD, purpose).denial == Denial.PURPOSE_DENIED
    with pytest.raises(LeadAccessDenied):
        project(actor, LEAD, VALUES, purpose=purpose)


def test_viewer_cannot_use_direct_write_commands_even_when_it_owns_the_lead() -> None:
    actor = replace(ACTOR, membership_role="viewer")
    assert project(actor, LEAD, VALUES).allowed_actions == ("view", "view_pii")
    for action in ("call", "message", "edit", "assign", "export_basic", "export_full", "delete"):
        with pytest.raises(LeadAccessDenied):
            require_action(actor, LEAD, action)


def test_action_checks_recheck_revoke_and_ownership_instead_of_reusing_view_decision() -> None:
    assert decide(ACTOR, LEAD).permitted
    for actor, lead in [
        (replace(ACTOR, membership_active=False), LEAD),
        (replace(ACTOR, membership_role="viewer"), LEAD),
        (ACTOR, replace(LEAD, owner_person_id=OTHER_PERSON)),
    ]:
        with pytest.raises(LeadAccessDenied):
            require_action(actor, lead, "call")


@pytest.mark.parametrize("lead_id", [None, OTHER_PERSON, str(LEAD_ID)])
def test_missing_mismatched_or_string_record_binding_denies(lead_id: object) -> None:
    with pytest.raises(LeadAccessDenied):
        project(ACTOR, LEAD, {**VALUES, "lead_id": lead_id})


def test_structured_values_cannot_smuggle_nested_fields_through_a_known_key() -> None:
    result = project(ACTOR, LEAD, {**VALUES, "name": {"provider_token": "synthetic"}})
    assert "name" not in result.fields
    assert "provider_token" not in repr(result.fields)


def test_pages_do_not_silently_filter_out_denied_rows_and_leak_partial_counts() -> None:
    foreign = replace(LEAD, lead_id=UUID(int=302), tenant_id=OTHER_TENANT)
    rows = [(LEAD, VALUES), (foreign, {**VALUES, "lead_id": foreign.lead_id})]
    with pytest.raises(LeadAccessDenied):
        project_page(ACTOR, rows)
    assert len(project_page(ACTOR, [(LEAD, VALUES)])) == 1


def test_column_and_filter_guard_runs_before_queries_and_has_safe_uniform_errors() -> None:
    require_fields(ACTOR, LEAD, ["stage", "next_action_at"], purpose=Purpose.EXPORT_BASIC)
    attempts = [
        (ACTOR, LEAD, ["phone"], Purpose.EXPORT_BASIC),
        (ACTOR, LEAD, ["provider_token"], Purpose.VIEW),
        (replace(ACTOR, membership_active=False), LEAD, [], Purpose.VIEW),
        (replace(ACTOR, membership_role="viewer"), LEAD, [], Purpose.EXPORT_BASIC),
        (ACTOR, replace(LEAD, tenant_id=OTHER_TENANT), [], Purpose.VIEW),
    ]
    for actor, lead, columns, purpose in attempts:
        with pytest.raises(LeadAccessDenied) as caught:
            require_fields(actor, lead, columns, purpose=purpose)
        assert str(caught.value) == "This lead is unavailable."
        assert caught.value.args == ("This lead is unavailable.",)


def test_projection_is_immutable_and_empty_columns_do_not_unlock_scope() -> None:
    result = project(ACTOR, LEAD, VALUES)
    with pytest.raises(TypeError):
        result.fields["payload"] = "synthetic"  # type: ignore[index]
    with pytest.raises(LeadAccessDenied):
        require_fields(replace(ACTOR, person_active=False), LEAD, [])


@pytest.mark.parametrize("role", ["owner", "admin", "manager", "member", "viewer"])
def test_masked_field_permission_is_separate_from_role_and_record_access(role: str) -> None:
    actor = replace(ACTOR, membership_role=role, pii_permitted=False)
    result = project(actor, LEAD, VALUES)
    assert dict(result.fields) == {
        "lead_id": LEAD_ID,
        "revision": 2,
        "stage": "follow_up",
        "next_action_at": datetime(2026, 12, 7, tzinfo=UTC),
        "won_amount": Decimal("120.50"),
    }
    assert Action.VIEW_PII not in result.allowed_actions
    assert Action.CALL not in result.allowed_actions
    assert Action.MESSAGE not in result.allowed_actions
    assert Action.EXPORT_FULL not in result.allowed_actions
    with pytest.raises(LeadAccessDenied):
        project(actor, LEAD, VALUES, purpose=Purpose.EXPORT_FULL)
    with pytest.raises(LeadAccessDenied):
        require_fields(actor, LEAD, ["phone"])
    for action in (Action.CALL, Action.MESSAGE):
        with pytest.raises(LeadAccessDenied):
            require_action(actor, LEAD, action)


@pytest.mark.parametrize(
    "actor",
    [
        replace(ACTOR, session_active=False),
        replace(ACTOR, membership_role="finance"),
        replace(ACTOR, membership_tenant_id=OTHER_TENANT),
    ],
)
def test_empty_pages_still_require_an_active_authorised_actor(actor: ActorFacts) -> None:
    with pytest.raises(LeadAccessDenied):
        project_page(actor, [])
    assert project_page(ACTOR, []) == ()


def test_empty_pages_do_not_bypass_export_permission() -> None:
    with pytest.raises(LeadAccessDenied):
        project_page(replace(ACTOR, membership_role="viewer"), [], purpose=Purpose.EXPORT_BASIC)
    with pytest.raises(LeadAccessDenied):
        project_page(ACTOR, [], purpose=Purpose.EXPORT_FULL)


@pytest.mark.parametrize(
    ("role", "team"),
    [("owner", True), ("admin", True), ("manager", True), ("member", False), ("viewer", True)],
)
def test_list_query_contract_has_the_same_tenant_field_and_record_scope(
    role: str, team: bool
) -> None:
    actor = replace(ACTOR, membership_role=role)
    query = require_query_fields(actor, ["stage"])
    assert query.tenant_id == TENANT
    assert query.person_id == PERSON
    assert query.team_visible is team
    assert query.allowed_fields == decide(actor, LEAD).allowed_fields
    # The pre-query plan never authorizes this exact foreign-tenant record.
    assert not decide(actor, replace(LEAD, tenant_id=OTHER_TENANT)).permitted


def test_denied_list_filters_and_counts_need_no_preloaded_record_to_refuse() -> None:
    for actor, fields, purpose in [
        (replace(ACTOR, pii_permitted=False), ["phone"], Purpose.VIEW),
        (ACTOR, ["phone"], Purpose.EXPORT_BASIC),
        (ACTOR, ["payload"], Purpose.VIEW),
        (replace(ACTOR, membership_role="viewer"), [], Purpose.EXPORT_BASIC),
        (replace(ACTOR, session_active=False), [], Purpose.VIEW),
        (replace(ACTOR, membership_tenant_id=OTHER_TENANT), [], Purpose.VIEW),
        (replace(ACTOR, membership_role="finance"), [], Purpose.VIEW),
        (ACTOR, [], "unknown"),
    ]:
        with pytest.raises(LeadAccessDenied) as caught:
            require_query_fields(actor, fields, purpose=purpose)
        assert str(caught.value) == "This lead is unavailable."


def test_verified_duplicate_history_is_a_direct_read_only_exception() -> None:
    lead = replace(LEAD, owner_person_id=OTHER_PERSON, worked_before_person_id=PERSON)
    assert project(ACTOR, lead, VALUES).allowed_actions == ("view", "view_pii")
    for action in (Action.CALL, Action.MESSAGE, Action.EDIT, Action.ASSIGN, Action.EXPORT_BASIC):
        with pytest.raises(LeadAccessDenied):
            require_action(ACTOR, lead, action)
    for purpose in (Purpose.EXPORT_BASIC, Purpose.EXPORT_FULL):
        with pytest.raises(LeadAccessDenied):
            project(ACTOR, lead, VALUES, purpose=purpose)
    # History does not widen ordinary list/count predicates.
    assert not require_query_fields(ACTOR, []).team_visible


def test_duplicate_history_evidence_must_match_actor_tenant_and_live_record() -> None:
    lead = replace(LEAD, owner_person_id=OTHER_PERSON, worked_before_person_id=PERSON)
    for denied_lead in (
        replace(lead, worked_before_person_id=OTHER_PERSON),
        replace(lead, tenant_id=OTHER_TENANT),
        replace(lead, binned=True),
        replace(lead, worked_before_person_id=None),
    ):
        with pytest.raises(LeadAccessDenied):
            project(ACTOR, denied_lead, VALUES)
    with pytest.raises(LeadAccessDenied):
        project(replace(ACTOR, membership_active=False), lead, VALUES)
