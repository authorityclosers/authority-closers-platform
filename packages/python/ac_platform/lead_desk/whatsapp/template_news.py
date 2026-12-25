"""WhatsApp decided about a message template: the workspace's owners and admins hear it in
the bell, whether Meta's notice brought it or our own look at Meta did.

Told once per change, and only what matters to them: approved, refused, rested or stopped,
and an enquiry message that Meta now counts (and charges) as an offer.
"""

from __future__ import annotations

from datetime import datetime
from typing import Final
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.models import LeadWhatsAppTemplate
from ac_platform.lead_desk.whatsapp import template_rules as rules
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership

# The bell knows the line by its key; the stored kind is one the table has (no migration).
KIND: Final = "whatsapp_template"
STORED_KIND: Final = "invite_received"
DEDUPE: Final = "whatsapp-template:"
HREF: Final = "/settings/apps/whatsapp/templates"
HEAR: Final = ("owner", "admin")


def readable(name: str) -> str:
    """ "visit_reminder" as people read it: "Visit reminder"."""
    words = name.replace("_", " ").strip()
    return words[:1].upper() + words[1:60]


def news(
    before: str, status: str, name: str, *, kind_before: str = "", kind: str = ""
) -> tuple[str, str] | None:
    """The line for one change, or None when there is nothing to tell."""
    was, now = rules.standing(before), rules.standing(status)
    title = readable(name)
    if was != now:
        if now == "APPROVED":
            return f"WhatsApp approved “{title}”", (
                "It can be sent again." if was in ("PAUSED", "DISABLED") else "You can use it now."
            )
        if now == "REJECTED":
            return f"WhatsApp refused “{title}”", "Open it to see why and fix it."
        if now == "PAUSED":
            return f"WhatsApp is resting “{title}”", "Too many people blocked or ignored it."
        if now == "DISABLED":
            return f"WhatsApp stopped “{title}”", "It can't be sent any more. Write a new one."
    if kind_before == "UTILITY" and kind == "MARKETING":
        return f"“{title}” now counts as an offer", "WhatsApp decided this. It costs more to send."
    return None


async def tell(
    db: AsyncSession,
    template: LeadWhatsAppTemplate,
    *,
    before: str,
    kind_before: str,
    now: datetime,
) -> None:
    """Put the line in the bell of everyone who looks after the workspace's messages."""
    line = news(
        before,
        template.status,
        template.name,
        kind_before=kind_before,
        kind=template.category,
    )
    if line is None:
        return
    people = (
        await db.scalars(
            select(Membership.person_id)
            .where(
                Membership.tenant_id == template.tenant_id,
                Membership.role.in_(HEAR),
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
            .distinct()
        )
    ).all()
    for person in people:
        db.add(
            Notification(
                id=uuid4(),
                person_id=person,
                tenant_id=template.tenant_id,
                kind=STORED_KIND,
                dedupe_key=f"{DEDUPE}{uuid4()}",
                title=line[0][:200],
                body=line[1],
                href=HREF,
                urgent=False,
                created_at=now,
            )
        )
