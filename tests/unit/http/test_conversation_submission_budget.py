"""The guest upload request cannot outlive its edge-safe admission window."""

from __future__ import annotations

import hashlib
from pathlib import Path
from uuid import uuid4

import pytest

from ac_platform.conversation_intelligence import acquisition_source
from ac_platform.conversation_intelligence.acquisition_source import (
    NativePreflightTimeout,
    NativeServiceUnavailable,
    NativeUploadPreflight,
)
from ac_platform.conversation_intelligence.application import ConversationError
from ac_platform.conversation_intelligence.native_runtime import (
    NativeRuntimeError,
    SocketNativeRuntime,
)
from ac_platform.http.conversation_submissions import (
    _MIN_NATIVE_TIMEOUT_SECONDS,
    _preflight_with_deadline,
)

IMAGE = "sha256:" + "a" * 64


def test_socket_preflight_uses_only_remaining_request_budget(tmp_path: Path) -> None:
    def exchange(_: bytes) -> bytes:
        return b"{}"

    runtime = SocketNativeRuntime(
        tmp_path / "native.sock",
        workspace_root=tmp_path,
        expected_image_ref=IMAGE,
        timeout_seconds=750,
        exchange=exchange,
    )
    bounded = _preflight_with_deadline(NativeUploadPreflight(runtime), deadline=100, now=lambda: 35)

    assert isinstance(bounded.runtime, SocketNativeRuntime)
    assert bounded.runtime.timeout_seconds == 65
    assert bounded.runtime._exchange is exchange
    assert runtime.timeout_seconds == 750


def test_expired_request_budget_fails_before_native_call(tmp_path: Path) -> None:
    runtime = SocketNativeRuntime(
        tmp_path / "native.sock",
        workspace_root=tmp_path,
        expected_image_ref=IMAGE,
        exchange=lambda _: b"{}",
    )

    with pytest.raises(NativePreflightTimeout) as error:
        _preflight_with_deadline(
            NativeUploadPreflight(runtime),
            deadline=100,
            now=lambda: 100 - (_MIN_NATIVE_TIMEOUT_SECONDS - 0.1),
        )

    assert error.value.status == 408


def test_native_timeout_is_actionable_before_any_reservation(tmp_path: Path) -> None:
    source = tmp_path / "source.ogg"
    source.write_bytes(b"OggS test source")

    class TimedOutRuntime:
        def inspect(self, *_: object, **__: object) -> dict[str, object]:
            raise NativeRuntimeError("native_runtime_timeout")

        def validate_source(self, *_: object, **__: object) -> dict[str, object]:
            raise NativeRuntimeError("native_runtime_timeout")

    with pytest.raises(NativePreflightTimeout, match="too long to verify") as error:
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        NativeUploadPreflight(TimedOutRuntime()).measure(source, uuid4(), digest)

    assert error.value.status == 408


class _FailingRuntime:
    """A helper that fails every request with one code, but can check a probe if allowed."""

    def __init__(self, code: str, *, probe_ok: bool = False) -> None:
        self.code = code
        self.probe_ok = probe_ok
        self.calls = 0

    def validate_source(self, source: Path, *_: object, **__: object) -> dict[str, object]:
        self.calls += 1
        if self.probe_ok and source.name.startswith("probe-"):
            return {}
        raise NativeRuntimeError(self.code)

    inspect = validate_source


def _measure(runtime: _FailingRuntime, tmp_path: Path) -> None:
    source = tmp_path / "source.ogg"
    source.write_bytes(b"OggS test source")
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    NativeUploadPreflight(runtime).measure(source, uuid4(), digest)


@pytest.fixture(autouse=True)
def _fresh_probe_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(acquisition_source, "_native_probe", None)


def test_native_helper_down_is_a_503_and_logged_not_try_another_file(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """6 Dec 2026: a missing helper image made every upload say "Try another file"."""
    with caplog.at_level("ERROR"), pytest.raises(NativeServiceUnavailable) as error:
        _measure(_FailingRuntime("native_runtime_failed"), tmp_path)
    assert error.value.status == 503
    assert str(error.value) == "Upload checking is down, we're on it."
    assert "Try another file" not in str(error.value)
    assert [r.levelname for r in caplog.records] == ["ERROR"]
    assert "native_runtime_failed" in caplog.text


def test_unambiguous_service_failure_skips_the_probe(tmp_path: Path) -> None:
    runtime = _FailingRuntime("native_runtime_docker_unavailable", probe_ok=True)
    with pytest.raises(NativeServiceUnavailable):
        _measure(runtime, tmp_path)
    assert runtime.calls == 1


def test_a_bad_file_with_a_working_helper_still_says_try_another_file(tmp_path: Path) -> None:
    runtime = _FailingRuntime("native_runtime_failed", probe_ok=True)
    with pytest.raises(ConversationError, match="Try another file") as error:
        _measure(runtime, tmp_path)
    assert not isinstance(error.value, NativeServiceUnavailable)
    assert error.value.status == 422
    assert list(tmp_path.glob("probe-*")) == []  # the probe cleans up after itself


def test_probe_answer_is_remembered_briefly(tmp_path: Path) -> None:
    runtime = _FailingRuntime("native_runtime_failed", probe_ok=True)
    for _ in range(3):
        with pytest.raises(ConversationError):
            _measure(runtime, tmp_path)
    assert runtime.calls == 4  # three file checks and a single probe
