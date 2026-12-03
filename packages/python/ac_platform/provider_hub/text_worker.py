"""One normalized text attempt in a joined child with exactly one provider key.

The feature orchestrator owns admission, DB and envelope decryption. This child
receives neither DB credentials nor a master key/file, and cannot select a route.
Reuse the classic broker's bounded IO, process-tree cleanup and timeout contract.
"""

from __future__ import annotations

import asyncio
import json
import re
import sys
from collections.abc import Iterator
from dataclasses import asdict
from typing import Any

from ac_platform.conversation_intelligence.inference_broker import (
    _run_subprocess,
    _safe_child_environment,
)
from ac_platform.provider_hub.adapters import (
    MAX_BYTES,
    Answer,
    Connection,
    Event,
    Failure,
    HttpAdapter,
    Request,
    Usage,
    count,
)

MODULE = "ac_platform.provider_hub.text_worker"


class IsolatedText:
    def __init__(self, connection: Connection) -> None:
        self.connection = connection

    def chat(self, request: Request) -> Answer:
        try:
            payload = json.dumps(
                {"connection": asdict(self.connection), "request": asdict(request)},
                ensure_ascii=False,
            ).encode()
            if len(payload) > MAX_BYTES:
                raise Failure("route_input_too_large")
            output = asyncio.run(
                _run_subprocess(
                    (sys.executable, "-m", MODULE),
                    payload,
                    environment=_safe_child_environment(),
                    timeout_seconds=180,
                    max_output_bytes=MAX_BYTES,
                )
            )
            return decode(output)
        except Failure:
            raise
        except Exception:
            raise Failure("provider_transport_uncertain") from None

    def models(self) -> list[str] | None:
        raise Failure("route_operation_unsupported")

    def stream(self, request: Request) -> Iterator[Event]:
        raise Failure("route_operation_unsupported")


def decode(output: bytes) -> Answer:
    """Validate the bounded, credential-free child response frame."""
    try:
        # The common executor checks credential reflections after decoding,
        # retaining the real usage/cost in its failure receipt.
        document = json.loads(output)
        if "error" in document:
            code = document["error"]
            # Only explicit rejected HTTP requests may trigger a fallback.
            if not isinstance(code, str) or not re.fullmatch(r"[a-z0-9_]{1,64}", code):
                raise ValueError
            raise Failure(code, retryable=code in {"provider_http_429", "provider_http_503"})
        answer = document["answer"]
        usage = answer["usage"]
        if (
            not isinstance(answer["text"], str)
            or not isinstance(answer["tools"], list)
            or answer["finish"] is not None
            and not isinstance(answer["finish"], str)
            or any(value is not None and count(value) is None for value in usage.values())
        ):
            raise ValueError
        return Answer(answer["text"], answer["tools"], Usage(**usage), answer["finish"])
    except Failure:
        raise
    except Exception:
        raise Failure("provider_transport_uncertain") from None


def child(payload: bytes) -> bytes:
    """Fixed child protocol; generic errors, no exception/provider body output."""
    result: dict[str, Any]
    try:
        if not 0 < len(payload) <= MAX_BYTES:
            raise Failure("route_input_too_large")
        document = json.loads(payload)
        connection = Connection(**document["connection"])
        request = Request(**document["request"])
        result = {"answer": asdict(HttpAdapter(connection).chat(request))}
    except Failure as error:
        # Provider-supplied errors are never accepted as protocol error codes.
        code = error.code
        result = {
            "error": code if re.fullmatch(r"[a-z0-9_]{1,64}", code) else "provider_response_invalid"
        }
    except Exception:
        result = {"error": "provider_transport_uncertain"}
    encoded = json.dumps(result, ensure_ascii=False).encode()
    if len(encoded) > MAX_BYTES:
        return b'{"error":"provider_response_too_large"}'
    return encoded


if __name__ == "__main__":
    sys.stdout.buffer.write(child(sys.stdin.buffer.read(MAX_BYTES + 1)))
