"""Exact native credentials for non-classic workers, before paid admission.

The release config selects a single connection. Only the parent decrypts it;
the child retains its existing DB/consent/budget and native pricing contracts.
Draft routes cannot substitute a destination, model or fallback after admission.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
from argparse import Namespace
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import create_engine, select

from ac_platform.conversation_intelligence.service_config import (
    ProviderHubLauncherConfig,
    WorkerServiceConfig,
    _unique_object,
    read_private_file,
)
from ac_platform.integrations import sealed
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub import envelope
from ac_platform.provider_hub.adapters import BASES, Failure
from ac_platform.provider_hub.classic import connection_id

BINDING = "AC_AI_HUB_WORKER"
MODULES = {
    "ac_platform.call_data.runner": frozenset({"call_data.fast", "call_data.deep"}),
    "ac_platform.lead_desk.ai_replies.cli": frozenset({"lead_desk_ai"}),
    "ac_platform.one_pass.runner": frozenset({"one_pass.transcription", "one_pass.analysis"}),
    "ac_platform.conversation_intelligence.pointer_review_cli": frozenset(
        {"pointer_review", "brain4_shadow"}
    ),
    "ac_platform.partner_events.cli": frozenset({"partner_quote_facts"}),
}


@dataclass(frozen=True, slots=True)
class Binding:
    reference: str
    tenant: UUID
    environment: str
    module: str
    config_sha256: str
    database_file: Path


def binding() -> Binding | None:
    raw = os.environ.get(BINDING)
    if raw is None:
        return None
    try:
        data = json.loads(raw, object_pairs_hook=_unique_object)
        if set(data) != {
            "reference",
            "tenant",
            "environment",
            "module",
            "config_sha256",
            "database_file",
        }:
            raise ValueError
        result = Binding(
            data["reference"],
            UUID(data["tenant"]),
            data["environment"],
            data["module"],
            data["config_sha256"],
            Path(data["database_file"]),
        )
        if (
            connection_id(result.reference) is None
            or str(result.tenant) != data["tenant"]
            or result.environment not in {"development", "staging", "production"}
            or result.module not in MODULES
            or len(result.config_sha256) != 64
            or not result.database_file.is_absolute()
        ):
            raise ValueError
        return result
    except Exception:
        raise Failure("worker_hub_binding_invalid") from None


def _row(database: Any, bound: Binding, model: str | None) -> Any:
    try:
        row = database.execute(
            select(IntegrationSecret.__table__).where(
                IntegrationSecret.id == connection_id(bound.reference),
                IntegrationSecret.tenant_id == bound.tenant,
                IntegrationSecret.purpose == "provider_key",
                IntegrationSecret.retired_at.is_(None),
            )
        ).first()
        meta = row.meta if row is not None and isinstance(row.meta, dict) else {}
        models = meta.get("models")
        if (
            row is None
            or meta.get("provider") != "gemini"
            or meta.get("kind") != "gemini"
            or meta.get("base_url") != BASES["gemini"]
            or meta.get("tested") is not True
            or not isinstance(models, list)
            or not models
            or any(not isinstance(item, str) or not item for item in models)
            or (model is not None and model not in models)
        ):
            raise ValueError
        return row
    except Exception:
        raise Failure("worker_hub_connection_unavailable") from None


def admit(database: Any, feature: str, model: str) -> None:
    """Check without opening a key, inside the feature's pre-start transaction."""
    bound = binding()
    if bound is None:
        return
    if feature not in MODULES[bound.module]:
        raise Failure("worker_hub_feature_mismatch")
    _row(database, bound, model)


def dispatch(feature: str, model: str) -> None:
    """Recheck before native HTTP/upload, using only the child's existing DB file."""
    bound = binding()
    if bound is None:
        return
    try:
        from ac_platform.provider_hub.runtime import _engine

        url = read_private_file(bound.database_file, limit=8192, confidential=True).decode().strip()
        with _engine(url).connect() as database:
            admit(database, feature, model)
    except Failure:
        raise
    except Exception:
        raise Failure("worker_hub_connection_unavailable") from None


def checked_response(response: httpx.Response, key: str) -> httpx.Response:
    """Keep a native provider's reflected credential out of feature receipts."""
    if binding() is None:
        return response
    try:
        decoded = json.dumps(response.json(), ensure_ascii=False)
    except (ValueError, TypeError):
        decoded = ""
    if key and (
        key.encode() in response.content
        or key in decoded
        or key in json.dumps(dict(response.headers), ensure_ascii=False)
    ):
        raise Failure("provider_response_invalid")
    return response


def verify_child(arguments: Namespace, module: str) -> None:
    """Refuse --inner without the matching parent binding for a hub config."""
    try:
        raw = read_private_file(arguments.service_config, limit=65536)
        document = json.loads(raw, object_pairs_hook=_unique_object)
        provider: dict[str, Any] = next(
            (p for p in document.get("providers", []) if p.get("provider_id") == "gemini"), {}
        )
        bound = binding()
        if provider.get("mode") != "provider_hub":
            if bound is not None:
                raise ValueError
            return
        config = WorkerServiceConfig.model_validate(document)
        if (
            bound is None
            or bound.module != module
            or bound.reference != provider.get("credential_ref")
            or bound.tenant != config.operations_tenant_id
            or bound.environment != config.environment
            or bound.config_sha256 != hashlib.sha256(raw).hexdigest()
            or bound.database_file != arguments.database_url_file
            or bound.database_file != Path(config.database_url_file)
            or not os.environ.get("GEMINI_API_KEY")
        ):
            raise ValueError
    except Exception:
        raise Failure("worker_hub_binding_invalid") from None


def launch(
    provider: dict[str, Any],
    arguments: Namespace,
    argv: list[str],
    module: str,
    inner: str,
    *,
    extra: dict[str, str] | None = None,
) -> bool:
    """False for legacy; otherwise exec with one decrypted key and no master material.
    ``extra``: what one runner adds for its own child (``ai_replies.claude_key``)."""
    if provider.get("mode") != "provider_hub":
        return False
    environment: dict[str, str] = {}
    try:
        if (
            module not in MODULES
            or arguments.token_file is not None
            or arguments.infisical is not None
        ):
            raise ValueError
        raw = read_private_file(arguments.service_config, limit=65536)
        config = WorkerServiceConfig.model_validate(
            json.loads(raw, object_pairs_hook=_unique_object)
        )
        selected = next(p for p in config.providers if p.provider_id == "gemini")
        if (
            not isinstance(selected, ProviderHubLauncherConfig)
            or selected.model_dump() != provider
            or Path(config.database_url_file) != arguments.database_url_file
        ):
            raise ValueError
        bound = Binding(
            selected.credential_ref,
            config.operations_tenant_id,
            config.environment,
            module,
            hashlib.sha256(raw).hexdigest(),
            arguments.database_url_file,
        )
        url = read_private_file(bound.database_file, limit=8192, confidential=True).decode().strip()
        engine = create_engine(url.replace("+asyncpg", "+psycopg"), hide_parameters=True)
        try:
            with engine.connect() as database:
                row = _row(database, bound, None)
            master_value = read_private_file(
                Path(selected.master_key_file), limit=128, confidential=True
            )
            master = sealed.key_from(master_value.decode("ascii"))
            if master is None:
                raise ValueError
            key = envelope.unseal(master, row, bound.environment).decode("utf-8")
            if not key or len(key) > 4096 or any(ord(char) <= 32 for char in key):
                raise ValueError
        finally:
            engine.dispose()
        environment = {
            k: v
            for k, v in os.environ.items()
            if k in {"PATH", "HOME", "LANG", "PYTHONPATH", "PYTHONUNBUFFERED"}
        }
        environment.update(extra or {})
        environment["GEMINI_API_KEY"] = key
        environment[BINDING] = json.dumps(
            {
                "reference": bound.reference,
                "tenant": str(bound.tenant),
                "environment": bound.environment,
                "module": module,
                "config_sha256": bound.config_sha256,
                "database_file": str(bound.database_file),
            }
        )
        command = [sys.executable, "-m", module, *argv, inner]
        os.execvpe(command[0], command, environment)  # noqa: S606 - fixed module, no shell
        raise ValueError  # exec must replace the process
    except Exception:
        raise Failure("worker_hub_launch_unavailable") from None
    finally:
        environment.clear()
