"""A person sends the answer that stands ready with one tap: the usual send, with every check it
has (the 24 hours, a stop, the monthly limit), and one id for one question, so that a second tap
or a second person gets the first message back and never sends another. Only one that surely
never left may be tried again."""

from __future__ import annotations

from datetime import datetime
from typing import Final
from uuid import UUID, uuid5

from sqlalchemy import select

from ac_platform.lead_desk.ai_replies import brain, service
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.social import graph
from ac_platform.lead_desk.social import inbox as social
from ac_platform.lead_desk.social import runner as social_runner
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.lead_desk.whatsapp import cloud, counts
from ac_platform.lead_desk.whatsapp import inbox as whatsapp

TRIES: Final = 5


def command_for(message_id: UUID, turn: int = 0, again: datetime | None = None) -> UUID:
    """``again``: when they changed that message, which then asks something new."""
    name = f"ready-answer:{again.isoformat()}" if again is not None else "ready-answer"
    return uuid5(message_id, f"{name}-{turn}" if turn else name)


def _refused(message: LeadWhatsAppMessage | LeadSocialMessage) -> bool:
    return message.status == "failed" and message.error_code != brain.INTERRUPTED


async def _command(desk: LeadDesk, channel: str, message_id: UUID) -> UUID:
    """The id of this question's send: the next one only after a try that never left."""
    asked = await desk.db.get(LeadWhatsAppMessage, message_id) if channel == "whatsapp" else None
    again = counts.again_at(asked) if asked is not None else None
    for turn in range(TRIES):
        command_id = command_for(message_id, turn, again)
        earlier: LeadWhatsAppMessage | LeadSocialMessage | None
        if channel == "whatsapp":
            data = await desk.db.scalar(
                select(LeadEvent.data).where(
                    LeadEvent.tenant_id == desk.tenant_id, LeadEvent.command_id == command_id
                )
            )
            sent = (data or {}).get("message_id")
            earlier = await desk.db.get(LeadWhatsAppMessage, UUID(str(sent))) if sent else None
        else:
            earlier = await desk.db.get(LeadSocialMessage, command_id)
        if earlier is None or not _refused(earlier):
            return command_id
    raise DeskError(409, "It didn't go several times. Open the chat to see why.")


async def send_ready(
    desk: LeadDesk, lead: Lead, channel: str, turn: brain.Turn, *, read: str | None = None
) -> str | None:
    """``read``: the words the person saw; nobody sends others than those. The answer is why it
    didn't go, when WhatsApp or the monthly limit refused it."""
    ready = await service.ready_now(desk.db, lead, channel, turn, now=desk.now)
    if ready is None:
        raise DeskError(409, "There is no answer ready any more. Open the chat.")
    if read is not None and read.strip() != ready.text.strip():
        raise DeskError(409, "The ready answer is a new one. Read it first.")
    if not ready.alone:
        # A file or a link goes with it: it is seen and sent in the chat.
        raise DeskError(409, "Open the chat and read the answer first.")
    command_id = await _command(desk, channel, ready.message_id)
    if channel == "whatsapp":
        cfg = cloud.config()
        if cfg is None:
            raise DeskError(409, "WhatsApp isn't switched on here yet.")
        sent = await whatsapp.send(
            desk,
            cfg,
            cloud.Cloud(cfg),
            lead.id,
            command_id=command_id,
            number_id=None,
            body=ready.text,
            template=None,
            language=None,
            values=[],
            seen_id=turn.newest_id,
        )
        await desk.db.flush()
        return (sent.error_title or "It didn't go. Try again.") if _refused(sent) else None
    meta = graph.config()
    if meta is None:
        raise DeskError(409, "Messages from Facebook aren't switched on here yet.")
    message = await social.send(
        desk,
        meta,
        graph.Graph(meta),
        lead.id,
        command_id=command_id,
        channel=channel,
        account_id=None,
        body=ready.text,
        queue=True,
        seen_id=turn.newest_id,
    )
    if message.status == "queued":
        social_runner.wake()
    await desk.db.flush()
    return None
