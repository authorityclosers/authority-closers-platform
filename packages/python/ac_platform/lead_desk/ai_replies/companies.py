"""The AI companies that may read a chat to draft an answer.

A company stands here only once the public privacy page names it for AI replies
(``apps/sales-xray-web/app/policy-content.tsx``, "AI replies to messages"); a test holds
the two together. ``registry`` and the approved routes ask ``named`` right before every
call, so a key alone never sends anybody's words to a company the page doesn't name.

Only chats: recordings and transcripts of calls have their own list and are not touched here.
"""

from __future__ import annotations

from typing import Final

LABELS: Final[dict[str, str]] = {"gemini": "Google Gemini", "anthropic": "Anthropic Claude"}
ON_THE_PRIVACY_PAGE: Final[tuple[str, ...]] = ("gemini", "anthropic")


#: The same for Ask Dipak ("Ask Dipak's AI" on that page, and the iPhone app's question
#: before the first message, ask-dipak/ai-consent.tsx). "anthropic" joins it in the change
#: that writes its name in both places, never before.
ASK_DIPAK_ON_THE_PRIVACY_PAGE: Final[tuple[str, ...]] = ("gemini",)


def ask_dipak_named(company: str) -> bool:
    return company in ASK_DIPAK_ON_THE_PRIVACY_PAGE


def named(company: str) -> bool:
    return company in ON_THE_PRIVACY_PAGE
