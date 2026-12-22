"""Seal Gemini 3.1 Flash-Lite as an approved C2 route, keeping every classic route.

Root runs this on the host with the environment's two current files (``--flex`` for the
Flex configuration, a second profile beside the standard one; ``--one-pass`` for the
configuration whose facts route is the one-pass C4 request; ``--one-pass --luna
--openai-governance FILE`` for that request and C5 on GPT-6 Luna, where FILE is Root's JSON
of the OpenAI stages' privacy_revision, privacy_notice, retention_ref and
professional_gate_ref, plus gemini_privacy_notice, the owner-approved wording of the same
profile's Gemini stages (its C2; the hybrid's C5), after the owner confirmed the OpenAI DPA)
(owner, 21 Oct 2026:
"So at least get this on prod now!!!"; docs/ops/ONE-PASS-PRODUCTION.md):

    python scripts/ops/one_pass_c2_seal.py \\
        --bundle /path/to/the/current/hosted-approval.json \\
        --configuration gemini-c2-configuration.json \\
        --classic classic-configuration.json \\
        --out /root/one-pass-c2-seal

- ``--classic``: the active provider configuration (the ``configuration`` column of the
  active ``conversation_provider_configurations`` row; Admin → One pass shows its revision);
- ``--configuration``: the Gemini C2 configuration Admin → One pass → Prepare saved (the
  same row's column for that revision). It must equal what this script derives from
  ``--classic``, so nothing else can be slipped into the seal. For ``--luna`` when the
  classic configuration has no OpenAI GPT-6 Luna entry, the derivation uses the one in
  ``--configuration`` (scripts/data-changes/one-pass-flex-production.py builds it from
  existing records); the summary prints its references for Root to check before installing.
- ``--luna-c4`` (with ``--luna``): the hybrid, only the one-pass C4 request on Luna and C5
  kept on Gemini 3.8 Flash (profiles ``luna-c4-one-pass`` and ``luna-c4-one-pass-flex``).
- ``--listening-flex`` (with ``--one-pass --luna``, never with ``--flex`` or ``--luna-c4``):
  only the listening on Gemini Flex, the one-pass C4 request and C5 on GPT-6 Luna at standard
  speed (profile ``luna-one-pass-listening-flex``). Same inputs and output as ``--luna``.
- ``--retire PROFILE`` (repeatable): take that profile out of every acquisition policy in the
  same seal (a policy holds at most 8 profiles); each must be present, never the new one.
- ``--brain4`` (with ``--one-pass``): the one-pass request is recipe v2, the same read plus
  the Brain 4.0 part (``one_pass.brain4_part``), on its own profiles beside v1's
  (``gemini-one-pass-v2``, ``luna-c4-one-pass-v2``, each with ``-flex``).
- ``--gemini-governance FILE`` alone (with ``--bundle`` and ``--out``; owner, 26 Oct 2026, a new
  privacy revision on production one-pass): a re-seal in place. FILE is Root's JSON of exactly
  ``privacy_revision`` and ``privacy_notice``; they replace those two fields on every stage of the
  all-Gemini profiles (``--profile`` names some instead; repeatable). Refused unless every other
  byte of the bundle is unchanged (``c2_route.regovern``). The summary prints the wording before
  and after.
- ``--renew-days DAYS`` alone (with ``--bundle`` and ``--out``; 22 Dec 2026): the same approval for
  that many days more from now, at most 90. Only its end moves (``c2_route.renew``); refused
  unless every other byte is unchanged. The owner says yes first. Its output can be the
  ``--bundle`` of another seal.

Writes ``hosted-approval.json`` (canonical bytes) and ``hosted-approval.sha256`` to
``--out`` and prints a content-free summary: the old and new digests, the profile added
per acquisition policy, and that every classic stage is byte-identical. Nothing is
installed: putting the file and its digest into the release metadata stays Root's step.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

from ac_platform.conversation_intelligence.activation_contract import load_hosted_approval_bundle
from ac_platform.conversation_intelligence.provider_registry import parse_registry_config
from ac_platform.one_pass import c2_route, markers


def _configuration(path: Path) -> object:
    """A configuration file as Root has it: the configuration itself, or the data change's
    export of it, ``{"export": <name>, "configuration": {...}}``
    (scripts/data-changes/one-pass-flex-production.py export; Luna on staging, 15 Nov 2026:
    the seal refused the export as it came, invalid_registry_config_fields)."""

    raw = json.loads(path.read_text())
    if isinstance(raw, dict) and set(raw) == {"export", "configuration"}:
        return raw["configuration"]
    return raw


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="one_pass_c2_seal")
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--classic", type=Path)
    parser.add_argument("--configuration", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument(
        "--flex",
        action="store_true",
        help="seal the Flex configuration (C2, C4 and C5 on Gemini Flex) instead",
    )
    parser.add_argument(
        "--one-pass",
        action="store_true",
        help="seal the one-pass configuration (C4 as one request over the whole call)",
    )
    parser.add_argument(
        "--luna",
        action="store_true",
        help="with --one-pass: the one-pass request and C5 on OpenAI GPT-6 Luna",
    )
    parser.add_argument(
        "--openai-governance",
        type=Path,
        help=(
            "with --luna: Root's JSON of the OpenAI stages' privacy and retention references"
            " and gemini_privacy_notice (the profile's Gemini stages' wording)"
        ),
    )
    parser.add_argument(
        "--luna-c4",
        action="store_true",
        help="with --luna: only the one-pass C4 request on Luna, C5 kept on Gemini 3.8 Flash",
    )
    parser.add_argument(
        "--listening-flex",
        action="store_true",
        help="with --luna: only the listening (C2) on Gemini Flex, C4 and C5 at standard speed",
    )
    parser.add_argument(
        "--retire",
        action="append",
        default=[],
        metavar="PROFILE",
        help="take this profile out of every policy in the same seal (repeatable)",
    )
    parser.add_argument(
        "--brain4",
        action="store_true",
        help="with --one-pass: recipe v2, the one-pass request plus the Brain 4.0 part",
    )
    parser.add_argument(
        "--gemini-governance",
        type=Path,
        help="alone: privacy_revision and privacy_notice for the all-Gemini profiles (JSON)",
    )
    parser.add_argument(
        "--profile",
        action="append",
        default=[],
        metavar="PROFILE",
        help="with --gemini-governance: only this all-Gemini profile (repeatable)",
    )
    parser.add_argument(
        "--renew-days",
        type=int,
        metavar="DAYS",
        help="alone: the same approval for this many days more from now, only its end moved",
    )
    arguments = parser.parse_args(argv)
    if arguments.renew_days is not None:
        return _renew(arguments)
    if arguments.gemini_governance is not None:
        return _regovern(arguments)
    if arguments.profile:
        print(json.dumps({"refused": "profile_needs_gemini_governance"}), file=sys.stderr)
        return 2
    if arguments.classic is None or arguments.configuration is None:
        print(json.dumps({"refused": "classic_and_configuration_required"}), file=sys.stderr)
        return 2
    governance = None
    if arguments.brain4 and not arguments.one_pass:
        print(json.dumps({"refused": "brain4_needs_one_pass"}), file=sys.stderr)
        return 2
    recipe = markers.RECIPE_V2 if arguments.brain4 else markers.RECIPE
    if arguments.luna_c4 and not arguments.luna:
        print(json.dumps({"refused": "luna_c4_needs_luna"}), file=sys.stderr)
        return 2
    if arguments.listening_flex and (
        arguments.flex or arguments.luna_c4 or not arguments.one_pass or not arguments.luna
    ):
        print(
            json.dumps({"refused": "listening_flex_needs_one_pass_and_luna_alone"}),
            file=sys.stderr,
        )
        return 2
    if arguments.luna:
        if not arguments.one_pass or arguments.openai_governance is None:
            print(
                json.dumps({"refused": "luna_needs_one_pass_and_openai_governance"}),
                file=sys.stderr,
            )
            return 2
        governance = json.loads(arguments.openai_governance.read_text())
    bundle = load_hosted_approval_bundle(arguments.bundle.read_bytes())
    classic = parse_registry_config(_configuration(arguments.classic))
    saved = parse_registry_config(_configuration(arguments.configuration))
    luna_key = ("openai", c2_route.LUNA_MODEL)
    openai = None
    if arguments.luna and not any(
        (item.provider_id, item.model_id) == luna_key for item in classic.providers
    ):
        # The entry the data change built from existing records; Root checks its references.
        openai = next(
            (item for item in saved.providers if (item.provider_id, item.model_id) == luna_key),
            None,
        )
    derived = c2_route.derive_configuration(
        classic,
        flex=arguments.flex,
        one_pass=arguments.one_pass,
        luna=arguments.luna,
        openai=openai,
        luna_report=not arguments.luna_c4,
        listening_flex=arguments.listening_flex,
        recipe=recipe,
    )
    if saved.digest != derived.digest:
        print(
            json.dumps({"refused": "configuration_is_not_the_derived_one", "saved": saved.digest}),
            file=sys.stderr,
        )
        return 2
    sealed = c2_route.seal(
        bundle,
        classic,
        derived,
        flex=arguments.flex,
        one_pass=arguments.one_pass,
        luna=governance,
        luna_report=not arguments.luna_c4,
        listening_flex=arguments.listening_flex,
        recipe=recipe,
        retire=tuple(arguments.retire),
    )
    arguments.out.mkdir(parents=True, exist_ok=True, mode=0o700)
    (arguments.out / "hosted-approval.json").write_bytes(sealed.to_json())
    (arguments.out / "hosted-approval.sha256").write_text(sealed.digest + "\n")
    policies = (
        *(() if sealed.acquisition_policy is None else (sealed.acquisition_policy,)),
        *sealed.organisation_acquisition_policies,
    )
    openai_summary: dict[str, object] = {}
    if arguments.luna:
        entry = next(
            item for item in derived.providers if (item.provider_id, item.model_id) == luna_key
        )
        openai_summary["openai_entry"] = {
            "from": "configuration" if openai is not None else "classic",
            **{
                field: getattr(entry, field)
                for field in (
                    "credential_ref",
                    "provider_terms_ref",
                    "privacy_ref",
                    "permission_ref",
                    "endpoint_approval_ref",
                )
            },
        }
    print(
        json.dumps(
            {
                "environment": sealed.environment,
                "bundle_before": bundle.digest,
                "bundle_after": sealed.digest,
                "classic_configuration": classic.digest,
                "gemini_c2_configuration": derived.digest,
                "recipe": recipe,
                "retired": list(arguments.retire),
                "profile": c2_route.versioned(
                    (
                        c2_route.LUNA_C4_FLEX_PROFILE_ID
                        if arguments.flex
                        else c2_route.LUNA_C4_PROFILE_ID
                    )
                    if arguments.luna_c4
                    else (
                        c2_route.LUNA_LISTENING_FLEX_PROFILE_ID
                        if arguments.listening_flex
                        else c2_route.LUNA_FLEX_PROFILE_ID
                        if arguments.flex
                        else c2_route.LUNA_PROFILE_ID
                    )
                    if arguments.luna
                    else (
                        c2_route.ONE_PASS_FLEX_PROFILE_ID
                        if arguments.flex
                        else c2_route.ONE_PASS_PROFILE_ID
                    )
                    if arguments.one_pass
                    else c2_route.FLEX_PROFILE_ID
                    if arguments.flex
                    else c2_route.PROFILE_ID,
                    recipe,
                ),
                "policies": [str(item.tenant_id) for item in policies],
                "profiles_per_policy": [len(item.profiles) for item in policies],
                "classic_stages_unchanged": True,
                **openai_summary,
            },
            indent=2,
        )
    )
    return 0


def _wording(bundle: object, profiles: tuple[str, ...]) -> list[dict[str, str]]:
    seen: list[dict[str, str]] = []
    for policy in c2_route.acquisition_policies(bundle):  # type: ignore[arg-type]
        for profile in policy.profiles:
            if profile.profile_id in profiles:
                for stage in profile.stages:
                    item = {
                        field: getattr(stage, field) for field in c2_route.GEMINI_GOVERNANCE_FIELDS
                    }
                    if item not in seen:
                        seen.append(item)
    return seen


def _regovern(arguments: argparse.Namespace) -> int:
    """The privacy wording of the all-Gemini profiles, re-sealed in place (nothing else)."""
    others = (
        arguments.classic,
        arguments.configuration,
        arguments.openai_governance,
    )
    flags = (
        arguments.flex,
        arguments.one_pass,
        arguments.luna,
        arguments.luna_c4,
        arguments.listening_flex,
        arguments.brain4,
        arguments.retire,
    )
    if any(item is not None for item in others) or any(flags):
        print(json.dumps({"refused": "gemini_governance_is_its_own_seal"}), file=sys.stderr)
        return 2
    bundle = load_hosted_approval_bundle(arguments.bundle.read_bytes())
    governance = json.loads(arguments.gemini_governance.read_text())
    try:
        sealed = c2_route.regovern(bundle, governance, profiles=tuple(arguments.profile) or None)
    except c2_route.SealError as error:
        print(json.dumps({"refused": str(error)}), file=sys.stderr)
        return 2
    profiles = tuple(arguments.profile) or c2_route.gemini_profiles(bundle)
    arguments.out.mkdir(parents=True, exist_ok=True, mode=0o700)
    (arguments.out / "hosted-approval.json").write_bytes(sealed.to_json())
    (arguments.out / "hosted-approval.sha256").write_text(sealed.digest + "\n")
    policies = c2_route.acquisition_policies(sealed)
    print(
        json.dumps(
            {
                "environment": sealed.environment,
                "mode": "regovern",
                "bundle_before": bundle.digest,
                "bundle_after": sealed.digest,
                "profiles": list(profiles),
                "policies": [str(item.tenant_id) for item in policies],
                "stages_changed": sum(
                    len(profile.stages)
                    for policy in policies
                    for profile in policy.profiles
                    if profile.profile_id in profiles
                ),
                "wording_before": _wording(bundle, profiles),
                "wording_after": _wording(sealed, profiles),
                "everything_else_unchanged": True,
            },
            indent=2,
        )
    )
    return 0


def _renew(arguments: argparse.Namespace) -> int:
    """The approval as it stands for a while longer (nothing but its end)."""
    alone = {"bundle", "out", "renew_days"}
    if any(value for name, value in vars(arguments).items() if name not in alone):
        print(json.dumps({"refused": "renewal_is_its_own_seal"}), file=sys.stderr)
        return 2
    bundle = load_hosted_approval_bundle(arguments.bundle.read_bytes())
    try:
        sealed = c2_route.renew(bundle, now=int(time.time()), days=arguments.renew_days)
    except c2_route.SealError as error:
        print(json.dumps({"refused": str(error)}), file=sys.stderr)
        return 2
    arguments.out.mkdir(parents=True, exist_ok=True, mode=0o700)
    (arguments.out / "hosted-approval.json").write_bytes(sealed.to_json())
    (arguments.out / "hosted-approval.sha256").write_text(sealed.digest + "\n")
    print(
        json.dumps(
            {
                "environment": sealed.environment,
                "mode": "renew",
                "bundle_before": bundle.digest,
                "bundle_after": sealed.digest,
                "end_before": _utc(bundle.expires_at_epoch),
                "end_after": _utc(sealed.expires_at_epoch),
                # A policy or stage given an end of its own keeps it: read these before installing.
                "other_ends": [
                    _utc(end)
                    for end in c2_route.approval_ends(sealed)
                    if end != sealed.expires_at_epoch
                ],
                "policies": [str(i.tenant_id) for i in c2_route.acquisition_policies(sealed)],
                "everything_else_unchanged": True,
            },
            indent=2,
        )
    )
    return 0


def _utc(epoch: int) -> str:
    return datetime.fromtimestamp(epoch, UTC).isoformat()


if __name__ == "__main__":
    raise SystemExit(main())
