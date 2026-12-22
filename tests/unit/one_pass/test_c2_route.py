"""Gemini 3.1 Flash-Lite as the sealed C2 route: the derived configuration, the bundle
that keeps every classic route, and the owner's gate on the switch. Fictional ids only."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest

from ac_platform.conversation_intelligence import gemini_audio
from ac_platform.conversation_intelligence.activation_contract import load_hosted_approval_bundle
from ac_platform.conversation_intelligence.application import ConversationDenied
from ac_platform.conversation_intelligence.provider_admin import (
    ConversationProviderAdmin,
    flex_tasks,
)
from ac_platform.identity import sign_in_methods
from ac_platform.one_pass import c2_route, markers
from tests.unit.conversation_intelligence.test_provider_activation import (
    _approved_bundle,
    _registry_config,
    _row,
)


def _classic() -> tuple[object, object]:
    config = _registry_config(
        "approved-gemini-base-v1", funded=True, text_provider="gemini", text_cost_paise=40
    )
    bundle = _approved_bundle(config, funded=True, text_provider="gemini", text_cost_paise=40)
    # Room for one more paid route in the project cap (as production's cap has).
    return config, bundle.model_copy(update={"budget_cap_paise": 1_000_000})


def test_the_derived_configuration_changes_only_the_transcription_route() -> None:
    classic, _ = _classic()
    new = c2_route.derive_configuration(classic)
    routes = {route.task: route for route in new.routes}
    assert (routes["asr"].provider_id, routes["asr"].model_id) == ("gemini", gemini_audio.MODEL)
    assert routes["asr"].recipe_revision == gemini_audio.RECIPE
    old = {route.task: route for route in classic.routes}
    assert routes["facts"] == old["facts"] and routes["coaching"] == old["coaching"]
    entry = next(item for item in new.providers if item.model_id == gemini_audio.MODEL)
    gemini = next(item for item in classic.providers if item.provider_id == "gemini")
    assert entry.credential_ref == gemini.credential_ref
    assert entry.privacy_ref == gemini.privacy_ref and entry.permission_ref == gemini.permission_ref
    assert entry.max_cost_paise == c2_route.MAX_COST_PAISE
    assert new.policy == classic.policy and new.digest != classic.digest
    with pytest.raises(c2_route.SealError, match="already_transcribes_on_gemini"):
        c2_route.derive_configuration(new)


def test_the_sealed_bundle_keeps_every_classic_route_and_approves_the_new_one() -> None:
    classic, bundle = _classic()
    new = c2_route.derive_configuration(classic)
    sealed = c2_route.seal(bundle, classic, new)
    policy, before = sealed.acquisition_policy, bundle.acquisition_policy
    assert policy is not None and before is not None
    assert policy.stages == before.stages  # every classic route kept
    assert [profile.profile_id for profile in policy.profiles] == [c2_route.PROFILE_ID]
    # Both configurations activate; only their C2 routes differ.
    old = ConversationProviderAdmin._approved_configuration(_row(classic), sealed)
    now = ConversationProviderAdmin._approved_configuration(_row(new), sealed)
    assert [(d.provider_id, d.model_id) for d in old][0] == ("elevenlabs", "scribe_v2")
    assert [(d.provider_id, d.model_id, d.max_cost_paise) for d in now][0] == (
        "gemini",
        gemini_audio.MODEL,
        c2_route.MAX_COST_PAISE,
    )
    assert [(d.provider_id, d.model_id) for d in now][1:] == [
        (d.provider_id, d.model_id) for d in old
    ][1:]
    # The file Root installs reads back as the same bundle; sealing again changes nothing.
    assert load_hosted_approval_bundle(sealed.to_json()).digest == sealed.digest
    assert c2_route.seal(sealed, classic, new).digest == sealed.digest
    # A bundle that does not approve the classic configuration is refused.
    other = _registry_config("other-v1", funded=True, text_provider="gemini", text_cost_paise=40)
    with pytest.raises(c2_route.SealError, match="does_not_approve_the_classic"):
        c2_route.seal(bundle, other, c2_route.derive_configuration(other))


class _Database:
    def __init__(self, current: object) -> None:
        self.current = current

    async def get(self, _model: object, _key: object) -> object:
        return self.current


def _admin(current_config: object | None) -> ConversationProviderAdmin:
    admin = ConversationProviderAdmin.__new__(ConversationProviderAdmin)
    admin.application = SimpleNamespace(clock=lambda: datetime.now(UTC))  # type: ignore[assignment]
    admin.database = _Database(None if current_config is None else _row(current_config))  # type: ignore[assignment]

    async def active(_tenant: object) -> object:
        return None if current_config is None else SimpleNamespace(configuration_id=uuid4())

    admin._active = active  # type: ignore[method-assign]
    return admin


@pytest.mark.asyncio
async def test_switching_transcription_to_gemini_is_the_owners_action(monkeypatch) -> None:
    classic, _ = _classic()
    new = c2_route.derive_configuration(classic)
    actor = SimpleNamespace(tenant_id=uuid4(), person_id=uuid4(), session_id=uuid4())
    fresh = {"value": True}

    async def is_fresh(_database: object, _session: object, _now: object) -> bool:
        return fresh["value"]

    monkeypatch.setattr(sign_in_methods, "session_is_fresh", is_fresh)
    admin = _admin(classic)
    reason = "Owner, 21 Oct: So at least get this on prod now"
    for confirm, said, words in (
        (None, reason, "Type one_pass"),
        ("yes", reason, "Type one_pass"),
        ("one_pass", "ok", "owner's words"),
    ):
        with pytest.raises(ConversationDenied, match=words):
            await admin._owner_gate(actor, _row(new), confirm=confirm, reason=said)
    fresh["value"] = False
    with pytest.raises(ConversationDenied, match="Sign in again"):
        await admin._owner_gate(actor, _row(new), confirm="one_pass", reason=reason)
    fresh["value"] = True
    assert await admin._owner_gate(actor, _row(new), confirm="one_pass", reason=reason)
    # Back to Scribe, or any other change, needs nothing more: the one-click fallback.
    assert not await _admin(new)._owner_gate(actor, _row(classic), confirm=None, reason=None)
    assert not await _admin(new)._owner_gate(actor, _row(new), confirm=None, reason=None)


def test_the_host_script_seals_only_the_derived_configuration(tmp_path, capsys) -> None:
    import json

    from scripts.ops import one_pass_c2_seal

    classic, bundle = _classic()
    derived = c2_route.derive_configuration(classic)
    (tmp_path / "bundle.json").write_bytes(bundle.to_json())
    (tmp_path / "classic.json").write_text(json.dumps(classic.as_dict()))
    (tmp_path / "gemini.json").write_text(json.dumps(derived.as_dict()))
    out = tmp_path / "out"
    arguments = [
        "--bundle",
        str(tmp_path / "bundle.json"),
        "--classic",
        str(tmp_path / "classic.json"),
        "--configuration",
        str(tmp_path / "gemini.json"),
        "--out",
        str(out),
    ]
    assert one_pass_c2_seal.main(arguments) == 0
    summary = json.loads(capsys.readouterr().out)
    sealed = load_hosted_approval_bundle((out / "hosted-approval.json").read_bytes())
    assert (out / "hosted-approval.sha256").read_text().strip() == sealed.digest
    assert summary["bundle_after"] == sealed.digest != summary["bundle_before"]
    assert summary["gemini_c2_configuration"] == derived.digest
    # A configuration other than the derived one is never sealed.
    other = classic.as_dict()
    other["revision"] = "slipped-in"
    (tmp_path / "gemini.json").write_text(json.dumps(other))
    assert one_pass_c2_seal.main(arguments) == 2


def test_the_flex_configuration_and_profile_keep_standard_ceilings() -> None:
    classic, bundle = _classic()
    flex = c2_route.derive_configuration(classic, flex=True)
    routes = {route.task: route for route in flex.routes}
    assert routes["asr"].model_id == gemini_audio.MODEL + ":flex"
    assert routes["facts"].model_id == routes["coaching"].model_id == "gemini-3.8-flash:flex"
    standard = c2_route.derive_configuration(classic)
    sealed = c2_route.seal(c2_route.seal(bundle, classic, standard), classic, flex, flex=True)
    policy = sealed.acquisition_policy
    assert policy is not None and policy.stages == bundle.acquisition_policy.stages
    assert [p.profile_id for p in policy.profiles] == [
        c2_route.PROFILE_ID,
        c2_route.FLEX_PROFILE_ID,
    ]
    dispatches = ConversationProviderAdmin._approved_configuration(_row(flex), sealed)
    old = ConversationProviderAdmin._approved_configuration(_row(classic), sealed)
    assert [(d.model_id, d.max_cost_paise) for d in dispatches] == [
        (gemini_audio.MODEL + ":flex", c2_route.MAX_COST_PAISE),
        ("gemini-3.8-flash:flex", old[1].max_cost_paise),
        ("gemini-3.8-flash:flex", old[2].max_cost_paise),
    ]
    # Both Gemini configurations and the classic one stay activatable.
    assert ConversationProviderAdmin._approved_configuration(_row(standard), sealed)


@pytest.mark.asyncio
async def test_switching_to_flex_is_the_owners_action_and_back_is_one_click(monkeypatch) -> None:
    classic, _ = _classic()
    standard = c2_route.derive_configuration(classic)
    flex = c2_route.derive_configuration(classic, flex=True)
    actor = SimpleNamespace(tenant_id=uuid4(), person_id=uuid4(), session_id=uuid4())

    async def is_fresh(_database: object, _session: object, _now: object) -> bool:
        return True

    monkeypatch.setattr(sign_in_methods, "session_is_fresh", is_fresh)
    with pytest.raises(ConversationDenied, match="Type one_pass"):
        await _admin(standard)._owner_gate(actor, _row(flex), confirm=None, reason=None)
    assert await _admin(standard)._owner_gate(
        actor, _row(flex), confirm="one_pass", reason="Owner: Flex after the latency check"
    )
    assert not await _admin(flex)._owner_gate(actor, _row(standard), confirm=None, reason=None)
    assert not await _admin(flex)._owner_gate(actor, _row(classic), confirm=None, reason=None)


def test_the_one_pass_configuration_and_profile() -> None:
    from ac_platform.one_pass import markers

    classic, bundle = _classic()
    for flex in (False, True):
        one_pass = c2_route.derive_configuration(classic, flex=flex, one_pass=True)
        text_model = "gemini-3.8-flash" + (":flex" if flex else "")
        routes = {route.task: route for route in one_pass.routes}
        assert routes["asr"].model_id == gemini_audio.MODEL + (":flex" if flex else "")
        assert (routes["facts"].model_id, routes["facts"].recipe_revision) == (
            text_model,
            markers.RECIPE,
        )
        assert routes["facts"].prompt_revision == markers.PROMPT_REVISION
        old = {route.task: route for route in classic.routes}
        assert routes["coaching"].recipe_revision == old["coaching"].recipe_revision
        entry = next(item for item in one_pass.providers if item.model_id == text_model)
        assert entry.max_cost_paise == c2_route.ONE_PASS_MAX_COST_PAISE
        sealed = c2_route.seal(bundle, classic, one_pass, flex=flex, one_pass=True)
        policy, before = sealed.acquisition_policy, bundle.acquisition_policy
        assert policy is not None and before is not None
        assert policy.stages == before.stages  # every classic route kept
        (profile,) = policy.profiles
        assert profile.profile_id == (
            c2_route.ONE_PASS_FLEX_PROFILE_ID if flex else c2_route.ONE_PASS_PROFILE_ID
        )
        _, c4, c5 = profile.stages
        assert (c4.recipe_revision, c4.max_requests, c4.max_completion_tokens) == (
            markers.RECIPE,
            1,
            c2_route.ONE_PASS_COMPLETION_TOKENS,
        )
        assert c4.max_input_bytes >= markers.MAX_INPUT_BYTES
        assert c4.max_cost_paise == c5.max_cost_paise == c2_route.ONE_PASS_MAX_COST_PAISE
        assert c5.recipe_revision == before.stages[2].recipe_revision
        dispatches = ConversationProviderAdmin._approved_configuration(_row(one_pass), sealed)
        assert [(d.model_id, d.recipe_revision) for d in dispatches][1] == (
            text_model,
            markers.RECIPE,
        )
        # The classic configuration stays activatable: one click back.
        assert ConversationProviderAdmin._approved_configuration(_row(classic), sealed)
    # Today's profiles are unchanged by the one-pass option.
    standard = c2_route.derive_configuration(classic)
    assert standard.digest == c2_route.derive_configuration(classic, one_pass=False).digest


@pytest.mark.asyncio
async def test_switching_to_one_pass_is_the_owners_action_and_back_is_one_click(
    monkeypatch,
) -> None:
    classic, _ = _classic()
    standard = c2_route.derive_configuration(classic)
    one_pass = c2_route.derive_configuration(classic, one_pass=True)
    actor = SimpleNamespace(tenant_id=uuid4(), person_id=uuid4(), session_id=uuid4())

    async def is_fresh(_database: object, _session: object, _now: object) -> bool:
        return True

    monkeypatch.setattr(sign_in_methods, "session_is_fresh", is_fresh)
    with pytest.raises(ConversationDenied, match="Type one_pass"):
        await _admin(standard)._owner_gate(actor, _row(one_pass), confirm=None, reason=None)
    assert await _admin(standard)._owner_gate(
        actor, _row(one_pass), confirm="one_pass", reason="Owner, 21 Oct: build B now"
    )
    assert not await _admin(one_pass)._owner_gate(actor, _row(standard), confirm=None, reason=None)
    assert not await _admin(one_pass)._owner_gate(actor, _row(classic), confirm=None, reason=None)


GOVERNANCE = {
    "privacy_revision": "privacy-openai-20261021-v1",
    "privacy_notice": "Synthetic test notice: OpenAI processes this call under a signed DPA.",
    "retention_ref": "ref:retention/openai-zero",
    "professional_gate_ref": "ref:professional/openai-1",
    "gemini_privacy_notice": "Synthetic test notice: Google Gemini transcribes this call.",
}


def _with_openai(config: object) -> object:
    from dataclasses import replace

    from tests.database.test_conversation_authority_postgresql import _provider, _refs

    openai = replace(
        _provider("openai", "gpt-6-luna", c2_route.LUNA_ENDPOINT, max_cost_paise=40),
        **{key: value for key, value in _refs("openai", paid=True).items() if key != "pricing_ref"},
    )
    return replace(config, providers=(*config.providers, openai))


def test_the_luna_configuration_and_profile() -> None:
    from ac_platform.one_pass import markers

    classic, bundle = _classic()
    with pytest.raises(c2_route.SealError, match="no_openai_luna_provider"):
        c2_route.derive_configuration(classic, one_pass=True, luna=True)
    with pytest.raises(c2_route.SealError, match="luna_is_the_one_pass_route"):
        c2_route.derive_configuration(_with_openai(classic), luna=True)
    with_openai = _with_openai(classic)
    for flex in (False, True):
        luna = c2_route.derive_configuration(with_openai, flex=flex, one_pass=True, luna=True)
        model = "gpt-6-luna" + (":flex" if flex else "")
        routes = {route.task: route for route in luna.routes}
        assert routes["asr"].model_id == gemini_audio.MODEL + (":flex" if flex else "")
        assert (routes["facts"].provider_id, routes["facts"].model_id) == ("openai", model)
        assert routes["facts"].recipe_revision == markers.RECIPE
        assert (routes["coaching"].provider_id, routes["coaching"].model_id) == ("openai", model)
        entry = next(item for item in luna.providers if item.model_id == model)
        assert entry.max_cost_paise == c2_route.LUNA_MAX_COST_PAISE
        assert entry.credential_ref == "ref:credential:openai"
    # The classic bundle approves the Scribe configuration; the Luna profile needs Root's
    # OpenAI governance.
    with_bundle = bundle.model_copy(
        update={
            "acquisition_policy": bundle.acquisition_policy.model_copy(
                update={
                    "stages": tuple(
                        stage.model_copy(update={"configuration_sha256": with_openai.digest})
                        for stage in bundle.acquisition_policy.stages
                    )
                }
            )
        }
    )
    luna = c2_route.derive_configuration(with_openai, flex=True, one_pass=True, luna=True)
    with pytest.raises(c2_route.SealError, match="openai_governance"):
        c2_route.seal(with_bundle, with_openai, luna, flex=True, one_pass=True, luna={})
    # Without the Gemini stages' own wording, a Luna C2 would copy the classic notice
    # ("Your audio goes to ElevenLabs"), untrue for Flash-Lite (13 Nov 2026): refused.
    without = {k: v for k, v in GOVERNANCE.items() if k != "gemini_privacy_notice"}
    for governance, code in (
        (without, "openai_governance"),
        ({**GOVERNANCE, "gemini_privacy_notice": " "}, "gemini_stages_wording"),
        ({**GOVERNANCE, "gemini_privacy_notice": None}, "gemini_stages_wording"),
    ):
        with pytest.raises(c2_route.SealError, match=code):
            c2_route.seal(with_bundle, with_openai, luna, flex=True, one_pass=True, luna=governance)
    sealed = c2_route.seal(
        with_bundle, with_openai, luna, flex=True, one_pass=True, luna=GOVERNANCE
    )
    (profile,) = sealed.acquisition_policy.profiles
    assert profile.profile_id == c2_route.LUNA_FLEX_PROFILE_ID
    heard, c4, c5 = profile.stages
    assert (heard.provider_id, heard.privacy_notice) == (
        "gemini",
        GOVERNANCE["gemini_privacy_notice"],
    )
    # One privacy revision for the whole profile; the classic wording reaches no stage.
    assert {stage.privacy_revision for stage in profile.stages} == {GOVERNANCE["privacy_revision"]}
    assert not any("ElevenLabs" in stage.privacy_notice for stage in profile.stages)
    assert (c4.provider_id, c4.model_id, c4.recipe_revision) == (
        "openai",
        "gpt-6-luna:flex",
        markers.RECIPE,
    )
    assert (c4.max_requests, c4.max_completion_tokens) == (1, c2_route.LUNA_COMPLETION_TOKENS)
    assert c5.provider_id == "openai" and c5.max_completion_tokens <= 8_000
    for stage in (c4, c5):
        assert stage.privacy_notice == GOVERNANCE["privacy_notice"]
        assert stage.retention_ref == GOVERNANCE["retention_ref"]
        assert stage.max_cost_paise == c2_route.LUNA_MAX_COST_PAISE
    assert ConversationProviderAdmin._approved_configuration(_row(luna), sealed)
    assert ConversationProviderAdmin._approved_configuration(_row(with_openai), sealed)


@pytest.mark.asyncio
async def test_switching_onto_openai_needs_the_owners_dpa_word(monkeypatch) -> None:
    classic, _ = _classic()
    with_openai = _with_openai(classic)
    standard = c2_route.derive_configuration(with_openai)
    luna = c2_route.derive_configuration(with_openai, one_pass=True, luna=True)
    actor = SimpleNamespace(tenant_id=uuid4(), person_id=uuid4(), session_id=uuid4())

    async def is_fresh(_database: object, _session: object, _now: object) -> bool:
        return True

    monkeypatch.setattr(sign_in_methods, "session_is_fresh", is_fresh)
    reason = "Owner, 21 Oct: I have signed the OpenAI DPA"
    with pytest.raises(ConversationDenied, match="openai_dpa_signed"):
        await _admin(standard)._owner_gate(actor, _row(luna), confirm="one_pass", reason=reason)
    assert await _admin(standard)._owner_gate(
        actor, _row(luna), confirm="openai_dpa_signed", reason=reason
    )
    # Off OpenAI again is one click.
    assert not await _admin(luna)._owner_gate(actor, _row(standard), confirm=None, reason=None)


def _bundle_for(bundle: object, config: object) -> object:
    """The same approval, its classic stages approving ``config``."""
    policy = bundle.acquisition_policy
    stages = tuple(
        stage.model_copy(update={"configuration_sha256": config.digest}) for stage in policy.stages
    )
    return bundle.model_copy(
        update={"acquisition_policy": policy.model_copy(update={"stages": stages})}
    )


# Recorded from the code as it was before the listening-only Flex choice (22 Dec 2026): the
# profile, the options that make it, its configuration's digest, its sealed stages' digest.
# A production seal holds these digests: an existing choice must never move.
PINNED_CHOICES = (
    (
        "gemini-flash-lite-c2",
        {},
        "2836d92e63eaa8c4a86d8f272d7f1b2b5af51159791d77286a54346422e44120",
        "d29bd6e029110ce1c74300f0cbbab06bfa54877df2f53e807874dbb6556ba4bd",
    ),
    (
        "gemini-flash-lite-c2-flex",
        {"flex": True},
        "7385b815ca4e2511e7bab480724c2ef39d130a9dd67381f9f01f56760be3531d",
        "488b094aabb0f2c09a319da0fa02a453ef6a06ff2c69c56c9d951bd36ffa3d00",
    ),
    (
        "gemini-one-pass",
        {"one_pass": True},
        "3ce310f9a89a6bd96090735422a1c3d5633b20abc6605b1e9fa43a9805c3e7bb",
        "abde11d15595caab7cb578615319245cfa9c674146d34b6394e2cbd79a8348a1",
    ),
    (
        "gemini-one-pass-flex",
        {"flex": True, "one_pass": True},
        "f987baa84cf461e1dd0c6c79daec3c4c1659432fb06b591441dcdcb20ecbaf0b",
        "50f26d0d9841f0a621e4fd80adaca68e0aa79d11656788358b7c3ff1fd4b7011",
    ),
    (
        "gemini-one-pass-v2",
        {"one_pass": True, "recipe": markers.RECIPE_V2},
        "a1ecd32b47d16614897a74c853236cd751e7a3b946123e59ef801ae197f0ba4c",
        "5abe7b47a6636e1800fdf095736228760f434281adde97ab814b23b40eef13f8",
    ),
    (
        "gemini-one-pass-v2-flex",
        {"flex": True, "one_pass": True, "recipe": markers.RECIPE_V2},
        "b921fe5aa1fa7f4c57b7a7eb1bc1dc15847e901cb950702a84c7cc753f8d8652",
        "c12408c123e2f0ac636efb532bc78a473b3cbf4e96a795c85e769e5b2fd1c68d",
    ),
    (
        "luna-c4-one-pass",
        {"one_pass": True, "luna": True, "luna_report": False},
        "6b4232ecf353309d656bdd26d1f4e5b0016fd7ac0332e8bb85fee3f6bc64b4bc",
        "90e236eae5404f594ab88d65c71778a045272117bb1de3e57adbbe0bc9e25a6f",
    ),
    (
        "luna-c4-one-pass-flex",
        {"flex": True, "one_pass": True, "luna": True, "luna_report": False},
        "79ec02535c0afbfd4c30c5731d5e71714f09308bd8b4b76827cfd0652db27b2f",
        "d174331d4e93093ac43feaafb06e5cdd62db19e760fee6ac7c6b1efaa783bbf9",
    ),
    (
        "luna-c4-one-pass-v2",
        {"one_pass": True, "luna": True, "luna_report": False, "recipe": markers.RECIPE_V2},
        "7965b48177f160e244faf959b3541c0f8beafaca882a33125b1aed8e625553e8",
        "ddaee0c0a65cbfc71c20123926db67c1456a0888eb1be21ec629c3fef601aaf3",
    ),
    (
        "luna-c4-one-pass-v2-flex",
        {
            "flex": True,
            "one_pass": True,
            "luna": True,
            "luna_report": False,
            "recipe": markers.RECIPE_V2,
        },
        "e0558789c3cd276d5a50cc69666ab303e4f783748be83e8be4c658eaa8ca7994",
        "a86bd748fc68faeff160fe81905c3195bd1179a593b9bbc267a9a77a564d35a8",
    ),
    (
        "luna-one-pass",
        {"one_pass": True, "luna": True},
        "94f4ddcff69bc2c208757eadf176e85fc776ed16a67ae994c99a1d6cfa7e2796",
        "1a688a90a9504ace268a1ae857f92be5ecabf04d77ec62b2037d750f45e596db",
    ),
    (
        "luna-one-pass-flex",
        {"flex": True, "one_pass": True, "luna": True},
        "eb2d09e33c81e86ff41a031b757fcb83a6109065e0b92aa8a11ebe0a54e65b18",
        "ad3ae208bd5ddb17c3a2bddc81cfc76ddd066421fd8815d6c4f89aa9df8a279a",
    ),
    (
        "luna-one-pass-v2",
        {"one_pass": True, "luna": True, "recipe": markers.RECIPE_V2},
        "4fa461bb78bb794625c86790764e73e8833d839ef5179e42a976717679d8a4ec",
        "f889a3bc88c25e6a90bb97d7351696af904505dee43b821a9855365156840f5c",
    ),
    (
        "luna-one-pass-v2-flex",
        {"flex": True, "one_pass": True, "luna": True, "recipe": markers.RECIPE_V2},
        "e2e2b8ea66e02da4476a9908d424383a3e11831644ea74bec11e7be0b189f412",
        "d706604b5b69eeac714d98bae073b87b7731468ee8ec08fb684dda34065d851c",
    ),
)


@pytest.mark.parametrize(("profile_id", "options", "configuration", "stages"), PINNED_CHOICES)
def test_every_choice_there_was_keeps_its_exact_digests(
    profile_id, options, configuration, stages
) -> None:
    import hashlib
    import json

    classic, bundle = _classic()
    config = _with_openai(classic)
    derived = c2_route.derive_configuration(config, **options)
    assert derived.digest == configuration
    sealed = c2_route.seal(
        _bundle_for(bundle, config),
        config,
        derived,
        **{**options, "luna": GOVERNANCE if options.get("luna") else None},
    )
    (profile,) = sealed.acquisition_policy.profiles
    assert profile.profile_id == profile_id
    text = json.dumps(
        json.loads(profile.model_dump_json(by_alias=True)), sort_keys=True, separators=(",", ":")
    )
    assert hashlib.sha256(text.encode()).hexdigest() == stages


@pytest.mark.parametrize("recipe", [markers.RECIPE, markers.RECIPE_V2])
def test_only_the_listening_goes_to_flex_and_the_rest_is_the_luna_choice(recipe) -> None:
    classic, bundle = _classic()
    config = _with_openai(classic)
    options = {"one_pass": True, "luna": True, "recipe": recipe}
    luna = c2_route.derive_configuration(config, **options)
    listening = c2_route.derive_configuration(config, listening_flex=True, **options)
    assert listening.revision == luna.revision + "-listening-flex"
    assert listening.digest != luna.digest
    # One route changed, and the provider entry it runs on. Nothing else.
    before = {route.task: route for route in luna.routes}
    after = {route.task: route for route in listening.routes}
    assert [task for task in after if after[task] != before[task]] == ["asr"]
    assert after["asr"] == replace(before["asr"], model_id=gemini_audio.MODEL + ":flex")
    assert {route.model_id for task, route in after.items() if task in {"facts", "coaching"}} == {
        c2_route.LUNA_MODEL
    }
    changed = {(item.provider_id, item.model_id) for item in listening.providers} ^ {
        (item.provider_id, item.model_id) for item in luna.providers
    }
    assert changed == {("gemini", gemini_audio.MODEL), ("gemini", gemini_audio.MODEL + ":flex")}

    approved = _bundle_for(bundle, config)
    first = c2_route.seal(approved, config, luna, **{**options, "luna": GOVERNANCE})
    sealed = c2_route.seal(
        first, config, listening, listening_flex=True, **{**options, "luna": GOVERNANCE}
    )
    standard, profile = sealed.acquisition_policy.profiles
    assert standard == first.acquisition_policy.profiles[0]  # today's choice, untouched
    assert sealed.acquisition_policy.stages == approved.acquisition_policy.stages
    assert profile.profile_id == (
        "luna-one-pass-listening-flex"
        if recipe == markers.RECIPE
        else "luna-one-pass-v2-listening-flex"
    )
    heard, facts, report = profile.stages
    assert heard.model_id == gemini_audio.MODEL + ":flex"
    assert heard.max_cost_paise == standard.stages[0].max_cost_paise
    # The report's two stages are the standard choice's own, but for the configuration they
    # name.
    named = {"configuration_sha256": listening.digest}
    for mine, theirs in ((facts, standard.stages[1]), (report, standard.stages[2])):
        assert mine == theirs.model_copy(update=named)
    # All three stay ready to switch to: this one, today's, and Scribe.
    for each in (listening, luna, config):
        assert ConversationProviderAdmin._approved_configuration(_row(each), sealed)


@pytest.mark.parametrize(
    "options",
    [
        {},
        {"one_pass": True},
        {"one_pass": True, "luna": True, "flex": True},
        {"one_pass": True, "luna": True, "luna_report": False},
    ],
)
def test_listening_flex_is_refused_with_anything_but_whole_luna(options) -> None:
    classic, bundle = _classic()
    config = _with_openai(classic)
    with pytest.raises(c2_route.SealError, match="listening_flex_is_a_whole_luna_option"):
        c2_route.derive_configuration(config, listening_flex=True, **options)
    derived = c2_route.derive_configuration(config, **options)
    with pytest.raises(c2_route.SealError, match="listening_flex_is_a_whole_luna_option"):
        c2_route.seal(
            _bundle_for(bundle, config),
            config,
            derived,
            listening_flex=True,
            **{**options, "luna": GOVERNANCE if options.get("luna") else None},
        )


@pytest.mark.asyncio
async def test_each_step_put_on_flex_is_the_owners_action_and_back_is_one_click(
    monkeypatch,
) -> None:
    config = _with_openai(_classic()[0])
    options = {"one_pass": True, "luna": True}
    luna = c2_route.derive_configuration(config, **options)
    listening = c2_route.derive_configuration(config, listening_flex=True, **options)
    every_step = c2_route.derive_configuration(config, flex=True, **options)
    actor = SimpleNamespace(tenant_id=uuid4(), person_id=uuid4(), session_id=uuid4())

    async def is_fresh(_database: object, _session: object, _now: object) -> bool:
        return True

    monkeypatch.setattr(sign_in_methods, "session_is_fresh", is_fresh)
    reason = "A made-up reason for this test"
    # Onto Flex, and from the listening alone to every step: typed word and reason.
    for current, target in ((luna, listening), (luna, every_step), (listening, every_step)):
        gate = _admin(current)._owner_gate
        with pytest.raises(ConversationDenied, match="Type one_pass"):
            await gate(actor, _row(target), confirm=None, reason=reason)
        with pytest.raises(ConversationDenied, match="Give the reason"):
            await gate(actor, _row(target), confirm="one_pass", reason="short")
        assert await gate(actor, _row(target), confirm="one_pass", reason=reason)
    # Off Flex, in part or whole: one click.
    for current, target in (
        (listening, luna),
        (every_step, luna),
        (every_step, listening),
        (listening, config),
    ):
        assert not await _admin(current)._owner_gate(actor, _row(target), confirm=None, reason=None)
    assert flex_tasks(_row(listening)) == {"asr"}
    # Every older Flex choice covers the same three steps: its moves ask what they asked.
    for flags in ({}, {"one_pass": True}, options, {**options, "luna_report": False}):
        row = _row(c2_route.derive_configuration(config, flex=True, **flags))
        assert flex_tasks(row) == {"asr", "facts", "coaching"}
        assert not flex_tasks(_row(c2_route.derive_configuration(config, **flags)))
    assert not flex_tasks(None)


def test_the_background_review_follows_the_text_steps_not_the_listening() -> None:
    from ac_platform.conversation_intelligence.pointer_review_cli import _active_flex

    config = _with_openai(_classic()[0])
    options = {"one_pass": True, "luna": True}

    def active(derived: object) -> bool:
        found = SimpleNamespace(scalar=derived.as_dict)
        return _active_flex(SimpleNamespace(execute=lambda _query: found))

    assert active(c2_route.derive_configuration(config, flex=True, **options))
    assert active(c2_route.derive_configuration(config, flex=True))
    assert not active(c2_route.derive_configuration(config, listening_flex=True, **options))
    assert not active(c2_route.derive_configuration(config, **options))


def test_the_host_script_seals_the_listening_only_flex_choice(tmp_path, capsys) -> None:
    import json

    from scripts.ops import one_pass_c2_seal

    classic, bundle = _classic()
    config = _with_openai(classic)
    derived = c2_route.derive_configuration(config, one_pass=True, luna=True, listening_flex=True)
    (tmp_path / "bundle.json").write_bytes(_bundle_for(bundle, config).to_json())
    (tmp_path / "classic.json").write_text(json.dumps(config.as_dict()))
    (tmp_path / "saved.json").write_text(json.dumps(derived.as_dict()))
    (tmp_path / "governance.json").write_text(json.dumps(GOVERNANCE))
    out = tmp_path / "out"
    files = [
        "--bundle",
        str(tmp_path / "bundle.json"),
        "--classic",
        str(tmp_path / "classic.json"),
        "--configuration",
        str(tmp_path / "saved.json"),
        "--out",
        str(out),
    ]
    luna = ["--one-pass", "--luna", "--openai-governance", str(tmp_path / "governance.json")]
    assert one_pass_c2_seal.main([*files, *luna, "--listening-flex"]) == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["profile"] == c2_route.LUNA_LISTENING_FLEX_PROFILE_ID
    assert summary["gemini_c2_configuration"] == derived.digest
    assert summary["openai_entry"]["from"] == "classic"
    sealed = load_hosted_approval_bundle((out / "hosted-approval.json").read_bytes())
    assert (out / "hosted-approval.sha256").read_text().strip() == sealed.digest
    (profile,) = sealed.acquisition_policy.profiles
    assert profile.profile_id == summary["profile"]
    assert ConversationProviderAdmin._approved_configuration(_row(derived), sealed)
    # The saved configuration is this choice and no other one.
    for flags in (luna, [*luna, "--flex"]):
        assert one_pass_c2_seal.main([*files, *flags]) == 2
        assert "configuration_is_not_the_derived_one" in capsys.readouterr().err
    for flags in (["--one-pass"], [*luna, "--flex"], [*luna, "--luna-c4"], []):
        assert one_pass_c2_seal.main([*files, *flags, "--listening-flex"]) == 2
        assert "listening_flex_needs_one_pass_and_luna_alone" in capsys.readouterr().err
    # Never beside the privacy-wording seal.
    wording = ["--gemini-governance", str(tmp_path / "governance.json"), "--listening-flex"]
    assert one_pass_c2_seal.main([*files[:2], *files[-2:], *wording]) == 2
    assert "gemini_governance_is_its_own_seal" in capsys.readouterr().err


def _openai_entry() -> object:
    """A GPT-6 Luna entry built from records, as the production data change builds it."""
    return next(
        item for item in _with_openai(_classic()[0]).providers if item.provider_id == "openai"
    )


def test_the_hybrid_keeps_c5_on_gemini_and_takes_the_openai_entry_from_records() -> None:
    from dataclasses import replace

    from ac_platform.one_pass import markers

    classic, bundle = _classic()
    entry = _openai_entry()
    with pytest.raises(c2_route.SealError, match="are_luna_options"):
        c2_route.derive_configuration(classic, openai=entry)
    for flex in (False, True):
        hybrid = c2_route.derive_configuration(
            classic, flex=flex, one_pass=True, luna=True, openai=entry, luna_report=False
        )
        luna_model = "gpt-6-luna" + (":flex" if flex else "")
        text_model = "gemini-3.8-flash" + (":flex" if flex else "")
        routes = {route.task: route for route in hybrid.routes}
        assert routes["asr"].model_id == gemini_audio.MODEL + (":flex" if flex else "")
        assert (routes["facts"].provider_id, routes["facts"].model_id) == ("openai", luna_model)
        assert routes["facts"].recipe_revision == markers.RECIPE
        assert (routes["coaching"].provider_id, routes["coaching"].model_id) == (
            "gemini",
            text_model,
        )
        # Today's classic configuration is untouched: its digest, routes and Gemini seals.
        assert classic.digest == _classic()[0].digest
        sealed = c2_route.seal(
            bundle, classic, hybrid, flex=flex, one_pass=True, luna=GOVERNANCE, luna_report=False
        )
        policy, before = sealed.acquisition_policy, bundle.acquisition_policy
        assert policy is not None and before is not None and policy.stages == before.stages
        (profile,) = policy.profiles
        assert profile.profile_id == (
            c2_route.LUNA_C4_FLEX_PROFILE_ID if flex else c2_route.LUNA_C4_PROFILE_ID
        )
        _, c4, c5 = profile.stages
        assert (c4.provider_id, c4.model_id, c4.recipe_revision) == (
            "openai",
            luna_model,
            markers.RECIPE,
        )
        assert c4.privacy_notice == GOVERNANCE["privacy_notice"]
        assert c4.credential_ref == entry.credential_ref
        assert (c5.provider_id, c5.model_id) == ("gemini", text_model)
        # The profile's Gemini stages (C2 and this C5) carry Root's Gemini wording.
        for stage in (profile.stages[0], c5):
            assert stage.privacy_notice == GOVERNANCE["gemini_privacy_notice"]
            assert stage.privacy_revision == GOVERNANCE["privacy_revision"]
        dispatches = ConversationProviderAdmin._approved_configuration(_row(hybrid), sealed)
        assert [(d.provider_id, d.model_id) for d in dispatches][1:] == [
            ("openai", luna_model),
            ("gemini", text_model),
        ]
        # The classic configuration stays activatable: the one-click fallback.
        assert ConversationProviderAdmin._approved_configuration(_row(classic), sealed)
    # The entry is GPT-6 Luna's, and never a second one beside the configuration's own.
    with pytest.raises(c2_route.SealError, match="not_gpt_6_luna"):
        c2_route.derive_configuration(
            classic, one_pass=True, luna=True, openai=replace(entry, model_id="gpt-6-sol")
        )
    with_openai = _with_openai(classic)
    with pytest.raises(c2_route.SealError, match="another_openai_luna_entry"):
        c2_route.derive_configuration(
            with_openai,
            one_pass=True,
            luna=True,
            openai=replace(entry, permission_ref="ref:permission/other"),
        )
    # The configuration's own entry given again changes nothing.
    assert (
        c2_route.derive_configuration(with_openai, one_pass=True, luna=True, openai=entry).digest
        == c2_route.derive_configuration(with_openai, one_pass=True, luna=True).digest
    )


def test_the_host_script_seals_the_hybrid_with_the_entry_from_the_configuration(
    tmp_path, capsys
) -> None:
    import json

    from scripts.ops import one_pass_c2_seal

    classic, bundle = _classic()
    entry = _openai_entry()
    for flex in (False, True):
        hybrid = c2_route.derive_configuration(
            classic, flex=flex, one_pass=True, luna=True, openai=entry, luna_report=False
        )
        (tmp_path / "bundle.json").write_bytes(bundle.to_json())
        (tmp_path / "classic.json").write_text(json.dumps(classic.as_dict()))
        (tmp_path / "luna.json").write_text(json.dumps(hybrid.as_dict()))
        (tmp_path / "governance.json").write_text(json.dumps(GOVERNANCE))
        out = tmp_path / ("out-flex" if flex else "out")
        arguments = [
            "--bundle",
            str(tmp_path / "bundle.json"),
            "--classic",
            str(tmp_path / "classic.json"),
            "--configuration",
            str(tmp_path / "luna.json"),
            "--out",
            str(out),
            "--one-pass",
            "--luna",
            "--luna-c4",
            "--openai-governance",
            str(tmp_path / "governance.json"),
            *(["--flex"] if flex else []),
        ]
        assert one_pass_c2_seal.main(arguments) == 0
        summary = json.loads(capsys.readouterr().out)
        assert summary["profile"] == (
            c2_route.LUNA_C4_FLEX_PROFILE_ID if flex else c2_route.LUNA_C4_PROFILE_ID
        )
        assert summary["gemini_c2_configuration"] == hybrid.digest
        assert summary["openai_entry"]["from"] == "configuration"
        assert summary["openai_entry"]["credential_ref"] == entry.credential_ref
        assert summary["openai_entry"]["permission_ref"] == entry.permission_ref
        sealed = load_hosted_approval_bundle((out / "hosted-approval.json").read_bytes())
        assert ConversationProviderAdmin._approved_configuration(_row(hybrid), sealed)
        # Sealed as C4 and C5 on Luna instead, it is not the configuration given.
        assert one_pass_c2_seal.main([a for a in arguments if a != "--luna-c4"]) == 2
        capsys.readouterr()
    assert one_pass_c2_seal.main(["--luna-c4", *arguments[:8]]) == 2


def test_a_seal_can_retire_profiles_to_stay_within_the_policy_cap() -> None:
    classic, bundle = _classic()
    flash_lite = c2_route.derive_configuration(classic)
    one_pass = c2_route.derive_configuration(classic, one_pass=True)
    first = c2_route.seal(bundle, classic, flash_lite)
    assert [p.profile_id for p in first.acquisition_policy.profiles] == [c2_route.PROFILE_ID]
    # The new profile in, the named one out, in one seal; classic stages untouched.
    sealed = c2_route.seal(first, classic, one_pass, one_pass=True, retire=(c2_route.PROFILE_ID,))
    assert [p.profile_id for p in sealed.acquisition_policy.profiles] == [
        c2_route.ONE_PASS_PROFILE_ID
    ]
    assert sealed.acquisition_policy.stages == bundle.acquisition_policy.stages
    assert ConversationProviderAdmin._approved_configuration(_row(one_pass), sealed)
    with pytest.raises(ConversationDenied):  # the retired configuration is no longer approved
        ConversationProviderAdmin._approved_configuration(_row(flash_lite), sealed)
    # Nothing retired: the same bundle as before the option existed.
    assert (
        c2_route.seal(first, classic, one_pass, one_pass=True).digest
        == c2_route.seal(first, classic, one_pass, one_pass=True, retire=()).digest
    )
    with pytest.raises(c2_route.SealError, match="retired_profile_not_in_policy"):
        c2_route.seal(first, classic, one_pass, one_pass=True, retire=("no-such-profile",))
    with pytest.raises(c2_route.SealError, match="cannot_retire_the_profile_being_sealed"):
        c2_route.seal(
            first, classic, one_pass, one_pass=True, retire=(c2_route.ONE_PASS_PROFILE_ID,)
        )


GEMINI_WORDING = {
    "privacy_revision": "sales-xray-processing-plan-v4-20261026",
    "privacy_notice": (
        "Your call audio and its transcript go to Google Gemini for transcription and coaching. "
        "AC keeps audio, transcript and feedback private up to 7 days or until you delete them."
    ),
}


def _gemini_bundle() -> tuple[object, object]:
    classic, bundle = _classic()
    for flex in (False, True):
        one_pass = c2_route.derive_configuration(classic, flex=flex, one_pass=True)
        bundle = c2_route.seal(bundle, classic, one_pass, flex=flex, one_pass=True)
    return classic, bundle


def test_a_regovern_replaces_only_the_privacy_wording_of_the_all_gemini_profiles() -> None:
    classic, bundle = _gemini_bundle()
    assert c2_route.gemini_profiles(bundle) == (
        c2_route.ONE_PASS_PROFILE_ID,
        c2_route.ONE_PASS_FLEX_PROFILE_ID,
    )
    sealed = c2_route.regovern(bundle, GEMINI_WORDING)
    for policy, before in zip(
        c2_route.acquisition_policies(sealed), c2_route.acquisition_policies(bundle), strict=True
    ):
        assert policy.stages == before.stages  # classic routes and their wording kept
        for profile, old in zip(policy.profiles, before.profiles, strict=True):
            assert profile.profile_id == old.profile_id
            for stage, was in zip(profile.stages, old.stages, strict=True):
                assert stage.privacy_revision == GEMINI_WORDING["privacy_revision"]
                assert stage.privacy_notice == GEMINI_WORDING["privacy_notice"]
                kept = {field: getattr(was, field) for field in c2_route.GEMINI_GOVERNANCE_FIELDS}
                assert stage.model_copy(update=kept) == was  # nothing else moved
    assert sealed.digest != bundle.digest
    assert sealed.stages == bundle.stages and sealed.allowances == bundle.allowances
    # The file Root installs reads back the same; re-running changes nothing.
    assert load_hosted_approval_bundle(sealed.to_json()).digest == sealed.digest
    assert c2_route.regovern(sealed, GEMINI_WORDING).digest == sealed.digest
    # Every configuration stays approved exactly as before, the classic one too.
    for flex in (False, True):
        config = c2_route.derive_configuration(classic, flex=flex, one_pass=True)
        assert ConversationProviderAdmin._approved_configuration(_row(config), sealed)
    assert ConversationProviderAdmin._approved_configuration(_row(classic), sealed)
    # Or only the profile named.
    one = c2_route.regovern(bundle, GEMINI_WORDING, profiles=(c2_route.ONE_PASS_PROFILE_ID,))
    standard, flex_profile = one.acquisition_policy.profiles
    assert standard.stages[0].privacy_notice == GEMINI_WORDING["privacy_notice"]
    assert flex_profile.stages == bundle.acquisition_policy.profiles[1].stages


def test_a_regovern_refuses_anything_but_the_two_wording_fields() -> None:
    _, bundle = _gemini_bundle()
    for governance in (
        None,
        {},
        {"privacy_revision": GEMINI_WORDING["privacy_revision"]},
        {**GEMINI_WORDING, "retention_ref": "ref:retention/elsewhere"},
        {**GEMINI_WORDING, "privacy_notice": "   "},
        {**GEMINI_WORDING, "privacy_revision": "not an identifier!"},
    ):
        with pytest.raises(c2_route.SealError, match="gemini_governance_invalid"):
            c2_route.regovern(bundle, governance)  # type: ignore[arg-type]
    with pytest.raises(c2_route.SealError, match="not_all_gemini"):
        c2_route.regovern(bundle, GEMINI_WORDING, profiles=("no-such-profile",))
    with pytest.raises(c2_route.SealError, match="no_profiles"):
        c2_route.regovern(_classic()[1], GEMINI_WORDING)  # nothing all-Gemini sealed yet


def _one_end(bundle: object) -> object:
    """The bundle as the real ones are: its policies and stages end when it does."""
    text = bundle.to_json().decode()
    for end in c2_route.approval_ends(bundle):
        text = text.replace(str(end), str(bundle.expires_at_epoch))
    return load_hosted_approval_bundle(text)


def test_a_renewal_moves_only_the_end() -> None:
    classic, bundle = _gemini_bundle()
    bundle = _one_end(bundle)
    policy = bundle.acquisition_policy
    now = bundle.expires_at_epoch - 60
    until = now + 90 * 86_400
    renewed = c2_route.renew(bundle, now=now, days=90)
    assert renewed.issued_at_epoch == bundle.issued_at_epoch
    assert c2_route.approval_ends(renewed) == (until,)
    # Put the end back and it is the same approval to the byte.
    text = renewed.to_json().decode().replace(str(until), str(bundle.expires_at_epoch))
    assert load_hosted_approval_bundle(text).to_json() == bundle.to_json()
    # One stage was given an end of its own: it keeps it.
    first, *others = policy.stages
    short = first.model_copy(update={"expires_at_epoch": first.expires_at_epoch - 1})
    own = bundle.model_copy(
        update={"acquisition_policy": policy.model_copy(update={"stages": (short, *others)})}
    )
    assert c2_route.approval_ends(c2_route.renew(own, now=now, days=90)) == (
        short.expires_at_epoch,
        until,
    )
    # A call under way keeps its approval id, and every choice stays approved.
    for stage in ("C2", "C4", "C5"):
        ids = {
            item.acquisition_policy.derive_stage(
                tenant_id=policy.tenant_id,
                person_id=policy.processing_person_id,
                source_sha256="a" * 64,
                stage=stage,
                configuration_sha256=policy.stages[0].configuration_sha256,
            ).id
            for item in (bundle, renewed)
        }
        assert len(ids) == 1
    assert ConversationProviderAdmin._approved_configuration(_row(classic), renewed)


def test_a_renewal_is_bounded_and_only_ever_later() -> None:
    bundle = _one_end(_gemini_bundle()[1])
    now = bundle.expires_at_epoch - 60
    for days in (0, -1, 91, True, 30.0):
        with pytest.raises(c2_route.SealError, match="renewal_days_invalid"):
            c2_route.renew(bundle, now=now, days=days)
    longer = c2_route.renew(bundle, now=now, days=30)
    with pytest.raises(c2_route.SealError, match="renewal_ends_no_later"):
        c2_route.renew(longer, now=now, days=30)
    with pytest.raises(c2_route.SealError, match="starts_before"):
        c2_route.renew(bundle, now=bundle.issued_at_epoch - 1, days=90)
    # One that has already lapsed can still be renewed.
    late = c2_route.renew(bundle, now=bundle.expires_at_epoch + 60, days=30)
    assert late.current(bundle.expires_at_epoch + 61, bundle.environment)


def test_root_renews_from_the_command_line(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    from scripts.ops import one_pass_c2_seal

    bundle = _one_end(_gemini_bundle()[1])
    now = bundle.expires_at_epoch - 60
    monkeypatch.setattr(one_pass_c2_seal.time, "time", lambda: float(now))
    (tmp_path / "now.json").write_bytes(bundle.to_json())
    out = tmp_path / "sealed"
    files = ["--bundle", str(tmp_path / "now.json"), "--out", str(out)]
    assert one_pass_c2_seal.main([*files, "--renew-days", "90"]) == 0
    summary = json.loads(capsys.readouterr().out)
    sealed = load_hosted_approval_bundle((out / "hosted-approval.json").read_bytes())
    assert (out / "hosted-approval.sha256").read_text().strip() == sealed.digest
    assert summary["mode"] == "renew" and summary["bundle_after"] == sealed.digest
    assert summary["other_ends"] == []
    assert sealed.expires_at_epoch == now + 90 * 86_400
    assert one_pass_c2_seal.main([*files, "--renew-days", "91"]) == 2
    assert "renewal_days_invalid" in capsys.readouterr().err
    assert one_pass_c2_seal.main([*files, "--renew-days", "90", "--one-pass"]) == 2
    assert "renewal_is_its_own_seal" in capsys.readouterr().err


def test_a_regovern_never_touches_a_luna_profile() -> None:
    classic, bundle = _classic()
    with_openai = _with_openai(classic)
    policy = bundle.acquisition_policy
    with_bundle = bundle.model_copy(
        update={
            "acquisition_policy": policy.model_copy(
                update={
                    "stages": tuple(
                        stage.model_copy(update={"configuration_sha256": with_openai.digest})
                        for stage in policy.stages
                    )
                }
            )
        }
    )
    luna = c2_route.derive_configuration(with_openai, flex=True, one_pass=True, luna=True)
    sealed = c2_route.seal(
        with_bundle, with_openai, luna, flex=True, one_pass=True, luna=GOVERNANCE
    )
    one_pass = c2_route.derive_configuration(with_openai, one_pass=True)
    sealed = c2_route.seal(sealed, with_openai, one_pass, one_pass=True)
    assert c2_route.gemini_profiles(sealed) == (c2_route.ONE_PASS_PROFILE_ID,)
    governed = c2_route.regovern(sealed, GEMINI_WORDING)
    luna_profile, gemini = governed.acquisition_policy.profiles
    assert luna_profile == sealed.acquisition_policy.profiles[0]  # its OpenAI wording kept
    assert gemini.stages[1].privacy_notice == GEMINI_WORDING["privacy_notice"]
    with pytest.raises(c2_route.SealError, match="not_all_gemini"):
        c2_route.regovern(sealed, GEMINI_WORDING, profiles=(c2_route.LUNA_FLEX_PROFILE_ID,))


def test_the_host_script_regoverns_in_place(tmp_path, capsys) -> None:
    import json

    from scripts.ops import one_pass_c2_seal

    _, bundle = _gemini_bundle()
    (tmp_path / "bundle.json").write_bytes(bundle.to_json())
    (tmp_path / "wording.json").write_text(json.dumps(GEMINI_WORDING))
    out = tmp_path / "out"
    arguments = [
        "--bundle",
        str(tmp_path / "bundle.json"),
        "--gemini-governance",
        str(tmp_path / "wording.json"),
        "--out",
        str(out),
    ]
    assert one_pass_c2_seal.main(arguments) == 0
    summary = json.loads(capsys.readouterr().out)
    sealed = load_hosted_approval_bundle((out / "hosted-approval.json").read_bytes())
    assert (out / "hosted-approval.sha256").read_text().strip() == sealed.digest
    assert summary["bundle_after"] == sealed.digest != summary["bundle_before"]
    assert summary["mode"] == "regovern" and summary["everything_else_unchanged"] is True
    assert summary["profiles"] == [c2_route.ONE_PASS_PROFILE_ID, c2_route.ONE_PASS_FLEX_PROFILE_ID]
    assert summary["stages_changed"] == 6 * len(c2_route.acquisition_policies(sealed))
    assert summary["wording_after"] == [GEMINI_WORDING]
    assert GEMINI_WORDING not in summary["wording_before"]
    # It is its own seal: nothing else rides along, and a non-Gemini profile is refused.
    assert one_pass_c2_seal.main([*arguments, "--one-pass"]) == 2
    assert one_pass_c2_seal.main([*arguments, "--profile", "no-such-profile"]) == 2
    # Without it, the classic inputs are still required, and --profile alone is refused.
    plain = ["--bundle", str(tmp_path / "bundle.json"), "--out", str(out)]
    assert one_pass_c2_seal.main(plain) == 2
    assert one_pass_c2_seal.main([*plain, "--profile", c2_route.ONE_PASS_PROFILE_ID]) == 2


def test_the_host_script_takes_the_data_changes_export_as_it_comes(tmp_path, capsys) -> None:
    """Luna on staging (15 Nov 2026): one-pass-flex-production.py export prints
    {"export": name, "configuration": ...}; the seal reads that file as its configuration
    and seals exactly what the bare files seal."""
    import json

    from scripts.ops import one_pass_c2_seal

    classic, bundle = _classic()
    derived = c2_route.derive_configuration(classic)
    (tmp_path / "bundle.json").write_bytes(bundle.to_json())
    digests = []
    for wrapped in (False, True):
        names = ("classic", "standard") if wrapped else (None, None)
        for name, value, file in (
            (names[0], classic, "classic.json"),
            (names[1], derived, "gemini.json"),
        ):
            body = value.as_dict()
            (tmp_path / file).write_text(
                json.dumps({"export": name, "configuration": body} if wrapped else body)
            )
        out = tmp_path / f"out-{wrapped}"
        arguments = [
            "--bundle",
            str(tmp_path / "bundle.json"),
            "--classic",
            str(tmp_path / "classic.json"),
            "--configuration",
            str(tmp_path / "gemini.json"),
            "--out",
            str(out),
        ]
        assert one_pass_c2_seal.main(arguments) == 0
        digests.append(json.loads(capsys.readouterr().out)["bundle_after"])
    assert digests[0] == digests[1]
