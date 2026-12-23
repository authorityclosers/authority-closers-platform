"""How many questions one person, and one company, may ask Dipak.

The AI behind Ask Dipak has one budget for everybody. These limits share it out: a person has
a number of questions a minute and a day, and a company a number a day. They are far above
what a seller asks in a working day. Past them the question is answered with 429 and plain
words, and the draft stays in the chat.

Counted twice: in the server process (``InMemoryTokenBucketLimiter``), and in the chats
themselves (``kept_questions``), which every server process shares. A question at the
coaching door is kept in no chat: in its own process it counts once for each process there
is. The routes stay as they are: ``limited`` wraps the signed-in dependency they already
use, so a question is counted after sign-in and before any work.
"""

from __future__ import annotations

import math
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any, Final
from uuid import UUID

from fastapi import HTTPException, Request
from sqlalchemy import DateTime, String, cast, column, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak.models import AskDipakConversation
from ac_platform.http.auth import AuthenticatedTransaction, RequireActor
from ac_platform.http.rate_limits import InMemoryTokenBucketLimiter, RateLimitRule
from ac_platform.identity.models import Person

_CHAT: Final = r"/v1/sales-xray/ask-dipak/conversations/[^/]+/messages"
QUESTION: Final[re.Pattern[str]] = re.compile(rf"{_CHAT}|/v1/sales-xray/ask-dipak/mentor")
_IN_CHAT: Final[re.Pattern[str]] = re.compile(_CHAT)
MINUTE: Final[float] = 60
DAY: Final[float] = 24 * 60 * 60


def _rule(name: str, most: int, seconds: float) -> RateLimitRule:
    return RateLimitRule(
        name=name, method="POST", path=QUESTION, capacity=most, refill_seconds=seconds
    )


PERSON_MINUTE: Final = _rule("ask-dipak-person-minute", 8, MINUTE)
PERSON_DAY: Final = _rule("ask-dipak-person-day", 60, DAY)
COMPANY_DAY: Final = _rule("ask-dipak-company-day", 120, DAY)
# Who asked, and when.
Kept = Callable[..., Awaitable[list[tuple[UUID, datetime]]]]


def words(wait: int, *, company: bool = False) -> str:
    """Why the question waits and for how long; the web shows it above the kept draft."""
    who = "Your team has" if company else "You have"
    if wait <= MINUTE:
        return f"{who} asked many questions at once. Send this again in a minute."
    return f"{who} asked many questions today. Send this again in about {-(-wait // 60)} minutes."


async def kept_questions(
    database: AsyncSession, *, tenant_id: UUID, person_id: UUID | None, since: datetime
) -> list[tuple[UUID, datetime]]:
    """The questions in a workspace's chats since then, one person's or everybody's."""
    chats = AskDipakConversation
    turn = func.json_array_elements(chats.messages).table_valued(column("value")).lateral()
    asked = cast(
        func.json_extract_path_text(turn.c.value, "created_at", type_=String),
        DateTime(timezone=True),
    )
    rows = await database.execute(
        select(chats.person_id, asked)
        .select_from(chats)
        .join(turn, func.json_extract_path_text(turn.c.value, "role") == "user")
        .where(
            chats.tenant_id == tenant_id,
            chats.updated_at >= since,
            asked >= since,
            *([] if person_id is None else [chats.person_id == person_id]),
        )
    )
    return [(person, when) for person, when in rows]


class QuestionLimits:
    """``shared`` is the Personal workspace, which many people share: only the person's own
    limits count there. ``kept`` reads the questions the chats hold; ``processes`` is how
    many server processes there are."""

    def __init__(
        self,
        *,
        shared: UUID | None = None,
        limiter: InMemoryTokenBucketLimiter | None = None,
        kept: Kept | None = None,
        processes: int = 1,
    ) -> None:
        self.shared = shared
        self.limiter = limiter or InMemoryTokenBucketLimiter()
        self.kept = kept
        self.processes = processes

    async def ask(self, *, tenant_id: UUID, person_id: UUID, in_chat: bool = True) -> None:
        """One more question; 429 past the person's or the company's limit."""
        checks = [(PERSON_MINUTE, str(person_id)), (PERSON_DAY, str(person_id))]
        if tenant_id != self.shared:
            checks.append((COMPANY_DAY, str(tenant_id)))
        for rule, key in checks:
            for _ in range(1 if in_chat else self.processes):
                allowed, wait, _ = await self.limiter.consume(key, rule)
                if not allowed:
                    raise self._refusal(rule, wait)

    @staticmethod
    def _refusal(rule: RateLimitRule, wait: int) -> HTTPException:
        return HTTPException(
            429,
            words(wait, company=rule is COMPANY_DAY),
            headers={"Cache-Control": "private, no-store", "Retry-After": str(wait)},
        )

    async def ask_all(
        self, database: AsyncSession, *, tenant_id: UUID, person_id: UUID, now: datetime
    ) -> None:
        """The same limits over the questions the chats hold, whichever process took them."""
        if self.kept is None:
            return
        alone = tenant_id == self.shared
        rows = await self.kept(
            database,
            tenant_id=tenant_id,
            person_id=person_id if alone else None,
            since=now - timedelta(seconds=DAY),
        )
        mine = [when for person, when in rows if person == person_id]
        checks = [(PERSON_MINUTE, mine), (PERSON_DAY, mine)]
        if not alone:
            checks.append((COMPANY_DAY, [when for _, when in rows]))
        for rule, asked in checks:
            # The last ``capacity`` questions all fall in the window: wait for the first of them.
            last = sorted(asked)[-rule.capacity :]
            wait = rule.refill_seconds - (now - last[0]).total_seconds() if last else 0
            if len(last) == rule.capacity and wait > 0:
                raise self._refusal(rule, max(1, math.ceil(wait)))


def limited(require_actor: RequireActor, limits: QuestionLimits) -> RequireActor:
    """``require_actor`` that also counts a question sent to Ask Dipak."""
    signed_in = asynccontextmanager(require_actor)

    async def dependency(request: Request) -> AsyncIterator[AuthenticatedTransaction]:
        async with signed_in(request) as auth:
            actor = auth.resolved.actor
            if (
                request.method == "POST"
                and actor.tenant_id is not None
                and QUESTION.fullmatch(request.url.path)
                and not getattr(request.state, "question_counted", False)
            ):
                # The chat signs in once more to keep a slow answer: still one question.
                request.state.question_counted = True
                in_chat = _IN_CHAT.fullmatch(request.url.path) is not None
                await limits.ask(
                    tenant_id=actor.tenant_id, person_id=actor.person_id, in_chat=in_chat
                )
                if limits.kept is not None:
                    if in_chat:
                        # One question of a person at a time, as the chat itself takes them.
                        await auth.database.scalar(
                            select(Person.id).where(Person.id == actor.person_id).with_for_update()
                        )
                    await limits.ask_all(
                        auth.database,
                        tenant_id=actor.tenant_id,
                        person_id=actor.person_id,
                        now=datetime.now(UTC),
                    )
            yield auth

    wrapped: Any = dependency
    wrapped.read_only = getattr(require_actor, "read_only", require_actor)
    return dependency
