"""The worker reads pinned references and a DB-only credential, never API env."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import pytest

from ac_platform.conversation_intelligence.service_config import (
    ProviderLauncherConfig,
    load_database_url,
    load_service_config,
    verify_installed_release,
)


def manifest(tmp_path: Path) -> dict[str, Any]:
    return {
        "schema_version": "ac.sales_xray.worker_service/1",
        "environment": "staging",
        "release_id": "a" * 40,
        "operations_tenant_id": "10000000-0000-4000-8000-000000000001",
        "sales_xray_approval_path": str(tmp_path / "approval.json"),
        "sales_xray_approval_sha256": "b" * 64,
        "sales_xray_storage_root": str(tmp_path / "storage"),
        "sales_xray_scratch_root": str(tmp_path / "scratch"),
        "database_url_file": str(tmp_path / "db-url"),
        "native_socket_path": str(tmp_path / "native" / "worker.sock"),
        "native_image_ref": "sha256:" + "c" * 64,
        "providers": [
            {
                "credential_ref": "ref:credential/groq/v1",
                "provider_id": "groq",
                "executable": str(tmp_path / "infisical"),
                "project_ref": "sales-xray-test",
                "environment_ref": "dev",
                "secret_path_ref": "/sales-xray-test/groq",
                "token_file_ref": str(tmp_path / "groq-token"),
            }
        ],
    }


def write_config(tmp_path: Path, value: dict[str, Any]) -> tuple[Path, str]:
    path = tmp_path / "service.json"
    raw = json.dumps(value).encode()
    path.write_bytes(raw)
    path.chmod(0o600)
    return path, hashlib.sha256(raw).hexdigest()


@pytest.mark.parametrize("provider", ["gemini", "deepgram", "elevenlabs"])
def test_hub_launcher_is_explicit_and_reads_no_credentials_during_configuration(
    tmp_path: Path,
    provider: str,
) -> None:
    from ac_platform.conversation_intelligence.service import configured_launchers
    from ac_platform.provider_hub.classic import HubLauncher

    value = manifest(tmp_path)
    reference = "ref:ai-hub/10000000-0000-4000-8000-000000000001"
    value["providers"] = [
        {
            "mode": "provider_hub",
            "credential_ref": reference,
            "provider_id": provider,
            "master_key_file": str(tmp_path / "hub-master"),
        }
    ]
    config = load_service_config(*write_config(tmp_path, value))
    launcher = configured_launchers(config)[reference]
    assert isinstance(launcher, HubLauncher)
    assert not launcher.master_key_file.exists()
    assert launcher.credential_ref == reference


@pytest.mark.parametrize(
    "change", ["database", "storage", "relative", "legacy", "unsupported", "mixed"]
)
def test_hub_manifest_rejects_ambiguous_identity_or_unsupported_native_provider(
    tmp_path: Path, change: str
) -> None:
    value = manifest(tmp_path)
    hub = {
        "mode": "provider_hub",
        "credential_ref": "ref:ai-hub/10000000-0000-4000-8000-000000000001",
        "provider_id": "gemini",
        "master_key_file": str(tmp_path / "master"),
    }
    if change == "database":
        hub["master_key_file"] = value["database_url_file"]
    elif change == "storage":
        hub["master_key_file"] = str(Path(value["sales_xray_storage_root"]) / "master")
    elif change == "relative":
        hub["master_key_file"] = "relative-master"
    elif change == "legacy":
        hub["credential_ref"] = "ref:credential/gemini/v1"
    elif change == "unsupported":
        hub["provider_id"] = "anthropic"
    else:
        hub["token_file_ref"] = str(tmp_path / "token")
    value["providers"] = [hub]
    with pytest.raises(ValueError, match="^worker_config_invalid$"):
        load_service_config(*write_config(tmp_path, value))


def test_configuration_check_reads_no_credential_or_dotenv(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AC_DATABASE_URL", "must-not-be-read")
    monkeypatch.setenv("GROQ_API_KEY", "synthetic-must-not-be-read")
    path, digest = write_config(tmp_path, manifest(tmp_path))
    config = load_service_config(path, digest)
    assert config.environment == "staging"
    assert not Path(config.database_url_file).exists()
    first = config.providers[0]
    assert isinstance(first, ProviderLauncherConfig)
    assert not Path(first.token_file_ref).exists()
    marker = tmp_path / "release"
    marker.write_text(config.release_id + "\n")
    marker.chmod(0o444)
    verify_installed_release(config, marker)
    mismatch = tmp_path / "wrong-release"
    mismatch.write_text("c" * 40 + "\n")
    mismatch.chmod(0o444)
    with pytest.raises(ValueError, match="worker_release_mismatch"):
        verify_installed_release(config, mismatch)


def test_bootstrap_manifest_allows_no_provider_launchers(tmp_path: Path) -> None:
    value = manifest(tmp_path)
    value["bootstrap_only"] = True
    value["providers"] = []

    config = load_service_config(*write_config(tmp_path, value))

    assert config.bootstrap_only is True
    assert config.providers == []


def test_active_manifest_requires_provider_launchers(tmp_path: Path) -> None:
    value = manifest(tmp_path)
    value["providers"] = []

    with pytest.raises(ValueError, match="^worker_config_invalid$"):
        load_service_config(*write_config(tmp_path, value))


@pytest.mark.parametrize("change", ["tamper", "duplicate", "unexpected", "local", "alias"])
def test_rejects_modified_or_ambiguous_configuration(tmp_path: Path, change: str) -> None:
    value = manifest(tmp_path)
    if change == "unexpected":
        value["api_key"] = "synthetic-not-a-credential"
    elif change == "local":
        value["environment"] = "local"
    elif change == "alias":
        value["providers"][0]["token_file_ref"] = value["database_url_file"]
    path, digest = write_config(tmp_path, value)
    if change == "tamper":
        path.write_bytes(path.read_bytes() + b" ")
    elif change == "duplicate":
        raw = path.read_bytes().replace(
            b'"environment": "staging"', b'"environment":"production","environment":"staging"'
        )
        path.write_bytes(raw)
        digest = hashlib.sha256(raw).hexdigest()
    with pytest.raises(ValueError, match="^worker_config_invalid$"):
        load_service_config(path, digest)


def test_provider_consumers_default_to_one_and_stay_bounded(tmp_path: Path) -> None:
    # Manifests sealed before 23 Oct 2026 carry no count: one provider consumer.
    assert load_service_config(*write_config(tmp_path, manifest(tmp_path))).provider_consumers == 1
    value = manifest(tmp_path)
    value["provider_consumers"] = 3
    assert load_service_config(*write_config(tmp_path, value)).provider_consumers == 3
    for refused in (0, 9, "3", 2.5, True):
        value["provider_consumers"] = refused
        with pytest.raises(ValueError, match="^worker_config_invalid$"):
            load_service_config(*write_config(tmp_path, value))


@pytest.mark.parametrize(("lanes", "expected_cap"), [(1, 1), (2, 2), (3, 2), (6, 4), (8, 6)])
def test_org_lane_cap_defaults_to_two_thirds_rounded_up(
    tmp_path: Path, lanes: int, expected_cap: int
) -> None:
    value = manifest(tmp_path)
    value["provider_consumers"] = lanes
    assert load_service_config(*write_config(tmp_path, value)).max_lanes_per_org == expected_cap


def test_org_lane_cap_can_be_overridden_and_is_bounded(tmp_path: Path) -> None:
    value = manifest(tmp_path)
    value.update(provider_consumers=6, max_lanes_per_org=2)
    assert load_service_config(*write_config(tmp_path, value)).max_lanes_per_org == 2
    for invalid in (0, 9, "4", 4.0, True, None):
        value["max_lanes_per_org"] = invalid
        with pytest.raises(ValueError, match="^worker_config_invalid$"):
            load_service_config(*write_config(tmp_path, value))


@pytest.mark.parametrize("field", ["sales_xray_storage_root", "sales_xray_scratch_root"])
def test_rejects_credentials_inside_audio_storage(tmp_path: Path, field: str) -> None:
    value = manifest(tmp_path)
    value["providers"][0]["token_file_ref"] = str(Path(value[field]) / "token")
    with pytest.raises(ValueError, match="^worker_config_invalid$"):
        load_service_config(*write_config(tmp_path, value))


@pytest.mark.parametrize("control", [None, "", "not-a-uuid", 123])
def test_worker_requires_an_explicit_canonical_operations_tenant(
    tmp_path: Path, control: Any
) -> None:
    value = manifest(tmp_path)
    if control is None:
        value.pop("operations_tenant_id")
    else:
        value["operations_tenant_id"] = control
    with pytest.raises(ValueError, match="^worker_config_invalid$"):
        load_service_config(*write_config(tmp_path, value))


def test_database_read_uses_only_bounded_external_file_and_redacts_errors(tmp_path: Path) -> None:
    path = tmp_path / "database-url"
    # Synthetic credential exercises URL handling; no production service is contacted.
    path.write_text("postgresql+psycopg://ac_runtime:synthetic-test-value@db/ac_platform")
    path.chmod(0o600)
    url = load_database_url(path)
    assert url.username == "ac_runtime"
    assert url.host == "db"
    path.write_text("postgresql+psycopg://postgres:synthetic-test-value@db/ac_platform")
    with pytest.raises(ValueError) as caught:
        load_database_url(path)
    assert str(caught.value) == "worker_database_configuration_invalid"
    assert "synthetic-test-value" not in str(caught.value)


def test_five_provider_launcher_manifest_accepts_scoped_openai_reference(tmp_path: Path) -> None:
    value = manifest(tmp_path)
    original = value["providers"][0]
    value["providers"] = []
    for provider in ("elevenlabs", "deepgram", "groq", "gemini", "openai"):
        value["providers"].append(
            {
                **original,
                "credential_ref": f"ref:credential/{provider}/synthetic-v1",
                "provider_id": provider,
                "secret_path_ref": f"/sales-xray-test/{provider}",
                "token_file_ref": str(tmp_path / f"{provider}-token"),
            }
        )

    config = load_service_config(*write_config(tmp_path, value))

    assert [item.provider_id for item in config.providers] == [
        "elevenlabs",
        "deepgram",
        "groq",
        "gemini",
        "openai",
    ]
    last = config.providers[-1]
    assert isinstance(last, ProviderLauncherConfig)
    assert last.secret_path_ref.endswith("/openai")

    from ac_platform.conversation_intelligence.service import configured_launchers

    launchers = configured_launchers(config)
    assert launchers[config.providers[-1].credential_ref].provider_id == "openai"
    invalid = dict(value)
    invalid["providers"] = [dict(item) for item in value["providers"]]
    mismatched_provider_path = "/sales-xray-test/groq"
    invalid["providers"][-1]["secret_path_ref"] = mismatched_provider_path
    mismatched = load_service_config(*write_config(tmp_path, invalid))
    with pytest.raises(ValueError, match="^provider-specific secret path required$"):
        configured_launchers(mismatched)

    template_path = (
        Path(__file__).parents[3]
        / "infra"
        / "conversation-worker"
        / "service.operator-template.json"
    )
    template = json.loads(template_path.read_text(encoding="utf-8"))
    openai = [item for item in template["providers"] if item["provider_id"] == "openai"]
    assert len(openai) == 1
    assert openai[0]["credential_ref"] == "REPLACE_WITH_APPROVED_OPENAI_CREDENTIAL_REF"
    assert openai[0]["secret_path_ref"].endswith("/openai")
    assert not any("api_key" in key.lower() for key in openai[0])

    value["providers"].append(
        {
            **original,
            "credential_ref": "ref:credential/extra/synthetic-v1",
            "provider_id": "openai",
            "secret_path_ref": "/sales-xray-test/openai",
            "token_file_ref": str(tmp_path / "extra-token"),
        }
    )
    with pytest.raises(ValueError, match="^worker_config_invalid$"):
        load_service_config(*write_config(tmp_path, value))


def test_oversized_config_fails_before_parsing(tmp_path: Path) -> None:
    path = tmp_path / "service.json"
    path.write_bytes(b" " * (65536 + 1))
    path.chmod(0o600)
    with pytest.raises(ValueError, match="^worker_config_invalid$"):
        load_service_config(path, hashlib.sha256(path.read_bytes()).hexdigest())
