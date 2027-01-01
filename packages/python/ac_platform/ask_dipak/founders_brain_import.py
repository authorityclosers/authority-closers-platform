"""A prepared file of a company's own questions and answers, into its Founders Brain
(``scripts/data-changes/admin.py founders-brain import``).

The id in the app is made from the file's, never the file's own: a team that saw "faq-1" and
"faq-3" would know there is a second one it may not see.

The file is a JSON list, or ``{"items": [...]}``, of ``{id, topic, question, answer, language,
source, owner_only}``. The id is the file's own and stays with the question: the same file
again changes nothing, a changed item becomes that question's next version. What the founder
changed or put away in the app since is his, and an import leaves it as it is. An item that
doesn't say ``owner_only`` is open when it is new, and otherwise stays as private as it was.

From the server, counts only leave this module, never a word of the file: an error names an
item's place. The team gets no "brain updated" notice for an import.

In the app (``founders_brain_review`` switched on) an owner or admin adds the same file, or a
simple CSV or Excel sheet: topic, question, answer, who may see it, and a last day if it has
one. They see first what is new, changed, the same or could not be read, and why; one bad line
stops nothing. All of it lands as drafts. A sheet's line has no id: its question is its name,
so the same question is the same item the next time.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final
from uuid import UUID, uuid5

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import founders_brain
from ac_platform.ask_dipak import founders_brain_review as review

MAX_ITEMS = 5000
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,79}")
_FIELDS = frozenset(
    {"id", "topic", "question", "answer", "language", "source", "owner_only", "last_day"}
)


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
    last_day: date | None = None
    # A sheet's line is known by its question, not by an id of its own.
    by_words: bool = False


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
    last_day = None
    if raw.get("last_day") is not None:
        try:
            last_day = date.fromisoformat(raw["last_day"])
        except (TypeError, ValueError):
            raise ImportFileError("last_day must be a day like 2027-01-31") from None
    return Item(
        id=own_id,
        topic=_text(raw, "topic", founders_brain.MAX_TOPIC),
        question=_text(raw, "question", founders_brain.MAX_QUESTION, needed=True),
        answer=_text(raw, "answer", founders_brain.MAX_ANSWER, needed=True),
        language=_text(raw, "language", 40),
        source=_text(raw, "source", 200),
        owner_only=owner_only,
        last_day=last_day,
    )


def _rows(content: bytes) -> list[Any]:
    try:
        data = json.loads(content.decode("utf-8-sig"))
    except ValueError:
        raise ImportFileError("the file is not JSON") from None
    rows = data.get("items") if isinstance(data, Mapping) else data
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_ITEMS:
        raise ImportFileError(f"the file must hold 1 to {MAX_ITEMS} items")
    return rows


def read(content: bytes) -> list[Item]:
    """The file's items, all of them right, or ImportFileError."""
    items: list[Item] = []
    seen: set[str] = set()
    for place, raw in enumerate(_rows(content), 1):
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


# ----- a file in the app ------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Unread:
    """A line that could not be read: where it stands in the file, and why."""

    place: int
    why: str


_COLUMNS: Final[dict[str, frozenset[str]]] = {
    "topic": frozenset({"topic", "theme", "subject", "part"}),
    "question": frozenset({"question", "questions", "q"}),
    "answer": frozenset({"answer", "answers", "a"}),
    "who": frozenset(
        {"who may see it", "who can see it", "who sees it", "who", "visibility", "seen by"}
    ),
    "last_day": frozenset({"last day", "valid until", "until", "ends"}),
}
_TEAM: Final = frozenset({"team", "the team", "my team", "everyone", "all", "sellers", "open"})
_OWNER: Final = frozenset(
    {"owner only", "owner", "only owner", "only you", "only me", "private", "owners and admins"}
)
_MONTHS: Final = (
    "jan",
    "feb",
    "mar",
    "apr",
    "may",
    "jun",
    "jul",
    "aug",
    "sep",
    "oct",
    "nov",
    "dec",
)


def _plain(text: str) -> str:
    """The words alone, in any script: case, marks and spaces make no other question."""
    return " ".join(
        "".join(
            " " if unicodedata.category(letter)[0] in "PSZC" else letter
            for letter in text.casefold()
        ).split()
    )


def _column(heading: str) -> str | None:
    said = _plain(heading)
    return next((name for name, words in _COLUMNS.items() if said in words), None)


def _headings(rows: Sequence[Sequence[str]]) -> int:
    """The line that names the columns: the first with a question and an answer."""
    for at, row in enumerate(rows):
        if {"question", "answer"} <= {_column(cell) for cell in row}:
            return at
    return 0


def _day(text: str) -> date:
    """A last day as people write it here: 31/01/2027, 31 January 2027, 2027-01-31, or the
    number Excel keeps for it."""
    said = text.strip()
    if re.fullmatch(r"[0-9]{5}", said):
        return date(1899, 12, 30) + timedelta(days=int(said))
    if found := re.fullmatch(r"([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?:[ T].*)?", said):
        return date(int(found[1]), int(found[2]), int(found[3]))
    if found := re.fullmatch(r"([0-9]{1,2})[/.-]([0-9]{1,2})[/.-]([0-9]{4})", said):
        return date(int(found[3]), int(found[2]), int(found[1]))
    if found := re.fullmatch(r"([0-9]{1,2})(?:st|nd|rd|th)? ([a-z]+),? ([0-9]{4})", said.lower()):
        month = next((at for at, name in enumerate(_MONTHS, 1) if found[2][:3] == name), 0)
        return date(int(found[3]), month, int(found[1]))
    raise ValueError(said)


def _line(row: Mapping[str, str]) -> Item:
    question = _text(row, "question", founders_brain.MAX_QUESTION, needed=True)
    who = _plain(row.get("who", ""))
    if who and who not in _TEAM and who not in _OWNER:
        # Never guessed: a mistake here would open a private answer to the team.
        raise ImportFileError("Who may see it: write Team or Owner only.")
    last_day = None
    if row.get("last_day", "").strip():
        try:
            last_day = _day(row["last_day"])
        except ValueError:
            raise ImportFileError("Last day: write it like 31/01/2027.") from None
    return Item(
        id=hashlib.sha256(_plain(question).encode()).hexdigest()[:32],
        topic=_text(row, "topic", founders_brain.MAX_TOPIC),
        question=question,
        answer=_text(row, "answer", founders_brain.MAX_ANSWER, needed=True),
        language="",
        source="",
        owner_only=None if not who else who in _OWNER,
        last_day=last_day,
        by_words=True,
    )


_WHY: Final = {
    "question must": f"The question is empty or longer than {founders_brain.MAX_QUESTION} letters.",
    "answer must": f"The answer is empty or longer than {founders_brain.MAX_ANSWER:,} letters.",
    "topic must": f"The topic is longer than {founders_brain.MAX_TOPIC} letters.",
    "owner_only must": "owner_only must be true or false.",
    "last_day must": "last_day must be a day like 2027-01-31.",
    "id is one": "Its id belongs to a question of the interview.",
    "id must": "Its id is missing or not usable.",
    "has a field": "It has a field we don't know.",
    "must be an object": "It is not a question with its answer.",
}


def _why(error: ImportFileError) -> str:
    said = str(error)
    return next((words for mark, words in _WHY.items() if said.startswith(mark)), said)


def look(name: str, content: bytes) -> tuple[list[Item], list[Unread]]:
    """What a file from the app holds, line by line; ImportFileError, in words for the screen,
    when it can't be read at all."""
    from ac_platform.lead_desk.capture import MAX_ROWS, CaptureError, read_file

    items: list[Item] = []
    unread: list[Unread] = []
    lines: list[tuple[int, Any]]
    if name.lower().endswith(".json") or content.lstrip()[:1] in (b"[", b"{"):
        try:
            lines = list(enumerate(_rows(content), 1))
        except ImportFileError:
            raise ImportFileError(
                f"This file can't be read. It must hold 1 to {MAX_ITEMS:,} questions."
            ) from None
        read_one: Any = _item
    else:
        try:
            sheet = read_file(name, content, None, _headings)
        except CaptureError as error:
            said = str(error)
            raise ImportFileError(
                "There is nothing under the headings yet." if "no leads" in said else said
            ) from None
        columns = {_column(heading): heading for heading in reversed(sheet.headers)}
        if not {"question", "answer"} <= columns.keys():
            raise ImportFileError("The sheet needs a column Question and a column Answer.")
        if sheet.truncated:
            raise ImportFileError(f"The sheet has more than {MAX_ROWS:,} lines. Split it.")
        numbers = sheet.numbers or tuple(range(2, len(sheet.rows) + 2))
        lines = [
            (at, {name: row.get(head, "") for name, head in columns.items() if name is not None})
            for at, row in zip(numbers, sheet.rows, strict=True)
        ]
        read_one = _line
    seen: set[str] = set()
    for place, raw in lines:
        try:
            item = read_one(raw)
        except ImportFileError as error:
            unread.append(Unread(place, _why(error)))
            continue
        if item.id in seen:
            unread.append(Unread(place, "This question stands twice in the file."))
        elif item.last_day and item.last_day < founders_brain.today():
            unread.append(Unread(place, "Its last day is over."))
        else:
            seen.add(item.id)
            items.append(item)
    return items, unread


@dataclass(frozen=True, slots=True)
class Placed:
    """An item of the file beside what the brain has: ``new``, ``changed``, ``same``,
    ``edited`` (the app's words stay), ``away`` (put away in the app) or ``left`` (left out
    before, in these very words)."""

    state: str
    draft: review.Draft
    old: str | None = None


async def sort_out(
    db: AsyncSession, tenant: UUID, items: Sequence[Item], by: UUID | None = None
) -> list[Placed]:
    """What each item would do; nothing is saved."""
    known = await review.standing(db, tenant)
    waiting = await review.drafts(db, tenant)
    left = await review.left_out(db, tenant)
    away = await founders_brain.put_away_ids(db, tenant)
    named = {_plain(guide.text): guide.id for guide in founders_brain.QUESTIONS}
    named |= {
        _plain(one.question): key
        for key, one in known.items()
        if isinstance(one, founders_brain.Own)
    }
    now = datetime.now(UTC)
    out: list[Placed] = []
    taken: set[str] = set()
    for item in items:
        key = named.get(_plain(item.question)) if item.by_words else None
        key = key or f"own:{app_id(tenant, item.id)}"
        if key in taken:
            continue
        taken.add(key)
        old, draft = known.get(key), waiting.get(key)
        before = draft or old
        guide = founders_brain.BY_ID.get(key)
        fresh = review.Draft(
            key=key,
            question=guide.text if guide else item.question,
            topic=guide.part if guide else item.topic,
            answer=item.answer,
            owner_only=(
                item.owner_only
                if item.owner_only is not None
                else before is not None and before.owner_only
            ),
            last_day=item.last_day,
            by=by,
            at=now,
            imported=True,
            language=item.language,
            source=item.source,
        )
        words = old.answer if isinstance(old, founders_brain.Own) else old.text if old else None
        same = old is not None and review._shaped(key, old).says() == fresh.says()
        if key.removeprefix("own:") in away:
            state = "away"
        elif same or (draft is not None and draft.says() == fresh.says()):
            state = "same"
        elif (draft is not None and not draft.imported) or (
            old is not None and not (isinstance(old, founders_brain.Own) and old.imported)
        ):
            state = "edited"
        elif draft is None and key in left and left[key].says() == fresh.says():
            state = "left"
        else:
            state = "new" if old is None else "changed"
        out.append(Placed(state, fresh, words))
    return out


async def as_drafts(db: AsyncSession, tenant: UUID, placed: Sequence[Placed]) -> int:
    """Keeps what is new or changed, each as a draft; how many."""
    count = 0
    for one in placed:
        if one.state in ("new", "changed"):
            count += await review.put(db, tenant, one.draft)
    return count


async def bring_in(db: AsyncSession, tenant: UUID, items: list[Item]) -> dict[str, int]:
    """Keeps the items in the caller's transaction; what was done, in numbers. Where answers
    need a yes, what is new or changed waits as drafts."""
    if await review.is_on(db, tenant):
        placed = await sort_out(db, tenant, items)
        states = [one.state for one in placed]
        return {
            "items": len(items),
            "owner_only_in_file": sum(item.owner_only is True for item in items),
            "new": states.count("new"),
            "changed": states.count("changed"),
            "unchanged": states.count("same") + states.count("left"),
            "left_edited_in_app": states.count("edited"),
            "left_put_away": states.count("away"),
            "drafts": await as_drafts(db, tenant, placed),
        }
    standing = {
        entry.id: entry for entry in await founders_brain.own(db, tenant, private=True, ended=True)
    }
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
            last_day=item.last_day,
        )
        await review.ends(db, tenant, item.last_day)
        counts["new" if entry is None else "changed" if changed else "unchanged"] += 1
    return {
        "items": len(items),
        "owner_only_in_file": sum(item.owner_only is True for item in items),
        **counts,
    }
