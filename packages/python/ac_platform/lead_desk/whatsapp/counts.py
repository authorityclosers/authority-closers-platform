"""Which of the WhatsApp messages that come in count as a message of theirs: one place says it
for the 24 hours, the list, the turn, the AI and every notice.

What only came in carries a mark in ``media`` (``cloud.ASIDE``). An edit whose message isn't
here, a new number, something Meta doesn't name: it opens no 24 hours, keeps nobody waiting,
rings nobody and isn't unread. An order and a form's answers are messages of theirs like any
other, for a person only. Meta opens the 24 hours "when a WhatsApp user messages you" and names
no kind; both come as messages of theirs through the same webhook:
https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-messages/
https://developers.facebook.com/docs/whatsapp/flows/guides/receiveflowresponse/

A message they took back did open the 24 hours; it asks nothing any more. An edit of a message
that is here leaves it where it stands: the same message.
"""

from __future__ import annotations

from typing import Final

from sqlalchemy import ColumnElement, and_, func

from ac_platform.lead_desk.models import LeadWhatsAppMessage
from ac_platform.lead_desk.whatsapp import cloud

SILENT: Final[tuple[str, ...]] = (cloud.EDITED, cloud.NEW_NUMBER, cloud.UNSHOWN)
_SILENT: Final = ", ".join(f"'{mark}'" for mark in SILENT)


def came(m: str) -> str:
    """SQL: message ``m`` is one of theirs, whether or not they took it back."""
    return f"COALESCE({m}.media ->> 'aside', '') NOT IN ({_SILENT})"


def asks(m: str) -> str:
    """SQL: message ``m`` is one of theirs and still stands: it can wait for an answer."""
    return f"({came(m)} AND {m}.media ->> 'deleted' IS NULL)"


def for_ai(m: str) -> str:
    """SQL: message ``m`` may be answered by the AI. Never an order or a form's answers, nor
    somebody whose number WhatsApp hides: nothing can go to them from here."""
    return (
        f"({m}.media ->> 'aside' IS NULL AND {m}.media ->> 'deleted' IS NULL"
        f" AND LEFT({m}.wa_id, 1) <> '0')"
    )


def message_came() -> ColumnElement[bool]:
    """``came`` for a query on ``LeadWhatsAppMessage``."""
    return func.coalesce(LeadWhatsAppMessage.media[cloud.ASIDE].as_string(), "").not_in(SILENT)


def message_asks() -> ColumnElement[bool]:
    """``asks`` for a query on ``LeadWhatsAppMessage``."""
    return and_(message_came(), LeadWhatsAppMessage.media["deleted"].as_string().is_(None))
