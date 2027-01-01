"""Sales and the lists beside it, for Leads and Home (26 Dec 2026, purposes.py): how many are
in each, and for the lists that are not sales the two things that ask for work today: who
waits for an answer, and whose follow-up is late. The only numbers of those lists that Home
shows. A company whose lists are all Sales has none of it. Reads only."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Final

from sqlalchemy import and_, func, literal, select, union

from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.contracts import ListLine
from ac_platform.lead_desk.history import worked
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.models import Lead, LeadSocialMessage, LeadWhatsAppMessage
from ac_platform.lead_desk.vocabulary import OPEN_STAGES

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

SALES_NAME: Final = "Sales"
# How far back a message still asks for an answer, and how many chats are looked at.
CHAT_DAYS: Final = 30
CHATS: Final = 500


async def lines(desk: LeadDesk) -> tuple[ListLine, ...]:
    """Sales, then each other list this person may open, in the company's order."""
    names = await desk._list_names()
    config = (await desk.settings())[1]
    viewer = desk.viewer
    mine = {
        key: item
        for key, item in names.items()
        if purposes.may_open(config, key, manages=viewer.can_manage, person_id=viewer.person_id)
    }
    if not mine:
        return ()
    real = await desk.no_tests()
    key_of = func.coalesce(Lead.pipeline_key, journeys.MAIN_PIPELINE)
    leads: dict[str, int] = {}
    late: dict[str, int] = {}
    for key, count, behind in (
        await desk.db.execute(
            select(
                key_of,
                func.count(),
                func.count().filter(
                    Lead.stage.in_(OPEN_STAGES),
                    Lead.owner_person_id.is_not(None),
                    Lead.next_action_at < desk.now,
                ),
            )
            .where(desk._seen(), worked(), *real)
            .group_by(Lead.pipeline_key)
        )
    ).all():
        leads[key] = leads.get(key, 0) + int(count)
        late[key] = late.get(key, 0) + int(behind)
    waiting = await _waiting(desk, tuple(mine), real)
    return (
        ListLine(
            key=None,
            name=SALES_NAME,
            purpose=purposes.SALES,
            word=purposes.WORDS[purposes.SALES],
            leads=sum(count for key, count in leads.items() if key not in names),
        ),
        *(
            ListLine(
                key=key,
                name=item.name,
                purpose=item.purpose,
                word=item.word,
                leads=leads.get(key, 0),
                waiting=waiting.get(key, 0),
                late=late.get(key, 0),
            )
            for key, item in mine.items()
        ),
    )


async def _waiting(
    desk: LeadDesk, keys: tuple[str, ...], real: tuple[object, ...]
) -> dict[str, int]:
    """In each of these lists, the chats a person should answer, by the rule the Chats page
    goes by (chats/waiting.py)."""
    from ac_platform.lead_desk.chats import waiting

    since = desk.now - timedelta(days=CHAT_DAYS)
    here = and_(desk._seen(), worked(), Lead.pipeline_key.in_(keys), *real)  # type: ignore[arg-type]
    whatsapp = (
        select(Lead.id, Lead.pipeline_key, literal("whatsapp").label("channel"))
        .join(
            LeadWhatsAppMessage,
            and_(
                LeadWhatsAppMessage.tenant_id == Lead.tenant_id,
                LeadWhatsAppMessage.lead_id == Lead.id,
            ),
        )
        .where(here, LeadWhatsAppMessage.direction == "in", LeadWhatsAppMessage.created_at >= since)
    )
    social = (
        select(Lead.id, Lead.pipeline_key, LeadSocialMessage.channel)
        .join(
            LeadSocialMessage,
            and_(
                LeadSocialMessage.tenant_id == Lead.tenant_id, LeadSocialMessage.lead_id == Lead.id
            ),
        )
        .where(here, LeadSocialMessage.direction == "in", LeadSocialMessage.created_at >= since)
    )
    chats = {
        (lead_id, str(channel)): str(key)
        for lead_id, key, channel in (
            await desk.db.execute(union(whatsapp, social).limit(CHATS))
        ).all()
    }
    if not chats:
        return {}
    found: dict[str, int] = {}
    for chat, turn in (await waiting.turns(desk, set(chats), days=CHAT_DAYS)).items():
        if turn.state in waiting.NEEDS_A_PERSON and chat in chats:
            found[chats[chat]] = found.get(chats[chat], 0) + 1
    return found
