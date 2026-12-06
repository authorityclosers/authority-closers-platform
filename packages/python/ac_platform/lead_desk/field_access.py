"""Deny-first contract for built-in lead projections and actions.

This module has no HTTP/database side effects. Adapters must construct fresh facts
from the authenticated session, current person/membership and scoped lead query.
Never deserialize these facts from request JSON or reuse an old decision. Typed
fields, history, source payloads and support/reveal grants are separate adapters.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from types import MappingProxyType
from typing import Final, cast
from uuid import UUID

from ac_platform.tenancy.roles import can

POLICY_VERSION: Final = "lead-built-ins/1"


class Action(StrEnum):
    VIEW = "view"
    VIEW_PII = "view_pii"
    EDIT = "edit"
    ASSIGN = "assign"
    CALL = "call"
    MESSAGE = "message"
    EXPORT_BASIC = "export_basic"
    EXPORT_FULL = "export_full"


class Purpose(StrEnum):
    VIEW = "view"
    EXPORT_BASIC = "export_basic"
    EXPORT_FULL = "export_full"


class Denial(StrEnum):
    ACTOR_INACTIVE = "actor_inactive"
    MEMBERSHIP_MISMATCH = "membership_mismatch"
    TENANT_MISMATCH = "tenant_mismatch"
    ROLE_DENIED = "role_denied"
    RECORD_DENIED = "record_denied"
    PURPOSE_DENIED = "purpose_denied"


@dataclass(frozen=True, slots=True)
class ActorFacts:
    """Trusted, request-local facts; omitted activity checks always deny.

    ``membership_role`` is the existing role from the active membership row, not
    a second taxonomy or a role taken from the browser/session's old claims.
    """

    person_id: UUID
    tenant_id: UUID | None
    session_id: UUID | None
    membership_person_id: UUID | None
    membership_tenant_id: UUID | None
    membership_role: str | None
    person_active: bool = False
    session_active: bool = False
    membership_active: bool = False
    # Explicit trusted field permission, independent of record access. Existing
    # view adapters can preserve their approved PII visibility; omitted facts deny.
    pii_permitted: bool = False


@dataclass(frozen=True, slots=True)
class LeadFacts:
    """Canonical scope from a tenant-scoped query, never from output JSON.

    Tenant ID is SX's workspace boundary. An offering/project is not a tenant.
    Bin access/restore is a separate contract; normal lead reads deny it here.
    """

    lead_id: UUID
    tenant_id: UUID
    owner_person_id: UUID | None
    created_by_person_id: UUID | None
    binned: bool = False
    # Existing duplicate-merge history exception: the adapter must verify the
    # current lineage/time-bounded worked_before query for this actor and lead.
    # It is a direct read only, never a list, export, contact or write grant.
    worked_before_person_id: UUID | None = None


@dataclass(frozen=True, slots=True)
class FieldRule:
    personal: bool = False
    basic_export: bool = True
    full_export: bool = True


# Explicit built-in keys only. No raw source payload, source ref, event bodies,
# arbitrary custom fields, secrets or nested DTOs can pass this contract. Reading
# existing lead fields stays available to Viewer (the settled read-only seat).
# Basic exports contain no contact identifiers, free text or staff identifiers.
_BUILT_INS: Final[Mapping[str, FieldRule]] = MappingProxyType(
    {
        "lead_id": FieldRule(),
        "revision": FieldRule(),
        "name": FieldRule(personal=True, basic_export=False),
        "phone": FieldRule(personal=True, basic_export=False),
        "phone_last4": FieldRule(personal=True, basic_export=False),
        "email": FieldRule(personal=True, basic_export=False),
        "company": FieldRule(personal=True, basic_export=False),
        "city": FieldRule(personal=True, basic_export=False),
        "language": FieldRule(personal=True, basic_export=False),
        "interest": FieldRule(personal=True, basic_export=False),
        "stage": FieldRule(),
        "step": FieldRule(),
        "pipeline": FieldRule(),
        "source": FieldRule(),
        "source_label": FieldRule(personal=True, basic_export=False),
        "owner_person_id": FieldRule(personal=True, basic_export=False),
        "owner_name": FieldRule(personal=True, basic_export=False),
        "owner_reason": FieldRule(personal=True, basic_export=False),
        "next_action_note": FieldRule(personal=True, basic_export=False),
        "next_action_at": FieldRule(),
        "created_at": FieldRule(),
        "received_at": FieldRule(),
        "updated_at": FieldRule(),
        "assigned_at": FieldRule(),
        "won_amount": FieldRule(),
    }
)


@dataclass(frozen=True, slots=True)
class Decision:
    allowed_fields: frozenset[str] = frozenset()
    allowed_actions: frozenset[Action] = frozenset()
    denial: Denial | None = None

    @property
    def permitted(self) -> bool:
        return self.denial is None


class LeadAccessDenied(PermissionError):
    """One safe public failure; do not put internal denial reasons in HTTP errors."""

    def __init__(self) -> None:
        super().__init__("This lead is unavailable.")


def _denied(reason: Denial) -> Decision:
    return Decision(denial=reason)


def _actor_denial(actor: ActorFacts) -> Denial | None:
    if not (
        isinstance(actor.person_id, UUID)
        and isinstance(actor.session_id, UUID)
        and actor.person_active
        and actor.session_active
    ):
        return Denial.ACTOR_INACTIVE
    if not (
        isinstance(actor.tenant_id, UUID)
        and isinstance(actor.membership_person_id, UUID)
        and isinstance(actor.membership_tenant_id, UUID)
        and actor.membership_active
        and actor.membership_tenant_id == actor.tenant_id
        and actor.membership_person_id == actor.person_id
    ):
        return Denial.MEMBERSHIP_MISMATCH
    if not (can(actor.membership_role, "team.view") or can(actor.membership_role, "leads.work")):
        return Denial.ROLE_DENIED
    return None


def _purpose_denied(actor: ActorFacts, purpose: str) -> bool:
    if purpose == Purpose.VIEW:
        return False
    if purpose == Purpose.EXPORT_BASIC:
        return not can(actor.membership_role, "leads.work")
    if purpose == Purpose.EXPORT_FULL:
        return not (can(actor.membership_role, "org.manage") and actor.pii_permitted)
    return True


def _allowed_fields(actor: ActorFacts, purpose: str) -> frozenset[str]:
    return frozenset(
        name
        for name, rule in _BUILT_INS.items()
        if (not rule.personal or actor.pii_permitted)
        and (
            purpose == Purpose.VIEW
            or (purpose == Purpose.EXPORT_BASIC and rule.basic_export)
            or (purpose == Purpose.EXPORT_FULL and rule.full_export)
        )
    )


@dataclass(frozen=True, slots=True)
class QueryScope:
    """Predicate facts for the adapter to apply before SQL, including counts.

    Always require this tenant and exclude the Bin. When ``team_visible`` is
    false, additionally require owner == person OR (owner IS NULL AND creator
    == person). This does not authorize a preloaded row or an unscoped total.
    """

    tenant_id: UUID
    person_id: UUID
    team_visible: bool
    allowed_fields: frozenset[str]


def require_query_fields(
    actor: ActorFacts, fields: Sequence[str], *, purpose: str = Purpose.VIEW
) -> QueryScope:
    """Authorize list/filter/sort/export requests before any record is loaded."""
    if _actor_denial(actor) is not None or _purpose_denied(actor, purpose):
        raise LeadAccessDenied()
    allowed = _allowed_fields(actor, purpose)
    if not set(fields).issubset(allowed):
        raise LeadAccessDenied()
    # Explicit local narrowing also protects against future changes to validation.
    if actor.tenant_id is None:
        raise LeadAccessDenied()
    return QueryScope(
        actor.tenant_id, actor.person_id, can(actor.membership_role, "team.view"), allowed
    )


def _normal_scope(actor: ActorFacts, lead: LeadFacts) -> bool:
    """Ordinary record scope; call only after actor identity validation."""
    return (
        can(actor.membership_role, "team.view")
        or lead.owner_person_id == actor.person_id
        or (lead.owner_person_id is None and lead.created_by_person_id == actor.person_id)
    )


def decide(actor: ActorFacts, lead: LeadFacts, purpose: str = Purpose.VIEW) -> Decision:
    """Evaluate one exact record and purpose against current facts.

    No privilege comes from a reveal, export job, cached response or support grant.
    Those consumers must recheck membership, activity and scope at every use.
    """
    denial = _actor_denial(actor)
    if denial is not None:
        return _denied(denial)
    if not isinstance(lead.lead_id, UUID):
        return _denied(Denial.RECORD_DENIED)
    if not isinstance(lead.tenant_id, UUID) or lead.tenant_id != actor.tenant_id:
        return _denied(Denial.TENANT_MISMATCH)
    role = actor.membership_role
    worker = can(role, "leads.work")
    own = lead.owner_person_id == actor.person_id
    normal_scope = _normal_scope(actor, lead)
    historical_read = not normal_scope and lead.worked_before_person_id == actor.person_id
    if lead.binned or not (normal_scope or historical_read):
        return _denied(Denial.RECORD_DENIED)

    actions = {Action.VIEW}
    if actor.pii_permitted:
        actions.add(Action.VIEW_PII)
    if not historical_read and can(role, "leads.manage"):
        actions.add(Action.ASSIGN)
    if worker and not historical_read:
        if actor.pii_permitted:
            actions.update({Action.CALL, Action.MESSAGE})
        # Match the existing LeadDetail.can_edit rule. Read access to a self-created,
        # unassigned lead does not on its own grant the edit/ownership capability.
        if can(role, "leads.manage") or own:
            actions.add(Action.EDIT)
        actions.add(Action.EXPORT_BASIC)
    # Full exports are an explicit privileged purpose. Viewing a record does not
    # imply permission to export its PII; read-only seats cannot export at all.
    if not historical_read and can(role, "org.manage") and actor.pii_permitted:
        actions.add(Action.EXPORT_FULL)
    if _purpose_denied(actor, purpose) or (historical_read and purpose != Purpose.VIEW):
        return _denied(Denial.PURPOSE_DENIED)
    return Decision(_allowed_fields(actor, purpose), frozenset(actions))


def require_action(actor: ActorFacts, lead: LeadFacts, action: str) -> None:
    """Write handlers must call this before their first side effect.

    UI capability lists are hints, never authority. Unknown actions fail closed.
    A permitted action still needs its existing business/consent/send guards.
    """
    decision = decide(actor, lead)
    if action not in decision.allowed_actions:
        raise LeadAccessDenied()


Scalar = str | int | float | bool | Decimal | datetime | UUID | None


@dataclass(frozen=True, slots=True)
class Projection:
    """Fields and actions are separate; never merge raw DTO data into ``fields``."""

    fields: Mapping[str, Scalar]
    allowed_actions: tuple[str, ...]
    policy_version: str = POLICY_VERSION


def project(
    actor: ActorFacts,
    lead: LeadFacts,
    values: Mapping[str, object],
    *,
    purpose: str = Purpose.VIEW,
) -> Projection:
    """Copy only allowlisted scalar fields; bind the output to the checked record.

    Adapters supply a flattened, built-in view, not an arbitrary source payload.
    Nested data is never forwarded. Scope-bearing identifiers are replaced with
    canonical facts; a mismatched/missing lead ID refuses the entire operation.
    Contact formatting/masking remains with the existing trusted serializer.
    """
    decision = decide(actor, lead, purpose)
    if (
        not decision.permitted
        or "lead_id" not in values
        or not isinstance(values["lead_id"], UUID)
        or values["lead_id"] != lead.lead_id
    ):
        raise LeadAccessDenied()
    fields: dict[str, Scalar] = {}
    for name in sorted(decision.allowed_fields):
        if name not in values:
            continue
        value = values[name]
        if value is None or type(value) in {str, int, float, bool, Decimal, datetime, UUID}:
            fields[name] = cast(Scalar, value)
    fields["lead_id"] = lead.lead_id
    if "owner_person_id" in fields:
        fields["owner_person_id"] = lead.owner_person_id
    return Projection(MappingProxyType(fields), tuple(sorted(decision.allowed_actions)))


def project_page(
    actor: ActorFacts,
    rows: Sequence[tuple[LeadFacts, Mapping[str, object]]],
    *,
    purpose: str = Purpose.VIEW,
) -> tuple[Projection, ...]:
    """Refuse mixed-scope pages as a whole, rather than expose a partial count.

    Queries, filters, facets and total counts must already use the same scoped
    predicate and allowed fields. This function does not authorize a SQL count.
    """
    if _actor_denial(actor) is not None or _purpose_denied(actor, purpose):
        raise LeadAccessDenied()
    # Historical access belongs only to exact-record reads. Validate the whole
    # page against the ordinary query predicate before projecting any row.
    if any(not _normal_scope(actor, lead) for lead, _ in rows):
        raise LeadAccessDenied()
    return tuple(project(actor, lead, values, purpose=purpose) for lead, values in rows)


def require_fields(
    actor: ActorFacts, lead: LeadFacts, fields: Sequence[str], *, purpose: str = Purpose.VIEW
) -> None:
    """Guard requested filter/sort/export columns before queries reveal counts.

    No silent downgrade from full to basic export and no error containing the
    rejected field names or values. Empty column requests still require access.
    """
    decision = decide(actor, lead, purpose)
    if not decision.permitted or not set(fields).issubset(decision.allowed_fields):
        raise LeadAccessDenied()
