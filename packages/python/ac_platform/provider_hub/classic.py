"""Hub credentials for source-bound classic jobs, without a second authority.

An approval names one immutable connection row, never "the latest key". Admission
checks that row before quote/budget issuance; dispatch checks it again. A key
replacement retires the old row and requires a new approved reference. The
existing consent, provider configuration, quote and settlement remain authoritative.
Only the parent worker opens its private master-key file and database connection.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.conversation_intelligence.entitlements import Reservation
from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.integrations import sealed
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub import envelope
from ac_platform.provider_hub.adapters import BASES

PREFIX = "ref:ai-hub/"
# Native classic request options and price/permission contracts are preserved.
# A compatible endpoint is admitted only when it is the exact native destination.
NATIVE = {
    "gemini": ("gemini", BASES["gemini"]),
    "openai": ("openai", BASES["openai"]),
    "groq": ("openai_compatible", "https://api.groq.com/openai/v1"),
    "deepgram": ("deepgram", BASES["deepgram"]),
    "elevenlabs": ("elevenlabs", BASES["elevenlabs"]),
}


def connection_id(reference: str) -> UUID | None:
    if not reference.startswith(PREFIX):
        return None
    try:
        identifier = UUID(reference.removeprefix(PREFIX))
        if reference != PREFIX + str(identifier):
            raise ValueError
        return identifier
    except ValueError:
        raise InferenceBrokerError("broker_hub_reference_invalid") from None


async def admitted_connection(
    database: AsyncSession,
    *,
    reference: str,
    tenant_id: UUID,
    provider: str,
    model: str,
) -> Any:
    """Return a checked row, without opening any credential or network connection.

    No database read for legacy references. Draft routes cannot expand the source
    approval's model, destination, credential or budget, including at dispatch.
    """
    identifier = connection_id(reference)
    if identifier is None:
        return None
    try:
        row = (
            await database.execute(
                select(IntegrationSecret.__table__).where(
                    IntegrationSecret.id == identifier,
                    IntegrationSecret.tenant_id == tenant_id,
                    IntegrationSecret.purpose == "provider_key",
                    IntegrationSecret.retired_at.is_(None),
                )
            )
        ).first()
    except Exception:
        raise InferenceBrokerError("broker_hub_connection_unavailable") from None
    meta = row.meta if row is not None and isinstance(row.meta, dict) else {}
    native = NATIVE.get(provider)
    if (
        row is None
        or native is None
        or meta.get("provider") != provider
        or meta.get("kind") != native[0]
        or meta.get("base_url") != native[1]
        or meta.get("tested") is not True
        or not isinstance(meta.get("models"), list)
        or model not in meta.get("models", [])
    ):
        raise InferenceBrokerError("broker_hub_connection_unavailable")
    return row


@dataclass(frozen=True, slots=True)
class HubLauncher:
    """Release-owned non-secret launcher, bound to one provider/connection."""

    provider_id: str
    credential_ref: str
    master_key_file: Path

    def __post_init__(self) -> None:
        from ac_platform.conversation_intelligence.service_config import absolute_path

        if self.provider_id not in NATIVE or connection_id(self.credential_ref) is None:
            raise ValueError("worker_hub_launcher_invalid")
        absolute_path(str(self.master_key_file))

    def loader(
        self,
        sessions: async_sessionmaker[AsyncSession],
        *,
        tenant_id: UUID,
        environment: str,
    ) -> Callable[[Reservation], Awaitable[str]]:
        async def load(reservation: Reservation) -> str:
            from ac_platform.conversation_intelligence.service_config import read_private_file

            if reservation.quote.provider_id != self.provider_id:
                raise InferenceBrokerError("broker_launcher_provider_mismatch")
            try:
                async with sessions() as database:
                    row = await admitted_connection(
                        database,
                        reference=self.credential_ref,
                        tenant_id=tenant_id,
                        provider=self.provider_id,
                        model=reservation.quote.provider_model,
                    )
                # Read only after admission. No environment expansion or dotenv load.
                value = read_private_file(self.master_key_file, limit=128, confidential=True)
                master = sealed.key_from(value.decode("ascii"))
                if master is None:
                    raise ValueError
                key = envelope.unseal(master, row, environment).decode("utf-8")
                if not key or len(key) > 4096 or any(ord(c) <= 32 for c in key):
                    raise ValueError
                return key
            except Exception:
                # Includes DB/crypto/file errors, which can carry confidential data.
                raise InferenceBrokerError("broker_hub_connection_unavailable") from None

        return load
