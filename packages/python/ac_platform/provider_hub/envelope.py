"""Provider-only envelope format. Legacy integration v1 remains readable.

A fresh data key encrypts each credential; the environment's injected platform key
wraps it. Both operations bind the row/workspace/purpose/environment. No secret repr.
"""

from __future__ import annotations

import base64
import os
from typing import Any
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from ac_platform.integrations import sealed
from ac_platform.integrations.errors import IntegrationError


def _encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def _decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def seal(
    key: sealed.SealKey, *, secret_id: UUID, tenant_id: UUID, environment: str, value: str
) -> str:
    aad = f"ac-provider:v2:{environment}:{tenant_id}:{secret_id}:provider_key".encode()
    data_key = os.urandom(32)
    wrap_nonce, nonce = os.urandom(12), os.urandom(12)
    wrapped = AESGCM(key.key).encrypt(wrap_nonce, data_key, b"wrap:" + aad)
    ciphertext = AESGCM(data_key).encrypt(nonce, value.encode(), b"value:" + aad)
    return ".".join(("v2", _encode(wrap_nonce + wrapped), _encode(nonce + ciphertext)))


def unseal(key: sealed.SealKey, row: Any, environment: str) -> bytes:
    if not str(row.sealed).startswith("v2."):
        return sealed.unseal(key, row)
    if row.seal_key_id != key.key_id or row.purpose != "provider_key":
        raise IntegrationError("seal_key_mismatch", 503)
    try:
        _, wrapped_text, ciphertext_text = row.sealed.split(".")
        wrapped, ciphertext = _decode(wrapped_text), _decode(ciphertext_text)
        aad = f"ac-provider:v2:{environment}:{row.tenant_id}:{row.id}:provider_key".encode()
        data_key = AESGCM(key.key).decrypt(wrapped[:12], wrapped[12:], b"wrap:" + aad)
        return AESGCM(data_key).decrypt(ciphertext[:12], ciphertext[12:], b"value:" + aad)
    except (InvalidTag, ValueError, TypeError):
        raise IntegrationError("seal_invalid", 503) from None


def create(
    connection: Any,
    key: sealed.SealKey,
    *,
    tenant_id: UUID,
    value: str,
    person_id: UUID | None,
    meta: dict[str, Any],
    now: Any,
    environment: str,
) -> UUID:
    from uuid import uuid4

    from sqlalchemy import insert

    from ac_platform.integrations.models import IntegrationSecret

    secret_id = uuid4()
    connection.execute(
        insert(IntegrationSecret.__table__).values(
            id=secret_id,
            tenant_id=tenant_id,
            purpose="provider_key",
            sealed=seal(
                key, secret_id=secret_id, tenant_id=tenant_id, environment=environment, value=value
            ),
            seal_key_id=key.key_id,
            hint=value[-4:],
            meta=meta,
            created_by_person_id=person_id,
            created_at=now,
        )
    )
    return secret_id
