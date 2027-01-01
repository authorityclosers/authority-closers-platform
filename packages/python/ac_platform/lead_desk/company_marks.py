"""What a company carries beside its name: that it is a test, or that it was closed.

Both marks are one entry in the company's lead settings (``lead_desk_settings.config``), like
Founders Brain's switch. Every lead that comes into a test company is a test lead, its own
reports count them, and no number outside it does. ``made`` in its mark: it was made as a test,
not called one later; only such a company can go in one tap (``closing.one_tap``). A closed
company is suspended, so nobody opens it and nothing goes out in its name (``open_company``),
and stands here with the day until which an owner can take it back (``closing.py``).
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from datetime import UTC, datetime
from typing import Any, Final
from uuid import UUID

from sqlalchemy import Select, exists, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.tenancy.models import Tenant, TenantStatus

TEST: Final = "test_company"
CLOSED: Final = "company_closed"


def is_test(config: Mapping[str, Any] | None) -> bool:
    mark = (config or {}).get(TEST)
    return isinstance(mark, Mapping) and isinstance(mark.get("at"), str)


def made_as_test(config: Mapping[str, Any] | None) -> bool:
    return is_test(config) and (config or {})[TEST].get("made") is True


def closed_mark(config: Mapping[str, Any] | None) -> dict[str, Any] | None:
    mark = (config or {}).get(CLOSED)
    return dict(mark) if isinstance(mark, Mapping) and mark.get("until") else None


def test_companies() -> Select[tuple[UUID]]:
    """The companies that are tests, for ``in_`` and ``not_in``."""
    return select(LeadDeskSettings.tenant_id).where(
        LeadDeskSettings.config[(TEST, "at")].as_string().is_not(None)
    )


async def is_test_company(database: AsyncSession, tenant_id: UUID) -> bool:
    found = await database.scalar(
        test_companies().where(LeadDeskSettings.tenant_id == tenant_id).limit(1)
    )
    return found is not None


def open_company(tenant_id: Any) -> Any:
    """SQL: the company is open. A closed one sends nothing and does no work by itself."""
    return exists().where(Tenant.id == tenant_id, Tenant.status == TenantStatus.ACTIVE.value)


def still_marked(tenant_id: Any) -> Any:
    """SQL: the company carries the mark of a closing. An open one does only until the next
    look after our own staff opened it (``closing.settle_reopened``)."""
    return exists().where(
        LeadDeskSettings.tenant_id == tenant_id,
        LeadDeskSettings.config[(CLOSED, "until")].as_string().is_not(None),
    )


async def is_open(database: AsyncSession, tenant_id: UUID) -> bool:
    """Asked right before something leaves: read past the session's own objects, as it may have
    been closed since the work began."""
    return tenant_id in await open_ones(database, {tenant_id})


async def open_ones(database: AsyncSession, tenant_ids: Collection[UUID]) -> set[UUID]:
    if not tenant_ids:
        return set()
    return set(
        await database.scalars(
            select(Tenant.id).where(
                Tenant.id.in_(set(tenant_ids)), Tenant.status == TenantStatus.ACTIVE.value
            )
        )
    )


async def settings_row(database: AsyncSession, tenant_id: UUID) -> LeadDeskSettings:
    """The company's lead settings, locked, made when there are none yet."""
    row = await database.get(
        LeadDeskSettings, tenant_id, with_for_update=True, populate_existing=True
    )
    if row is None:
        await database.execute(
            insert(LeadDeskSettings)
            .values(tenant_id=tenant_id, revision=1, config={}, updated_at=datetime.now(UTC))
            .on_conflict_do_nothing(index_elements=[LeadDeskSettings.tenant_id])
        )
        row = await database.get(
            LeadDeskSettings, tenant_id, with_for_update=True, populate_existing=True
        )
    if row is None:  # the insert above, or whoever was faster, made it
        raise LookupError("no lead settings")
    return row


async def write(
    database: AsyncSession, tenant_id: UUID, key: str, value: Mapping[str, Any] | None
) -> bool:
    """Set or take off one mark; whether anything changed."""
    row = await settings_row(database, tenant_id)
    config = dict(row.config or {})
    if (key in config) == (value is not None) and config.get(key) == value:
        return False
    if value is None:
        config.pop(key, None)
    else:
        config[key] = dict(value)
    row.config = config
    await database.flush()
    return True


__all__ = [
    "CLOSED",
    "TEST",
    "closed_mark",
    "is_open",
    "is_test",
    "is_test_company",
    "made_as_test",
    "open_company",
    "open_ones",
    "settings_row",
    "still_marked",
    "test_companies",
    "write",
]
