"""How the AI replies runner gets the Claude key, and nothing else does.

Two places work, whichever has it:

- Admin's AI providers page (``provider_hub.control``): sealed in the database. The
  runner's parent opens it with this environment's platform key (the launcher's
  ``master_key_file``, else ``AC_INTEGRATIONS_SEAL_KEY`` in its own environment) and hands
  the opened key to its one child. The child never gets the platform key.
- The Infisical folder the runner reads its secrets from, as ``ANTHROPIC_API_KEY``. A key made
  for a whole organisation also needs its workspace there, as ``ANTHROPIC_WORKSPACE_ID``.

The parent also tells the child which saved key it saw. When another one is saved, or that
one is retired, the child stops cleanly and its service starts it again with the new state.
Nothing here can stop Google's answers: any trouble means "no Claude key".
"""

from __future__ import annotations

import json
import os
from argparse import Namespace
from collections.abc import Sequence
from datetime import datetime
from pathlib import Path
from typing import Any, Final
from uuid import UUID

from sqlalchemy import Select, create_engine, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.conversation_intelligence.service_config import (
    ProviderHubLauncherConfig,
    WorkerServiceConfig,
    read_private_file,
)
from ac_platform.integrations import sealed
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.lead_desk.ai_replies import companies
from ac_platform.lead_desk.ai_replies.claude import KEY, WORKSPACE
from ac_platform.provider_hub import envelope
from ac_platform.provider_hub.adapters import BASES

COMPANY: Final[str] = "anthropic"
SEEN: Final[str] = "AC_AI_REPLIES_CLAUDE_SEEN"  # "<workspace>:<saved key's id, or nothing>"


def saved(tenant_id: UUID) -> Select[Any]:
    """Every provider key in use, newest first; ``newest`` picks Claude's."""
    return (
        select(IntegrationSecret.__table__)
        .where(
            IntegrationSecret.tenant_id == tenant_id,
            IntegrationSecret.purpose == "provider_key",
            IntegrationSecret.retired_at.is_(None),
        )
        .order_by(IntegrationSecret.created_at.desc())
    )


def every(tenant_id: UUID) -> Select[Any]:
    """When each provider key was saved and taken away, the retired ones too."""
    secret = IntegrationSecret
    return select(secret.meta, secret.created_at, secret.retired_at).where(
        secret.tenant_id == tenant_id, secret.purpose == "provider_key"
    )


def last_change(rows: Sequence[Any]) -> datetime | None:
    """When Claude's key was last saved or taken away in Admin."""
    times = [
        at
        for row in rows
        if isinstance(row.meta, dict) and row.meta.get("provider") == COMPANY
        for at in (row.created_at, row.retired_at)
        if at is not None
    ]
    return max(times, default=None)


def newest(rows: Sequence[Any]) -> Any | None:
    """The newest saved Claude key that passed its connection test at Anthropic's own address."""
    for row in rows:
        meta = row.meta if isinstance(row.meta, dict) else {}
        if (
            meta.get("provider") == COMPANY
            and meta.get("kind") == COMPANY
            and meta.get("base_url") == BASES[COMPANY]
            and meta.get("tested") is True
        ):
            return row
    return None


def for_child(arguments: Namespace) -> dict[str, str]:
    """What the parent adds to its child's environment (nothing while the privacy page
    doesn't name the company)."""
    if not companies.named(COMPANY):
        return {}
    try:
        config = WorkerServiceConfig.model_validate(
            json.loads(read_private_file(arguments.service_config, limit=65536))
        )
        url = (
            read_private_file(arguments.database_url_file, limit=8192, confidential=True)
            .decode()
            .strip()
        )
        if url.startswith("postgresql://"):
            url = "postgresql+psycopg://" + url[len("postgresql://") :]
        engine = create_engine(url.replace("+asyncpg", "+psycopg"), hide_parameters=True)
        try:
            with engine.connect() as database:
                row = newest(database.execute(saved(config.operations_tenant_id)).all())
        finally:
            engine.dispose()
    except Exception:
        return {}
    given = {SEEN: f"{config.operations_tenant_id}:{row.id if row is not None else ''}"}
    if row is None:
        return given
    try:
        launcher = next((p for p in config.providers if p.provider_id == "gemini"), None)
        master = (
            sealed.key_from(
                read_private_file(
                    Path(launcher.master_key_file), limit=128, confidential=True
                ).decode("ascii")
            )
            if isinstance(launcher, ProviderHubLauncherConfig)
            else sealed.load_key()
        )
        if master is None:
            return given
        key = envelope.unseal(master, row, config.environment).decode("utf-8")
        if key and len(key) <= 4096 and all(32 < ord(char) < 127 for char in key):
            given[KEY] = key
            given[WORKSPACE] = ""  # the one in the environment goes with the other key
    except Exception:
        return given
    return given


async def changed(db: AsyncSession) -> bool:
    """Whether the saved key is no longer the one this child was started with."""
    seen = os.environ.get(SEEN)
    if not seen or not companies.named(COMPANY):
        return False
    tenant, _, identifier = seen.partition(":")
    row = newest((await db.execute(saved(UUID(tenant)))).all())
    return (str(row.id) if row is not None else "") != identifier
