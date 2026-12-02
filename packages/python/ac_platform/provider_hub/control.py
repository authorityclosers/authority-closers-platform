"""One control service layered on the existing provider key store and admission.

Only explicit public projections leave this module. Test receipts bind the exact
credential/endpoint/model/actor for five minutes. Legacy keys remain readable.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, insert, select

from ac_platform.audit.service import AuditRepository
from ac_platform.integrations import sealed
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub import envelope, features
from ac_platform.provider_hub.adapters import MODEL, Connection, Failure, HttpAdapter, Request
from ac_platform.provider_hub.keys import KEY_TEXT, ProviderKeys
from ac_platform.provider_hub.routing import FEATURES, FROZEN_FEATURES
from ac_platform.provider_hub.speech import MODELS as SPEECH_MODELS
from ac_platform.provider_hub.speech import SpeechAdapter
from ac_platform.provider_hub.storage import ATTEMPTS, ROUTES

SLUG = re.compile(r"[a-z][a-z0-9_-]{0,31}")


def text(body: dict[str, Any], name: str, limit: int = 512, *, optional: bool = False) -> str:
    value = body.get(name, "" if optional else None)
    if not isinstance(value, str) or len(value) > limit or (not value and not optional):
        raise Failure("invalid_input")
    return value


def binding(body: dict[str, Any]) -> Connection:
    from ac_platform.provider_hub.adapters import base_url

    provider = text(body, "provider", 32)
    kind = text(body, "kind", 32)
    value = text(body, "key")
    if (
        not SLUG.fullmatch(provider)
        or not KEY_TEXT.fullmatch(value)
        or (kind != "openai_compatible" and provider != kind)
        or (kind == "openai_compatible" and provider in {"openai", "anthropic", "gemini", "xai"})
    ):
        raise Failure("invalid_input")
    url = base_url(kind, text(body, "base_url", 512, optional=True))
    if value in provider or value in url:
        raise Failure("invalid_input")
    return Connection(provider, kind, url, value)


def receipt(
    key: sealed.SealKey, actor_id: UUID, connection: Connection, model: str, expires: int
) -> str:
    payload = json.dumps(
        [
            str(actor_id),
            connection.id,
            connection.kind,
            connection.base_url,
            connection.key,
            model,
            expires,
        ],
        separators=(",", ":"),
    ).encode()
    return f"{expires}." + hmac.new(key.key, b"ai-test:" + payload, hashlib.sha256).hexdigest()


def valid_receipt(
    value: str, key: sealed.SealKey, actor_id: UUID, connection: Connection, model: str
) -> bool:
    try:
        expires = int(value.split(".")[0])
    except ValueError:
        return False
    return int(time.time()) <= expires <= int(time.time()) + 300 and hmac.compare_digest(
        value, receipt(key, actor_id, connection, model, expires)
    )


def public(row: Any) -> dict[str, Any]:
    meta = row.meta or {}
    return {
        "id": str(row.id),
        "provider": meta.get("provider"),
        "kind": meta.get("kind"),
        "base_url": meta.get("base_url"),
        "hint": row.hint,
        "models": meta.get("models", []),
        "tested": meta.get("tested", False),
        "added_at": row.created_at.isoformat(),
        "legacy": not row.sealed.startswith("v2."),
    }


class Control:
    def __init__(self, keys: ProviderKeys) -> None:
        self.keys = keys
        self.database, self.settings = keys.database, keys.settings

    async def lock(self, tenant: UUID) -> None:
        await self.database.execute(select(func.pg_advisory_xact_lock(725906, tenant.int % 2**31)))

    async def audit(self, actor: Any, action: str, identifier: Any, **payload: Any) -> None:
        await AuditRepository(self.database).append_for_actor(
            actor,
            action="admin.ai." + action,
            resource_type="ai_provider_hub",
            resource_id=identifier,
            payload=payload,
        )

    async def view(self, actor: Any) -> dict[str, Any]:
        tenant = await self.keys._admit(actor)
        connections = await self.keys._active(tenant)
        rows = (
            (
                await self.database.execute(
                    select(ROUTES)
                    .where(
                        ROUTES.c.tenant_id == tenant,
                        ROUTES.c.environment == self.settings.environment,
                    )
                    .order_by(ROUTES.c.revision.desc())
                )
            )
            .mappings()
            .all()
        )
        routes = {}
        for row in rows:
            if row["feature"] not in routes:
                routes[row["feature"]] = {"revision": row["revision"], "targets": row["targets"]}
        since = datetime.now(UTC) - timedelta(days=30)
        day = func.date(ATTEMPTS.c.started_at)
        provider = IntegrationSecret.meta["provider"].as_string()
        usage = (
            (
                await self.database.execute(
                    select(
                        day.label("day"),
                        ATTEMPTS.c.connection_id,
                        provider.label("provider"),
                        ATTEMPTS.c.feature,
                        func.count().label("attempts"),
                        func.sum(ATTEMPTS.c.input_tokens).label("input_tokens"),
                        func.sum(ATTEMPTS.c.output_tokens).label("output_tokens"),
                        func.sum(ATTEMPTS.c.cost_usd).label("cost_usd"),
                        func.count().filter(ATTEMPTS.c.cost_usd.is_(None)).label("unknown_cost"),
                    )
                    .select_from(
                        ATTEMPTS.join(
                            IntegrationSecret.__table__,
                            ATTEMPTS.c.connection_id == IntegrationSecret.id,
                        )
                    )
                    .where(
                        ATTEMPTS.c.tenant_id == tenant,
                        ATTEMPTS.c.environment == self.settings.environment,
                        ATTEMPTS.c.started_at >= since,
                    )
                    .group_by(day, ATTEMPTS.c.connection_id, provider, ATTEMPTS.c.feature)
                    .order_by(day.desc())
                    .limit(1000)
                )
            )
            .mappings()
            .all()
        )
        return {
            "environment": self.settings.environment,
            "sealing": self.keys.seal_key is not None,
            "connections": [public(row) for row in connections],
            "execution": "two_feature_preferences",
            "features": [
                {
                    "id": feature,
                    "name": name,
                    "frozen": feature in FROZEN_FEATURES,
                    "deterministic": False,
                    "selectable": feature in features.SELECTABLE,
                    **routes.get(feature, {"revision": 0, "targets": []}),
                }
                for feature, name in FEATURES.items()
                if feature != "provider_test"
            ],
            "usage": [
                {
                    **dict(row),
                    "day": str(row["day"]),
                    "connection_id": str(row["connection_id"]),
                    "cost_usd": None if row["cost_usd"] is None else str(row["cost_usd"]),
                }
                for row in usage
            ],
        }

    async def change(
        self, actor: Any, action: str, body: dict[str, Any], *, adapter: Any = HttpAdapter
    ) -> dict[str, Any]:
        tenant = await self.keys._admit(actor)
        now = datetime.now(UTC)
        await self.keys._fresh(actor, now)
        master = self.keys.seal_key
        if master is None:
            raise Failure("platform_key_missing")
        if action in {"discover", "test", "save"}:
            connection = binding(body)
            speech = connection.kind in SPEECH_MODELS
            if speech and adapter is HttpAdapter:
                adapter = SpeechAdapter
            model = text(body, "model", 128, optional=action == "discover")
            if model and (not MODEL.fullmatch(model) or connection.key in model):
                raise Failure("invalid_model")
            if speech and model and model not in SPEECH_MODELS[connection.kind]:
                raise Failure("provider_speech_model_unsupported")
            if action == "discover":
                # Synchronous transport runs off the API event loop.
                import asyncio

                models = await asyncio.to_thread(adapter(connection).models)
                await self.audit(
                    actor,
                    "models_discovered",
                    tenant,
                    provider=connection.id,
                    supported=models is not None,
                )
                return {"models": models, "manual": models is None}
            if action == "test":
                import asyncio

                if speech:
                    answer = await asyncio.to_thread(adapter(connection).test, model)
                else:
                    answer = await asyncio.to_thread(
                        adapter(connection).chat,
                        Request(
                            model=model,
                            messages=[{"role": "user", "content": "Reply with OK."}],
                            max_tokens=16,
                        ),
                    )
                await self.audit(
                    actor,
                    "connection_tested",
                    tenant,
                    provider=connection.id,
                    model=model,
                    outcome="succeeded",
                )
                return {
                    "ok": True,
                    "receipt": receipt(
                        master, actor.person_id, connection, model, int(time.time()) + 300
                    ),
                    "input_tokens": answer.usage.input_tokens,
                    "output_tokens": answer.usage.output_tokens,
                }
            if not valid_receipt(
                text(body, "receipt", 100), master, actor.person_id, connection, model
            ):
                raise Failure("test_required")
            models = body.get("models", [model])
            if (
                not isinstance(models, list)
                or len(models) > 1000
                or any(
                    not isinstance(m, str)
                    or not MODEL.fullmatch(m)
                    or connection.key in m
                    or (speech and m not in SPEECH_MODELS[connection.kind])
                    for m in models
                )
            ):
                raise Failure("invalid_models")
            models = list(dict.fromkeys([model, *models]))
            await self.lock(tenant)
            before = await self.keys._active(tenant, connection.id)
            await self.keys._retire(before, actor, now)
            identifier = uuid4()
            await self.database.execute(
                insert(IntegrationSecret).values(
                    id=identifier,
                    tenant_id=tenant,
                    purpose="provider_key",
                    sealed=envelope.seal(
                        master,
                        secret_id=identifier,
                        tenant_id=tenant,
                        environment=self.settings.environment,
                        value=connection.key,
                    ),
                    seal_key_id=master.key_id,
                    hint=connection.key[-4:],
                    meta={
                        "provider": connection.id,
                        "kind": connection.kind,
                        "base_url": connection.base_url,
                        "models": models,
                        "tested": True,
                        "environment": self.settings.environment,
                    },
                    created_by_person_id=actor.person_id,
                    created_at=now,
                )
            )
            await self.audit(
                actor, "connection_saved", identifier, provider=connection.id, replaced=len(before)
            )
            return {"id": str(identifier), "provider": connection.id, "hint": connection.key[-4:]}
        if action == "remove":
            provider = text(body, "provider", 32)
            await self.lock(tenant)
            await self.keys._retire(await self.keys._active(tenant, provider), actor, now)
            await self.audit(actor, "connection_removed", tenant, provider=provider)
            return {"ok": True}
        if action == "feature_test":
            import asyncio

            feature = text(body, "feature", 64)
            if feature not in features.SELECTABLE:
                raise Failure("feature_uses_default")
            expected = body.get("expected_revision")
            if type(expected) is not int or expected < 1:
                raise Failure("save_route_before_test")
            runtime = features.from_settings(self.settings)
            from ac_platform.ask_dipak import library

            served = await library.served(self.database) if feature == "ask_dipak" else None

            def test_feature() -> dict[str, Any]:
                if feature == "call_data.fast":
                    request, validate = features.analysis_probe()
                else:
                    from ac_platform.provider_hub.mentor import probe

                    request, validate = probe()
                with runtime.engine.begin() as database:
                    selected = features.latest(database, tenant, self.settings.environment, feature)
                    if selected is None or selected.revision != expected or not selected.targets:
                        raise Failure("save_route_before_test")
                    if feature == "ask_dipak":
                        from ac_platform.provider_hub import mentor

                        assert served is not None
                        draft = mentor.prepare(
                            runtime,
                            database,
                            tenant=tenant,
                            person=actor.person_id,
                            question="How can I practise this lesson?",
                            lessons={"PB03": served.lessons["PB03"]},
                            version=served.version,
                        )
                        prepared, request = draft if draft else (None, request)
                    else:
                        prepared = runtime.prepare(
                            database,
                            feature=feature,
                            tenant=tenant,
                            source=features.digest(["synthetic-feature-test", feature]),
                            request=request,
                            check=lambda _: None,
                        )
                if prepared is None:
                    raise Failure("save_route_before_test")
                result = runtime.execute(prepared, request)
                validate(result.answer.text)
                return {
                    "ok": True,
                    "revision": prepared[0].revision,
                    "model": result.actual.model,
                    "input_tokens": result.answer.usage.input_tokens,
                    "output_tokens": result.answer.usage.output_tokens,
                }

            result = await asyncio.to_thread(test_feature)
            await self.audit(
                actor,
                "feature_tested",
                tenant,
                feature=feature,
                revision=result["revision"],
                model=result["model"],
            )
            return result
        if action == "route":
            feature = text(body, "feature", 64)
            if feature not in FEATURES or feature == "provider_test":
                raise Failure("invalid_feature")
            targets = body.get("targets")
            expected = body.get("expected_revision")
            if (
                type(expected) is not int
                or expected < 0
                or not isinstance(targets, list)
                or len(targets) > 1
            ):
                raise Failure("route_invalid")
            if feature not in features.SELECTABLE:
                raise Failure("route_requires_feature_activation")
            await self.lock(tenant)
            latest = (
                await self.database.scalar(
                    select(func.max(ROUTES.c.revision)).where(
                        ROUTES.c.tenant_id == tenant,
                        ROUTES.c.environment == self.settings.environment,
                        ROUTES.c.feature == feature,
                    )
                )
                or 0
            )
            if latest != expected:
                raise Failure("route_conflict")
            active = {str(row.id): row for row in await self.keys._active(tenant)}
            cleaned = []
            seen = set()
            for target in targets:
                if not isinstance(target, dict):
                    raise Failure("route_invalid")
                target_id, model = text(target, "connection_id", 36), text(target, "model", 128)
                row = active.get(target_id)
                if (
                    row is None
                    or not (row.meta or {}).get("tested")
                    or model not in (row.meta or {}).get("models", [])
                    or (target_id, model) in seen
                ):
                    raise Failure("route_target_invalid")
                if (row.meta or {}).get("kind") in SPEECH_MODELS:
                    raise Failure("route_requires_native_audio")
                # Native-audio and tier-specific pipelines cannot be translated to text.
                if feature.startswith("one_pass.") and row.meta.get("kind") != "gemini":
                    raise Failure("route_requires_native_audio")
                seen.add((target_id, model))
                clean: dict[str, Any] = {"connection_id": target_id, "model": model}
                for name in ("input_rate", "output_rate"):
                    value = target.get(name)
                    if value is not None:
                        try:
                            rate = Decimal(str(value))
                            if not rate.is_finite() or not 0 <= rate <= 1_000_000:
                                raise ValueError
                        except (ValueError, InvalidOperation):
                            raise Failure("price_invalid") from None
                        clean[name] = str(rate)
                cleaned.append(clean)
            identifier = uuid4()
            await self.database.execute(
                insert(ROUTES).values(
                    id=identifier,
                    tenant_id=tenant,
                    environment=self.settings.environment,
                    feature=feature,
                    revision=latest + 1,
                    targets=cleaned,
                    created_at=now,
                )
            )
            await self.audit(
                actor,
                "route_saved",
                identifier,
                feature=feature,
                revision=latest + 1,
                targets=cleaned,
            )
            return {"revision": latest + 1}
        raise Failure("action_unknown")
