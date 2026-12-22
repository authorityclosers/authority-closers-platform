"""Gemini 3.1 Flash-Lite as the C2 route: the provider configuration and its sealed approval.

Owner, 21 Oct 2026: "So at least get this on prod now!!!". Production runs C2 on Scribe,
C4 and C5 on Gemini 3.8 Flash and the pointer review; its one-pass saving is the
transcription. A route is used only when its configuration digest is in the hosted
approval bundle, so:

- ``derive_configuration``: today's provider configuration with one change: the asr route
  goes to ``gemini / gemini-3.1-flash-lite`` (a provider entry with Gemini's own credential,
  terms, privacy and permission references, the Flash-Lite pricing reference and a
  ₹40 per-request ceiling); C4, C5 and everything else stay as they are;
- ``seal``: the bundle with every classic route kept and, in each acquisition policy, one
  more finite profile (``gemini-flash-lite-c2``) for that configuration: C2 on Flash-Lite,
  C4 and C5 copied from the classic templates with the new digest.

With ``one_pass`` (owner, 21 Oct 2026: "build B ... one-pass in the sealed plan"), the
facts route is also the one-pass C4 request (``one_pass.stage``: one read of the whole call
gives the C4 fact packet, the call data and the pointer review; today's C5 reads the packet).
Its profile's C4 template is one request at the one-pass output bound, and the Gemini
3.8 Flash entry's per-request ceiling covers the whole call's input.

With ``luna`` (the cheapest choice, cost research 21 Oct 2026), the one-pass C4 request
and C5 both go to OpenAI GPT-6 Luna (standard or Flex): the configuration must already
carry an OpenAI GPT-6 Luna provider entry, or the caller passes one (``openai``) built from
existing records (its credential, terms, privacy and permission references are governance,
never made up here), and Root supplies the OpenAI stages' privacy notice and retention
references when sealing, and the wording of the profile's Gemini stages
(``gemini_privacy_notice``): a Luna profile's C2 (and the hybrid's C5) would otherwise copy
the classic stage's notice, which says the audio goes to ElevenLabs (13 Nov 2026). Every
stage of a Luna profile carries Root's one privacy revision.

With ``luna_report=False`` (the hybrid, orchestrator 21 Oct 2026: Luna's own coaching read
worse on the real-call trial), only the one-pass C4 request goes to Luna and C5 stays on
Gemini 3.8 Flash (on Flex with ``flex``), its own profile.

With ``listening_flex`` (whole Luna only, never with ``flex``), only the listening route goes
to Flex; the one-pass C4 request and C5 stay on GPT-6 Luna at standard speed. It is ``luna``
with one route changed, on its own profile (``luna-one-pass-listening-flex``). Even then a
call somebody waits for, or a short one, is heard on standard (``waiting_person``,
``gemini_tiers``).

With ``recipe=markers.RECIPE_V2`` (P1, orchestrator 22 Oct 2026), the one-pass C4 request
is v2: the same read plus the Brain 4.0 part (``one_pass.brain4_part``), on its own profiles
(``gemini-one-pass-v2``, ``-flex``; ``luna-c4-one-pass-v2``, ``-flex``) beside v1's, so a
v1 seal is unchanged.

Admin activates either configuration; activating the classic one is the one-click
fallback. Pure: no I/O. ``scripts/ops/one_pass_c2_seal.py`` runs it on the host's files.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import replace
from typing import Any, Final

from ac_platform.conversation_intelligence import gemini_audio, gemini_tiers
from ac_platform.conversation_intelligence.activation_contract import (
    AcquisitionProviderPolicy,
    AcquisitionProviderProfile,
    ActivationContractError,
    HostedApprovalBundle,
    load_hosted_approval_bundle,
)
from ac_platform.conversation_intelligence.admin_pricing import PRICING_SNAPSHOTS
from ac_platform.conversation_intelligence.provider_registry import (
    ProviderConfig,
    RegistryConfig,
    RouteConfig,
)
from ac_platform.one_pass import markers

PROFILE_ID: Final = "gemini-flash-lite-c2"
# Flash-Lite C2 and Gemini 3.8 Flash C4/C5 on Flex (gemini_tiers), a second finite profile.
FLEX_PROFILE_ID: Final = "gemini-flash-lite-c2-flex"
TEXT_MODEL: Final = "gemini-3.8-flash"
PROVIDER: Final = "gemini"
MODEL: Final = gemini_audio.MODEL
ENDPOINT: Final = gemini_audio.URL.format(model=MODEL)
# Two hours of audio at the measured planning rate, its parts heard 30 seconds into each
# other: about USD 0.38 (docs/ops/pricing-evidence/gemini-3.1-flash-lite-audio-20261021.md).
MAX_COST_PAISE: Final = 4_000
MAX_SOURCE_DURATION_MS: Final = 7_200_000
# One pass inside the plan: Flash-Lite C2 and the one-pass C4 request, standard or Flex.
ONE_PASS_PROFILE_ID: Final = "gemini-one-pass"  # noqa: S105 - a profile id
ONE_PASS_FLEX_PROFILE_ID: Final = "gemini-one-pass-flex"  # noqa: S105 - a profile id
# The one request's output bound on Gemini (call data, notes and the review measured at
# 6.5-9.1k tokens with thinking LOW, 21 Oct 2026).
ONE_PASS_COMPLETION_TOKENS: Final = 16_000
# Per request on Gemini 3.8 Flash at standard rates: a two-hour call's transcript, the
# instructions and schema (about 300k input tokens) and the full output: about USD 0.30.
ONE_PASS_MAX_COST_PAISE: Final = 3_000
# GPT-6 Luna (OpenAI) for the one-pass C4 request and C5, standard or Flex.
LUNA_MODEL: Final = "gpt-6-luna"
LUNA_PROFILE_ID: Final = "luna-one-pass"
LUNA_FLEX_PROFILE_ID: Final = "luna-one-pass-flex"
# Only the listening on Flex: the one-pass request and C5 on Luna at standard speed.
LUNA_LISTENING_FLEX_PROFILE_ID: Final = "luna-one-pass-listening-flex"
# The hybrid: the one-pass C4 request on Luna, C5 on Gemini 3.8 Flash.
LUNA_C4_PROFILE_ID: Final = "luna-c4-one-pass"
LUNA_C4_FLEX_PROFILE_ID: Final = "luna-c4-one-pass-flex"
LUNA_ENDPOINT: Final = "https://api.openai.com/v1/responses"
LUNA_COMPLETION_TOKENS: Final = 20_000
# Per request at standard rates: a two-hour call's transcript (about 255k input tokens)
# and 20,000 output tokens is about USD 0.04; Rs 10 is the extended-output floor.
LUNA_MAX_COST_PAISE: Final = 1_000
# What Root supplies for the OpenAI stages (privacy notice and retention are governance).
LUNA_GOVERNANCE_FIELDS: Final = (
    "privacy_revision",
    "privacy_notice",
    "retention_ref",
    "professional_gate_ref",
)
# ...and the wording of the same profile's Gemini stages (C2; the hybrid's C5), under the
# same privacy revision. Without it a Luna C2 copied the classic notice ("Your audio goes to
# ElevenLabs for transcription"), untrue for a Flash-Lite C2 (13 Nov 2026).
LUNA_GEMINI_NOTICE_FIELD: Final = "gemini_privacy_notice"
LUNA_SEAL_GOVERNANCE_FIELDS: Final = (*LUNA_GOVERNANCE_FIELDS, LUNA_GEMINI_NOTICE_FIELD)


class SealError(ValueError):
    """A stable code: what in the inputs does not fit."""


def versioned(profile_id: str, recipe: str) -> str:
    """v2's profile beside v1's: ``gemini-one-pass`` -> ``gemini-one-pass-v2``, a Flex
    profile ``...-flex`` -> ``...-v2-flex`` (``...-listening-flex`` ->
    ``...-v2-listening-flex``)."""
    if recipe != markers.RECIPE_V2:
        return profile_id
    for tier in ("-listening-flex", "-flex"):
        if profile_id.endswith(tier):
            return profile_id[: -len(tier)] + "-v2" + tier
    return profile_id + "-v2"


def _require_whole_luna(*, flex: bool, luna: bool, luna_report: bool) -> None:
    """``listening_flex`` is ``luna`` with one route changed, and nothing else."""
    if flex or not luna or not luna_report:
        raise SealError("listening_flex_is_a_whole_luna_option_without_flex")


def _gemini_entry(config: RegistryConfig) -> ProviderConfig:
    entries = [item for item in config.providers if item.provider_id == PROVIDER]
    for route in config.routes:
        if route.provider_id == PROVIDER:
            for item in entries:
                if item.model_id == route.model_id:
                    return item
    if not entries:
        raise SealError("configuration_has_no_gemini_provider")
    return entries[0]


def _entry(gemini: ProviderConfig, model: str, max_cost_paise: int | None) -> ProviderConfig:
    endpoint = gemini_audio.URL.format(model=gemini_tiers.base_model(model))
    return ProviderConfig(
        provider_id=PROVIDER,
        model_id=model,
        endpoint=endpoint,
        endpoint_sha256=hashlib.sha256(endpoint.encode()).hexdigest(),
        credential_ref=gemini.credential_ref,
        provider_terms_ref=gemini.provider_terms_ref,
        privacy_ref=gemini.privacy_ref,
        pricing_ref=PRICING_SNAPSHOTS[(PROVIDER, model)].pricing_ref,
        free_allowance_ref=None,
        permission_ref=gemini.permission_ref,
        endpoint_approval_ref=gemini.endpoint_approval_ref,
        local_endpoint_approval_ref=gemini.local_endpoint_approval_ref,
        max_cost_paise=max_cost_paise,
    )


def derive_configuration(
    config: RegistryConfig,
    *,
    flex: bool = False,
    one_pass: bool = False,
    luna: bool = False,
    openai: ProviderConfig | None = None,
    luna_report: bool = True,
    listening_flex: bool = False,
    recipe: str = markers.RECIPE,
) -> RegistryConfig:
    """Today's (Scribe) configuration with the asr route on Gemini 3.1 Flash-Lite; with
    ``flex``, Flash-Lite and the Gemini 3.8 Flash C4/C5 routes on their Flex routes
    (gemini_tiers), each keeping its standard per-request ceiling (a fallback is billed at
    standard); with ``one_pass``, the facts route is the one-pass C4 request; with
    ``luna`` too, it and (``luna_report``) the coaching route are on GPT-6 Luna (``flex``:
    Luna on Flex), using the configuration's OpenAI GPT-6 Luna entry or ``openai``; with
    ``listening_flex`` beside ``luna``, only the asr route is on Flex;
    ``recipe`` is the one-pass request's recipe (v2: with the Brain 4.0 part)."""
    if recipe not in markers.RECIPES or (recipe != markers.RECIPE and not one_pass):
        raise SealError("one_pass_recipe_invalid")
    if luna and not one_pass:
        raise SealError("luna_is_the_one_pass_route")
    if not luna and (openai is not None or not luna_report):
        raise SealError("openai_entry_and_report_choice_are_luna_options")
    if listening_flex:
        _require_whole_luna(flex=flex, luna=luna, luna_report=luna_report)
    hybrid = luna and not luna_report
    asr = next((route for route in config.routes if route.task == "asr"), None)
    if asr is None:
        raise SealError("configuration_has_no_asr_route")
    if asr.provider_id == PROVIDER:
        raise SealError("configuration_already_transcribes_on_gemini")
    gemini = _gemini_entry(config)
    transcription_model = gemini_tiers.flex(MODEL) if flex or listening_flex else MODEL
    entries = [_entry(gemini, transcription_model, MAX_COST_PAISE)]
    text_models: dict[str, str] = {}
    if flex and (not luna or hybrid):
        for item in config.providers:
            if (item.provider_id, item.model_id) == (PROVIDER, TEXT_MODEL):
                text_models[TEXT_MODEL] = gemini_tiers.flex(TEXT_MODEL)
                entries.append(_entry(item, gemini_tiers.flex(TEXT_MODEL), item.max_cost_paise))
    added = {entry.model_id for entry in entries}
    providers = tuple(
        item
        for item in config.providers
        if not (item.provider_id == PROVIDER and item.model_id in added)
    ) + tuple(entries)
    route = RouteConfig(
        task="asr",
        provider_id=PROVIDER,
        model_id=transcription_model,
        recipe_revision=gemini_audio.RECIPE,
        profile_revision=asr.profile_revision,
        prompt_revision=gemini_audio.PROMPT_REVISION,
        required_input_stage=asr.required_input_stage,
        reuses_checkpoint_stage=asr.reuses_checkpoint_stage,
    )
    routes = tuple(
        route
        if item.task == "asr"
        else replace(item, model_id=text_models[item.model_id])
        if item.provider_id == PROVIDER and item.model_id in text_models
        else item
        for item in config.routes
    )
    if luna:
        providers, routes = _luna(
            providers, routes, flex=flex, openai=openai, report=luna_report, recipe=recipe
        )
    elif one_pass:
        providers, routes = _one_pass(providers, routes, flex=flex, recipe=recipe)
    suffix = (
        ("-luna-c4" if hybrid else "-luna" if luna else "-one-pass" if one_pass else "")
        + ("-v2" if recipe == markers.RECIPE_V2 else "")
        + ("-listening-flex" if listening_flex else "-flex" if flex else "")
    )
    revision = f"{config.revision}-gemini-c2{suffix}"[:128]
    return RegistryConfig(
        revision=revision, policy=config.policy, providers=providers, routes=routes
    )


def _one_pass(
    providers: tuple[ProviderConfig, ...],
    routes: tuple[RouteConfig, ...],
    *,
    flex: bool,
    recipe: str = markers.RECIPE,
) -> tuple[tuple[ProviderConfig, ...], tuple[RouteConfig, ...]]:
    """The facts route as the one-pass request, and its Gemini entry's ceiling raised to
    cover the whole call (C5 on the same model shares the entry, so its ceiling too)."""
    model = gemini_tiers.flex(TEXT_MODEL) if flex else TEXT_MODEL
    facts = next((route for route in routes if route.task == "facts"), None)
    if facts is None or (facts.provider_id, facts.model_id) != (PROVIDER, model):
        raise SealError("facts_route_is_not_gemini_flash")
    if (facts.provider_id, facts.model_id) not in markers.ROUTES:
        raise SealError("facts_route_is_not_one_pass_capable")
    providers = tuple(
        replace(item, max_cost_paise=max(item.max_cost_paise or 0, ONE_PASS_MAX_COST_PAISE))
        if (item.provider_id, item.model_id) == (PROVIDER, model)
        else item
        for item in providers
    )
    prompt = markers.PROMPT_REVISION_BY_RECIPE[recipe]
    routes = tuple(
        replace(route, recipe_revision=recipe, prompt_revision=prompt)
        if route.task == "facts"
        else route
        for route in routes
    )
    return providers, routes


def _luna(
    providers: tuple[ProviderConfig, ...],
    routes: tuple[RouteConfig, ...],
    *,
    flex: bool,
    openai: ProviderConfig | None = None,
    report: bool = True,
    recipe: str = markers.RECIPE,
) -> tuple[tuple[ProviderConfig, ...], tuple[RouteConfig, ...]]:
    """The facts route as the one-pass request and (``report``) the coaching route, on
    GPT-6 Luna, with the configuration's own OpenAI entry's references, or the given entry's
    (added to the configuration as it is)."""
    found = next(
        (item for item in providers if (item.provider_id, item.model_id) == ("openai", LUNA_MODEL)),
        None,
    )
    if openai is not None:
        if (openai.provider_id, openai.model_id) != ("openai", LUNA_MODEL):
            raise SealError("openai_entry_is_not_gpt_6_luna")
        if found is not None and found != openai:
            raise SealError("configuration_has_another_openai_luna_entry")
        if found is None:
            providers = (*providers, openai)
        found = openai
    if found is None:
        raise SealError("configuration_has_no_openai_luna_provider")
    openai = found
    model = LUNA_MODEL + (":flex" if flex else "")
    if ("openai", model) not in markers.ROUTES:
        raise SealError("luna_is_not_one_pass_capable")
    entry = ProviderConfig(
        provider_id="openai",
        model_id=model,
        endpoint=LUNA_ENDPOINT,
        endpoint_sha256=hashlib.sha256(LUNA_ENDPOINT.encode()).hexdigest(),
        credential_ref=openai.credential_ref,
        provider_terms_ref=openai.provider_terms_ref,
        privacy_ref=openai.privacy_ref,
        pricing_ref=PRICING_SNAPSHOTS[("openai", model)].pricing_ref,
        free_allowance_ref=None,
        permission_ref=openai.permission_ref,
        endpoint_approval_ref=openai.endpoint_approval_ref,
        local_endpoint_approval_ref=openai.local_endpoint_approval_ref,
        max_cost_paise=LUNA_MAX_COST_PAISE,
    )
    providers = tuple(
        item for item in providers if (item.provider_id, item.model_id) != ("openai", model)
    ) + (entry,)
    if not any(route.task == "facts" for route in routes) or not any(
        route.task == "coaching" for route in routes
    ):
        raise SealError("configuration_has_no_text_routes")
    routes = tuple(
        replace(
            route,
            provider_id="openai",
            model_id=model,
            recipe_revision=recipe,
            prompt_revision=markers.PROMPT_REVISION_BY_RECIPE[recipe],
        )
        if route.task == "facts"
        else replace(route, provider_id="openai", model_id=model)
        if route.task == "coaching" and report
        else route
        for route in routes
    )
    return providers, routes


def _luna_stages(
    c4: Any,
    c5: Any,
    new: RegistryConfig,
    *,
    flex: bool,
    governance: Any,
    recipe: str = markers.RECIPE,
) -> tuple[Any, Any]:
    """The C4 (one-pass) and C5 templates on GPT-6 Luna: the classic templates' bounds,
    the configuration's OpenAI references and Root's OpenAI governance."""
    if not isinstance(governance, dict) or set(governance) != set(LUNA_SEAL_GOVERNANCE_FIELDS):
        raise SealError("luna_needs_roots_openai_governance")
    if not isinstance(governance[LUNA_GEMINI_NOTICE_FIELD], str) or not (
        governance[LUNA_GEMINI_NOTICE_FIELD].strip()
    ):
        raise SealError("luna_needs_the_gemini_stages_wording")
    model = LUNA_MODEL + (":flex" if flex else "")
    entry = next(
        item for item in new.providers if (item.provider_id, item.model_id) == ("openai", model)
    )
    snapshot = PRICING_SNAPSHOTS[("openai", model)]
    common = {
        "configuration_sha256": new.digest,
        "provider_id": "openai",
        "model_id": model,
        "permission_ref": entry.permission_ref,
        "pricing_ref": snapshot.pricing_ref,
        "provider_terms_ref": entry.provider_terms_ref,
        "privacy_ref": entry.privacy_ref,
        "credential_ref": entry.credential_ref,
        "free_allowance_ref": None,
        "zero_cost_basis": "paid_pricing_evidence",
        "price_evidence_sha256": snapshot.evidence_sha256,
        "max_cost_paise": entry.max_cost_paise,
        **{field: governance[field] for field in LUNA_GOVERNANCE_FIELDS},
    }
    one_pass = {
        **common,
        "recipe_revision": recipe,
        "max_requests": 1,
        "max_completion_tokens": LUNA_COMPLETION_TOKENS,
        "max_input_bytes": max(c4.max_input_bytes, markers.MAX_INPUT_BYTES),
        "max_source_duration_ms": min(c4.max_source_duration_ms, MAX_SOURCE_DURATION_MS),
    }
    coaching = {**common, "max_completion_tokens": min(c5.max_completion_tokens, 8_000)}
    return (
        type(c4).model_validate(c4.model_copy(update=one_pass).model_dump()),
        type(c5).model_validate(c5.model_copy(update=coaching).model_dump()),
    )


def _profile(
    policy: AcquisitionProviderPolicy,
    classic_sha256: str,
    new: RegistryConfig,
    *,
    flex: bool = False,
    one_pass: bool = False,
    luna: Any = None,
    luna_report: bool = True,
    listening_flex: bool = False,
    recipe: str = markers.RECIPE,
) -> AcquisitionProviderProfile:
    stage_set = next(
        (
            stages
            for stages in policy.stage_sets()
            if {item.configuration_sha256 for item in stages} == {classic_sha256}
        ),
        None,
    )
    if stage_set is None:
        raise SealError("policy_does_not_approve_the_classic_configuration")
    c2, c4, c5 = stage_set
    transcription_model = gemini_tiers.flex(MODEL) if flex or listening_flex else MODEL
    entry = next(
        item
        for item in new.providers
        if (item.provider_id, item.model_id) == (PROVIDER, transcription_model)
    )
    gemini = c4 if c4.provider_id == PROVIDER else c5
    if gemini.provider_id != PROVIDER:
        raise SealError("policy_has_no_gemini_text_stage")
    snapshot = PRICING_SNAPSHOTS[(PROVIDER, transcription_model)]
    transcription = c2.model_copy(
        update={
            "configuration_sha256": new.digest,
            "provider_id": PROVIDER,
            "model_id": transcription_model,
            "recipe_revision": gemini_audio.RECIPE,
            "permission_ref": entry.permission_ref,
            "pricing_ref": snapshot.pricing_ref,
            "provider_terms_ref": entry.provider_terms_ref,
            "privacy_ref": entry.privacy_ref,
            "credential_ref": entry.credential_ref,
            "free_allowance_ref": None,
            "privacy_revision": gemini.privacy_revision,
            "privacy_notice": gemini.privacy_notice,
            "zero_cost_basis": "paid_pricing_evidence",
            "price_evidence_sha256": snapshot.evidence_sha256,
            "max_cost_paise": MAX_COST_PAISE,
            "max_source_duration_ms": min(c2.max_source_duration_ms, MAX_SOURCE_DURATION_MS),
            "max_completion_tokens": 0,
        }
    )

    def text(stage: Any) -> Any:
        update: dict[str, Any] = {"configuration_sha256": new.digest}
        if flex and (stage.provider_id, stage.model_id) == (PROVIDER, TEXT_MODEL):
            flex_snapshot = PRICING_SNAPSHOTS[(PROVIDER, gemini_tiers.flex(TEXT_MODEL))]
            update.update(
                model_id=gemini_tiers.flex(TEXT_MODEL),
                pricing_ref=flex_snapshot.pricing_ref,
                price_evidence_sha256=flex_snapshot.evidence_sha256,
            )
        if one_pass and (stage.provider_id, stage.model_id) == (PROVIDER, TEXT_MODEL):
            # The shared Gemini entry's ceiling (validate_route matches it per stage).
            model = update.get("model_id", TEXT_MODEL)
            update["max_cost_paise"] = next(
                item.max_cost_paise
                for item in new.providers
                if (item.provider_id, item.model_id) == (PROVIDER, model)
            )
            if stage.stage == "C4":
                update.update(
                    recipe_revision=recipe,
                    max_requests=1,
                    max_completion_tokens=ONE_PASS_COMPLETION_TOKENS,
                    max_input_bytes=max(stage.max_input_bytes, markers.MAX_INPUT_BYTES),
                    max_source_duration_ms=min(
                        stage.max_source_duration_ms, MAX_SOURCE_DURATION_MS
                    ),
                )
        return type(stage).model_validate(stage.model_copy(update=update).model_dump())

    if luna is not None:
        luna_c4, luna_c5 = _luna_stages(c4, c5, new, flex=flex, governance=luna, recipe=recipe)
        # The Gemini stages say what they do, under the profile's one privacy revision.
        wording = {
            "privacy_revision": luna["privacy_revision"],
            "privacy_notice": luna[LUNA_GEMINI_NOTICE_FIELD],
        }
        heard = type(c2).model_validate(transcription.model_copy(update=wording).model_dump())
        if luna_report:
            return AcquisitionProviderProfile(
                profile_id=versioned(
                    LUNA_LISTENING_FLEX_PROFILE_ID
                    if listening_flex
                    else LUNA_FLEX_PROFILE_ID
                    if flex
                    else LUNA_PROFILE_ID,
                    recipe,
                ),
                stages=(heard, luna_c4, luna_c5),
            )
        # The hybrid: C5 stays on the classic Gemini 3.8 Flash template (on Flex with flex).
        if (c5.provider_id, c5.model_id) != (PROVIDER, TEXT_MODEL):
            raise SealError("policy_c5_is_not_gemini_flash")
        report = text(c5)
        return AcquisitionProviderProfile(
            profile_id=versioned(LUNA_C4_FLEX_PROFILE_ID if flex else LUNA_C4_PROFILE_ID, recipe),
            stages=(
                heard,
                luna_c4,
                type(c5).model_validate(report.model_copy(update=wording).model_dump()),
            ),
        )
    if one_pass and (c4.provider_id, c4.model_id) != (PROVIDER, TEXT_MODEL):
        raise SealError("policy_c4_is_not_gemini_flash")
    stages = (type(c2).model_validate(transcription.model_dump()), text(c4), text(c5))
    profile_id = (
        versioned(ONE_PASS_FLEX_PROFILE_ID if flex else ONE_PASS_PROFILE_ID, recipe)
        if one_pass
        else FLEX_PROFILE_ID
        if flex
        else PROFILE_ID
    )
    return AcquisitionProviderProfile(profile_id=profile_id, stages=stages)


def _with_profile(
    policy: AcquisitionProviderPolicy,
    classic_sha256: str,
    new: RegistryConfig,
    *,
    flex: bool = False,
    one_pass: bool = False,
    luna: Any = None,
    luna_report: bool = True,
    listening_flex: bool = False,
    recipe: str = markers.RECIPE,
    retire: tuple[str, ...] = (),
) -> AcquisitionProviderPolicy:
    profile = _profile(
        policy,
        classic_sha256,
        new,
        flex=flex,
        one_pass=one_pass,
        luna=luna,
        luna_report=luna_report,
        listening_flex=listening_flex,
        recipe=recipe,
    )
    present = {item.profile_id for item in policy.profiles}
    if profile.profile_id in retire:
        raise SealError("cannot_retire_the_profile_being_sealed")
    if any(profile_id not in present for profile_id in retire):
        raise SealError("retired_profile_not_in_policy")
    kept = tuple(
        item
        for item in policy.profiles
        if item.profile_id != profile.profile_id and item.profile_id not in retire
    )
    updated = policy.model_copy(update={"profiles": (*kept, profile)})
    # Strict models: revalidate through JSON, as the host loads the file.
    return AcquisitionProviderPolicy.model_validate_json(updated.model_dump_json(by_alias=True))


def seal(
    bundle: HostedApprovalBundle,
    classic: RegistryConfig,
    new: RegistryConfig,
    *,
    flex: bool = False,
    one_pass: bool = False,
    luna: Any = None,
    luna_report: bool = True,
    listening_flex: bool = False,
    recipe: str = markers.RECIPE,
    retire: tuple[str, ...] = (),
) -> HostedApprovalBundle:
    """The bundle with every classic route kept and the Flash-Lite (or one-pass) profile
    added to each acquisition policy. Revalidated as a whole, exactly as the host loads it.

    ``retire`` names profiles to take out of every policy in the same seal (a policy holds
    at most 8; owner and Root choose which, 23 Oct 2026). Each must be in every policy and
    is never the one being sealed; classic stages are never touched."""
    if bundle.acquisition_policy is None and not bundle.organisation_acquisition_policies:
        raise SealError("bundle_has_no_acquisition_policy")
    if recipe not in markers.RECIPES or (recipe != markers.RECIPE and not one_pass):
        raise SealError("one_pass_recipe_invalid")
    if listening_flex:
        _require_whole_luna(flex=flex, luna=luna is not None, luna_report=luna_report)
    options: dict[str, Any] = {
        "flex": flex,
        "one_pass": one_pass,
        "luna": luna,
        "luna_report": luna_report,
        "listening_flex": listening_flex,
        "recipe": recipe,
        "retire": tuple(retire),
    }
    update: dict[str, Any] = {
        "organisation_acquisition_policies": tuple(
            _with_profile(item, classic.digest, new, **options)
            for item in bundle.organisation_acquisition_policies
        )
    }
    if bundle.acquisition_policy is not None:
        update["acquisition_policy"] = _with_profile(
            bundle.acquisition_policy, classic.digest, new, **options
        )
    sealed = load_hosted_approval_bundle(bundle.model_copy(update=update).to_json())
    for before, after in zip(
        (
            *(() if bundle.acquisition_policy is None else (bundle.acquisition_policy,)),
            *bundle.organisation_acquisition_policies,
        ),
        (
            *(() if sealed.acquisition_policy is None else (sealed.acquisition_policy,)),
            *sealed.organisation_acquisition_policies,
        ),
        strict=True,
    ):
        if after.stages != before.stages:
            raise SealError("classic_routes_changed")
    if sealed.stages != bundle.stages or sealed.allowances != bundle.allowances:
        raise SealError("classic_routes_changed")
    return sealed


# What Root supplies to correct the privacy wording of the all-Gemini profiles, and nothing else
# (owner, 26 Oct 2026: "approve: new privacy revision on production one-pass: Your call audio and
# its transcript go to Google Gemini for transcription and coaching ...").
GEMINI_GOVERNANCE_FIELDS: Final = ("privacy_revision", "privacy_notice")


def acquisition_policies(bundle: HostedApprovalBundle) -> tuple[AcquisitionProviderPolicy, ...]:
    return (
        *(() if bundle.acquisition_policy is None else (bundle.acquisition_policy,)),
        *bundle.organisation_acquisition_policies,
    )


def gemini_profiles(bundle: HostedApprovalBundle) -> tuple[str, ...]:
    """The sealed profiles whose every stage runs on Gemini, so the call's audio and transcript
    go only to Google (Flash-Lite and one-pass, standard and Flex; never a Luna or classic one)."""
    found: list[str] = []
    for policy in acquisition_policies(bundle):
        for profile in policy.profiles:
            if profile.profile_id not in found and all(
                stage.provider_id == PROVIDER for stage in profile.stages
            ):
                found.append(profile.profile_id)
    return tuple(found)


def _without_governance(bundle: HostedApprovalBundle, profiles: tuple[str, ...]) -> Any:
    document = json.loads(bundle.to_json())
    for policy in (
        document.get("acquisition_policy"),
        *(document.get("organisation_acquisition_policies") or ()),
    ):
        for profile in (policy or {}).get("profiles") or ():
            if profile.get("profile_id") in profiles:
                for stage in profile.get("stages") or ():
                    for field in GEMINI_GOVERNANCE_FIELDS:
                        stage.pop(field, None)
    return document


def regovern(
    bundle: HostedApprovalBundle,
    governance: Mapping[str, Any],
    *,
    profiles: tuple[str, ...] | None = None,
) -> HostedApprovalBundle:
    """The bundle with only ``privacy_revision`` and ``privacy_notice`` replaced on every stage of
    the all-Gemini profiles (or the named ones, each all-Gemini), in every acquisition policy.

    A re-seal in place: providers, models, caps, references, classic stages and every other
    profile stay byte-identical, or it is refused. Plans already made keep the wording they
    froze; new plans quote the new revision once Root installs the bundle."""
    if not isinstance(governance, Mapping) or set(governance) != set(GEMINI_GOVERNANCE_FIELDS):
        raise SealError("gemini_governance_invalid")
    if not acquisition_policies(bundle):
        raise SealError("bundle_has_no_acquisition_policy")
    allowed = gemini_profiles(bundle)
    chosen = allowed if profiles is None else tuple(profiles)
    if not chosen or len(set(chosen)) != len(chosen):
        raise SealError("regovern_has_no_profiles")
    if not set(chosen) <= set(allowed):
        raise SealError("regovern_profile_is_not_all_gemini")
    values = {field: governance[field] for field in GEMINI_GOVERNANCE_FIELDS}

    def governed(policy: AcquisitionProviderPolicy) -> AcquisitionProviderPolicy:
        return policy.model_copy(
            update={
                "profiles": tuple(
                    profile.model_copy(
                        update={
                            "stages": tuple(
                                stage.model_copy(update=values) for stage in profile.stages
                            )
                        }
                    )
                    if profile.profile_id in chosen
                    else profile
                    for profile in policy.profiles
                )
            }
        )

    update: dict[str, Any] = {
        "organisation_acquisition_policies": tuple(
            governed(item) for item in bundle.organisation_acquisition_policies
        )
    }
    if bundle.acquisition_policy is not None:
        update["acquisition_policy"] = governed(bundle.acquisition_policy)
    try:
        sealed = load_hosted_approval_bundle(bundle.model_copy(update=update).to_json())
    except ActivationContractError:
        raise SealError("gemini_governance_invalid") from None
    if _without_governance(sealed, chosen) != _without_governance(bundle, chosen):
        raise SealError("regovern_changed_more_than_governance")
    return sealed


#: The longest a renewal may run: the length every approval so far was given.
RENEWAL_MAX_DAYS: Final = 90


def _with_end(document: Any, ends: int, until: int) -> Any:
    """The document with every end equal to ``ends`` moved to ``until``."""
    if isinstance(document, dict):
        return {
            key: until
            if key == "expires_at_epoch" and item == ends
            else _with_end(item, ends, until)
            for key, item in document.items()
        }
    if isinstance(document, list):
        return [_with_end(item, ends, until) for item in document]
    return document


def approval_ends(bundle: HostedApprovalBundle) -> tuple[int, ...]:
    """Every distinct end in the approval: the bundle's, its policies' and its stages'."""

    def found(value: Any) -> set[int]:
        if isinstance(value, dict):
            own = {value["expires_at_epoch"]} if "expires_at_epoch" in value else set()
            return own.union(*(found(item) for item in value.values()))
        if isinstance(value, list):
            return set().union(*(found(item) for item in value))
        return set()

    return tuple(sorted(found(json.loads(bundle.to_json()))))


def renew(bundle: HostedApprovalBundle, *, now: int, days: int) -> HostedApprovalBundle:
    """The same approval until ``days`` from ``now``: only its end moves.

    The bundle's end moves together with every policy and stage that ended on the same second.
    One that was given another end keeps it. The date it was given, providers, models, caps,
    references, wording and approval ids stay byte-identical, or it is refused, so a call under
    way carries on with the approval id it has."""
    if type(now) is not int or type(days) is not int or not 1 <= days <= RENEWAL_MAX_DAYS:
        raise SealError("renewal_days_invalid")
    if now < bundle.issued_at_epoch:
        raise SealError("renewal_starts_before_the_approval")
    ends, until = bundle.expires_at_epoch, now + days * 86_400
    if until <= ends:
        raise SealError("renewal_ends_no_later")

    document = json.loads(bundle.to_json())
    try:
        sealed = load_hosted_approval_bundle(_with_end(document, ends, until))
        sealed.current(now, bundle.environment)
    except ActivationContractError:
        raise SealError("renewal_invalid") from None
    if _with_end(json.loads(sealed.to_json()), until, ends) != document:
        raise SealError("renewal_changed_more_than_dates")
    return sealed
