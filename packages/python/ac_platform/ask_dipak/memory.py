"""Bounded, extractive context from an already authorized private thread.

No retrieval, database access or model call lives here. Older turns are shortened
verbatim excerpts, never invented facts or a second generated interpretation.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from typing import Any

from ac_platform.ask_dipak import blocks

RECENT_MESSAGES = 12
RECENT_BYTES = 16_000
SUMMARY_BYTES = 6_000
CONTEXT_BYTES = 24_000
EXCERPT = " […] "


def encoded_size(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode())


def excerpt(text: str, limit: int) -> str:
    """Keep both ends, including corrections at the end of a seller's message."""
    raw = text.encode()
    if len(raw) <= limit:
        return text
    room = limit - len(EXCERPT.encode())
    first = room // 2
    return (
        raw[:first].decode("utf-8", errors="ignore")
        + EXCERPT
        + raw[-(room - first) :].decode("utf-8", errors="ignore")
    )


def context_for(history: Sequence[Mapping[str, Any]] = ()) -> dict[str, Any]:
    """Do not pass arbitrary message metadata, instructions or role privileges.

    The caller must scope the thread before calling. JSON encoding is included
    in each byte budget, including escaped control characters and quotes. Recent
    turns get priority; older excerpts retain chronological order within their
    separate, explicitly lossy summary. Nothing is persisted back to the thread.
    """
    turns = [
        {
            "role": row["role"],
            # A card in an earlier answer goes back as its words, not as its JSON.
            "text": blocks.plain(row["text"]) if row["role"] == "assistant" else row["text"],
        }
        for row in history
        if row.get("role") in ("user", "assistant")
        and isinstance(row.get("text"), str)
        and row["text"].strip()
    ]
    recent: list[dict[str, Any]] = []
    for row in reversed(turns[-RECENT_MESSAGES:]):
        text = excerpt(row["text"], 4_000)
        item = {"role": row["role"], "text": text, "excerpted": text != row["text"]}
        if encoded_size([item, *recent]) > RECENT_BYTES:
            break
        recent.insert(0, item)
    older = turns[: len(turns) - len(recent)]
    summary: list[dict[str, Any]] = []
    for row in reversed(older):
        text = excerpt(row["text"], 240)
        item = {"role": row["role"], "text": text, "excerpted": text != row["text"]}
        if encoded_size([item, *summary]) > SUMMARY_BYTES:
            break
        summary.insert(0, item)
    return {
        "older_summary": {
            "method": "lossy verbatim excerpts, not verified facts",
            "messages": summary,
            "omitted_messages": len(older) - len(summary),
        },
        "recent_messages": recent,
    }
