"""Match verified mailbox replies to known sends without guessing from subjects.

Inputs must come from an authenticated provider read, not an unsigned webhook.
A callback may nudge synchronization; it cannot supply these facts itself.
Ambiguous references, different mailboxes/tenants and unrelated senders fail
closed. The caller persists provider-message id deduplication transactionally.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from uuid import UUID

from ac_platform.lead_desk.email.content import ContentError, address, message_id

_REF = re.compile(r"<[^<>\s]+>")


@dataclass(frozen=True, slots=True)
class KnownSend:
    tenant_id: UUID
    mailbox_id: UUID
    lead_id: UUID
    recipient: str = field(repr=False)
    internet_message_id: str


@dataclass(frozen=True, slots=True)
class Reply:
    tenant_id: UUID
    mailbox_id: UUID
    provider_id: str
    sender: str = field(repr=False)
    in_reply_to: str = ""
    references: str = ""


def match(reply: Reply, sent: list[KnownSend]) -> UUID | None:
    if not reply.provider_id or len(reply.provider_id) > 512:
        return None
    try:
        sender = address(reply.sender).casefold()
    except ContentError:
        return None
    raw = reply.in_reply_to + " " + reply.references
    if len(raw) > 8192 or any(c in raw for c in ("\r", "\n", "\x00")):
        return None
    references: set[str] = set()
    try:
        for found in _REF.findall(raw):
            references.add(message_id(found))
    except ContentError:
        return None
    leads = set()
    for item in sent:
        if item.tenant_id != reply.tenant_id or item.mailbox_id != reply.mailbox_id:
            continue
        if item.internet_message_id not in references:
            continue
        try:
            if address(item.recipient).casefold() != sender:
                continue
        except ContentError:
            continue
        leads.add(item.lead_id)
    return next(iter(leads)) if len(leads) == 1 else None
