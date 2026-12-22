"""Owner-requested provider configuration behind current AC admin authorization.

Saving a configuration does not dispatch inference, grant processing minutes,
validate a provider's price/privacy terms, or publish a report.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.conversation_intelligence import gemini_tiers
from ac_platform.conversation_intelligence.activation_contract import HostedApprovalBundle
from ac_platform.conversation_intelligence.application import (
    ConversationApplication,
    ConversationConflict,
    ConversationDenied,
    ConversationError,
    utc,
)
from ac_platform.conversation_intelligence.entitlements import (
    BudgetAccount,
    effective_budget_cap_paise,
)
from ac_platform.conversation_intelligence.models import (
    ConversationBudgetAccount,
    ConversationProviderActivation,
    ConversationProviderConfiguration,
)
from ac_platform.conversation_intelligence.provider_registry import (
    DispatchRequest,
    ProviderRegistryError,
    parse_registry_config,
    resolve_dispatch,
)
from ac_platform.identity.models import Person
from ac_platform.kernel.authz import ActorContext
from ac_platform.one_pass.markers import RECIPES as ONE_PASS_RECIPES
from ac_platform.tenancy.models import Membership

# Switching C2 transcription to Gemini audio, or any route to Gemini Flex, is the owner's
# action (owner, 21 Oct 2026: "So at least get this on prod now!!!"): typed confirm, the
# reason in the owner's words, a sign-in within ten minutes; it is audited. Switching back
# stays one click.
OWNER_CONFIRM_WORD = "one_pass"
# Real calls go to OpenAI only once the owner has confirmed its DPA is signed: switching
# any route onto OpenAI takes this word instead (orchestrator, 21 Oct 2026).
OPENAI_CONFIRM_WORD = "openai_dpa_signed"
OPENAI_DPA_CONFIRMED = "conversation.providers.openai_dpa_confirmed"
MIN_OWNER_REASON = 10
GEMINI_TRANSCRIPTION_ON = "conversation.providers.gemini_transcription_on"

CONTROL_ACCOUNT = "admin@authorityclosers.com"
# Explicitly named by the AC owner for staging and production administration.
# An email match never substitutes for verified identity or scoped admin access.
CONTROL_ACCOUNTS = frozenset(
    {CONTROL_ACCOUNT, "dipak@authorityclosers.com", "suyash@authorityclosers.com"}
)


def flex_tasks(row: ConversationProviderConfiguration | None) -> frozenset[str]:
    """The steps this configuration sends to the half-price Flex tier (gemini_tiers): all of
    them, or only the listening ("asr")."""
    if row is None:
        return frozenset()
    try:
        config = parse_registry_config(row.configuration)
    except (ProviderRegistryError, TypeError, ValueError):
        return frozenset()
    return frozenset(
        str(route.task) for route in config.routes if gemini_tiers.is_flex(route.model_id)
    )


async def lock_provider_configuration(
    database: AsyncSession,
    tenant_id: UUID,
    *,
    shared: bool = False,
) -> None:
    # Appending a new revision must serialize with a current approved dispatch.
    # Locking only the latest row cannot prevent insertion of its successor.
    function = func.pg_advisory_xact_lock_shared if shared else func.pg_advisory_xact_lock
    await database.execute(select(function(725901, tenant_id.int % (2**31))))


class ConversationProviderAdmin:
    def __init__(self, application: ConversationApplication) -> None:
        self.application = application
        self.database = application.database

    async def admit(self, actor: ActorContext, *, shared_identity_locks: bool = False) -> None:
        await self.application.admit(actor, shared_identity_locks=shared_identity_locks)
        person = await self.database.get(Person, actor.person_id)
        membership = await self.database.get(Membership, (actor.tenant_id, actor.person_id))
        if (
            person is None
            or (person.email or "").casefold() not in CONTROL_ACCOUNTS
            or person.email_verified_at is None
            or membership is None
            or membership.role not in {"owner", "admin"}
            or "admin_surface" not in actor.permissions
        ):
            raise ConversationDenied("Provider settings require the verified AC control account.")

    @staticmethod
    def _activation_view(row: ConversationProviderActivation | None) -> dict[str, Any] | None:
        if row is None:
            return None
        return {
            "id": str(row.id),
            "sequence": row.sequence,
            "revision": row.configuration_revision,
            "configuration_sha256": row.configuration_sha256,
            "created_at": utc(row.created_at).isoformat(),
        }

    @staticmethod
    def _view(
        row: ConversationProviderConfiguration,
        activation: ConversationProviderActivation | None = None,
    ) -> dict[str, Any]:
        return {
            "id": str(row.id),
            "revision": row.revision,
            "configuration_sha256": row.configuration_sha256,
            "configuration": row.configuration,
            "created_at": utc(row.created_at).isoformat(),
            # This describes the next-plan selection only. It is deliberately
            # separate from worker/provider runtime health.
            "execution_activated": activation is not None,
            "activation": ConversationProviderAdmin._activation_view(activation),
        }

    async def _active(self, tenant_id: UUID) -> ConversationProviderActivation | None:
        value = await self.database.scalar(
            select(ConversationProviderActivation)
            .where(ConversationProviderActivation.tenant_id == tenant_id)
            .order_by(ConversationProviderActivation.sequence.desc())
            .limit(1)
        )
        return value

    @staticmethod
    def _route_stage(task: str) -> str | None:
        return {"asr": "C2", "facts": "C4", "coaching": "C5"}.get(task)

    @staticmethod
    def _approved_route(
        bundle: HostedApprovalBundle,
        *,
        configuration_sha256: str,
        stage: str,
        provider_id: str,
        model_id: str,
        recipe_revision: str,
        tenant_id: UUID | None = None,
    ) -> tuple[Any, ...]:
        if not bundle.acquisition_tenant_ids():
            # Exact-source StageApproval rows cannot authorize a global Admin
            # selection for the next recording. Future sources need the
            # release-bound acquisition template instead.
            return ()
        return tuple(
            item
            for approved_tenant_id in (
                bundle.acquisition_tenant_ids() if tenant_id is None else (tenant_id,)
            )
            if (policy := bundle.acquisition_policy_for(approved_tenant_id)) is not None
            for stages in policy.stage_sets()
            for item in stages
            if (
                item.configuration_sha256,
                item.stage,
                item.provider_id,
                item.model_id,
                item.recipe_revision,
            )
            == (configuration_sha256, stage, provider_id, model_id, recipe_revision)
        )

    @classmethod
    def _approved_configuration(
        cls,
        configuration: ConversationProviderConfiguration,
        bundle: HostedApprovalBundle,
        *,
        budget_limit_paise: int | None = None,
    ) -> tuple[Any, ...]:
        try:
            config = parse_registry_config(configuration.configuration)
            if config.digest != configuration.configuration_sha256:
                raise ValueError
            if configuration.tenant_id != bundle.provider_control_tenant_id:
                raise ValueError
            if not bundle.acquisition_tenant_ids():
                raise ValueError
            required = {"asr", "facts", "coaching"}
            if {route.task for route in config.routes} < required:
                raise ValueError
            dispatches: list[Any] = []
            stage_costs: dict[str, int] = {}
            stage_max_requests: dict[str, int] = {}
            for route in config.routes:
                stage = cls._route_stage(route.task)
                if stage is None:
                    continue
                provider = next(
                    item
                    for item in config.providers
                    if (item.provider_id, item.model_id) == (route.provider_id, route.model_id)
                )
                dispatch = resolve_dispatch(
                    config,
                    DispatchRequest(
                        route.task,
                        config.revision,
                        config.digest,
                        provider.permission_ref or "",
                        route.required_input_stage,
                    ),
                )
                # Activation selects one global operations configuration.
                # Every affected tenant must approve each of its routes.
                for tenant_id in bundle.acquisition_tenant_ids():
                    candidates = cls._approved_route(
                        bundle,
                        configuration_sha256=config.digest,
                        stage=stage,
                        provider_id=dispatch.provider_id,
                        model_id=dispatch.model_id,
                        recipe_revision=dispatch.recipe_revision,
                        tenant_id=tenant_id,
                    )
                    for candidate in candidates:
                        if (
                            candidate.max_cost_paise != dispatch.max_cost_paise
                            or candidate.credential_ref != provider.credential_ref
                            or candidate.provider_terms_ref != provider.provider_terms_ref
                            or candidate.privacy_ref != provider.privacy_ref
                            or candidate.pricing_ref != provider.pricing_ref
                            or candidate.free_allowance_ref != provider.free_allowance_ref
                            or candidate.permission_ref != provider.permission_ref
                        ):
                            continue
                        stage_max_requests[stage] = max(
                            stage_max_requests.get(stage, 0), candidate.max_requests
                        )
                        break
                    else:
                        raise ValueError
                dispatches.append(dispatch)
                stage_costs[stage] = dispatch.max_cost_paise
            # C2 transcription and C5 coaching run once. C4 is the only
            # stage whose approved request count fans out for chunk/retry
            # work. The cap therefore covers one C2, all approved C4
            # requests, and one C5; multiplying every stage by max_requests
            # would reject valid configurations and misstate the budget.
            projected_cost_paise = (
                stage_costs["C2"] + stage_costs["C4"] * stage_max_requests["C4"] + stage_costs["C5"]
            )
            effective_cap = bundle.budget_cap_paise
            if budget_limit_paise is not None:
                effective_cap = effective_budget_cap_paise(
                    bundle.budget_cap_paise, budget_limit_paise
                )
            if projected_cost_paise > effective_cap:
                raise ValueError
            if any(item.max_cost_paise > 0 for item in dispatches) and (
                not config.policy.allow_paid
                or config.policy.paid_approval_ref != bundle.paid_approval_ref
            ):
                raise ValueError
            return tuple(dispatches)
        except (ProviderRegistryError, StopIteration, TypeError, ValueError):
            raise ConversationDenied(
                "This provider revision is not in the pinned activation approval."
            ) from None

    async def _activation_options(
        self, actor: ActorContext, bundle: HostedApprovalBundle | None
    ) -> list[dict[str, Any]]:
        if bundle is None or actor.tenant_id != bundle.provider_control_tenant_id:
            return []
        budget_row = await self.database.scalar(
            select(ConversationBudgetAccount).where(
                ConversationBudgetAccount.scope_id == bundle.budget_scope_id
            )
        )
        effective_budget_cap = None
        if budget_row is not None:
            effective_budget_cap = BudgetAccount.from_dict(budget_row.snapshot).cap_paise
        rows = (
            await self.database.scalars(
                select(ConversationProviderConfiguration)
                .where(ConversationProviderConfiguration.tenant_id == actor.tenant_id)
                .order_by(ConversationProviderConfiguration.revision.desc())
                .limit(64)
            )
        ).all()
        result: list[dict[str, Any]] = []
        for row in rows:
            try:
                dispatches = self._approved_configuration(
                    row, bundle, budget_limit_paise=effective_budget_cap
                )
            except ConversationDenied:
                continue
            result.append(
                {
                    "id": str(row.id),
                    "revision": row.revision,
                    "configuration_sha256": row.configuration_sha256,
                    "routes": [
                        {
                            "task": item.task,
                            "provider": item.provider_id,
                            "model": item.model_id,
                            "max_cost_paise": item.max_cost_paise,
                        }
                        for item in dispatches
                    ],
                }
            )
        return result

    async def current(
        self, actor: ActorContext, *, bundle: HostedApprovalBundle | None = None
    ) -> dict[str, Any] | None:
        await self.admit(actor)
        row = await self.database.scalar(
            select(ConversationProviderConfiguration)
            .where(ConversationProviderConfiguration.tenant_id == actor.tenant_id)
            .order_by(ConversationProviderConfiguration.revision.desc())
            .limit(1)
        )
        if row is None:
            return None
        assert actor.tenant_id is not None
        activation = await self._active(actor.tenant_id)
        value = self._view(row, activation)
        value["activation_options"] = await self._activation_options(actor, bundle)
        return value

    async def save(
        self,
        actor: ActorContext,
        configuration: Mapping[str, Any],
        *,
        expected_revision: int,
        key: str,
    ) -> dict[str, Any]:
        await self.admit(actor)
        if type(expected_revision) is not int or expected_revision < 0:
            raise ConversationError("Use the current configuration revision.")
        assert actor.tenant_id is not None
        await lock_provider_configuration(self.database, actor.tenant_id)
        try:
            resolved = parse_registry_config(configuration)
        except (ValueError, TypeError, KeyError):
            raise ConversationError(
                "Use valid provider settings and external secret references."
            ) from None
        paid_providers = tuple(
            item for item in resolved.providers if (item.max_cost_paise or 0) > 0
        )
        if resolved.policy.allow_paid and not paid_providers:
            raise ConversationDenied("Paid policy requires an explicitly priced provider.")
        if paid_providers and not resolved.policy.allow_paid:
            raise ConversationDenied("Paid provider settings require an explicit paid policy.")
        payload = {
            "configuration": resolved.as_dict(),
            "expected_revision": expected_revision,
        }
        replay = await self.application._replay(actor, key, "provider_configuration", payload)
        if replay is not None and replay.result_id is not None:
            row = await self.database.get(ConversationProviderConfiguration, replay.result_id)
            if row is None or row.tenant_id != actor.tenant_id:
                raise ConversationConflict("The saved configuration receipt is unavailable.")
            return self._view(row)
        latest = await self.current(actor)
        if (0 if latest is None else latest["revision"]) != expected_revision:
            raise ConversationConflict("Provider settings changed. Reload before saving.")
        now = utc(self.application.clock())
        row = ConversationProviderConfiguration(
            id=uuid4(),
            tenant_id=actor.tenant_id,
            person_id=actor.person_id,
            session_id=actor.session_id,
            revision=expected_revision + 1,
            configuration_sha256=resolved.digest,
            configuration=resolved.as_dict(),
            created_at=now,
        )
        self.database.add(row)
        await self.database.flush()
        await self.application._receipt(
            actor,
            key,
            "provider_configuration",
            payload,
            row.id,
            now,
            resource_type="conversation_provider_configuration",
        )
        return self._view(row)

    @staticmethod
    def _transcription_provider(row: ConversationProviderConfiguration | None) -> str | None:
        if row is None:
            return None
        try:
            config = parse_registry_config(row.configuration)
        except (ProviderRegistryError, TypeError, ValueError):
            return None
        route = next((item for item in config.routes if item.task == "asr"), None)
        return None if route is None else route.provider_id

    @staticmethod
    def _uses_one_pass(row: ConversationProviderConfiguration | None) -> bool:
        """Whether this configuration's facts route is the one-pass C4 request."""
        if row is None:
            return False
        try:
            config = parse_registry_config(row.configuration)
        except (ProviderRegistryError, TypeError, ValueError):
            return False
        return any(
            route.task == "facts" and route.recipe_revision in ONE_PASS_RECIPES
            for route in config.routes
        )

    @staticmethod
    def _uses_openai(row: ConversationProviderConfiguration | None) -> bool:
        """Whether any route of this configuration sends call content to OpenAI."""
        if row is None:
            return False
        try:
            config = parse_registry_config(row.configuration)
        except (ProviderRegistryError, TypeError, ValueError):
            return False
        return any(route.provider_id == "openai" for route in config.routes)

    async def _owner_gate(
        self,
        actor: ActorContext,
        target: ConversationProviderConfiguration,
        *,
        confirm: str | None,
        reason: str | None,
        owner_approval: Mapping[str, str] | None = None,
    ) -> bool:
        """True when this activation switches transcription to Gemini audio, any step
        to Flex that is not on it now (the report too, where only the listening was) or the
        facts to the one-pass request, after the owner's checks; False for
        every other activation (no checks added). ``owner_approval`` is an owner-approved
        data change's recorded approval (scripts/data-changes): it stands in for the fresh
        sign-in, never for the confirm word or the reason; no HTTP route passes it."""
        from ac_platform.identity.sign_in_methods import session_is_fresh

        assert actor.tenant_id is not None
        to_gemini = self._transcription_provider(target) == "gemini"
        to_flex = flex_tasks(target)
        to_one_pass = self._uses_one_pass(target)
        to_openai = self._uses_openai(target)
        if not to_gemini and not to_flex and not to_one_pass and not to_openai:
            return False
        active = await self._active(actor.tenant_id)
        current = (
            None
            if active is None
            else await self.database.get(ConversationProviderConfiguration, active.configuration_id)
        )
        if (
            (not to_gemini or self._transcription_provider(current) == "gemini")
            and to_flex <= flex_tasks(current)
            and (not to_one_pass or self._uses_one_pass(current))
            and (not to_openai or self._uses_openai(current))
        ):
            return False
        if to_openai and not self._uses_openai(current):
            if confirm != OPENAI_CONFIRM_WORD:
                raise ConversationDenied(
                    f"Type {OPENAI_CONFIRM_WORD} to confirm the OpenAI DPA is signed."
                )
        elif confirm != OWNER_CONFIRM_WORD:
            raise ConversationDenied(
                f"Type {OWNER_CONFIRM_WORD} to switch transcription to Gemini 3.1 Flash-Lite."
            )
        if len((reason or "").strip()) < MIN_OWNER_REASON:
            raise ConversationDenied("Give the reason, in the owner's words.")
        if owner_approval is not None:
            if not all(
                str(owner_approval.get(field) or "").strip()
                for field in ("approver", "issue", "data_change")
            ):
                raise ConversationDenied(
                    "An owner-approved data change names its approver, issue and script."
                )
            return True
        if not await session_is_fresh(
            self.database, actor.session_id, utc(self.application.clock())
        ):
            raise ConversationDenied("Sign in again (within ten minutes) to switch transcription.")
        return True

    async def activate(
        self,
        actor: ActorContext,
        *,
        target_revision: int,
        expected_revision: int,
        key: str,
        bundle: HostedApprovalBundle,
        confirm: str | None = None,
        reason: str | None = None,
        owner_approval: Mapping[str, str] | None = None,
    ) -> dict[str, Any]:
        await self.admit(actor)
        if actor.tenant_id != bundle.provider_control_tenant_id:
            raise ConversationDenied("Provider activation requires the operations workspace.")
        if type(target_revision) is not int or target_revision < 1:
            raise ConversationError("Choose a saved provider revision.")
        if type(expected_revision) is not int or expected_revision < 0:
            raise ConversationError("Use the current configuration revision.")
        await lock_provider_configuration(self.database, actor.tenant_id)
        target = await self.database.scalar(
            select(ConversationProviderConfiguration)
            .where(
                ConversationProviderConfiguration.tenant_id == actor.tenant_id,
                ConversationProviderConfiguration.revision == target_revision,
            )
            .with_for_update(read=True)
        )
        latest = await self.database.scalar(
            select(ConversationProviderConfiguration)
            .where(ConversationProviderConfiguration.tenant_id == actor.tenant_id)
            .order_by(ConversationProviderConfiguration.revision.desc())
            .limit(1)
            .with_for_update(read=True)
        )
        if target is None or latest is None:
            raise ConversationConflict("Provider revision is unavailable. Reload settings.")
        budget_row = await self.database.scalar(
            select(ConversationBudgetAccount)
            .where(ConversationBudgetAccount.scope_id == bundle.budget_scope_id)
            .with_for_update(read=True)
        )
        effective_budget_cap = (
            None if budget_row is None else BudgetAccount.from_dict(budget_row.snapshot).cap_paise
        )
        self._approved_configuration(target, bundle, budget_limit_paise=effective_budget_cap)
        owner_action = await self._owner_gate(
            actor, target, confirm=confirm, reason=reason, owner_approval=owner_approval
        )
        payload = {
            "target_revision": target.revision,
            "configuration_sha256": target.configuration_sha256,
            "approval_bundle_sha256": bundle.digest,
        }
        replay = await self.application._replay(actor, key, "provider_activation", payload)
        if replay is not None and replay.result_id is not None:
            row = await self.database.get(ConversationProviderActivation, replay.result_id)
            if row is None or row.tenant_id != actor.tenant_id:
                raise ConversationConflict("The activation receipt is unavailable.")
            return (await self.current(actor, bundle=bundle)) or {}
        if latest.revision != expected_revision:
            raise ConversationConflict("Provider settings changed. Reload before activating.")
        sequence = (
            await self.database.scalar(
                select(func.max(ConversationProviderActivation.sequence)).where(
                    ConversationProviderActivation.tenant_id == actor.tenant_id
                )
            )
            or 0
        ) + 1
        now = utc(self.application.clock())
        row = ConversationProviderActivation(
            id=uuid4(),
            tenant_id=actor.tenant_id,
            person_id=actor.person_id,
            session_id=actor.session_id,
            configuration_id=target.id,
            configuration_revision=target.revision,
            configuration_sha256=target.configuration_sha256,
            sequence=sequence,
            created_at=now,
        )
        self.database.add(row)
        await self.database.flush()
        await self.application._receipt(
            actor,
            key,
            "provider_activation",
            payload,
            row.id,
            now,
            resource_type="conversation_provider_activation",
        )
        if owner_action:
            from ac_platform.audit.service import AuditRepository

            await AuditRepository(self.database).append_for_actor(
                actor,
                action=GEMINI_TRANSCRIPTION_ON,
                resource_type="conversation_provider_activation",
                resource_id=str(row.id),
                payload={
                    **payload,
                    "transcription": self._transcription_provider(target),
                    "flex": bool(flex_tasks(target)),
                    "flex_tasks": sorted(flex_tasks(target)),
                    "one_pass": self._uses_one_pass(target),
                    "openai": self._uses_openai(target),
                    "confirm": confirm,
                    "reason": (reason or "").strip()[:200],
                    "environment": bundle.environment,
                    **(
                        {"approval": {key: str(value) for key, value in owner_approval.items()}}
                        if owner_approval is not None
                        else {}
                    ),
                },
            )
            if confirm == OPENAI_CONFIRM_WORD:
                # The owner's confirmation that the OpenAI DPA is signed, on its own.
                await AuditRepository(self.database).append_for_actor(
                    actor,
                    action=OPENAI_DPA_CONFIRMED,
                    resource_type="conversation_provider_activation",
                    resource_id=str(row.id),
                    payload={
                        "configuration_sha256": target.configuration_sha256,
                        "reason": (reason or "").strip()[:200],
                        "environment": bundle.environment,
                    },
                )
        return (await self.current(actor, bundle=bundle)) or {}
