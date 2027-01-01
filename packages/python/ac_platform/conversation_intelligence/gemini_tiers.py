"""Gemini's Flex tier as its own approved route.

Owner, 21 Oct 2026 ("So at least get this on prod now!!!"); the ₹0.28/min the owner saw is
mostly Flex: the same models at half price, best effort. A route on Flex is a separate
model id with the ``:flex`` suffix (``gemini-3.1-flash-lite:flex``,
``gemini-3.8-flash:flex``): it is configured, sealed and activated like any route, so the
owner's switch to it is audited, and switching back is the classic one click.

Same model, same prompt, same answer contract: only the request carries
``service_tier: flex``. Flex may queue; after ``FLEX_WINDOW_SECONDS`` without an answer,
or a busy answer (429/503), the request goes once more on standard (billed at standard,
and recorded on the receipt), so a person never waits much longer than five minutes.

A listening request under ``FLEX_MIN_AUDIO_MS`` goes on standard at once: half of a few
paise is not worth a queue. So does every listening request of a call somebody waits for
(``waiting_person``: added by hand, started with a tap, tried again). A text request of such
a call goes on standard at once too, on Gemini's Flex routes and on OpenAI's.

Any other goes once more on standard when Flex refused it, and also when Flex gave no answer
in its window: nobody watches such a call, so it must not end without a report. That lost
request may have been heard, so it counts as charged at half price beside the standard one
(``gemini_audio.UNANSWERED_AUDIO_MS``), and it goes again only while the call's ceiling covers
both. The rest of that call's listening then stays on standard. A listening request that got
no answer on standard may have been heard too, and is never sent twice.
"""

from __future__ import annotations

from typing import Final

FLEX_SUFFIX: Final = ":flex"
FLEX_WINDOW_SECONDS: Final = 300
FLEX_MIN_AUDIO_MS: Final = 3 * 60_000
# Late in a call's listening Flex gets only what standard's own time leaves; under this, a
# request goes on standard at once.
FLEX_LEAST_SECONDS: Final = 60
# A busy Flex answer (or a lost answer) goes once more on standard.
FLEX_RETRY_STATUSES: Final = frozenset({429, 500, 502, 503, 504})
# Receipt usage counters (integers only): Flex asked, and answered on standard instead. A
# text request of a call somebody waits for carries only the second: Flex was never asked.
FLEX_USAGE: Final = "serviceTierFlex"
FALLBACK_USAGE: Final = "flexFellBack"


def base_model(model: str) -> str:
    """The provider's own model id (Flex is a request option, not a model)."""
    return model[: -len(FLEX_SUFFIX)] if model.endswith(FLEX_SUFFIX) else model


def is_flex(model: str) -> bool:
    return model.endswith(FLEX_SUFFIX)


def flex(model: str) -> str:
    return model if is_flex(model) else model + FLEX_SUFFIX
