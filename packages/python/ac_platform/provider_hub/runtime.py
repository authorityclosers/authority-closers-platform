"""Worker bridge: reuse native payloads and responses; centrally resolve saved keys.

Unconfigured features retain their exact existing request/model/credential flow.
Configured text routes use normalized adapters; Gemini retains its native audio,
JSON, thinking and tier options. Fixed-source dispatch may only replace the key
for the same provider, never its quoted model or destination.
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable
from datetime import UTC, datetime
from decimal import Decimal
from functools import lru_cache
from typing import Any
from uuid import UUID, uuid4

import httpx
from sqlalchemy import create_engine, insert, select, update
from sqlalchemy.engine import Engine

from ac_platform.integrations import sealed
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub import envelope
from ac_platform.provider_hub.adapters import (
    Answer,
    Connection,
    Failure,
    HttpAdapter,
    Request,
    Usage,
)
from ac_platform.provider_hub.routing import FROZEN_FEATURES, Router, Target, estimate
from ac_platform.provider_hub.storage import ATTEMPTS, ROUTES


@lru_cache(maxsize=4)
def _engine(url: str) -> Engine:
    return create_engine(
        url.replace("+asyncpg", "+psycopg"),
        pool_pre_ping=True,
        hide_parameters=True,
        pool_size=2,
        max_overflow=0,
    )


def database() -> Engine | None:
    url = os.environ.get("AC_DATABASE_URL", "")
    return _engine(url) if url else None


def scope() -> tuple[UUID, str] | None:
    # Use the application's settings contract, not a client-selected workspace.
    from ac_platform.application.settings import get_settings

    settings = get_settings()
    tenant = settings.operations_tenant_id
    return (tenant, settings.environment) if tenant is not None else None


def _connection(row: Any, environment: str) -> Connection:
    master = sealed.load_key()
    if master is None:
        raise Failure("platform_key_missing")
    try:
        value = envelope.unseal(master, row, environment).decode()
    except Exception:
        raise Failure("credential_unavailable") from None
    meta = row.meta or {}
    return Connection(
        str(row.id),
        str(meta.get("kind") or meta.get("provider")),
        str(meta.get("base_url") or ""),
        value,
    )


def saved_key(provider: str, legacy: str) -> str:
    from ac_platform.provider_hub.workers import binding

    if binding() is not None:
        if provider != "gemini" or not legacy:
            raise Failure("worker_hub_credential_missing")
        return legacy
    engine = database()
    if engine is None:
        return legacy
    owner = scope()
    if owner is None:
        return legacy
    tenant, environment = owner
    try:
        with engine.connect() as db:
            rows = db.execute(
                select(IntegrationSecret.__table__)
                .where(
                    IntegrationSecret.tenant_id == tenant,
                    IntegrationSecret.purpose == "provider_key",
                    IntegrationSecret.retired_at.is_(None),
                )
                .order_by(IntegrationSecret.created_at.desc())
            ).all()
        for row in rows:
            if (row.meta or {}).get("provider") == provider and (row.meta or {}).get(
                "credential_source", "sealed"
            ) == "sealed":
                return _connection(row, environment).key
        return legacy
    except Failure:
        raise
    except Exception:
        raise Failure("hub_database_unavailable") from None


def _request(body: dict[str, Any], model: str) -> Request:
    config = body.get("generationConfig") or {}
    messages = []
    for item in body.get("contents", []):
        parts = item.get("parts") or []
        if any(set(part) - {"text"} for part in parts):
            raise Failure("route_requires_native_audio")
        messages.append(
            {
                "role": "assistant" if item.get("role") == "model" else "user",
                "content": "".join(part.get("text", "") for part in parts),
            }
        )
    return Request(
        model=model,
        messages=messages,
        system="".join(
            p.get("text", "") for p in (body.get("systemInstruction") or {}).get("parts", [])
        ),
        max_tokens=int(config.get("maxOutputTokens") or 4096),
        schema=config.get("responseJsonSchema") or config.get("responseSchema"),
        temperature=config.get("temperature"),
    )


def _gemini(answer: Answer) -> dict[str, Any]:
    usage = {
        name: value
        for name, value in {
            "promptTokenCount": answer.usage.input_tokens,
            "candidatesTokenCount": answer.usage.output_tokens,
            "cachedContentTokenCount": answer.usage.cached_tokens,
        }.items()
        if value is not None
    }
    return {
        "candidates": [
            {
                "content": {"role": "model", "parts": [{"text": answer.text}]},
                "finishReason": "STOP" if answer.finish != "length" else "MAX_TOKENS",
            }
        ],
        "usageMetadata": usage,
    }


def gemini_post(
    feature: str, model: str, body: dict[str, Any], legacy: Callable[[], httpx.Response]
) -> httpx.Response:
    from ac_platform.provider_hub.workers import binding, checked_response, dispatch

    if binding() is not None:
        dispatch(feature, model)
        return checked_response(legacy(), os.environ.get("GEMINI_API_KEY", ""))
    # Activation stays off until each feature resolves this route before its budget
    # reservation and persists the actual provider/model. A post-dispatch swap would
    # misprice existing jobs. Saving routes alone must never activate that behavior.
    if os.environ.get("AC_AI_HUB_EXECUTION") != "approved_feature_plans":
        return legacy()
    engine = database()
    if engine is None:
        raise Failure("hub_database_missing")
    owner = scope()
    if owner is None:
        raise Failure("hub_operations_workspace_missing")
    tenant, environment = owner
    try:
        with engine.connect() as db:
            route = db.execute(
                select(ROUTES)
                .where(
                    ROUTES.c.tenant_id == tenant,
                    ROUTES.c.environment == environment,
                    ROUTES.c.feature == feature,
                )
                .order_by(ROUTES.c.revision.desc())
                .limit(1)
            ).first()
            if route is None or not route.targets:
                return legacy()
            if feature in FROZEN_FEATURES:
                raise Failure("route_requires_new_approved_plan")
            targets = []
            for item in route.targets:
                row = db.execute(
                    select(IntegrationSecret.__table__).where(
                        IntegrationSecret.id == UUID(item["connection_id"]),
                        IntegrationSecret.tenant_id == tenant,
                        IntegrationSecret.purpose == "provider_key",
                        IntegrationSecret.retired_at.is_(None),
                    )
                ).first()
                if row is None:
                    raise Failure("route_credential_retired")
                targets.append(
                    Target(
                        _connection(row, environment),
                        item["model"],
                        Decimal(item["input_rate"]) if item.get("input_rate") is not None else None,
                        Decimal(item["output_rate"])
                        if item.get("output_rate") is not None
                        else None,
                    )
                )
        if any(target.connection.kind != "gemini" or target.model != model for target in targets):
            raise Failure("route_requires_new_approved_plan")
        revision = route.revision
    except Failure:
        raise
    except Exception:
        raise Failure("hub_database_unavailable") from None

    def begin(name: str, target: Target, revision: int) -> UUID:
        identifier = uuid4()
        with engine.begin() as db:
            db.execute(
                insert(ATTEMPTS).values(
                    id=identifier,
                    tenant_id=tenant,
                    environment=environment,
                    feature=name,
                    connection_id=UUID(target.connection.id),
                    model=target.model,
                    route_revision=revision,
                    started_at=datetime.now(UTC),
                    outcome="started",
                )
            )
        return identifier

    def finish(identifier: UUID, outcome: str, usage: Usage, cost: Decimal | None) -> None:
        with engine.begin() as db:
            db.execute(
                update(ATTEMPTS)
                .where(ATTEMPTS.c.id == identifier, ATTEMPTS.c.finished_at.is_(None))
                .values(
                    finished_at=datetime.now(UTC),
                    outcome=outcome,
                    input_tokens=usage.input_tokens,
                    output_tokens=usage.output_tokens,
                    cached_tokens=usage.cached_tokens,
                    cost_usd=cost,
                )
            )

    # All-Gemini routes preserve the native payload byte-for-byte, including audio and tiers.
    if all(target.connection.kind == "gemini" for target in targets):
        for index, target in enumerate(targets):
            attempt = begin(feature, target, revision)
            try:
                adapter = HttpAdapter(target.connection)
                data = adapter._json("POST", "/models/" + target.model + ":generateContent", body)
                answer = adapter.normalize(data)
            except Failure as error:
                finish(attempt, error.code, Usage(), None)
                if error.retryable and index < len(targets) - 1:
                    continue
                # Preserve existing feature-level failure handling via HTTP status.
                if error.code.startswith("provider_http_"):
                    return httpx.Response(int(error.code.rsplit("_", 1)[1]), json={})
                raise
            except BaseException:
                finish(attempt, "interrupted", Usage(), None)
                raise
            finish(attempt, "succeeded", answer.usage, estimate(answer.usage, target))
            return httpx.Response(200, json=data)
        raise Failure("route_exhausted")
    if body.get("tools") or body.get("service_tier"):
        raise Failure("route_requires_native_options")
    router = Router(HttpAdapter, begin, finish)
    answer = router.chat(feature, _request(body, model), targets, revision=revision)
    return httpx.Response(200, content=json.dumps(_gemini(answer)))
