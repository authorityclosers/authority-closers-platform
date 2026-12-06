"""Bounded provider-authenticated inbox synchronization with transactional cursor/dedupe.

Only headers and a safe text preview are retained. A provider page cannot change
the endpoint to which credentials are sent. An unrelated subject never links a lead.
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID, uuid4

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ac_platform.lead_desk.email import providers, recovery, runner, service, threading
from ac_platform.lead_desk.email.content import Rendered, address
from ac_platform.lead_desk.email.models import EmailMailbox, EmailMessage
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadTouch
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.tenancy.models import Membership


@dataclass(frozen=True)
class Item:
    id: str
    sender: str = field(repr=False)
    internet_id: str
    subject: str = field(repr=False)
    preview: str = field(repr=False)
    at: datetime
    in_reply_to: str = ""
    references: str = ""


@dataclass(frozen=True)
class Page:
    items: tuple[Item, ...]
    cursor: str | None


def parse_item(raw: dict[str, Any], *, google: bool) -> Item | None:
    try:
        headers = (
            raw.get("payload", {}).get("headers", [])
            if google
            else raw.get("internetMessageHeaders", [])
        )
        found = {str(h["name"]).casefold(): str(h["value"]) for h in headers}
        sender = found.get("from", "") if google else raw["from"]["emailAddress"]["address"]
        if google:
            # Gmail's metadata From may contain a display name. Parse exactly one address.
            from email.utils import getaddresses

            addresses = getaddresses([sender])
            if len(addresses) != 1:
                return None
            sender = addresses[0][1]
        sender = address(sender)
        provider_id = raw["id"]
        if not isinstance(provider_id, str) or not 1 <= len(provider_id) <= 512:
            return None
        at = (
            datetime.fromtimestamp(int(raw["internalDate"]) / 1000, UTC)
            if google
            else datetime.fromisoformat(raw["receivedDateTime"].replace("Z", "+00:00"))
        )
        if at.tzinfo is None:
            return None
        return Item(
            provider_id,
            sender,
            found.get("message-id", "") if google else str(raw.get("internetMessageId", "")),
            str(
                found.get("subject", "Email reply") if google else raw.get("subject", "Email reply")
            )[:256],
            str(raw.get("snippet", "") if google else raw.get("bodyPreview", ""))[:4000],
            at,
            found.get("in-reply-to", ""),
            found.get("references", ""),
        )
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
        return None


async def page(
    adapter: providers.Mailbox, token: str, *, since: datetime, until: datetime, cursor: str | None
) -> Page:
    headers = {"Authorization": "Bearer " + token}
    google = adapter.cfg.provider == "google"
    items: list[Item] = []
    next_cursor = None
    if google:
        query: dict[str, str] = {
            "maxResults": "10",
            "q": f"in:inbox after:{int(since.timestamp())} before:{int(until.timestamp()) + 1}",
        }
        if cursor:
            if len(cursor) > 4096:
                raise providers.ProviderError("invalid_response")
            query["pageToken"] = cursor
        result = await adapter._request(
            "GET",
            providers.GMAIL + "/messages?" + urlencode(query),
            headers=headers,
            expected_status=200,
        )
        entries = result.get("messages", [])
        if not isinstance(entries, list) or len(entries) > 10:
            raise providers.ProviderError("invalid_response")
        for entry in entries:
            sid = entry.get("id") if isinstance(entry, dict) else None
            if not isinstance(sid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,512}", sid):
                raise providers.ProviderError("invalid_response")
            raw = await adapter._request(
                "GET",
                providers.GMAIL
                + "/messages/"
                + sid
                + "?format=metadata&metadataHeaders=From&metadataHeaders=Subject"
                "&metadataHeaders=Message-ID&metadataHeaders=In-Reply-To&metadataHeaders=References",
                headers=headers,
                expected_status=200,
            )
            item = parse_item(raw, google=True)
            if item is not None:
                items.append(item)
        next_cursor = result.get("nextPageToken")
    else:
        query = {
            "$top": "50",
            "$select": (
                "id,from,subject,receivedDateTime,internetMessageId,"
                "internetMessageHeaders,bodyPreview"
            ),
            "$filter": (
                f"receivedDateTime ge {since.isoformat()} "
                f"and receivedDateTime le {until.isoformat()}"
            ),
            "$orderby": "receivedDateTime asc",
        }
        if cursor:
            kind, _, value = cursor.partition(":")
            if kind not in {"$skiptoken", "$skip"} or not value or len(value) > 4096:
                raise providers.ProviderError("invalid_response")
            query[kind] = value
        endpoint = providers.GRAPH + "/me/mailFolders/inbox/messages"
        result = await adapter._request(
            "GET", endpoint + "?" + urlencode(query), headers=headers, expected_status=200
        )
        entries = result.get("value", [])
        if not isinstance(entries, list) or len(entries) > 50:
            raise providers.ProviderError("invalid_response")
        for raw in entries:
            if isinstance(raw, dict):
                item = parse_item(raw, google=False)
                if item is not None:
                    items.append(item)
        next_link = result.get("@odata.nextLink")
        if next_link is not None:
            parsed = urlsplit(next_link) if isinstance(next_link, str) else urlsplit("")
            if (
                parsed.scheme != "https"
                or parsed.netloc != "graph.microsoft.com"
                or parsed.path != "/v1.0/me/mailFolders/inbox/messages"
                or parsed.fragment
            ):
                raise providers.ProviderError("invalid_response")
            params = parse_qs(parsed.query)
            keys = [k for k in ("$skiptoken", "$skip") if k in params]
            if len(keys) != 1 or len(params[keys[0]]) != 1:
                raise providers.ProviderError("invalid_response")
            next_cursor = keys[0] + ":" + params[keys[0]][0]
    if next_cursor is not None and (not isinstance(next_cursor, str) or len(next_cursor) > 4110):
        raise providers.ProviderError("invalid_response")
    return Page(tuple(items), next_cursor)


async def sync_one(
    sessions: async_sessionmaker[AsyncSession],
    mailbox_id: UUID,
    client: httpx.AsyncClient,
    *,
    now: datetime,
    external_side_effects_hold: bool = True,
) -> int:
    if external_side_effects_hold:
        return 0
    async with sessions() as db, db.begin():
        initial = await db.get(EmailMailbox, mailbox_id)
        if initial is None:
            return 0
        role = await db.scalar(
            select(Membership.role).where(
                Membership.tenant_id == initial.tenant_id,
                Membership.person_id == initial.person_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
        desk = LeadDesk(
            db, Viewer(initial.person_id, initial.tenant_id, role or "", "Email sync"), now=now
        )
        await service.allowed(desk)
        try:
            await recovery.generation(db)
        except DeskError:
            return 0
        await service.lock(desk)
        mb = await service.mailbox(desk, mailbox_id)
        cfg = providers.app(cast(providers.Provider, mb.provider))
        if cfg is None:
            return 0
        mb.updated_at = (
            now  # Attempt time rotates failed accounts without claiming a successful sync.
        )
        adapter = providers.Mailbox(cfg, client)
        try:
            token = await runner.access(desk, mb, adapter)
            until = mb.sync_until or now
            since = (mb.sync_at or mb.created_at) - timedelta(minutes=5)
            result = await page(adapter, token, since=since, until=until, cursor=mb.sync_cursor)
        except providers.ProviderError as error:
            if error.code == "reconnect":
                mb.status = "reconnect"
            return 0
        references: set[str] = set()
        for item in result.items:
            raw_refs = item.in_reply_to + " " + item.references
            if len(raw_refs) <= 8192:
                references.update(
                    value for value in re.findall(r"<[^<>\s]+>", raw_refs) if len(value) <= 250
                )
        if len(references) > 2000:
            raise providers.ProviderError("invalid_response")
        known = list(
            await db.scalars(
                select(EmailMessage).where(
                    EmailMessage.tenant_id == mb.tenant_id,
                    EmailMessage.mailbox_id == mb.id,
                    EmailMessage.direction == "outbound",
                    EmailMessage.internet_id.in_(references),
                    EmailMessage.status.in_(("accepted", "uncertain", "delivered", "replied")),
                )
            )
        )
        sends = [
            threading.KnownSend(row.tenant_id, mb.id, row.lead_id, row.recipient, row.internet_id)
            for row in known
        ]
        added = 0
        for item in result.items:
            if item.at > until or item.at < since:
                continue
            lead_id = threading.match(
                threading.Reply(
                    mb.tenant_id, mb.id, item.id, item.sender, item.in_reply_to, item.references
                ),
                sends,
            )
            if lead_id is None:
                continue
            old = await db.scalar(
                select(EmailMessage.id).where(
                    EmailMessage.tenant_id == mb.tenant_id,
                    EmailMessage.mailbox_id == mb.id,
                    EmailMessage.provider_id == item.id,
                    EmailMessage.direction == "inbound",
                )
            )
            if old is not None:
                continue
            # Incoming words are literal text, never a merge template. Preserve
            # braces and markup as text rather than expanding or dropping a reply.
            title = re.sub(r"[\x00-\x1f\x7f]", " ", item.subject).strip() or "Email reply"
            safe = Rendered(title[:256], "<p>" + html.escape(item.preview) + "</p>", item.preview)
            row = EmailMessage(
                id=uuid4(),
                tenant_id=mb.tenant_id,
                lead_id=lead_id,
                actor_id=mb.person_id,
                command_id=uuid4(),
                request_hash=service.digest(item.id),
                mailbox_id=mb.id,
                mailbox_generation=mb.generation,
                direction="inbound",
                status="received",
                sender=item.sender,
                recipient=mb.address or "",
                subject=safe.subject,
                body=safe.html,
                text_body=safe.text,
                internet_id=item.internet_id[:250],
                provider_id=item.id,
                created_at=item.at,
                updated_at=now,
            )
            db.add(row)
            await db.flush()
            service.transition(desk, row, "received")
            lead = await desk.db.scalar(
                select(Lead)
                .where(Lead.id == lead_id, Lead.tenant_id == mb.tenant_id)
                .with_for_update()
            )
            if lead is not None:
                desk._event(
                    lead,
                    "email",
                    {"channel": "email", "direction": "inbound", "email_id": str(row.id)},
                    actor=None,
                    at=item.at,
                )
            for original in known:
                if (
                    original.lead_id == lead_id
                    and original.internet_id in item.in_reply_to + " " + item.references
                ):
                    if original.status != "replied":
                        service.transition(desk, original, "replied")
                    touch = (
                        await db.get(LeadTouch, original.touch_id) if original.touch_id else None
                    )
                    if touch is not None and touch.replied_at is None:
                        touch.replied_at, touch.reply_ref = item.at, {"email_id": str(row.id)}
            added += 1
        mb.sync_cursor = result.cursor
        mb.sync_until = until if result.cursor else None
        if result.cursor is None:
            mb.sync_at = until
        return added
