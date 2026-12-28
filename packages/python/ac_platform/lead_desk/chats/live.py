""" "Anything new?" for an open chat and the chats list: one tiny answer, so that a page can ask
every second instead of reading the whole chat every six.

``chat`` changes when one of the chat's newest messages came, went, changed, or got another
tick; ``list`` when a message came or went in any chat this person sees. ``ai``: an answer that
goes by itself is being written now. ``typing``: a teammate at the keys. WhatsApp never says
that a customer types, so nothing here does.

Everything is read by key: the chat's last messages and replies by their (organisation, lead)
index, the teammate from this organisation's one settings row.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Final
from uuid import UUID

from sqlalchemy import text

from ac_platform.identity.models import Person
from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.ai_replies import here
from ac_platform.lead_desk.store import LeadDesk, person_name

# As far up as a tick, a change or a reaction is seen at once; the page reads all of it anyway
# once a minute.
LOOK: Final[int] = 40
# An answer takes seconds. One that is still not there is not "typing" any more.
WRITES_FOR: Final[timedelta] = timedelta(seconds=90)
LIST_BACK: Final[timedelta] = timedelta(days=1)

_CHAT = """
    SELECT md5(string_agg(x.line, ',' ORDER BY x.created_at DESC, x.id DESC)) AS mark,
           (array_agg(x.id ORDER BY x.created_at DESC, x.id DESC)
              FILTER (WHERE x.kind <> 'reaction'))[1] AS last
    FROM (
      SELECT m.id, m.created_at, m.kind,
             concat_ws('|', m.id, m.status, m.status_at, m.error_code,
                       md5(COALESCE(m.body, '')), {media}, m.erased_at) AS line
      FROM {table} m
      WHERE m.tenant_id = :tenant AND m.lead_id = :lead{only}
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT :look
    ) x
"""
_WHATSAPP = _CHAT.format(
    table="lead_desk_whatsapp_messages", media="md5(COALESCE(m.media::text, ''))", only=""
)
_SOCIAL = _CHAT.format(
    table="lead_desk_social_messages", media="m.reply_state", only=" AND m.channel = :channel"
)
_WRITING = """
    SELECT 1 FROM lead_desk_ai_replies r
    WHERE r.tenant_id = :tenant AND r.lead_id = :lead AND r.channel = :channel
      AND r.mode = 'auto' AND r.outcome = 'queued' AND r.created_at >= :since
    LIMIT 1
"""
_MINE = f""" AND m.lead_id IN (
        SELECT l.id FROM lead_desk_leads l
        WHERE l.tenant_id = :tenant AND l.owner_person_id = :me
          AND {purposes.open_sql("l", person=":me_text")})"""  # noqa: S608 - fixed words
_LIST = """
    SELECT (SELECT MAX(m.created_at) FROM lead_desk_whatsapp_messages m
            WHERE m.tenant_id = :tenant AND m.created_at >= :since{mine}) AS whatsapp,
           (SELECT MAX(m.created_at) FROM lead_desk_social_messages m
            WHERE m.tenant_id = :tenant AND m.created_at >= :since{mine}) AS social
"""


@dataclass(frozen=True, slots=True)
class News:
    chat: str | None = None
    last: UUID | None = None  # the chat's newest message, for a page that has just opened
    ai: bool = False
    typing: str | None = None
    list: str | None = None

    @property
    def mark(self) -> str:
        """All of it in one short word: the same one means nothing is new."""
        whole = "|".join(
            str(part or "") for part in (self.chat, self.ai, self.typing, self.list, self.last)
        )
        return hashlib.sha256(whole.encode()).hexdigest()[:16]


async def news(
    desk: LeadDesk, *, lead_id: UUID | None, channel: str | None, with_list: bool
) -> News:
    chat: dict[str, Any] = {}
    if lead_id is not None and channel is not None:
        await desk._lead(lead_id)  # their own leads for a seller; 404 otherwise
        keys = {"tenant": desk.tenant_id, "lead": lead_id}
        row = (
            await desk.db.execute(
                text(_WHATSAPP if channel == "whatsapp" else _SOCIAL),
                {
                    **keys,
                    "look": LOOK,
                    **({} if channel == "whatsapp" else {"channel": channel}),
                },
            )
        ).one()
        writes = await desk.db.scalar(
            text(_WRITING), {**keys, "channel": channel, "since": desk.now - WRITES_FOR}
        )
        chat = {
            "chat": row.mark or "-",
            "last": row.last,
            "ai": writes is not None,
            "typing": await _teammate(desk, lead_id, channel),
        }
    return News(**chat, list=await _list(desk) if with_list else None)


async def _teammate(desk: LeadDesk, lead_id: UUID, channel: str) -> str | None:
    signs = await desk.db.scalar(
        text(
            "SELECT s.config -> CAST(:key AS text) FROM lead_desk_settings s WHERE s.tenant_id = :t"
        ),
        {"key": here.KEY, "t": desk.tenant_id},
    )
    who = here.types_now(
        here.read({here.KEY: signs}), lead_id, channel, desk.now, but=desk.viewer.person_id
    )
    person = await desk.db.get(Person, who) if who is not None else None
    return person_name(person) if person is not None else None


async def _list(desk: LeadDesk) -> str:
    own = not desk.viewer.can_manage
    params: dict[str, Any] = {"tenant": desk.tenant_id, "since": desk.now - LIST_BACK}
    if own:
        params["me"] = desk.viewer.person_id
        params["me_text"] = str(desk.viewer.person_id)
    row = (await desk.db.execute(text(_LIST.format(mine=_MINE if own else "")), params)).one()
    return hashlib.sha256(f"{row.whatsapp}|{row.social}".encode()).hexdigest()[:12]
