"""Opt-in Ask Dipak source: the existing Gemini identity, opened only in a child.

The integration row is a nonsecret reference for the existing attempt ledger FK;
its marker is deliberately not an envelope/key. No provider panel key is needed.
Release-owned service configuration and its hash are the activation boundary.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import unicodedata
from collections.abc import Callable
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4, uuid5

from sqlalchemy.dialects.postgresql import insert

from ac_platform.conversation_intelligence.inference_broker import (
    CHILD_TOKEN_FILE_ENV,
    InfisicalLauncher,
    _run_subprocess,
    _safe_child_environment,
)
from ac_platform.conversation_intelligence.service_config import (
    ProviderLauncherConfig,
    load_service_config,
)
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub import features, plans, text_worker
from ac_platform.provider_hub.adapters import (
    MAX_BYTES,
    Answer,
    Connection,
    Failure,
    HttpAdapter,
    Request,
    Usage,
)

MODULE = "ac_platform.provider_hub.server_identity"
MODEL = "gemini-4-hydrogen"
INPUT_RATE = Decimal("1.50")
OUTPUT_RATE = Decimal("7.50")
# Standard paid text rates, checked 2026-12-03. No tools/search/cache discount.
PRICING_URL = "https://aistudio.google.com/docs/pricing#gemini-4-hydrogen"
MARKER = "ref:server-gemini/ask-dipak/v1"
SEAL_ID = "server-reference"
TOKEN_PATHS = frozenset(
    {
        "/run/ac-sales-xray/identities/gemini/token",
        "/etc/authority-closers/secrets/sales-xray/identities/gemini/token",
    }
)


def reference_meta(environment: str, sha256: str) -> dict[str, Any]:
    return {
        "provider": "gemini",
        "kind": "gemini",
        "base_url": features_base(),
        "environment": environment,
        "tested": False,
        "models": [MODEL],
        "credential_source": "server_gemini",
        "service_sha256": sha256,
    }


def features_base() -> str:
    from ac_platform.provider_hub.adapters import BASES

    return BASES["gemini"]


class GeminiRuntime(features.Runtime):
    """Pinned source; no automatic fallback to panel credentials or another model."""

    def __init__(self, settings: Any) -> None:
        from ac_platform.provider_hub.runtime import _engine

        super().__init__(
            _engine(settings.database_url),
            settings.operations_tenant_id,
            settings.environment,
            lambda: None,
        )
        self.settings = settings
        if (
            not settings.ask_dipak_gemini_service_config
            or not settings.ask_dipak_gemini_service_sha256
        ):
            raise Failure("server_identity_unavailable")
        self.path = Path(settings.ask_dipak_gemini_service_config)
        self.sha256 = settings.ask_dipak_gemini_service_sha256

    def launcher(self) -> InfisicalLauncher:
        try:
            if (
                not self.settings.ask_dipak_gemini_enabled
                or self.settings.external_side_effects_hold
            ):
                raise ValueError
            service = load_service_config(self.path, self.sha256)
            if (
                service.environment != self.environment
                or service.operations_tenant_id != self.tenant
                or service.release_id != self.settings.release_id
                or service.bootstrap_only
            ):
                raise ValueError
            selected = [p for p in service.providers if p.provider_id == "gemini"]
            if len(selected) != 1 or not isinstance(selected[0], ProviderLauncherConfig):
                raise ValueError
            provider = selected[0]
            if provider.token_file_ref not in TOKEN_PATHS or provider.executable not in {
                "/opt/infisical",
                "/usr/local/bin/infisical",
            }:
                raise ValueError
            # This validates only references. The parent never opens the token.
            return InfisicalLauncher(
                provider.executable,
                "gemini",
                provider.project_ref,
                provider.environment_ref,
                provider.secret_path_ref,
                provider.token_file_ref,
            )
        except Exception:
            raise Failure("server_identity_unavailable") from None

    def prepare(
        self,
        database: Any,
        *,
        feature: str,
        tenant: UUID,
        source: str,
        request: Request,
        check: Any,
        ceiling_usd: Decimal | None = None,
        prefer: str | None = None,
    ) -> Any:
        self.launcher()
        if feature != "ask_dipak":
            raise Failure("route_capability_unavailable")
        # Only a content-free reference is inserted, under the existing source lock.
        identifier = uuid5(self.tenant, f"ask-dipak:server-gemini:{self.environment}:{self.sha256}")
        meta = reference_meta(self.environment, self.sha256)
        database.execute(
            insert(IntegrationSecret)
            .values(
                id=identifier,
                tenant_id=self.tenant,
                purpose="provider_key",
                sealed=MARKER,
                seal_key_id=SEAL_ID,
                hint="server",
                meta=meta,
                created_at=datetime.now(UTC),
            )
            .on_conflict_do_nothing(index_elements=["id"])
        )
        bound = plans.Source(tenant, feature, source)
        candidate = plans._candidate(
            plans._row(database, identifier, self.tenant), MODEL, self.environment, bound
        )
        # UTF-8 bytes overestimate text input tokens. Include protocol/model overhead.
        input_bytes = len(json.dumps(asdict(request), ensure_ascii=False).encode()) + 2048
        hold = (INPUT_RATE * input_bytes + OUTPUT_RATE * request.max_tokens) / Decimal(1_000_000)
        if ceiling_usd is not None and hold > ceiling_usd:
            raise Failure("route_budget_exhausted")
        grant = plans.Grant(
            features.digest([self.sha256, source, MODEL, str(hold)]),
            int((datetime.now(UTC) + timedelta(minutes=5)).timestamp()),
            1_000_000,
            request.max_tokens,
            hold,
            INPUT_RATE,
            OUTPUT_RATE,
            INPUT_RATE,
        )

        def authorize(db: Any, current: plans.Source, target: plans.Candidate) -> plans.Grant:
            self.launcher()
            check(db)
            if current != bound or target != candidate:
                raise Failure("route_source_changed")
            return grant

        authorize(database, bound, candidate)
        return plans.Plan(
            uuid4(),
            self.tenant,
            self.environment,
            identifier,
            1,
            bound,
            plans.request_digest(request),
            (plans.ApprovedTarget(candidate, grant),),
        ), authorize

    def execute(
        self,
        prepared: tuple[plans.Plan, plans.Authorize],
        request: Request,
        *,
        preview: Callable[[str], None] | None = None,
    ) -> plans.Receipt:
        plan, authorize = prepared

        def preview_text(line: bytes) -> str | None:
            if len(line) > 2048:
                return None
            try:
                frame = json.loads(line)
            except ValueError:
                return None
            if isinstance(frame, dict) and set(frame) == {"preview"}:
                text = frame["preview"]
                if isinstance(text, str) and 0 < len(text) <= 160:
                    return text
            return None

        def first_line(line: bytes) -> None:
            if preview is not None and (text := preview_text(line)) is not None:
                preview(text)

        def dispatch(candidate: plans.Candidate, chosen: Request) -> Answer:
            launcher = self.launcher()
            message: dict[str, Any] = {"request": asdict(chosen)}
            if preview is not None:
                message["preview"] = True
            payload = json.dumps(message, ensure_ascii=False).encode()
            if len(payload) > MAX_BYTES:
                raise Failure("route_input_too_large")
            # Fixed identity module, sterile environment, joined process group/deadline.
            argv = launcher.argv(sys.executable)
            argv = (*argv[:2], MODULE, *argv[3:])
            environment = {**_safe_child_environment(), **launcher.child_environment()}
            output = asyncio.run(
                _run_subprocess(
                    argv,
                    payload,
                    environment=environment,
                    timeout_seconds=60,
                    max_output_bytes=MAX_BYTES,
                    on_first_line=first_line if preview is not None else None,
                )
            )
            if preview is not None and b"\n" in output:
                line, output = output.split(b"\n", 1)
                if preview_text(line) is None or b"\n" in output:
                    raise Failure("provider_transport_uncertain")
            return text_worker.decode(output)

        return plans.execute(
            self.engine,
            plan,
            request,
            source=plan.source,
            authorize=authorize,
            open_key=lambda *_: "",
            dispatch=dispatch,
        )


class GeminiAdapter(HttpAdapter):
    def payload(self, request: Request, *, stream: bool = False) -> tuple[str, dict[str, Any]]:
        suffix, body = super().payload(request, stream=stream)
        body["generationConfig"]["thinkingConfig"] = {"thinkingLevel": "low"}
        return suffix, body


def safe_preview(text: str, secrets: list[str]) -> str | None:
    """Bound a plain-text prefix at a word boundary and reject reflected credentials."""
    # Render emphasis and headings as plain text in the temporary excerpt.
    leading = " ".join(text.replace("*", "").split()).lstrip("# ")
    # Stop before encoded text, digits (including lesson codes), and controls.
    # Keep a usable opening when a later word contains one of them.
    allowed = " ,.?!’‘'“”\"।:;–—-()/"
    limit = next(
        (
            index
            for index, char in enumerate(leading[:161])
            if char not in allowed and unicodedata.category(char)[0] not in "LM"
        ),
        min(len(leading), 160),
    )
    end = leading.rfind(" ", 0, limit + 1)
    if limit == len(leading) and text[-1:].isspace():
        end = limit
    if end < 40:
        return None
    prefix = leading[:end]
    # A word boundary prevents an unterminated credential from being exposed.
    folded = prefix.casefold()
    if any(key and (any(c.isspace() for c in key) or key.casefold() in folded) for key in secrets):
        return None
    return prefix


def stream_answer(
    adapter: GeminiAdapter, request: Request, secrets: list[str], preview: Callable[[str], None]
) -> Answer:
    text = ""
    usage = Usage()
    finish = None
    preview_sent = False
    for event in adapter.stream(request):
        if event.kind == "text":
            text += event.value
            if len(text) > 16000:
                raise Failure("feature_response_invalid")
            if (
                finish is None
                and not preview_sent
                and (prefix := safe_preview(text[:320], secrets))
            ):
                preview(prefix)
                preview_sent = True
        elif event.kind == "usage":
            # An unfinished usage sample cannot settle the reservation.
            if finish is not None:
                usage = event.value
        elif event.kind == "finish":
            finish = event.value
            usage = Usage()
        else:
            raise Failure("provider_response_invalid")
    if finish not in {"STOP", "MAX_TOKENS"}:
        raise Failure("provider_response_invalid")
    return Answer(text, [], usage, finish)


def provider_child(payload: bytes, preview: Callable[[str], None] | None = None) -> bytes:
    """Runs after Infisical injection. Neither credentials nor reflections escape."""
    from ac_platform.provider_hub.plans import _reflects

    secrets = [os.environ.get(name, "") for name in ("GEMINI_API_KEY", "INFISICAL_TOKEN")]
    os.environ.clear()
    try:
        if not 0 < len(payload) <= MAX_BYTES or not secrets[0]:
            raise Failure("credential_unavailable")
        document = json.loads(payload)
        request = Request(**document["request"])
        if (
            request.model != MODEL
            or request.tools
            or request.schema
            or not 0 < request.max_tokens <= 2048
        ):
            raise Failure("route_plan_mismatch")
        adapter = GeminiAdapter(Connection("server-gemini", "gemini", features_base(), secrets[0]))
        answer = (
            stream_answer(adapter, request, secrets, preview)
            if document.get("preview") is True and preview is not None
            else adapter.chat(request)
        )
        if any(_reflects(answer, key) for key in secrets if key):
            raise Failure("provider_response_invalid")
        result = json.dumps({"answer": asdict(answer)}, ensure_ascii=False).encode()
        return result if len(result) <= MAX_BYTES else b'{"error":"provider_response_too_large"}'
    except Failure:
        return b'{"error":"server_identity_request_failed"}'
    except Exception:
        return b'{"error":"provider_transport_uncertain"}'
    finally:
        secrets.clear()


def main() -> None:
    if sys.argv[1:] == ["--provider"]:

        def preview_frame(text: str) -> None:
            sys.stdout.buffer.write(json.dumps({"preview": text}).encode() + b"\n")
            sys.stdout.buffer.flush()

        sys.stdout.buffer.write(provider_child(sys.stdin.buffer.read(MAX_BYTES + 1), preview_frame))
        return
    # Reuse call analysis' exact token-file validator and sterile Infisical env.
    from ac_platform.conversation_intelligence.child_identity import (
        _identity_environment,
        _parse_argv,
        _read_token_file,
    )

    try:
        executable, project, environment, path = _parse_argv(sys.argv[1:])
        reference = os.environ.get(CHILD_TOKEN_FILE_ENV)
        if reference not in TOKEN_PATHS or executable not in {
            "/opt/infisical",
            "/usr/local/bin/infisical",
        }:
            raise ValueError
        launcher = InfisicalLauncher(executable, "gemini", project, environment, path, reference)
        token = _read_token_file(reference)
        child_env = _identity_environment(token)
        argv = (*launcher.provider_argv(sys.executable)[:-2], MODULE, "--provider")
        os.execvpe(executable, argv, child_env)  # noqa: S606 - fixed Infisical command
    except Exception:
        sys.stdout.buffer.write(b'{"error":"server_identity_unavailable"}')


if __name__ == "__main__":
    main()
