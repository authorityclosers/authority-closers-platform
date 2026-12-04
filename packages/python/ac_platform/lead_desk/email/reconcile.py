"""Read-only Sent-folder reconciliation; absence never permits an automatic resend."""

from __future__ import annotations

from email.utils import getaddresses
from typing import cast
from urllib.parse import urlencode
from uuid import UUID

import httpx
from sqlalchemy import select

from ac_platform.lead_desk.email import providers, runner, service
from ac_platform.lead_desk.email.content import address
from ac_platform.lead_desk.email.models import EmailMessage
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.store import LeadDesk


async def reconcile(desk: LeadDesk, message_id: UUID, client: httpx.AsyncClient) -> EmailMessage:
    await service.allowed(desk)
    await service.lock(desk)
    row = await desk.db.scalar(
        select(EmailMessage)
        .where(
            EmailMessage.tenant_id == desk.tenant_id,
            EmailMessage.actor_id == desk.viewer.person_id,
            EmailMessage.id == message_id,
        )
        .with_for_update()
    )
    if row is None:
        raise DeskError(404, "This email isn't yours.")
    await desk._lead(row.lead_id, lock=True)
    if row.status != "uncertain":
        return row
    if row.campaign_id or row.mailbox_id is None:
        # Signed Resend events, not mailbox Sent folders, reconcile bulk mail.
        return row
    mb = await service.mailbox(desk, row.mailbox_id)
    cfg = providers.app(cast(providers.Provider, mb.provider))
    if cfg is None:
        raise providers.ProviderError("unavailable")
    adapter = providers.Mailbox(cfg, client)
    token = await runner.access(desk, mb, adapter)
    headers = {"Authorization": "Bearer " + token}
    found = None
    if cfg.provider == "microsoft":
        result = await adapter._request(
            "GET",
            providers.GRAPH
            + "/me/mailFolders/sentitems/messages?"
            + urlencode(
                {
                    "$filter": "internetMessageId eq '" + row.internet_id.replace("'", "''") + "'",
                    "$top": "2",
                    "$select": "id,internetMessageId,from,toRecipients",
                }
            ),
            headers=headers,
            expected_status=200,
        )
        entries = result.get("value")
        if isinstance(entries, list) and len(entries) == 1:
            item = entries[0]
            try:
                if (
                    item["internetMessageId"] == row.internet_id
                    and address(item["from"]["emailAddress"]["address"]).casefold()
                    == row.sender.casefold()
                    and [
                        address(to["emailAddress"]["address"]).casefold()
                        for to in item["toRecipients"]
                    ]
                    == [row.recipient.casefold()]
                ):
                    found = item["id"]
            except (ValueError, TypeError, KeyError):
                found = None
    else:
        result = await adapter._request(
            "GET",
            providers.GMAIL
            + "/messages?"
            + urlencode({"q": "in:sent rfc822msgid:" + row.internet_id, "maxResults": "2"}),
            headers=headers,
            expected_status=200,
        )
        entries = result.get("messages", [])
        if isinstance(entries, list) and len(entries) == 1 and isinstance(entries[0], dict):
            sid = entries[0].get("id")
            import re

            if isinstance(sid, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,512}", sid):
                item = await adapter._request(
                    "GET",
                    providers.GMAIL
                    + "/messages/"
                    + sid
                    + "?format=metadata&metadataHeaders=From&metadataHeaders=To"
                    "&metadataHeaders=Message-ID",
                    headers=headers,
                    expected_status=200,
                )
                try:
                    meta = {h["name"].casefold(): h["value"] for h in item["payload"]["headers"]}
                    senders, recipients = getaddresses([meta["from"]]), getaddresses([meta["to"]])
                    if (
                        meta["message-id"] == row.internet_id
                        and len(senders) == 1
                        and len(recipients) == 1
                        and address(senders[0][1]).casefold() == row.sender.casefold()
                        and address(recipients[0][1]).casefold() == row.recipient.casefold()
                    ):
                        found = sid
                except (ValueError, TypeError, KeyError):
                    found = None
    if isinstance(found, str) and 1 <= len(found) <= 512:
        row.provider_id = found
        service.transition(desk, row, "accepted")
        await runner._touch(desk, row, sent=True)
        await service.audit(
            desk, "reconciled", row.id, {"lead_id": str(row.lead_id), "evidence": "sent_folder"}
        )
    return row
