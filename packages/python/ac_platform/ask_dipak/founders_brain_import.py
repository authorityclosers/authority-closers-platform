"""A prepared file of a company's own questions and answers, into its Founders Brain
(``scripts/data-changes/admin.py founders-brain import``).

The id in the app is made from the file's, never the file's own: a team that saw "faq-1" and
"faq-3" would know there is a second one it may not see.

The file is a JSON list, or ``{"items": [...]}``, of ``{id, topic, question, answer, language,
source, owner_only}``. The id is the file's own and stays with the question: the same file
again changes nothing, a changed item becomes that question's next version. What the founder
changed or put away in the app since is his, and an import leaves it as it is. An item that
doesn't say ``owner_only`` is open when it is new, and otherwise stays as private as it was.

Counts only leave this module, never a word of the file: an error names an item's place.
The team gets no "brain updated" notice for an import.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid5

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import founders_brain

MAX_ITEMS = 5000
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,79}")
_FIELDS = frozenset({"id", "topic", "question", "answer", "language", "source", "owner_only"})


class ImportFileError(ValueError):
    """The file cannot be read as it is; says where, never what stands there."""


@dataclass(frozen=True, slots=True)
class Item:
    id: str
    topic: str
    question: str
    answer: str
    language: str
    source: str
    owner_only: bool | None


def _text(raw: Mapping[str, Any], name: str, most: int, *, needed: bool = False) -> str:
    value = raw.get(name)
    if value is None and not needed:
        return ""
    if not isinstance(value, str):
        raise ImportFileError(f"{name} must be text")
    value = value.replace("\x00", "").strip()
    if name != "answer":
        value = " ".join(value.split())
    if (needed and not value) or len(value) > most:
        raise ImportFileError(f"{name} must be {1 if needed else 0} to {most} characters")
    return value


def _item(raw: Any) -> Item:
    if not isinstance(raw, Mapping):
        raise ImportFileError("must be an object")
    if set(raw) - _FIELDS:
        raise ImportFileError("has a field that is not known")
    own_id = raw.get("id")
    if not isinstance(own_id, str) or not _ID.fullmatch(own_id):
        raise ImportFileError("id must be 1 to 80 letters, digits, dots, dashes or underscores")
    if own_id in founders_brain.BY_ID:
        raise ImportFileError("id is one of the interview's own questions")
    owner_only = raw.get("owner_only")
    if "owner_only" in raw and not isinstance(owner_only, bool):
        # Never guessed: a mistake here would open a private answer to the team.
        raise ImportFileError("owner_only must be true or false")
    return Item(
        id=own_id,
        topic=_text(raw, "topic", founders_brain.MAX_TOPIC),
        question=_text(raw, "question", founders_brain.MAX_QUESTION, needed=True),
        answer=_text(raw, "answer", founders_brain.MAX_ANSWER, needed=True),
        language=_text(raw, "language", 40),
        source=_text(raw, "source", 200),
        owner_only=owner_only,
    )


def read(content: bytes) -> list[Item]:
    """The file's items, all of them right, or ImportFileError."""
    try:
        data = json.loads(content.decode("utf-8-sig"))
    except ValueError:
        raise ImportFileError("the file is not JSON") from None
    rows = data.get("items") if isinstance(data, Mapping) else data
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_ITEMS:
        raise ImportFileError(f"the file must hold 1 to {MAX_ITEMS} items")
    items: list[Item] = []
    seen: set[str] = set()
    for place, raw in enumerate(rows, 1):
        try:
            item = _item(raw)
        except ImportFileError as error:
            raise ImportFileError(f"item {place}: {error}") from None
        if item.id in seen:
            raise ImportFileError(f"item {place}: its id stands twice in the file")
        seen.add(item.id)
        items.append(item)
    return items


def app_id(tenant: UUID, own_id: str) -> str:
    """The id an item of the file has in the app: always the same, and saying nothing."""
    return uuid5(tenant, f"founders-brain-import:{own_id}").hex


async def bring_in(db: AsyncSession, tenant: UUID, items: list[Item]) -> dict[str, int]:
    """Keeps the items in the caller's transaction; what was done, in numbers."""
    standing = {entry.id: entry for entry in await founders_brain.own(db, tenant, private=True)}
    away = await founders_brain.put_away_ids(db, tenant)
    counts = dict.fromkeys(
        ("new", "changed", "unchanged", "left_edited_in_app", "left_put_away"), 0
    )
    for item in items:
        own_id = app_id(tenant, item.id)
        entry = standing.get(own_id)
        if own_id in away:
            counts["left_put_away"] += 1
            continue
        if entry is not None and not entry.imported:
            counts["left_edited_in_app"] += 1
            continue
        changed = await founders_brain.save_own(
            db,
            tenant,
            own_id,
            question=item.question,
            answer=item.answer,
            topic=item.topic,
            owner_only=(
                item.owner_only
                if item.owner_only is not None
                else entry is not None and entry.owner_only
            ),
            language=item.language,
            source=item.source,
            imported=True,
        )
        counts["new" if entry is None else "changed" if changed else "unchanged"] += 1
    return {
        "items": len(items),
        "owner_only_in_file": sum(item.owner_only is True for item in items),
        **counts,
    }
