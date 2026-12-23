"""The duplicate scan: one organisation's leads through the duplicate engine (``dupes``), its
pairs kept in ``lead_desk_duplicate_pairs`` for the review queue (design:
docs/product/lead-desk/duplicates.md).

- One organisation at a time; never two organisations' leads together.
- Test data, Meta's testing-tool leads and leads merged into another are left out.
- A pair a person said is "not the same" never comes back.
- The pairs are derived data: each scan writes the pairs it found and removes the ones it no
  longer finds.
It reads leads and writes only its own table: nothing reaches a lead, a seller or an ad
platform.

The API runs it every six hours for every organisation with leads, one at a time under an
advisory lock, and an owner or manager can ask for it ("Look for duplicates"). When leads
have just come in (``duplicate_intake``), only their own pairs are looked for and written,
and only the leads with a phone or email of theirs are read (``_near``): a likeness in name
or company alone shows after the next full scan.
The comparing itself runs in a thread: other requests go on meanwhile.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from contextlib import suppress
from datetime import UTC, datetime
from typing import Any, Final
from uuid import UUID, uuid4

from sqlalchemy import Text, any_, cast, delete, func, or_, select, text, tuple_
from sqlalchemy.dialects.postgresql import array, insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk import dupes
from ac_platform.lead_desk.capture import first_email, first_phone
from ac_platform.lead_desk.models import Lead, LeadDuplicateDecision, LeadDuplicatePair

log = logging.getLogger(__name__)

EVERY: Final = 6 * 60 * 60
_LOCK: Final = 1802_1264  # one scan per organisation across API processes
# More new leads than this at once (a Page's older leads) are compared with every lead.
FEW: Final = 10
META_TEST_LEAD: Final = "<test lead:%"
# Payload keys that hold another phone or email of the same lead ("Alternate Contact No").
_PHONE_KEY = re.compile(r"phone|mobile|contact[ _]?no|whatsapp|alternate", re.IGNORECASE)
_EMAIL_KEY = re.compile(r"e_?mail", re.IGNORECASE)


def _more(payload: Mapping[str, Any] | None, pattern: re.Pattern[str], read: Any) -> list[str]:
    found: list[str] = []
    for key, value in (payload or {}).items():
        if isinstance(value, str) and pattern.search(str(key)):
            item = read(value)
            if item:
                found.append(item)
    return found


async def _rows(db: AsyncSession, tenant_id: UUID, *where: Any) -> Sequence[Any]:
    """One organisation's leads: what the engine reads of each."""
    return (
        await db.execute(
            select(
                Lead.id,
                Lead.name,
                Lead.phone,
                Lead.email,
                Lead.company,
                Lead.city,
                Lead.source,
                Lead.source_ref,
                Lead.source_label,
                Lead.created_at,
                Lead.payload,
            ).where(
                Lead.tenant_id == tenant_id,
                Lead.test_data.is_(False),
                Lead.merged_into_id.is_(None),
                Lead.binned_at.is_(None),
                Lead.name.not_like(META_TEST_LEAD),
                *where,
            )
        )
    ).all()


def _plain(email: Any) -> Any:
    """An email in the database without what ``dupes.fold_email`` leaves out: the dots and a
    +tag before the @ (of every address, so that no pair is missed)."""
    lower = func.lower(func.btrim(email))
    local = func.split_part(func.split_part(lower, "@", 1), "+", 1)
    return func.concat(func.replace(local, ".", ""), "@", func.split_part(lower, "@", 2))


def _spellings(folded: str) -> set[str]:
    """``_plain`` of every spelling that folds to this email."""
    local, domain = folded.split("@")
    local = local.split("+", 1)[0].replace(".", "")
    domains = {domain, *(typo for typo, right in dupes.EMAIL_TYPOS.items() if right == domain)}
    return {f"{www}{local}@{name}" for www in ("", "www") for name in domains}


async def _near(db: AsyncSession, tenant_id: UUID, only: Collection[UUID]) -> Sequence[Any]:
    """The leads in ``only`` and the leads they could be, picked by the database: those with
    a phone or email of theirs, in their own fields or on their form, and those already
    paired with one of them. The engine then decides."""
    new = await _rows(db, tenant_id, Lead.id.in_(only))
    phones: set[str] = set()
    emails: set[str] = set()
    on_forms: set[str] = set()
    for card in _cards(new, tenant_id):
        for phone in filter(None, map(dupes.last10, card.phones)):
            phones.add(phone)
            # A form may write it with spaces: "98760 78001" keeps its last five together.
            on_forms.add(f"%{phone[-5:]}%")
        for email in card.emails:
            # A form keeps it as it was typed: "Asha@example.com", "ASHA@EXAMPLE.COM".
            on_forms |= {f"%{email[1:]}%", f"%{email.upper()}%"}
            folded = dupes.fold_email(email)
            emails |= _spellings(folded) if folded else set()
    pair = LeadDuplicatePair
    where = [
        func.right(Lead.phone, 10).in_(phones),
        _plain(Lead.email).in_(emails),
        *(
            Lead.id.in_(select(other).where(pair.tenant_id == tenant_id, one.in_(only)))
            for one, other in (
                (pair.first_lead_id, pair.second_lead_id),
                (pair.second_lead_id, pair.first_lead_id),
            )
        ),
    ]
    if on_forms:
        where.append(cast(Lead.payload, Text).like(any_(array(sorted(on_forms)))))
    return [*new, *await _rows(db, tenant_id, Lead.id.not_in(only), or_(*where))]


def _cards(rows: Sequence[Any], tenant_id: UUID) -> list[dupes.Card]:
    found: list[dupes.Card] = []
    for row in rows:
        phones = dict.fromkeys(
            [*([row.phone] if row.phone else []), *_more(row.payload, _PHONE_KEY, first_phone)]
        )
        emails = dict.fromkeys(
            [*([row.email] if row.email else []), *_more(row.payload, _EMAIL_KEY, first_email)]
        )
        found.append(
            dupes.Card(
                lead_id=row.id,
                tenant_id=tenant_id,
                name=row.name,
                phones=tuple(phones),
                emails=tuple(emails),
                company=row.company,
                city=row.city,
                source_ref=f"{row.source}:{row.source_ref}" if row.source_ref else None,
                form=row.source_label,
                received_at=row.created_at,
            )
        )
    return found


async def cards(db: AsyncSession, tenant_id: UUID) -> list[dupes.Card]:
    """One organisation's leads as the engine reads them."""
    return _cards(await _rows(db, tenant_id), tenant_id)


async def lock(db: AsyncSession, tenant_id: UUID) -> bool:
    """One scan per organisation at a time, across API processes, until the transaction
    ends; False while another is running."""
    return bool(
        await db.scalar(
            text("SELECT pg_try_advisory_xact_lock(:a, hashtext(:t))"),
            {"a": _LOCK, "t": str(tenant_id)},
        )
    )


async def scan(
    db: AsyncSession, tenant_id: UUID, now: datetime, *, only: Collection[UUID] | None = None
) -> dict[str, Any]:
    """Find one organisation's pairs and keep them; the caller commits. With ``only``, the
    pairs of those leads: every other pair stays as the last full scan left it."""
    if only is None or len(only) > FEW:
        rows = await _rows(db, tenant_id)
    else:
        rows = await _near(db, tenant_id, only)
    found = await asyncio.to_thread(lambda: dupes.find(_cards(rows, tenant_id), only=only))
    refused = set(
        (
            await db.execute(
                select(
                    LeadDuplicateDecision.first_lead_id, LeadDuplicateDecision.second_lead_id
                ).where(
                    LeadDuplicateDecision.tenant_id == tenant_id,
                    LeadDuplicateDecision.decision == "not_same",
                )
            )
        ).tuples()
    )
    kept = [pair for pair in found if (pair.first, pair.second) not in refused]
    wanted = {(pair.first, pair.second) for pair in kept}
    stale = [
        key
        for key in (
            await db.execute(
                select(LeadDuplicatePair.first_lead_id, LeadDuplicatePair.second_lead_id).where(
                    LeadDuplicatePair.tenant_id == tenant_id,
                    *(
                        ()
                        if only is None
                        else (
                            or_(
                                LeadDuplicatePair.first_lead_id.in_(only),
                                LeadDuplicatePair.second_lead_id.in_(only),
                            ),
                        )
                    ),
                )
            )
        ).tuples()
        if key not in wanted
    ]
    if stale:
        await db.execute(
            delete(LeadDuplicatePair).where(
                LeadDuplicatePair.tenant_id == tenant_id,
                tuple_(LeadDuplicatePair.first_lead_id, LeadDuplicatePair.second_lead_id).in_(
                    stale
                ),
            )
        )
    for pair in kept:
        fields = {
            "score": pair.score,
            "band": pair.band,
            "reasons": list(pair.reasons),
            "against": list(pair.against),
            "computed_at": now,
        }
        await db.execute(
            insert(LeadDuplicatePair)
            .values(
                id=uuid4(),
                tenant_id=tenant_id,
                first_lead_id=pair.first,
                second_lead_id=pair.second,
                **fields,
            )
            .on_conflict_do_update(
                index_elements=["tenant_id", "first_lead_id", "second_lead_id"], set_=fields
            )
        )
    return {
        "pairs": len(kept),
        "by_band": dict(Counter(pair.band for pair in kept)),
        "removed": len(stale),
        "not_same_kept_out": len(found) - len(kept),
    }


async def run_scans(
    sessions: async_sessionmaker[AsyncSession], stop: asyncio.Event, *, first_delay: int = 300
) -> None:
    """Every six hours, every organisation with leads, one at a time."""
    with suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=first_delay)
    while not stop.is_set():
        try:
            async with sessions() as db:
                tenants = list((await db.scalars(select(Lead.tenant_id).distinct())).all())
            for tenant_id in tenants:
                if stop.is_set():
                    break
                async with sessions() as db, db.begin():
                    if await lock(db, tenant_id):
                        await scan(db, tenant_id, datetime.now(UTC))
        except Exception:  # noqa: BLE001 - the loop must survive a bad pass
            log.warning("lead desk duplicate scan failed")
        with suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=EVERY)
