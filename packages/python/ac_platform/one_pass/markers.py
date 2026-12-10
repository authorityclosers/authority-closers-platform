"""What identifies the one-pass C4 request (``one_pass.stage``), with no product imports,
so the provider adapters, the plan and the broker can recognise it without loading the
analysis."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from types import MappingProxyType
from typing import Final
from zoneinfo import ZoneInfo

RECIPE: Final = "one-pass-facts-v1"
PROMPT_REVISION: Final = "one-pass-v1"
MARKER: Final = "FACT_OUTPUT: one-pass-facts-v1."
# Output bound of the one request (call data, notes and the review: 6.5-9.1k tokens on
# the 16 real calls, 21 Oct 2026; thinking counts inside it).
MAX_COMPLETION_TOKENS: Final = 20_000
# v2 (22 Oct 2026, built with the cost research session): the same request plus the Brain
# 4.0 18-skill part (one_pass.brain4_part). Its own recipe and marker, so the v1 prompt,
# schema and every sealed v1 configuration stay byte-identical; a v2 configuration needs
# its own Root seal (profiles gemini-one-pass-v2, -flex).
RECIPE_V2: Final = "one-pass-facts-v2"
PROMPT_REVISION_V2: Final = "one-pass-v2"
MARKER_V2: Final = "FACT_OUTPUT: one-pass-facts-v2."
# Long-call depth (owner, 11 Dec 2026: "On long calls ... the notes you took feel
# half-baked"): v1's request with its fact count scaled to the call's length and a higher
# notes/observations cap (one_pass.analysis). The same recipe, route, schema and seal as
# v1, so no new Root seal; a plan asks it only with coaching-v10 (processing_plan), and
# v1 keeps its bytes. Its system prompt carries DEPTH_MARKER on its second line.
PROMPT_REVISION_DEPTH: Final = "one-pass-v1-depth"
DEPTH_MARKER: Final = "FACT_DEPTH: length-scaled-v1."
RECIPES: Final = frozenset({RECIPE, RECIPE_V2})
PROMPT_REVISIONS: Final = frozenset({PROMPT_REVISION, PROMPT_REVISION_V2, PROMPT_REVISION_DEPTH})
# The default (and, before depth, only) prompt revision of each recipe.
PROMPT_REVISION_BY_RECIPE: Final[Mapping[str, str]] = MappingProxyType(
    {RECIPE: PROMPT_REVISION, RECIPE_V2: PROMPT_REVISION_V2}
)
# The long-call depth revision of each recipe that has one.
DEPTH_PROMPT_REVISION_BY_RECIPE: Final[Mapping[str, str]] = MappingProxyType(
    {RECIPE: PROMPT_REVISION_DEPTH}
)
RECIPE_BY_PROMPT_REVISION: Final[Mapping[str, str]] = MappingProxyType(
    {PROMPT_REVISION: RECIPE, PROMPT_REVISION_V2: RECIPE_V2, PROMPT_REVISION_DEPTH: RECIPE}
)
_MARKERS: Final = ((RECIPE, MARKER), (RECIPE_V2, MARKER_V2))
# Input bound: the whole call's transcript envelope, its instructions and schema.
MAX_INPUT_BYTES: Final = 512 * 1024
# The routes the request is implemented for: Gemini 3.8 Flash and GPT-6 Luna (the
# cheapest, cost research 21 Oct 2026), each standard or Flex.
ROUTES: Final = frozenset(
    {
        ("gemini", "gemini-3.8-flash"),
        ("gemini", "gemini-3.8-flash:flex"),
        ("openai", "gpt-6-luna"),
        ("openai", "gpt-6-luna:flex"),
    }
)


IST: Final = ZoneInfo("Asia/Kolkata")


def recipe_of(system: object) -> str | None:
    """The one-pass recipe whose marker starts this system prompt, or None."""
    if not isinstance(system, str):
        return None
    return next((recipe for recipe, marker in _MARKERS if system.startswith(marker + "\n")), None)


def is_one_pass(system: object) -> bool:
    return recipe_of(system) is not None


def is_depth(system: object) -> bool:
    """A v1 one-pass system prompt asking the long-call depth (second line DEPTH_MARKER)."""
    return recipe_of(system) == RECIPE and str(system).startswith(
        MARKER + "\n" + DEPTH_MARKER + "\n"
    )


def call_date(created_at: datetime) -> str:
    """The call's date as the call data instructions read it ("Tuesday 21 October 2026")."""
    return created_at.astimezone(IST).strftime("%A %d %B %Y")


def call_moment(started_at: datetime | None, uploaded_at: datetime) -> str:
    """The day and time a call's "tomorrow" and "on Saturday" count from, in India: when the
    call was made; without its Lead Desk call, the upload, said as such (64 characters at
    most, one_pass.stage). A phone that was offline uploads Friday's call on Sunday."""
    if started_at is not None:
        return started_at.astimezone(IST).strftime("%A %d %B %Y, %H:%M India time")
    return uploaded_at.astimezone(IST).strftime("%A %d %B %Y (uploaded then; call time unknown)")
