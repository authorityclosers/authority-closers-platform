from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import os
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
APPLICATION = ROOT / "infra" / "application"
INSTALLER = APPLICATION / "scripts" / "install-application-release.sh"
VALIDATOR = APPLICATION / "scripts" / "sales-xray-hosted.py"
WORKER_OVERLAY = ROOT / "infra" / "conversation-worker" / "compose.hosted.yaml"
OPENAI_WORKER_OVERLAY = ROOT / "infra" / "conversation-worker" / "compose.hosted-openai.yaml"
RELEASE_ID = "a" * 40
OPERATIONS_TENANT = "10000000-0000-4000-8000-000000000001"
_VALIDATOR_SPEC = importlib.util.spec_from_file_location("sales_xray_hosted_validator", VALIDATOR)
assert _VALIDATOR_SPEC is not None and _VALIDATOR_SPEC.loader is not None
_VALIDATOR = importlib.util.module_from_spec(_VALIDATOR_SPEC)
sys.modules[_VALIDATOR_SPEC.name] = _VALIDATOR
_VALIDATOR_SPEC.loader.exec_module(_VALIDATOR)


@pytest.fixture
def activation_root(tmp_path: Path) -> Iterator[Path]:
    """Exercise the real root trust boundary under the dedicated Linux CI gate."""

    if os.name != "posix":
        yield tmp_path
        return
    if os.geteuid() != 0:
        if os.environ.get("AC_REQUIRE_HOSTED_ACTIVATION_ROOT_TEST") == "1":
            pytest.fail("The required hosted activation proof must run as root")
        pytest.skip("root-owned activation paths are exercised by the required Linux gate")
    # /tmp and runner homes are intentionally untrusted by the production validator.
    # Use a disposable tree below /run; never relax the validator for a test host.
    with tempfile.TemporaryDirectory(prefix="ac-hosted-activation-", dir="/run") as folder:
        yield Path(folder)


def _bash_executable() -> str:
    git = shutil.which("git")
    candidates = []
    if git is not None and sys.platform == "win32":
        candidates.append(Path(git).parent.parent / "bin" / "bash.exe")
    discovered = shutil.which("bash")
    if discovered is not None:
        candidates.append(Path(discovered))
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    pytest.fail("Bash is required for the installer lifecycle regression")


def _portable(path: Path) -> str:
    return path.as_posix()


def _bash_path(path: Path) -> str:
    raw = path.as_posix()
    if len(raw) >= 2 and raw[1] == ":":
        return f"/{raw[0].lower()}{raw[2:]}"
    return raw


def _json_bytes(value: object) -> bytes:
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")


def _make_release(
    tmp_path: Path,
    *,
    release_id: str = RELEASE_ID,
    environment: str = "staging",
    openai: bool = False,
) -> tuple[Path, dict[str, Path]]:
    release = tmp_path / release_id
    (release / "scripts").mkdir(parents=True)
    (release / "capabilities").mkdir()
    (release / "environments").mkdir()
    (release / "RELEASE-COMMIT").write_bytes((release_id + "\n").encode("ascii"))
    (release / "compose.yaml").write_text("services: {}\n", encoding="utf-8")
    (release / "compose.sales-xray-hosted.yaml").write_bytes(
        (APPLICATION / "compose.sales-xray-hosted.yaml").read_bytes()
    )
    (release / "compose.sales-xray-hosted-openai.yaml").write_bytes(
        (APPLICATION / "compose.sales-xray-hosted-openai.yaml").read_bytes()
    )
    (release / "scripts" / "sales-xray-hosted.py").write_bytes(VALIDATOR.read_bytes())
    (release / "environments" / f"{environment}.env").write_text(
        f"AC_COMPOSE_PROJECT=ac-application-{environment}\n",
        encoding="utf-8",
    )
    (release / "release-images.env").write_text("", encoding="utf-8")

    approval = tmp_path / "approval.json"
    approval_value = {
        "schema": "ac.sales-xray.hosted-approval/1",
        "environment": environment,
        "provider_control_tenant_id": OPERATIONS_TENANT,
        "stages": (
            [{"stage": "C5", "provider_id": "openai", "credential_ref": "ref:openai"}]
            if openai
            else []
        ),
    }
    approval.write_bytes(_json_bytes(approval_value))
    env_file = tmp_path / "compose.env"
    service = tmp_path / "service.json"
    paths = {
        "service": service,
        "approval": approval,
        "database": tmp_path / "database-url",
        "storage": tmp_path / "storage",
        "scratch": tmp_path / "scratch",
        "socket": tmp_path / "socket",
        "elevenlabs": tmp_path / "elevenlabs",
        "deepgram": tmp_path / "deepgram",
        "groq": tmp_path / "groq",
        "gemini": tmp_path / "gemini",
        "openai": tmp_path / "openai",
        "challenge": tmp_path / "challenge-secret",
        "infisical": tmp_path / "infisical",
        "env": env_file,
    }
    providers = [
        {
            "credential_ref": "ref:elevenlabs",
            "provider_id": "elevenlabs",
            "executable": "/opt/infisical",
            "project_ref": "project",
            "environment_ref": "dev",
            "secret_path_ref": "/sales-xray-test/elevenlabs",
            "token_file_ref": "/run/ac-sales-xray/identities/elevenlabs/token",
        },
        {
            "credential_ref": "ref:groq",
            "provider_id": "groq",
            "executable": "/opt/infisical",
            "project_ref": "project",
            "environment_ref": "dev",
            "secret_path_ref": "/sales-xray-test/groq",
            "token_file_ref": "/run/ac-sales-xray/identities/groq/token",
        },
    ]
    if openai:
        providers.append(
            {
                "credential_ref": "ref:openai",
                "provider_id": "openai",
                "executable": "/opt/infisical",
                "project_ref": "project",
                "environment_ref": "staging",
                "secret_path_ref": "/sales-xray-staging/openai",
                "token_file_ref": "/run/ac-sales-xray/identities/openai/token",
            }
        )
    service.write_bytes(
        _json_bytes(
            {
                "schema_version": "ac.sales_xray.worker_service/1",
                "environment": environment,
                "release_id": release_id,
                "operations_tenant_id": OPERATIONS_TENANT,
                "sales_xray_enabled": True,
                "bootstrap_only": False,
                "sales_xray_approval_path": "/run/ac-sales-xray/approval.json",
                "sales_xray_approval_sha256": hashlib.sha256(approval.read_bytes()).hexdigest(),
                "sales_xray_storage_root": _portable(paths["storage"]),
                "sales_xray_scratch_root": _portable(paths["scratch"]),
                "database_url_file": "/run/ac-sales-xray/database-url",
                "native_socket_path": _portable(paths["socket"] / "native.sock"),
                "native_image_ref": "sha256:" + "b" * 64,
                "providers": providers,
            }
        )
    )
    paths["challenge"].write_bytes(b"synthetic-turnstile-secret\n")
    if os.name == "posix":
        os.chown(paths["challenge"], 10001, 0)
        paths["challenge"].chmod(0o400)
    env_values = {
        "AC_XRAY_APPROVAL_FILE": _portable(approval),
        "AC_XRAY_APPROVAL_SHA256": hashlib.sha256(approval.read_bytes()).hexdigest(),
        "AC_XRAY_ACQUISITION_ENABLED": "true",
        "AC_XRAY_DATABASE_URL_FILE": _portable(paths["database"]),
        "AC_XRAY_ELEVENLABS_IDENTITY_DIR": _portable(paths["elevenlabs"]),
        "AC_XRAY_DEEPGRAM_IDENTITY_DIR": _portable(paths["deepgram"]),
        "AC_XRAY_GROQ_IDENTITY_DIR": _portable(paths["groq"]),
        "AC_XRAY_GEMINI_IDENTITY_DIR": _portable(paths["gemini"]),
        "AC_XRAY_CHALLENGE_SECRET_FILE": _portable(paths["challenge"]),
        "AC_XRAY_CHALLENGE_SITE_KEY": "synthetic-public-site-key",
        "AC_XRAY_ACQUISITION_POLICY_REVISION": "test-policy-v1",
        "AC_XRAY_NATIVE_IMAGE_REF": "sha256:" + "b" * 64,
        "AC_XRAY_INFISICAL_BINARY": _portable(paths["infisical"]),
        "AC_XRAY_NATIVE_SOCKET_DIR": _portable(paths["socket"]),
        "AC_XRAY_SCRATCH_ROOT": _portable(paths["scratch"]),
        "AC_XRAY_SERVICE_CONFIG": _portable(service),
        "AC_XRAY_SERVICE_SHA256": hashlib.sha256(service.read_bytes()).hexdigest(),
        "AC_XRAY_STORAGE_ROOT": _portable(paths["storage"]),
    }
    if openai:
        env_values["AC_XRAY_OPENAI_IDENTITY_DIR"] = (
            f"/etc/authority-closers/secrets/sales-xray/identities/{environment}/openai"
        )
    env_file.write_text(
        "".join(f"{key}={env_values[key]}\n" for key in sorted(env_values)), encoding="utf-8"
    )
    descriptor = {
        "schema_version": "ac.sales_xray.hosted_activation/1",
        "environment": environment,
        "release_id": release_id,
        "compose_overlay": (
            "compose.sales-xray-hosted-openai.yaml" if openai else "compose.sales-xray-hosted.yaml"
        ),
        "compose_profile": "sales-xray-hosted",
        "compose_env_file": _portable(env_file),
        "compose_env_sha256": hashlib.sha256(env_file.read_bytes()).hexdigest(),
        "service_config_file": _portable(service),
        "service_config_sha256": env_values["AC_XRAY_SERVICE_SHA256"],
        "approval_file": _portable(approval),
        "approval_sha256": env_values["AC_XRAY_APPROVAL_SHA256"],
        "native_image_ref": "sha256:" + "b" * 64,
        "native_image_config_id": "sha256:" + "c" * 64,
        "helper_unit": f"ac-sales-xray-native-helper@{environment}.service",
        "previous_release_policy": "exact_target_release",
    }
    descriptor_file = tmp_path / f"activation-{environment}-{release_id}.json"
    descriptor_file.write_bytes(_json_bytes(descriptor))
    digest_file = tmp_path / f"activation-{environment}-{release_id}.json.sha256"
    digest_file.write_bytes(
        (hashlib.sha256(descriptor_file.read_bytes()).hexdigest() + "\n").encode("ascii")
    )
    capability = {
        "schema_version": "ac.sales_xray.hosted_policy/1",
        "environment": environment,
        "enabled": True,
        "activation_file_template": _portable(
            tmp_path / "activation-{environment}-{release_id}.json"
        ),
        "activation_sha256_file_template": _portable(
            tmp_path / "activation-{environment}-{release_id}.json.sha256"
        ),
        "previous_release_policy": "exact_target_release",
    }
    (release / "capabilities" / f"sales-xray-hosted-{environment}.json").write_bytes(
        _json_bytes(capability)
    )
    paths["descriptor"] = descriptor_file
    paths["digest"] = digest_file
    if os.name == "posix":
        for trusted_file in (approval, service, env_file, descriptor_file, digest_file):
            trusted_file.chmod(0o444)
    return release, paths


def _validator_result(
    release: Path,
    environment: str = "staging",
    operations_tenant_id: str | None = OPERATIONS_TENANT,
) -> subprocess.CompletedProcess[str]:
    command = [sys.executable, str(VALIDATOR), "compose-inputs", str(release), environment]
    if operations_tenant_id is not None:
        command.extend(["--operations-tenant-id", operations_tenant_id])
    return subprocess.run(  # noqa: S603 - fixed validator and test-controlled release
        command,
        capture_output=True,
        check=False,
        text=True,
    )


def _refresh_activation_inputs(paths: dict[str, Path]) -> None:
    """Rebind the disposable descriptor after a controlled fixture mutation."""

    service = json.loads(paths["service"].read_bytes())
    approval_sha = hashlib.sha256(paths["approval"].read_bytes()).hexdigest()
    service["sales_xray_approval_sha256"] = approval_sha
    paths["service"].write_bytes(_json_bytes(service))
    env_values = dict(
        line.split("=", 1) for line in paths["env"].read_text(encoding="utf-8").splitlines()
    )
    env_values["AC_XRAY_SERVICE_SHA256"] = hashlib.sha256(paths["service"].read_bytes()).hexdigest()
    env_values["AC_XRAY_APPROVAL_SHA256"] = approval_sha
    paths["env"].write_text(
        "".join(f"{key}={value}\n" for key, value in sorted(env_values.items())),
        encoding="utf-8",
    )
    descriptor = json.loads(paths["descriptor"].read_bytes())
    descriptor["compose_env_sha256"] = hashlib.sha256(paths["env"].read_bytes()).hexdigest()
    descriptor["service_config_sha256"] = env_values["AC_XRAY_SERVICE_SHA256"]
    descriptor["approval_sha256"] = env_values["AC_XRAY_APPROVAL_SHA256"]
    paths["descriptor"].write_bytes(_json_bytes(descriptor))
    paths["digest"].write_bytes(
        (hashlib.sha256(paths["descriptor"].read_bytes()).hexdigest() + "\n").encode("ascii")
    )


def test_source_overlay_and_per_environment_capabilities_are_archive_inputs() -> None:
    overlay = APPLICATION / "compose.sales-xray-hosted.yaml"
    assert overlay.read_bytes() == WORKER_OVERLAY.read_bytes()
    openai_overlay = APPLICATION / "compose.sales-xray-hosted-openai.yaml"
    openai_text = openai_overlay.read_text(encoding="utf-8")
    assert openai_overlay.read_bytes() == OPENAI_WORKER_OVERLAY.read_bytes()
    assert "AC_XRAY_OPENAI_IDENTITY_DIR" not in overlay.read_text(encoding="utf-8")
    assert openai_text.count("AC_XRAY_OPENAI_IDENTITY_DIR") == 1
    assert openai_text.count("/run/ac-sales-xray/identities/openai") == 1
    assert "create_host_path: false" in openai_text
    assert "read_only: true" in openai_text


def test_openai_overlays_only_add_the_scoped_readonly_identity_mount() -> None:
    expected_mount = {
        "type": "bind",
        "source": (
            "${AC_XRAY_OPENAI_IDENTITY_DIR:?directory containing only OpenAI identity "
            "required by the OpenAI activation}"
        ),
        "target": "/run/ac-sales-xray/identities/openai",
        "read_only": True,
        "bind": {"create_host_path": False},
    }
    overlay_pairs = (
        (
            APPLICATION / "compose.sales-xray-hosted.yaml",
            APPLICATION / "compose.sales-xray-hosted-openai.yaml",
        ),
        (WORKER_OVERLAY, OPENAI_WORKER_OVERLAY),
    )
    for base_path, openai_path in overlay_pairs:
        base = yaml.safe_load(base_path.read_text(encoding="utf-8"))
        openai = yaml.safe_load(openai_path.read_text(encoding="utf-8"))
        assert openai.keys() == base.keys()
        assert openai.keys() == {"services"}
        openai_services = copy.deepcopy(openai["services"])
        openai_volumes = openai_services["sales-xray-worker"]["volumes"]
        mounts = [
            volume for volume in openai_volumes if volume.get("target") == expected_mount["target"]
        ]
        assert mounts == [expected_mount]
        openai_volumes.remove(expected_mount)
        assert openai_services == base["services"]
    for environment in ("staging", "production"):
        capability_path = APPLICATION / "capabilities" / f"sales-xray-hosted-{environment}.json"
        capability = json.loads(capability_path.read_text(encoding="utf-8"))
        assert capability == {
            "schema_version": "ac.sales_xray.hosted_policy/1",
            "environment": environment,
            "enabled": True,
            "activation_file_template": (
                "/etc/authority-closers/sales-xray/{environment}/activation-{release_id}.json"
            ),
            "activation_sha256_file_template": (
                "/etc/authority-closers/sales-xray/{environment}/"
                "activation-{release_id}.json.sha256"
            ),
            "previous_release_policy": "exact_target_release",
        }


def test_installer_repairs_worker_manifest_metadata_before_compose() -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    assert "--repair-worker-metadata" in installer
    # A mixed-version upgrade also invokes the validator from the previous
    # release during drain/rollback. The optional flag must be capability-
    # detected so an older validator cannot abort an otherwise valid upgrade.
    assert 'if python3 "$1" --help' in installer


def test_compose_caller_uses_the_validators_overlay_selection() -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    compose_for = installer.split("compose_for() {", maxsplit=1)[1].split("\n}\n", maxsplit=1)[0]
    assert 'hosted_compose_files=(--file "${sales_xray_hosted_inputs[0]}")' in compose_for
    assert '"${hosted_compose_files[@]}"' in compose_for
    assert "-u AC_XRAY_OPENAI_IDENTITY_DIR" in compose_for


def test_hosted_validator_projects_only_target_release_inputs(activation_root: Path) -> None:
    release, paths = _make_release(activation_root)

    result = _validator_result(release)

    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [
        str(release / "compose.sales-xray-hosted.yaml"),
        str(paths["env"]),
        "sales-xray-hosted",
    ]


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_openai_provider_selects_dedicated_overlay_only_with_identity_path(
    activation_root: Path,
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
) -> None:
    release, paths = _make_release(activation_root, openai=True, environment=environment)
    identity_dir = paths["openai"]
    identity_dir.mkdir()
    token_file = identity_dir / "token"
    token_file.write_bytes(b"synthetic-test-only")
    if os.name == "posix":
        os.chown(identity_dir, 0, 0)
        identity_dir.chmod(0o755)
        os.chown(token_file, _VALIDATOR.WORKER_UID, _VALIDATOR.WORKER_GID)
        token_file.chmod(0o400)
    openai_identity_path = _portable(identity_dir)
    monkeypatch.setitem(_VALIDATOR.OPENAI_HOST_IDENTITY_DIRS, environment, openai_identity_path)
    env_values = dict(
        line.split("=", 1) for line in paths["env"].read_text(encoding="utf-8").splitlines()
    )
    env_values["AC_XRAY_OPENAI_IDENTITY_DIR"] = openai_identity_path
    paths["env"].write_text(
        "".join(f"{key}={value}\n" for key, value in sorted(env_values.items())),
        encoding="utf-8",
    )
    _refresh_activation_inputs(paths)

    result = _VALIDATOR.compose_inputs(release, environment, OPERATIONS_TENANT)

    assert result == (
        release / "compose.sales-xray-hosted-openai.yaml",
        paths["env"],
        "sales-xray-hosted",
    )

    env_values = dict(
        line.split("=", 1) for line in paths["env"].read_text(encoding="utf-8").splitlines()
    )
    del env_values["AC_XRAY_OPENAI_IDENTITY_DIR"]
    paths["env"].write_text(
        "".join(f"{key}={value}\n" for key, value in sorted(env_values.items())),
        encoding="utf-8",
    )
    _refresh_activation_inputs(paths)
    with pytest.raises(_VALIDATOR.ActivationError):
        _VALIDATOR.compose_inputs(release, environment, OPERATIONS_TENANT)


def test_hosted_validator_rejects_openai_mount_without_openai_provider(
    activation_root: Path,
) -> None:
    release, paths = _make_release(activation_root)
    env_values = dict(
        line.split("=", 1) for line in paths["env"].read_text(encoding="utf-8").splitlines()
    )
    env_values["AC_XRAY_OPENAI_IDENTITY_DIR"] = (
        "/etc/authority-closers/secrets/sales-xray/identities/staging/openai"
    )
    paths["env"].write_text(
        "".join(f"{key}={value}\n" for key, value in sorted(env_values.items())),
        encoding="utf-8",
    )
    _refresh_activation_inputs(paths)

    result = _validator_result(release)

    assert result.returncode != 0


def test_hosted_validator_rejects_openai_provider_on_legacy_overlay(
    activation_root: Path,
) -> None:
    release, paths = _make_release(activation_root, openai=True)
    descriptor = json.loads(paths["descriptor"].read_bytes())
    descriptor["compose_overlay"] = "compose.sales-xray-hosted.yaml"
    paths["descriptor"].write_bytes(_json_bytes(descriptor))
    paths["digest"].write_bytes(
        (hashlib.sha256(paths["descriptor"].read_bytes()).hexdigest() + "\n").encode("ascii")
    )

    result = _validator_result(release)

    assert result.returncode != 0


def test_hosted_validator_rejects_broad_openai_identity_parent(activation_root: Path) -> None:
    release, paths = _make_release(activation_root, openai=True)
    env_values = dict(
        line.split("=", 1) for line in paths["env"].read_text(encoding="utf-8").splitlines()
    )
    env_values["AC_XRAY_OPENAI_IDENTITY_DIR"] = (
        "/etc/authority-closers/secrets/sales-xray/identities"
    )
    paths["env"].write_text(
        "".join(f"{key}={value}\n" for key, value in sorted(env_values.items())),
        encoding="utf-8",
    )
    _refresh_activation_inputs(paths)

    result = _validator_result(release)

    assert result.returncode != 0
    with pytest.raises(
        _VALIDATOR.ActivationError,
        match="OpenAI identity directory must use its dedicated host path",
    ):
        _VALIDATOR._checked_openai_identity_dir(
            env_values["AC_XRAY_OPENAI_IDENTITY_DIR"], "staging"
        )


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_openai_identity_directory_is_bound_to_environment(environment: str) -> None:
    prefix = "/etc/authority-closers/secrets/sales-xray/identities"
    expected = f"{prefix}/{environment}/openai"
    assert str(_VALIDATOR._checked_openai_identity_dir(expected, environment)) == expected
    other = "production" if environment == "staging" else "staging"
    for invalid in (
        f"{prefix}/{other}/openai",
        f"{prefix}/openai",
        prefix,
        f"{prefix}/{environment}",
        f"{prefix}/{environment}/../{environment}/openai",
        f"{expected}/.",
        f"{expected}/",
        f"{expected}/token",
        "/arbitrary/openai",
        "relative/openai",
        None,
    ):
        with pytest.raises(_VALIDATOR.ActivationError, match="dedicated host path"):
            _VALIDATOR._checked_openai_identity_dir(invalid, environment)
    with pytest.raises(_VALIDATOR.ActivationError, match="dedicated host path"):
        _VALIDATOR._checked_openai_identity_dir(expected, "development")


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_hosted_activation_rejects_other_environment_openai_identity(
    activation_root: Path, environment: str
) -> None:
    release, paths = _make_release(activation_root, environment=environment, openai=True)
    other = "production" if environment == "staging" else "staging"
    values = dict(line.split("=", 1) for line in paths["env"].read_text().splitlines())
    values["AC_XRAY_OPENAI_IDENTITY_DIR"] = _VALIDATOR.OPENAI_HOST_IDENTITY_DIRS[other]
    paths["env"].write_text("".join(f"{key}={value}\n" for key, value in sorted(values.items())))
    _refresh_activation_inputs(paths)
    result = _validator_result(release, environment)
    assert result.returncode == 2
    assert result.stderr == "FAIL  Hosted Sales Xray activation validation failed.\n"
    assert values["AC_XRAY_OPENAI_IDENTITY_DIR"] not in result.stdout + result.stderr


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_hosted_env_parser_binds_optional_openai_identity(
    monkeypatch: pytest.MonkeyPatch, environment: str
) -> None:
    # Challenge-file metadata is unrelated to this directory selection proof.
    monkeypatch.setattr(_VALIDATOR, "_validate_challenge_secret_reference", lambda _value: None)
    values = {key: "/fictional/host/reference" for key in _VALIDATOR.ABSOLUTE_ENV_KEYS}
    values.update(
        AC_XRAY_SERVICE_SHA256="a" * 64,
        AC_XRAY_APPROVAL_SHA256="b" * 64,
        AC_XRAY_ACQUISITION_ENABLED="true",
        AC_XRAY_NATIVE_IMAGE_REF="sha256:" + "c" * 64,
        AC_XRAY_CHALLENGE_SITE_KEY="fictional-public-site-key",
        AC_XRAY_ACQUISITION_POLICY_REVISION="fictional-policy-v1",
    )

    def parse():
        return _VALIDATOR._parse_env(
            "".join(f"{key}={value}\n" for key, value in sorted(values.items())).encode(),
            environment,
        )

    assert "AC_XRAY_OPENAI_IDENTITY_DIR" not in parse()
    values["AC_XRAY_OPENAI_IDENTITY_DIR"] = _VALIDATOR.OPENAI_HOST_IDENTITY_DIRS[environment]
    assert parse() == values
    other = "production" if environment == "staging" else "staging"
    values["AC_XRAY_OPENAI_IDENTITY_DIR"] = _VALIDATOR.OPENAI_HOST_IDENTITY_DIRS[other]
    with pytest.raises(_VALIDATOR.ActivationError, match="dedicated host path"):
        parse()


@pytest.mark.skipif(os.name != "posix", reason="POSIX identity metadata contract")
@pytest.mark.parametrize(
    ("defect", "message"),
    [
        ("ancestor-symlink", "symbolic links"),
        ("leaf-symlink", "symbolic links"),
        ("ancestor-owner", "root-owned"),
        ("ancestor-writable", "not be writable"),
        ("ancestor-file", "not a directory"),
        ("leaf-owner", "root-owned"),
        ("leaf-writable", "not be writable"),
        ("leaf-private", "not traversable"),
        ("extra-file", "only its token file"),
        ("token-owner", "ownership or mode"),
        ("token-mode", "ownership or mode"),
        ("token-hardlink", "nonempty regular file"),
        ("token-symlink", "nonempty regular file"),
        ("token-empty", "nonempty regular file"),
        ("token-fifo", "nonempty regular file"),
    ],
)
def test_openai_identity_metadata_protections_without_reading_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, defect: str, message: str
) -> None:
    identity = tmp_path / "staging" / "openai"
    identity.mkdir(parents=True)
    token = identity / "token"
    token.write_bytes(b"fictional-token")
    directory = [stat.S_IFDIR | 0o755, 1, 0, 1, 0, 0, 0, 0, 0, 0]
    token_info = [stat.S_IFREG | 0o400, 2, 0, 1, 10001, 10001, 15, 0, 0, 0]
    metadata = {path: list(directory) for path in (*identity.parents, identity)}
    metadata[token] = token_info

    def inspect(path: Path) -> os.stat_result:
        return os.stat_result(metadata[path])

    def refuse_read(*_args, **_kwargs):
        pytest.fail("identity validation must not read token contents")

    monkeypatch.setattr(Path, "open", refuse_read)
    _VALIDATOR._validate_openai_identity_metadata(identity, lstat=inspect)
    target = identity.parent if defect.startswith("ancestor-") else identity
    if defect.endswith("symlink"):
        metadata[token if defect == "token-symlink" else target][0] = stat.S_IFLNK | 0o777
    elif defect.endswith("owner"):
        metadata[token if defect == "token-owner" else target][4] = 1002
    elif defect.endswith("writable"):
        metadata[target][0] |= 0o020
    elif defect == "ancestor-file":
        metadata[target][0] = stat.S_IFREG | 0o444
    elif defect == "leaf-private":
        metadata[identity][0] = stat.S_IFDIR | 0o700
    elif defect == "extra-file":
        (identity / "unexpected").touch()
    elif defect == "token-mode":
        token_info[0] = stat.S_IFREG | 0o444
    elif defect == "token-hardlink":
        token_info[3] = 2
    elif defect == "token-empty":
        token_info[6] = 0
    elif defect == "token-fifo":
        token_info[0] = stat.S_IFIFO | 0o400
    with pytest.raises(_VALIDATOR.ActivationError, match=message):
        _VALIDATOR._validate_openai_identity_metadata(identity, lstat=inspect)


def test_openai_identity_metadata_rejects_missing_directory(activation_root: Path) -> None:
    with pytest.raises(_VALIDATOR.ActivationError, match="missing"):
        _VALIDATOR._validate_openai_identity_metadata(activation_root / "missing-openai")


def test_openai_identity_metadata_rejects_symlinked_directory(activation_root: Path) -> None:
    identity_dir = activation_root / "openai-link"

    def lstat(path: Path) -> os.stat_result:
        if path == identity_dir:
            return os.stat_result((stat.S_IFLNK | 0o777, 1, 0, 1, 0, 0, 0, 0, 0, 0))
        return path.lstat()

    with pytest.raises(_VALIDATOR.ActivationError, match="symbolic links"):
        _VALIDATOR._validate_openai_identity_metadata(identity_dir, lstat=lstat)


def test_openai_identity_metadata_requires_a_token_only_leaf(activation_root: Path) -> None:
    identity_dir = activation_root / "openai-identity"
    identity_dir.mkdir()
    token_file = identity_dir / "token"
    token_file.write_bytes(b"synthetic-test-only")
    if os.name == "posix":
        os.chown(identity_dir, 0, 0)
        identity_dir.chmod(0o755)
        os.chown(token_file, _VALIDATOR.WORKER_UID, _VALIDATOR.WORKER_GID)
        token_file.chmod(0o400)

    _VALIDATOR._validate_openai_identity_metadata(identity_dir)

    (identity_dir / "unexpected-sibling").write_bytes(b"synthetic")
    with pytest.raises(_VALIDATOR.ActivationError, match="only its token file"):
        _VALIDATOR._validate_openai_identity_metadata(identity_dir)


def _runtime_read(path: Path) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(  # noqa: S603 - fixed synthetic fixture; drop privileges only
        [
            sys.executable,
            "-c",
            "import os,pathlib,sys;os.setgroups([]);os.setgid(10001);os.setuid(10001);"
            "sys.stdout.buffer.write(pathlib.Path(sys.argv[1]).read_bytes())",
            str(path),
        ],
        capture_output=True,
        check=False,
    )


def test_hosted_projection_repairs_worker_and_approval_readability(
    activation_root: Path,
) -> None:
    if os.name != "posix" or os.geteuid() != 0:
        pytest.skip("worker manifest ownership is a POSIX root projection")
    release, paths = _make_release(activation_root)
    os.chown(paths["service"], 0, 0)
    paths["service"].chmod(0o440)
    # Reproduce the operator-group-only approval seen on staging. The runtime
    # has no supplementary operator group, even though root can validate it.
    activation_root.chmod(0o755)
    os.chown(paths["approval"], 0, 987)
    paths["approval"].chmod(0o440)
    original = paths["approval"].read_bytes()
    assert _runtime_read(paths["approval"]).returncode != 0

    # Read-only projection must not repair metadata as a hidden side effect.
    assert _validator_result(release).returncode == 0
    assert paths["approval"].stat().st_gid == 987

    result = subprocess.run(  # noqa: S603 - fixed validator and synthetic test inputs
        [
            sys.executable,
            str(VALIDATOR),
            "compose-inputs",
            str(release),
            "staging",
            "--operations-tenant-id",
            OPERATIONS_TENANT,
            "--repair-worker-metadata",
        ],
        capture_output=True,
        check=False,
        text=True,
    )

    assert result.returncode == 0, result.stderr
    metadata = paths["service"].stat()
    assert metadata.st_uid == 0
    assert metadata.st_gid == 10001
    assert stat.S_IMODE(metadata.st_mode) == 0o440
    approval_metadata = paths["approval"].stat()
    assert approval_metadata.st_uid == 0
    assert approval_metadata.st_gid == 10001
    assert stat.S_IMODE(approval_metadata.st_mode) == 0o440
    assert paths["approval"].read_bytes() == original
    runtime = _runtime_read(paths["approval"])
    assert runtime.returncode == 0, runtime.stderr
    assert runtime.stdout == original


@pytest.mark.parametrize("fault", ["digest", "symlink", "hardlink", "owner", "writable"])
def test_approval_metadata_repair_refuses_untrusted_files_without_mutation(
    activation_root: Path, fault: str
) -> None:
    if os.name != "posix" or os.geteuid() != 0:
        pytest.skip("approval ownership is a POSIX root projection")
    path = activation_root / "approval.json"
    original = b'{"fixture":"no provider authority"}\n'
    path.write_bytes(original)
    path.chmod(0o440)
    os.chown(path, 0, 987)
    digest = hashlib.sha256(original).hexdigest()
    if fault == "digest":
        digest = "0" * 64
    elif fault == "symlink":
        target = activation_root / "original.json"
        path.rename(target)
        path.symlink_to(target)
    elif fault == "hardlink":
        os.link(path, activation_root / "second.json")
    elif fault == "owner":
        os.chown(path, 10001, 987)
    elif fault == "writable":
        path.chmod(0o640)
    before = path.stat()
    with pytest.raises(_VALIDATOR.ActivationError):
        _VALIDATOR._repair_approval_metadata(path, digest)
    after = path.stat()
    assert (after.st_uid, after.st_gid, after.st_mode) == (
        before.st_uid,
        before.st_gid,
        before.st_mode,
    )
    assert path.read_bytes() == original


def test_hosted_validator_supports_the_production_policy_shape(activation_root: Path) -> None:
    release, paths = _make_release(activation_root, environment="production")

    result = _validator_result(release, "production")

    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [
        str(release / "compose.sales-xray-hosted.yaml"),
        str(paths["env"]),
        "sales-xray-hosted",
    ]


def test_hosted_validator_accepts_terminal_blank_lines_from_approval_export(
    activation_root: Path,
) -> None:
    release, paths = _make_release(activation_root, environment="production")
    _refresh_activation_inputs(paths)
    paths["env"].write_bytes(paths["env"].read_bytes() + b"\n\n")
    descriptor = json.loads(paths["descriptor"].read_bytes())
    descriptor["compose_env_sha256"] = hashlib.sha256(paths["env"].read_bytes()).hexdigest()
    paths["descriptor"].write_bytes(_json_bytes(descriptor))
    paths["digest"].write_bytes(
        (hashlib.sha256(paths["descriptor"].read_bytes()).hexdigest() + "\n").encode("ascii")
    )

    result = _validator_result(release, "production")

    assert result.returncode == 0, result.stderr


def test_hosted_validator_accepts_explicit_inert_bootstrap(activation_root: Path) -> None:
    release, paths = _make_release(activation_root)
    service = json.loads(paths["service"].read_bytes())
    service["bootstrap_only"] = True
    service["providers"] = []
    paths["service"].write_bytes(_json_bytes(service))
    approval = json.loads(paths["approval"].read_bytes())
    approval.update({"allowances": [], "internal_tester_accounts": [], "stages": []})
    paths["approval"].write_bytes(_json_bytes(approval))
    env = dict(line.split("=", 1) for line in paths["env"].read_text().splitlines())
    env["AC_XRAY_ACQUISITION_ENABLED"] = "false"
    paths["env"].write_text(
        "".join(f"{key}={value}\n" for key, value in sorted(env.items())), encoding="utf-8"
    )
    _refresh_activation_inputs(paths)

    result = _validator_result(release)

    assert result.returncode == 0, result.stderr


def test_hosted_validator_rejects_nonempty_bootstrap_authority(activation_root: Path) -> None:
    release, paths = _make_release(activation_root)
    service = json.loads(paths["service"].read_bytes())
    service["bootstrap_only"] = True
    service["providers"] = []
    paths["service"].write_bytes(_json_bytes(service))
    approval = json.loads(paths["approval"].read_bytes())
    approval.update({"allowances": [{"synthetic": "must-not-authorize"}], "stages": []})
    paths["approval"].write_bytes(_json_bytes(approval))
    env = dict(line.split("=", 1) for line in paths["env"].read_text().splitlines())
    env["AC_XRAY_ACQUISITION_ENABLED"] = "false"
    paths["env"].write_text(
        "".join(f"{key}={value}\n" for key, value in sorted(env.items())), encoding="utf-8"
    )
    _refresh_activation_inputs(paths)

    assert _validator_result(release).returncode != 0


def test_hosted_validator_rejects_bootstrap_acquisition_mismatch(activation_root: Path) -> None:
    release, paths = _make_release(activation_root)
    service = json.loads(paths["service"].read_bytes())
    service["bootstrap_only"] = True
    service["providers"] = []
    paths["service"].write_bytes(_json_bytes(service))
    approval = json.loads(paths["approval"].read_bytes())
    approval.update({"allowances": [], "stages": []})
    paths["approval"].write_bytes(_json_bytes(approval))
    env = dict(line.split("=", 1) for line in paths["env"].read_text().splitlines())
    env["AC_XRAY_ACQUISITION_ENABLED"] = "true"
    paths["env"].write_text(
        "".join(f"{key}={value}\n" for key, value in sorted(env.items())), encoding="utf-8"
    )
    _refresh_activation_inputs(paths)

    assert _validator_result(release).returncode != 0


def test_rollback_target_uses_its_own_release_descriptor(activation_root: Path) -> None:
    candidate, candidate_paths = _make_release(activation_root / "candidate", release_id="a" * 40)
    previous, previous_paths = _make_release(activation_root / "previous", release_id="d" * 40)

    candidate_result = _validator_result(candidate)
    previous_result = _validator_result(previous)

    assert candidate_result.returncode == 0, candidate_result.stderr
    assert previous_result.returncode == 0, previous_result.stderr
    assert candidate_result.stdout.splitlines()[1] == str(candidate_paths["env"])
    assert previous_result.stdout.splitlines()[1] == str(previous_paths["env"])
    assert candidate_paths["descriptor"] != previous_paths["descriptor"]


def test_hosted_validator_preserves_older_release_without_policy(activation_root: Path) -> None:
    release, _ = _make_release(activation_root)
    (release / "capabilities" / "sales-xray-hosted-staging.json").unlink()

    result = _validator_result(release)

    assert result.returncode == 0
    assert result.stdout == ""


@pytest.mark.parametrize(
    "mutation",
    (
        lambda value: value.__setitem__("release_id", "d" * 40),
        lambda value: value.__setitem__("native_image_ref", "latest"),
        lambda value: value.__setitem__("previous_release_policy", "current_release"),
    ),
)
def test_hosted_validator_rejects_descriptor_identity_tampering(
    activation_root: Path, mutation: Callable[[dict[str, object]], None]
) -> None:
    release, paths = _make_release(activation_root)
    descriptor = json.loads(paths["descriptor"].read_text(encoding="utf-8"))
    mutation(descriptor)
    paths["descriptor"].write_bytes(_json_bytes(descriptor))
    # A release policy digest is immutable; changing only the external file must fail.
    result = _validator_result(release)
    assert result.returncode != 0

    # A policy owner may intentionally issue a new descriptor, but the descriptor
    # must still bind to this exact release and immutable image identities.
    paths["digest"].write_bytes(
        (hashlib.sha256(paths["descriptor"].read_bytes()).hexdigest() + "\n").encode("ascii")
    )
    result = _validator_result(release)
    assert result.returncode != 0


def test_hosted_validator_rejects_compose_environment_key_injection(activation_root: Path) -> None:
    release, paths = _make_release(activation_root)
    paths["env"].write_text(
        paths["env"].read_text(encoding="utf-8") + "AC_DATABASE_URL=secret\n", encoding="utf-8"
    )
    result = _validator_result(release)
    assert result.returncode != 0


def test_hosted_validator_requires_managed_runtime_operations_scope(activation_root: Path) -> None:
    release, _ = _make_release(activation_root)

    missing = _validator_result(release, operations_tenant_id=None)
    mismatched = _validator_result(
        release, operations_tenant_id="20000000-0000-4000-8000-000000000002"
    )

    assert missing.returncode != 0
    assert mismatched.returncode != 0
    assert OPERATIONS_TENANT not in missing.stderr
    assert OPERATIONS_TENANT not in mismatched.stderr


@pytest.mark.parametrize(
    ("key", "replacement"),
    (
        ("AC_XRAY_NATIVE_IMAGE_REF", "sha256:" + "f" * 64),
        ("AC_XRAY_NATIVE_IMAGE_REF", "latest"),
        ("AC_XRAY_CHALLENGE_SITE_KEY", "https://untrusted.example"),
        ("AC_XRAY_ACQUISITION_POLICY_REVISION", "../foreign-policy"),
    ),
)
def test_preflight_rejects_unbound_native_or_acquisition_inputs(
    activation_root: Path, key: str, replacement: str
) -> None:
    release, paths = _make_release(activation_root)
    env = dict(line.split("=", 1) for line in paths["env"].read_text().splitlines())
    env[key] = replacement
    paths["env"].write_text("".join(f"{k}={v}\n" for k, v in env.items()))
    descriptor = json.loads(paths["descriptor"].read_bytes())
    descriptor["compose_env_sha256"] = hashlib.sha256(paths["env"].read_bytes()).hexdigest()
    paths["descriptor"].write_bytes(_json_bytes(descriptor))
    paths["digest"].write_bytes(
        (hashlib.sha256(paths["descriptor"].read_bytes()).hexdigest() + "\n").encode("ascii")
    )

    assert _validator_result(release).returncode != 0


def test_hosted_validator_accepts_api_readable_challenge_file(activation_root: Path) -> None:
    release, paths = _make_release(activation_root)

    result = _validator_result(release)

    assert result.returncode == 0, result.stderr
    assert paths["challenge"].name == "challenge-secret"
    assert paths["challenge"].is_file()
    if os.name == "posix":
        info = paths["challenge"].stat()
        assert info.st_uid == 10001
        assert info.st_gid == 0
        assert stat.S_IMODE(info.st_mode) == 0o400
        assert stat.S_IMODE(paths["challenge"].parent.stat().st_mode) == 0o700


def test_hosted_validator_rejects_missing_or_directory_challenge_file(
    activation_root: Path,
) -> None:
    release, paths = _make_release(activation_root)
    paths["challenge"].unlink()
    paths["challenge"].mkdir()

    result = _validator_result(release)

    assert result.returncode != 0


@pytest.mark.skipif(os.name != "posix", reason="POSIX challenge ownership boundary")
def test_hosted_validator_rejects_unreadable_or_symlinked_challenge_file(
    activation_root: Path,
) -> None:
    release, paths = _make_release(activation_root)
    os.chown(paths["challenge"], 0, 0)
    paths["challenge"].chmod(0o400)
    assert _validator_result(release).returncode != 0

    paths["challenge"].unlink()
    referent = paths["challenge"].with_name("foreign-secret")
    referent.write_bytes(b"foreign\n")
    paths["challenge"].symlink_to(referent)
    assert _validator_result(release).returncode != 0


def test_hosted_validator_uses_explicit_managed_scope_over_ambient_value(
    activation_root: Path,
) -> None:
    release, _ = _make_release(activation_root)
    command = [
        sys.executable,
        str(VALIDATOR),
        "compose-inputs",
        str(release),
        "staging",
        "--operations-tenant-id",
        OPERATIONS_TENANT,
    ]
    environment = os.environ.copy()
    environment["AC_OPERATIONS_TENANT_ID"] = "20000000-0000-4000-8000-000000000002"
    result = subprocess.run(  # noqa: S603 - fixed validator and test-controlled release
        command,
        capture_output=True,
        check=False,
        text=True,
        env=environment,
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.skipif(os.name != "posix", reason="POSIX ownership and mode boundary")
def test_hosted_validator_rejects_writable_external_activation_parent(
    activation_root: Path,
) -> None:
    release, paths = _make_release(activation_root)
    assert _validator_result(release).returncode == 0
    parent = paths["descriptor"].parent
    original_mode = parent.stat().st_mode & 0o7777
    parent.chmod(original_mode | 0o002)
    try:
        result = _validator_result(release)
    finally:
        parent.chmod(original_mode)
    assert result.returncode != 0


@pytest.mark.skipif(os.name != "posix", reason="POSIX ownership and mode boundary")
@pytest.mark.parametrize("path_key", ("descriptor", "digest", "env", "service", "approval"))
@pytest.mark.parametrize("tamper", ("foreign_owner", "owner_writable", "hardlink"))
def test_hosted_validator_rejects_untrusted_activation_files(
    activation_root: Path, path_key: str, tamper: str
) -> None:
    release, paths = _make_release(activation_root)
    assert _validator_result(release).returncode == 0
    target = paths[path_key]
    if tamper == "foreign_owner":
        os.chown(target, 65534, 65534)
    elif tamper == "owner_writable":
        target.chmod(0o644)
    else:
        target.with_name(target.name + ".alias").hardlink_to(target)
    assert _validator_result(release).returncode != 0


def test_installer_compose_for_uses_target_release_overlay_and_clears_ambient_inputs(
    activation_root: Path,
    tmp_path: Path,
) -> None:
    release, paths = _make_release(activation_root)
    # The fakes live in pytest's own folder, not under /run: only the activation files
    # need the root trust boundary. Some runner images mount /run without exec (v1.60's
    # release PR, 14 Nov 2026: both validate-python-gates runs on ubuntu-24.04 image
    # 20261111.127.1 failed, none of 29 on 20261111.370.1 or 20261101.360.1). There
    # the fake docker could not run, env's PATH search moved on to the real docker, and
    # it refused the fixture's empty release-images.env ("required variable
    # AC_API_IMAGE is missing a value").
    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    capture = tmp_path / "compose-args"
    fake_docker = fake_bin / "docker"
    fake_docker.write_text(
        "#!/usr/bin/env bash\n"
        'printf \'%s\\n\' "$@" > "$AC_CAPTURE"\n'
        'printf \'ambient=%s\\n\' "${AC_XRAY_SERVICE_CONFIG-unset}" >> "$AC_CAPTURE"\n',
        encoding="utf-8",
        newline="\n",
    )
    fake_docker.chmod(0o755)
    fake_python = fake_bin / "python3"
    fake_python.write_text(
        f'#!/usr/bin/env bash\nexec {shlex.quote(_bash_path(Path(sys.executable)))} "$@"\n',
        encoding="utf-8",
        newline="\n",
    )
    fake_python.chmod(0o755)
    # Never let the real docker answer for the fake: it must be runnable where it is.
    assert os.access(fake_docker, os.X_OK), f"the fake docker can't run from {fake_bin}"
    installer = INSTALLER.read_text(encoding="utf-8")
    start = installer.index("sales_xray_hosted_inputs=()")
    end = installer.index('\n\ncompose_for "$release_dir" config --quiet', start)
    functions = installer[start:end]
    filesystem_start = installer.index("filesystem_media_compose_file_for() {")
    filesystem_end = installer.index(
        "\n\nvalidate_filesystem_media_activation() {", filesystem_start
    )
    filesystem_selector = installer[filesystem_start:filesystem_end]
    script = f"""#!/usr/bin/env bash
set -euo pipefail
target_environment=staging
release_dir={shlex.quote(str(release).replace("\\\\", "/"))}
compose_project=ac-application-staging
with_practice_pilot_scope() {{ "$@"; }}
with_release_secrets() {{ env AC_OPERATIONS_TENANT_ID="$TEST_OPERATIONS_TENANT" "$@"; }}
export PATH={shlex.quote(_bash_path(fake_bin))}:$PATH
export AC_XRAY_SERVICE_CONFIG=https://ambient.invalid
{filesystem_selector}
{functions}
compose_for "$release_dir" config
"""
    environment = os.environ.copy()
    environment["AC_CAPTURE"] = _bash_path(capture)
    environment["TEST_OPERATIONS_TENANT"] = OPERATIONS_TENANT
    result = subprocess.run(  # noqa: S603 - fixed Bash function and test-controlled paths
        [_bash_executable(), "-s"],
        input=script,
        capture_output=True,
        check=False,
        text=True,
        env=environment,
    )
    assert result.returncode == 0, result.stderr
    args = capture.read_text(encoding="utf-8").splitlines()
    file_values = [args[index + 1] for index, value in enumerate(args[:-1]) if value == "--file"]
    env_values = [args[index + 1] for index, value in enumerate(args[:-1]) if value == "--env-file"]
    assert str(release / "compose.sales-xray-hosted.yaml") in file_values
    assert str(paths["env"]) in env_values
    assert args[args.index("--profile") + 1] == "sales-xray-hosted"
    assert args[-1] == "ambient=unset"


def test_installer_gives_hosted_worker_the_full_graceful_drain_timeout(
    tmp_path: Path,
) -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    start = installer.index("sales_xray_hosted_inputs=()")
    end = installer.index('\n\ncompose_for "$release_dir" config --quiet', start)
    functions = installer[start:end]
    capture = tmp_path / "drain-calls"
    release = tmp_path / ("e" * 40)
    script = f"""#!/usr/bin/env bash
set -euo pipefail
{functions}
sales_xray_hosted_enabled() {{ return 0; }}
compose_for() {{
  printf 'CALL\\n' >> "$AC_CAPTURE"
  printf '%s\\n' "$@" >> "$AC_CAPTURE"
  if [[ "$2" == ps && "$3" == --all ]]; then
    printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\n'
  fi
}}
docker() {{
  printf 'DOCKER\\n' >> "$AC_CAPTURE"
  printf '%s\\n' "$@" >> "$AC_CAPTURE"
  printf 'exited %s\\n' "$TEST_EXIT"
}}
stop_hosted_sales_xray_worker {shlex.quote(str(release).replace("\\\\", "/"))}
"""
    environment = os.environ.copy()
    environment["AC_CAPTURE"] = _bash_path(capture)
    environment["TEST_EXIT"] = "0"
    result = subprocess.run(  # noqa: S603 - fixed Bash function and test-controlled paths
        [_bash_executable(), "-s"],
        input=script,
        capture_output=True,
        check=False,
        text=True,
        env=environment,
    )
    assert result.returncode == 0, result.stderr
    calls = capture.read_text(encoding="utf-8").splitlines()
    assert calls[:6] == [
        "CALL",
        str(release),
        "stop",
        "--timeout",
        "960",
        "sales-xray-worker",
    ]
    assert calls[6:] == [
        "CALL",
        str(release),
        "ps",
        "--status",
        "running",
        "--services",
        "CALL",
        str(release),
        "ps",
        "--all",
        "--quiet",
        "sales-xray-worker",
        "DOCKER",
        "inspect",
        "--type",
        "container",
        "--format",
        "{{.State.Status}} {{.State.ExitCode}}",
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ]


def test_installer_rejects_hosted_worker_that_survives_drain(tmp_path: Path) -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    start = installer.index("sales_xray_hosted_inputs=()")
    end = installer.index('\n\ncompose_for "$release_dir" config --quiet', start)
    functions = installer[start:end]
    release = tmp_path / ("f" * 40)
    script = f"""#!/usr/bin/env bash
set -euo pipefail
{functions}
sales_xray_hosted_enabled() {{ return 0; }}
compose_for() {{
  if [[ "$2" == ps && "$3" == --all ]]; then
    printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\n'
  fi
}}
docker() {{ printf 'exited 137\\n'; }}
stop_hosted_sales_xray_worker {shlex.quote(str(release).replace("\\\\", "/"))}
"""
    result = subprocess.run(  # noqa: S603 - fixed Bash function and test-controlled paths
        [_bash_executable(), "-s"],
        input=script,
        capture_output=True,
        check=False,
        text=True,
        env=os.environ.copy(),
    )
    assert result.returncode != 0
    assert "did not exit cleanly" in result.stderr


def test_installer_stops_core_then_drains_hosted_then_stops_web(tmp_path: Path) -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    start = installer.index("sales_xray_hosted_inputs=()")
    end = installer.index('\n\ncompose_for "$release_dir" config --quiet', start)
    functions = installer[start:end]
    capture = tmp_path / "ordered-calls"
    release = tmp_path / ("b" * 40)
    release_arg = str(release).replace(chr(92), "/")
    script = (
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        + functions
        + "\nsales_xray_hosted_enabled() { return 0; }\n"
        + "compose_for() {\n"
        + '  printf \'%s\\n\' "$@" >> "$AC_CAPTURE"\n'
        + '  if [[ "$2" == ps && "$3" == --all ]]; then\n'
        + "    printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\n'\n"
        + "  fi\n}\n"
        + "docker() { printf 'exited 0\\n'; }\n"
        + f"stop_application_services_with_hosted_drain {release_arg} true\n"
    )
    environment = os.environ.copy()
    environment["AC_CAPTURE"] = _bash_path(capture)
    result = subprocess.run(  # noqa: S603 - fixed Bash function and test-controlled paths
        [_bash_executable(), "-s"],
        input=script,
        capture_output=True,
        check=False,
        text=True,
        env=environment,
    )
    assert result.returncode == 0, result.stderr
    calls = capture.read_text(encoding="utf-8").splitlines()
    core_index = calls.index("api")
    hosted_index = calls.index("sales-xray-worker")
    web_index = calls.index("learner-web")
    assert calls[core_index - 2 : core_index] == ["--timeout", "30"]
    assert calls[hosted_index - 2 : hosted_index] == ["--timeout", "960"]
    assert calls[web_index - 2 : web_index] == ["--timeout", "30"]
    assert core_index < hosted_index < web_index


def test_installer_does_not_fence_after_failed_hosted_drain(tmp_path: Path) -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    rollback_start = installer.index("rollback_release()")
    start = installer.index('  if [[ "$rollback_failed" == 0 ]]; then', rollback_start)
    end = installer.index('  if [[ "$rollback_failed" == 0 && "$backup_ready"', start)
    rollback_fence_block = installer[start:end]
    capture = tmp_path / "fence-calls"
    state = tmp_path / "rollback-state"
    script = (
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "rollback_failed=1\n"
        "database_mutation_started=1\n"
        "rollback_fenced=0\n"
        "backup_ready=1\n"
        "set_database_writer_access() { printf 'fence\\n' >> \"$AC_CAPTURE\"; }\n"
        + rollback_fence_block
        + 'printf \'%s %s\\n\' "$rollback_failed" "$rollback_fenced" > "$AC_STATE"\n'
    )
    environment = os.environ.copy()
    environment["AC_CAPTURE"] = _bash_path(capture)
    environment["AC_STATE"] = _bash_path(state)
    result = subprocess.run(  # noqa: S603 - fixed Bash block and test-controlled paths
        [_bash_executable(), "-s"],
        input=script,
        capture_output=True,
        check=False,
        text=True,
        env=environment,
    )
    assert result.returncode == 0, result.stderr
    assert state.read_text(encoding="utf-8").strip() == "1 0"
    assert not capture.exists()


def test_installer_lifecycle_names_hosted_worker_for_drain_and_restart() -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    assert "stop_hosted_sales_xray_worker" in installer
    assert "stop --timeout 960 sales-xray-worker" in installer
    assert 'compose_for "$target_release" stop --timeout 30 api worker' in installer
    assert 'stop_application_services_with_hosted_drain "$writer_release" false' in installer
    # Its own start, in a release and in a rollback, without waiting for its
    # health: a call worker that stays down never holds the site back.
    assert installer.count('  start_hosted_sales_xray_worker "$release_dir"\n') == 2
    assert 'compose_for "$1" up --detach --no-deps sales-xray-worker; then' in installer
    assert '"${hosted_profiles[@]}"' in installer
    assert "--remove-orphans" in installer


def _ask_dipak_fixture(
    release: Path, paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    (release / "compose.ask-dipak-gemini.yaml").write_bytes(
        (APPLICATION / "compose.ask-dipak-gemini.yaml").read_bytes()
    )
    paths["gemini"].mkdir()
    token = paths["gemini"] / "token"
    token.write_bytes(b"fictional-identity-never-read")
    if os.name == "posix":
        os.chown(paths["gemini"], 10001, 10001)
        paths["gemini"].chmod(0o700)
        os.chown(token, 10001, 10001)
        token.chmod(0o400)
    monkeypatch.setattr(_VALIDATOR, "GEMINI_HOST_IDENTITY_DIR", str(paths["gemini"]))
    service = json.loads(paths["service"].read_bytes())
    provider = {
        **service["providers"][0],
        "provider_id": "gemini",
        "credential_ref": "ref:gemini",
        "token_file_ref": "/run/ac-sales-xray/identities/gemini/token",
    }
    service["providers"].append(provider)
    # Existing active production manifests omit this optional field (default false).
    service.pop("bootstrap_only", None)
    paths["service"].write_bytes(_json_bytes(service))
    env = paths["env"].read_text().replace(str(paths["infisical"]), "/usr/local/bin/infisical")
    paths["env"].write_text(env + "AC_ASK_DIPAK_GEMINI_ENABLED=true\n")
    _refresh_activation_inputs(paths)


def test_ask_dipak_overlay_grants_only_three_readonly_api_mounts() -> None:
    overlay = yaml.safe_load((APPLICATION / "compose.ask-dipak-gemini.yaml").read_bytes())
    assert set(overlay["services"]) == {"api"}
    api = overlay["services"]["api"]
    assert api["environment"]["AC_ASK_DIPAK_GEMINI_ENABLED"] == "true"
    assert {mount["target"] for mount in api["volumes"]} == {
        "/run/ac-sales-xray/service.json",
        "/run/ac-sales-xray/identities/gemini",
        "/opt/infisical",
    }
    assert all(
        mount["read_only"] and mount["bind"]["create_host_path"] is False
        for mount in api["volumes"]
    )
    base = yaml.safe_load((APPLICATION / "compose.yaml").read_bytes())
    assert base["services"]["api"]["environment"]["AC_ASK_DIPAK_GEMINI_ENABLED"] == "false"
    assert "ASK_DIPAK" not in str(base["services"]["worker"])
    assert "ASK_DIPAK" not in str(base["services"]["migrate"])


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_ask_dipak_selects_exact_target_overlay_without_reading_identity(
    activation_root: Path, monkeypatch: pytest.MonkeyPatch, environment: str
) -> None:
    release, paths = _make_release(activation_root, environment=environment)
    _ask_dipak_fixture(release, paths, monkeypatch)
    original = Path.open

    def guarded(path: Path, *args, **kwargs):
        assert path != paths["gemini"] / "token", "parent must never open identity contents"
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", guarded)
    assert _VALIDATOR.compose_inputs(release, environment, OPERATIONS_TENANT) == (
        release / "compose.sales-xray-hosted.yaml",
        paths["env"],
        "sales-xray-hosted",
        release / "compose.ask-dipak-gemini.yaml",
    )
    # A disabled historical target projects no grant, even with an enabled ambient flag.
    paths["env"].write_text(
        paths["env"]
        .read_text()
        .replace("AC_ASK_DIPAK_GEMINI_ENABLED=true", "AC_ASK_DIPAK_GEMINI_ENABLED=false")
    )
    _refresh_activation_inputs(paths)
    monkeypatch.setenv("AC_ASK_DIPAK_GEMINI_ENABLED", "true")
    assert len(_VALIDATOR.compose_inputs(release, environment, OPERATIONS_TENANT)) == 3


@pytest.mark.parametrize(
    "fault",
    [
        "missing",
        "duplicate",
        "bootstrap",
        "token_path",
        "executable",
        "broad_mount",
        "binary",
        "switch",
        "overlay",
        "symlink",
        "token_mode",
        "sibling",
        "leaf_owner",
        "leaf_group",
        "leaf_mode",
        "leaf_symlink",
    ],
)
def test_ask_dipak_rejects_unbound_launcher_or_leaf_metadata(
    activation_root: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    release, paths = _make_release(activation_root)
    _ask_dipak_fixture(release, paths, monkeypatch)
    service = json.loads(paths["service"].read_bytes())
    provider = service["providers"][-1]
    if fault == "missing":
        service["providers"].pop()
    if fault == "duplicate":
        service["providers"].append(dict(provider))
    if fault == "bootstrap":
        service["bootstrap_only"] = True
    if fault == "token_path":
        provider["token_file_ref"] = "/run/ac-sales-xray/identities/groq/token"  # noqa: S105 - path only
    if fault == "executable":
        provider["executable"] = "/usr/local/bin/infisical"
    paths["service"].write_bytes(_json_bytes(service))
    env = paths["env"].read_text()
    if fault == "broad_mount":
        env = env.replace(str(paths["gemini"]), str(paths["gemini"].parent))
    if fault == "binary":
        env = env.replace("/usr/local/bin/infisical", "/usr/bin/false")
    if fault == "switch":
        env = env.replace("AC_ASK_DIPAK_GEMINI_ENABLED=true", "AC_ASK_DIPAK_GEMINI_ENABLED=1")
    paths["env"].write_text(env)
    _refresh_activation_inputs(paths)
    if fault == "overlay":
        (release / "compose.ask-dipak-gemini.yaml").unlink()
    if fault == "symlink":
        (release / "compose.ask-dipak-gemini.yaml").unlink()
        (release / "compose.ask-dipak-gemini.yaml").symlink_to(
            release / "compose.sales-xray-hosted.yaml"
        )
    if fault == "token_mode":
        (paths["gemini"] / "token").chmod(0o444)
    if fault == "sibling":
        (paths["gemini"] / "another-identity").touch()
    if fault == "leaf_owner":
        os.chown(paths["gemini"], 10002, 10001)
    if fault == "leaf_group":
        os.chown(paths["gemini"], 10001, 10002)
    if fault == "leaf_mode":
        paths["gemini"].chmod(0o750)
    if fault == "leaf_symlink":
        moved = paths["gemini"].with_name("real-gemini")
        paths["gemini"].rename(moved)
        paths["gemini"].symlink_to(moved, target_is_directory=True)
    with pytest.raises(_VALIDATOR.ActivationError):
        _VALIDATOR.compose_inputs(release, "staging", OPERATIONS_TENANT)


@pytest.mark.parametrize("enabled", [True, False])
def test_ask_dipak_installer_protocol_selects_only_validated_fourth_overlay(
    tmp_path: Path, enabled: bool
) -> None:
    # The real validator's off/on trust proofs are above. Exercise its shell
    # protocol separately, without giving a child test process any host identity.
    release = tmp_path / "release"
    (release / "capabilities").mkdir(parents=True)
    (release / "scripts").mkdir()
    (release / "capabilities" / "sales-xray-hosted-staging.json").write_text("{}")
    (release / "scripts" / "sales-xray-hosted.py").write_text("# fake protocol peer")
    output = [str(release / "hosted.yaml"), str(release / "validated.env"), "sales-xray-hosted"]
    if enabled:
        output.append(str(release / "compose.ask-dipak-gemini.yaml"))
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    docker = fake_bin / "docker"
    docker.write_text(
        '#!/bin/bash\nprintf "%s\\n" "$@" > "$AC_CAPTURE"\n'
        'printf "ask=%s,%s,%s\\n" "${AC_ASK_DIPAK_GEMINI_ENABLED-unset}" '
        '"${AC_ASK_DIPAK_GEMINI_SERVICE_CONFIG-unset}" '
        '"${AC_ASK_DIPAK_GEMINI_SERVICE_SHA256-unset}" >> "$AC_CAPTURE"\n'
    )
    docker.chmod(0o755)
    installer = INSTALLER.read_text()
    start = installer.index("sales_xray_hosted_inputs=()")
    end = installer.index('\n\ncompose_for "$release_dir" config --quiet', start)
    functions = installer[start:end]
    # This fake returns the exact newline contract from compose_inputs.
    protocol = "\n".join(output) + "\n"
    script = f"""set -euo pipefail
target_environment=staging
release_dir={shlex.quote(_bash_path(release))}
compose_project=fictional-staging
with_practice_pilot_scope() {{ "$@"; }}
with_release_secrets() {{ printf %s {shlex.quote(protocol)}; }}
filesystem_media_compose_file_for() {{ :; }}
export PATH={shlex.quote(_bash_path(fake_bin))}:$PATH
export AC_ASK_DIPAK_GEMINI_ENABLED=true
export AC_ASK_DIPAK_GEMINI_SERVICE_CONFIG=/ambient/untrusted
export AC_ASK_DIPAK_GEMINI_SERVICE_SHA256=ambient
{functions}
compose_for "$release_dir" config
"""
    capture = tmp_path / "captured"
    result = subprocess.run(  # noqa: S603 - fixed Bash and fictional protocol peer
        [_bash_executable(), "-s"],
        input=script,
        text=True,
        capture_output=True,
        check=False,
        env={**os.environ, "AC_CAPTURE": _bash_path(capture)},
    )  # noqa: S603 - fixed test peer
    assert result.returncode == 0, result.stderr
    args = capture.read_text().splitlines()
    files = [args[i + 1] for i, value in enumerate(args[:-1]) if value == "--file"]
    assert (str(release / "compose.ask-dipak-gemini.yaml") in files) is enabled
    assert files == [str(release / "compose.yaml"), output[0], *output[3:]]
    assert args[-1] == "ask=unset,unset,unset"
