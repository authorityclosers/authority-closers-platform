"""Resend/Svix raw-body HMAC verification and monotonic delivery updates.

Protocol: https://resend.com/docs/webhooks/verify-webhooks-requests and
https://www.svix.com/guides/receiving/receive-webhooks-with-javascript-express/
No dependency or endpoint-supplied secret; the operator provisions the signing key.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
from contextlib import suppress
from datetime import datetime
from email.utils import getaddresses
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk.email import service
from ac_platform.lead_desk.email.content import ContentError, address, message_id
from ac_platform.lead_desk.email.models import EmailMessage, EmailWebhook
from ac_platform.lead_desk.models import Lead, LeadTouch
from ac_platform.lead_desk.store import LeadDesk, Viewer


class InvalidWebhook(ValueError):
    pass


def verify(raw: bytes, headers: Any, *, now: datetime) -> tuple[str, dict[str, Any]]:
    secret = os.environ.get("AC_EMAIL_RESEND_WEBHOOK_SECRET", "")
    sid, timestamp, signature = (
        headers.get(name, "") for name in ("svix-id", "svix-timestamp", "svix-signature")
    )
    if (
        not secret.startswith("whsec_")
        or not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", sid)
        or not re.fullmatch(r"[0-9]{1,12}", timestamp)
        or len(signature) > 4096
        or len(raw) > 65536
    ):
        raise InvalidWebhook("Invalid email webhook.")
    if abs(int(timestamp) - now.timestamp()) > 300:
        raise InvalidWebhook("Invalid email webhook.")
    try:
        key = base64.b64decode(secret[6:], validate=True)
        if len(key) < 16:
            raise ValueError
        expected = base64.b64encode(
            hmac.new(
                key, sid.encode() + b"." + timestamp.encode() + b"." + raw, hashlib.sha256
            ).digest()
        ).decode()
        if not any(
            hmac.compare_digest(expected, part[3:])
            for part in signature.split()
            if part.startswith("v1,")
        ):
            raise ValueError
        body = json.loads(raw)
        if not isinstance(body, dict):
            raise ValueError
    except (ValueError, UnicodeError):
        raise InvalidWebhook("Invalid email webhook.") from None
    return service.digest(sid), body


async def apply(
    sessions: async_sessionmaker[AsyncSession],
    event_id: str,
    body: dict[str, Any],
    *,
    now: datetime,
) -> bool:
    kind = body.get("type")
    if kind not in {
        "email.sent",
        "email.delivered",
        "email.bounced",
        "email.complained",
        "email.failed",
        "email.suppressed",
    }:
        return False
    data = body.get("data")
    if not isinstance(data, dict) or not isinstance(data.get("email_id"), str):
        raise InvalidWebhook("Invalid email webhook.")
    async with sessions() as db, db.begin():
        tags = data.get("tags")
        if not isinstance(tags, dict):
            return False
        try:
            row = await db.scalar(
                select(EmailMessage).where(
                    EmailMessage.id == UUID(tags.get("sx_email_id", "")),
                    EmailMessage.tenant_id == UUID(tags.get("sx_tenant_id", "")),
                    EmailMessage.campaign_id.is_not(None),
                    EmailMessage.direction == "outbound",
                )
            )
            senders = getaddresses([data.get("from", "")])
            recipients = data.get("to", [])
            if (
                row is None
                or len(senders) != 1
                or not isinstance(recipients, list)
                or len(recipients) != 1
                or address(senders[0][1]).casefold() != row.sender.casefold()
                or address(recipients[0]).casefold() != row.recipient.casefold()
            ):
                return False
        except (ValueError, TypeError, AttributeError):
            raise InvalidWebhook("Invalid email webhook.") from None
        desk = LeadDesk(db, Viewer(row.actor_id, row.tenant_id, "", "Email delivery"), now=now)
        await service.lock(desk)
        await db.refresh(row, with_for_update=True)
        if row.attempted_at is None or (row.provider_id and row.provider_id != data["email_id"]):
            return False
        if await db.get(EmailWebhook, event_id) is not None:
            return False
        db.add(
            EmailWebhook(
                digest=event_id, tenant_id=row.tenant_id, message_id=row.id, kind=kind, at=now
            )
        )
        row.provider_id = data["email_id"]
        with suppress(ContentError, TypeError, AttributeError):
            row.internet_id = message_id(data.get("message_id", row.internet_id))
        bad = kind not in {"email.sent", "email.delivered"}
        if bad:
            sub = await service.subscription(desk, row.recipient)
            sub.suppressed_at = sub.suppressed_at or now
        if bad and row.status != "bounced":
            service.transition(desk, row, "bounced", "provider_" + kind.partition(".")[2])
        elif not bad and row.status in {"accepted", "dispatching", "uncertain"}:
            service.transition(desk, row, "delivered" if kind == "email.delivered" else "accepted")
        touch = await db.get(LeadTouch, row.touch_id) if row.touch_id else None
        if touch is not None:
            # A bounce remains counted (it was sent), preventing repeated attempts.
            touch.error_code = row.error_code
            if touch.status in {"queued", "sent", "expired"}:
                touch.status = "delivered" if kind == "email.delivered" else "sent"
                touch.expires_at, touch.status_at = None, now
            lead = await db.scalar(
                select(Lead)
                .where(Lead.id == row.lead_id, Lead.tenant_id == row.tenant_id)
                .with_for_update()
            )
            if lead is not None:
                if touch.event_id is None:
                    event = desk._event(
                        lead, "email", {"email_id": str(row.id), "status": row.status}, actor=None
                    )
                    touch.event_id = event.id
                from ac_platform.lead_desk import outreach

                await outreach._after_write(desk, lead, touch, sender=None)
        return True
