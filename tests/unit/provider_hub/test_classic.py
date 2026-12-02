"""Synthetic pre-admission and parent/child credential isolation regressions."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import os
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest

from ac_platform.conversation_intelligence.checkpoints import canonical
from ac_platform.conversation_intelligence.inference_broker import (
    InferenceBrokerError,
    InfisicalLauncher,
    ProcessInferenceBroker,
    _child_execute,
    _decode_frame,
    _encode_frame,
    _request_header,
)
from ac_platform.conversation_intelligence.providers import ProviderResult
from ac_platform.integrations import sealed
from ac_platform.provider_hub import classic, envelope
from tests.unit.conversation_intelligence.test_inference_broker import (
    _reservation,
    _response,
)

TENANT = UUID("10000000-0000-4000-8000-000000000001")
IDENTIFIER = UUID("20000000-0000-4000-8000-000000000002")
REFERENCE = classic.PREFIX + str(IDENTIFIER)
SECRET = "synthetic-native-provider-sentinel"  # noqa: S105 - synthetic
MASTER = base64.urlsafe_b64encode(b"k" * 32).decode()


def row(**changes: Any) -> Any:
    master = sealed.key_from(MASTER)
    assert master is not None
    values = {
        "id": IDENTIFIER,
        "tenant_id": TENANT,
        "purpose": "provider_key",
        "retired_at": None,
        "meta": {
            "provider": "gemini",
            "kind": "gemini",
            "base_url": classic.NATIVE["gemini"][1],
            "models": ["gemini-2.5-flash"],
            "tested": True,
        },
        "sealed": envelope.seal(
            master, secret_id=IDENTIFIER, tenant_id=TENANT, environment="test", value=SECRET
        ),
        "seal_key_id": master.key_id,
    }
    values.update(changes)
    return SimpleNamespace(**values)


class Database:
    def __init__(self, value: Any) -> None:
        self.value, self.statements = value, []

    async def __aenter__(self) -> Any:
        return self

    async def __aexit__(self, *args: Any) -> None:
        pass

    async def execute(self, statement: Any) -> Any:
        self.statements.append(statement)
        return SimpleNamespace(first=lambda: self.value)


@pytest.mark.asyncio
async def test_legacy_admission_never_reads_database_or_credentials() -> None:
    database = Database(None)
    assert (
        await classic.admitted_connection(
            database,
            reference="ref:credential/gemini/v1",
            tenant_id=TENANT,
            provider="gemini",
            model="gemini-2.5-flash",
        )
        is None
    )
    assert database.statements == []


@pytest.mark.parametrize(
    "suffix", ["bad", "AAAAAAAA-0000-4000-8000-000000000002", str(IDENTIFIER) + "/other"]
)
def test_hub_reference_is_canonical_and_stable(suffix: str) -> None:
    with pytest.raises(InferenceBrokerError, match="^broker_hub_reference_invalid$"):
        classic.connection_id(classic.PREFIX + suffix)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "changes",
    [
        {"provider": "openai"},
        {"kind": "openai_compatible"},
        {"base_url": "https://different.example/v1"},
        {"tested": False},
        {"models": ["unapproved-model"]},
        {"models": "gemini-2.5-flash"},
    ],
)
async def test_native_destination_model_and_test_are_checked_before_unsealing(
    changes: dict[str, Any],
) -> None:
    value = row()
    value.meta.update(changes)
    with pytest.raises(InferenceBrokerError, match="^broker_hub_connection_unavailable$"):
        await classic.admitted_connection(
            Database(value),
            reference=REFERENCE,
            tenant_id=TENANT,
            provider="gemini",
            model="gemini-2.5-flash",
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["gemini", "openai", "groq"])
async def test_parent_loads_only_exact_row_and_child_receives_only_one_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, provider: str
) -> None:
    path = tmp_path / "master"
    path.write_text(MASTER)
    path.chmod(0o600)
    payload = canonical({"synthetic": True})
    reservation = _reservation(payload, provider=provider)
    if provider == "openai":
        quote = replace(reservation.quote, provider_model="gpt-6-luna")
        reservation = replace(
            reservation,
            quote=quote,
            permission=replace(reservation.permission, quote_fingerprint=quote.fingerprint),
        )
    native = classic.NATIVE[provider]
    database = Database(
        row(
            meta={
                "provider": provider,
                "kind": native[0],
                "base_url": native[1],
                "models": [reservation.quote.provider_model],
                "tested": True,
            }
        )
    )
    launcher = classic.HubLauncher(provider, REFERENCE, path)
    credential_name = {
        "gemini": "GEMINI_API_KEY",
        "groq": "GROQ_API_KEY",
        "openai": "OPENAI_API_KEY",
    }[provider]
    monkeypatch.setenv(sealed.ENV, "parent-master-must-not-be-inherited")
    monkeypatch.setenv("AC_DATABASE_URL", "parent-database-must-not-be-inherited")
    monkeypatch.setenv("OPENAI_API_KEY", "another-provider-must-not-be-inherited")
    monkeypatch.setenv("GEMINI_API_KEY", "stale-key-must-not-be-inherited")
    received: dict[str, Any] = {}

    async def runner(argv: Any, frame: bytes, *, environment: Any, **kwargs: Any) -> bytes:
        received.update(argv=argv, frame=frame, environment=environment)
        assert environment[credential_name] == SECRET
        assert set(environment).isdisjoint({sealed.ENV, "AC_DATABASE_URL"})
        assert {"GEMINI_API_KEY", "GROQ_API_KEY", "OPENAI_API_KEY"} & set(environment) == {
            credential_name
        }
        assert SECRET not in repr(argv) and SECRET.encode() not in frame
        return _response(reservation, payload, b'{"synthetic":true}')

    result = await ProcessInferenceBroker(
        credential_loader=launcher.loader(lambda: database, tenant_id=TENANT, environment="test"),
        runner=runner,
    ).execute(reservation, payload)
    assert result.provider == provider and result.model == reservation.quote.provider_model
    # ProcessInferenceBroker removes its temporary key even if a runner holds the mapping.
    assert credential_name not in received["environment"]
    assert SECRET not in repr(result) and SECRET not in caplog.text
    assert MASTER not in repr(launcher)
    statement = database.statements[0]
    params = statement.compile().params
    assert IDENTIFIER in params.values() and TENANT in params.values()
    assert "retired_at IS NULL" in str(statement)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["retired", "environment", "master", "permissions", "provider"])
async def test_dispatch_refusal_does_not_launch_or_echo_secret(
    tmp_path: Path, failure: str, caplog: pytest.LogCaptureFixture
) -> None:
    path = tmp_path / "master"
    path.write_text(MASTER if failure != "master" else "invalid")
    path.chmod(0o644 if failure == "permissions" else 0o600)
    database = Database(None if failure == "retired" else row())
    payload = canonical({"synthetic": True})
    reservation = _reservation(payload)
    if failure == "provider":
        reservation = replace(reservation, quote=replace(reservation.quote, provider_id="openai"))
    launcher = classic.HubLauncher("gemini", REFERENCE, path)
    loader = launcher.loader(
        lambda: database,
        tenant_id=TENANT,
        environment="staging" if failure == "environment" else "test",
    )

    async def runner(*args: Any, **kwargs: Any) -> bytes:
        pytest.fail("refused credential must never launch a child")

    with pytest.raises(InferenceBrokerError, match="^broker_hub_connection_unavailable$") as caught:
        await ProcessInferenceBroker(credential_loader=loader, runner=runner).execute(
            reservation, payload
        )
    assert SECRET not in str(caught.value) + caplog.text


@pytest.mark.asyncio
async def test_cancelled_launch_discards_temporary_credential() -> None:
    payload = canonical({"synthetic": True})
    reservation = _reservation(payload)
    retained: list[dict[str, str]] = []

    async def load(current: Any) -> str:
        assert current is reservation
        return SECRET

    async def runner(*args: Any, environment: Any, **kwargs: Any) -> bytes:
        retained.append(environment)
        raise asyncio.CancelledError

    with pytest.raises(asyncio.CancelledError):
        await ProcessInferenceBroker(credential_loader=load, runner=runner).execute(
            reservation, payload
        )
    assert retained and "GEMINI_API_KEY" not in retained[0]


@pytest.mark.asyncio
async def test_invalid_payload_does_not_open_credential_and_sources_cannot_be_combined() -> None:
    payload = canonical({"synthetic": True})
    reservation = _reservation(payload)

    async def load(current: Any) -> str:
        pytest.fail("invalid source must be rejected before credential loading")

    broker = ProcessInferenceBroker(credential_loader=load)
    with pytest.raises(InferenceBrokerError, match="^broker_input_sha256_mismatch$"):
        await broker.execute(reservation, canonical({"different": True}))
    with pytest.raises(ValueError, match="^broker_credential_source_ambiguous$"):
        ProcessInferenceBroker(
            credential_loader=load,
            infisical=InfisicalLauncher(
                executable="infisical",
                provider_id="gemini",
                project_ref="synthetic",
                environment_ref="test",
                secret_path_ref="/synthetic/gemini",  # noqa: S106 - non-secret reference
            ),
        )


@pytest.mark.parametrize("echo", ["body", "request_id"])
def test_native_child_refuses_reflected_key_before_receipt_or_response(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, echo: str
) -> None:
    payload = canonical({"synthetic": True})
    reservation = _reservation(payload)
    frame = _encode_frame(_request_header(reservation, payload), payload)
    raw = canonical({"answer": SECRET if echo == "body" else "synthetic"})

    class ReflectingProvider:
        def __init__(self, *, credentials: Any, authorize: Any) -> None:
            assert credentials == {"gemini": SECRET}

        def generate(self, current: Any, body: Any) -> ProviderResult:
            return ProviderResult(
                provider="gemini",
                model=reservation.quote.provider_model,
                request_id=SECRET if echo == "request_id" else "synthetic-request",
                input_sha256=hashlib.sha256(payload).hexdigest(),
                response_sha256=hashlib.sha256(raw).hexdigest(),
                raw_json=raw,
                data={},
                usage={},
            )

    with monkeypatch.context() as child:
        child.setattr(os, "environ", {"GEMINI_API_KEY": SECRET})
        child.setattr(
            "ac_platform.conversation_intelligence.inference_broker.BoundedProviders",
            ReflectingProvider,
        )
        output = _child_execute(frame)
    header, body = _decode_frame(output, maximum_payload=4096)
    assert header["status"] == "error" and header["error_code"] == "provider_response_invalid"
    assert body == b"" and SECRET.encode() not in output
    assert SECRET not in caplog.text
