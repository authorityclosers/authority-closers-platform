"""How many questions one person, and one company, may ask Dipak.

The AI behind Ask Dipak has one budget for everybody. These limits share it out: a person has
a number of questions a minute and a day, and a company a number a day. They are far above
what a seller asks in a working day. Past them the question is answered with 429 and plain
words, and the draft stays in the chat.

Counted in the server process (``InMemoryTokenBucketLimiter``), so with several processes the
real numbers are a few times higher. The routes stay as they are: ``limited`` wraps the
signed-in dependency they already use, so a question is counted after sign-in and before any
work.
"""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, Final
from uuid import UUID

from fastapi import HTTPException, Request

from ac_platform.http.auth import AuthenticatedTransaction, RequireActor
from ac_platform.http.rate_limits import InMemoryTokenBucketLimiter, RateLimitRule

QUESTION: Final[re.Pattern[str]] = re.compile(
    r"/v1/sales-xray/ask-dipak/conversations/[^/]+/messages"
)
MINUTE: Final[float] = 60
DAY: Final[float] = 24 * 60 * 60


def _rule(name: str, most: int, seconds: float) -> RateLimitRule:
    return RateLimitRule(
        name=name, method="POST", path=QUESTION, capacity=most, refill_seconds=seconds
    )


PERSON_MINUTE: Final = _rule("ask-dipak-person-minute", 8, MINUTE)
PERSON_DAY: Final = _rule("ask-dipak-person-day", 60, DAY)
COMPANY_DAY: Final = _rule("ask-dipak-company-day", 240, DAY)


def words(wait: int, *, company: bool = False) -> str:
    """Why the question waits and for how long; the web shows it above the kept draft."""
    who = "Your team has" if company else "You have"
    if wait <= MINUTE:
        return f"{who} asked many questions at once. Send this again in a minute."
    return f"{who} asked many questions today. Send this again in about {-(-wait // 60)} minutes."


class QuestionLimits:
    """``shared`` is the Personal workspace, which many people share: only the person's own
    limits count there."""

    def __init__(
        self, *, shared: UUID | None = None, limiter: InMemoryTokenBucketLimiter | None = None
    ) -> None:
        self.shared = shared
        self.limiter = limiter or InMemoryTokenBucketLimiter()

    async def ask(self, *, tenant_id: UUID, person_id: UUID) -> None:
        """One more question; 429 past the person's or the company's limit."""
        checks = [(PERSON_MINUTE, str(person_id)), (PERSON_DAY, str(person_id))]
        if tenant_id != self.shared:
            checks.append((COMPANY_DAY, str(tenant_id)))
        for rule, key in checks:
            allowed, wait, _ = await self.limiter.consume(key, rule)
            if not allowed:
                raise HTTPException(
                    429,
                    words(wait, company=rule is COMPANY_DAY),
                    headers={"Cache-Control": "private, no-store", "Retry-After": str(wait)},
                )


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
            ):
                await limits.ask(tenant_id=actor.tenant_id, person_id=actor.person_id)
            yield auth

    wrapped: Any = dependency
    wrapped.read_only = getattr(require_actor, "read_only", require_actor)
    return dependency
