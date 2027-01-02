"""Account contacts are excluded from conversion delivery, including queued events."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from contextlib import suppress
from typing import Any

from sqlalchemy import String, Uuid, bindparam, text
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.identity.services import normalize_email
from ac_platform.lead_desk.journey.providers import hashed_e164, hashed_email, hashed_phone
from ac_platform.lead_desk.list_tools import contact_numbers
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.telephony import policy

HAS_ACCOUNT = "has_account"

# Return one bit. Never bring another workspace's contacts or membership into the
# worker. An accepted company address can outlive a change of sign-in address.
# For older profile numbers, use capture.normalise_phone's national-number rules.
# Compare both wire formats (digits and E.164) against frozen event bodies.
_ACCOUNT = text(
    """
    WITH addresses AS (
        SELECT email FROM persons
        UNION ALL SELECT email FROM person_emails
        UNION ALL SELECT email FROM provider_identities
        UNION ALL
        SELECT i.email_normalized FROM organisation_invites i
        JOIN memberships m ON m.tenant_id = i.tenant_id AND m.person_id = i.accepted_person_id
        WHERE i.tenant_id = :tenant AND i.status = 'accepted'
    ), numbers AS (
        SELECT trim(whatsapp_number) AS raw,
               regexp_replace(whatsapp_number, '[^0-9]', '', 'g') AS digits
        FROM persons WHERE whatsapp_number IS NOT NULL
    ), phones AS (
        SELECT phone_number_e164 AS phone FROM sales_xray_profiles
        WHERE phone_number_e164 IS NOT NULL
        UNION ALL
        SELECT '+' || CASE
            WHEN raw LIKE '+%' THEN digits
            WHEN length(digits) = 10 THEN :country || digits
            WHEN digits LIKE '00%' THEN substr(digits, 3)
            WHEN length(digits) = 11 AND digits LIKE '0%' THEN :country || substr(digits, 2)
            WHEN length(digits) = 11 AND digits LIKE '1%' AND :country = '91'
                THEN :country || digits
            ELSE digits END
        FROM numbers
    )
    SELECT EXISTS (
        SELECT 1 FROM memberships WHERE tenant_id = :tenant AND person_id = :lead
        UNION ALL
        SELECT 1 FROM addresses WHERE lower(trim(email)) IN :emails
            OR (:frozen AND
                encode(sha256(convert_to(lower(trim(email)), 'UTF8')), 'hex') IN :hashes)
        UNION ALL
        SELECT 1 FROM phones WHERE phone IN :phones
            OR (:frozen AND (
                encode(sha256(convert_to(phone, 'UTF8')), 'hex') IN :hashes
                OR encode(sha256(convert_to(substr(phone, 2), 'UTF8')), 'hex') IN :hashes
            ))
    )
    """
).bindparams(
    bindparam("tenant", type_=Uuid()),
    bindparam("lead", type_=Uuid()),
    bindparam("emails", expanding=True, type_=String()),
    bindparam("phones", expanding=True, type_=String()),
    bindparam("hashes", expanding=True, type_=String()),
)


async def has_account(
    db: AsyncSession, lead: Lead, payload: Mapping[str, Any], config: Mapping[str, Any]
) -> bool:
    """Run immediately before each send. The seller assigned to a lead is not its recipient."""
    country = str(config.get("default_country") or "91")
    phones = contact_numbers(lead.phone, lead.payload or {}, default_country=country)
    emails: set[str] = set()
    if lead.email and "@" in lead.email:
        emails.add(lead.email.strip().lower())
        with suppress(ValueError):
            emails.add(normalize_email(lead.email).casefold())
    # A waiting event can still refer to a previous address or number. Read
    # complete digest values regardless of the provider's choice of field names.
    hashes = set(re.findall(r'"([a-f0-9]{64})"', json.dumps(payload)))
    for mobile in policy.read(config).mobiles.values():
        if mobile in phones or hashed_phone(mobile) in hashes or hashed_e164(mobile) in hashes:
            return True
    # The current contacts are already checked in full. In the usual case
    # there is no previous contact to compare and no need to hash the directory.
    hashes.difference_update(hashed_email(value) for value in emails)
    hashes.difference_update(hashed_phone(value) for value in phones)
    hashes.difference_update(hashed_e164(value) for value in phones)
    return bool(
        await db.scalar(
            _ACCOUNT,
            {
                "tenant": lead.tenant_id,
                "lead": lead.id,
                "country": country,
                "emails": sorted(emails),
                "phones": phones,
                "frozen": bool(hashes),
                "hashes": sorted(hashes),
            },
        )
    )
