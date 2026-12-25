"""Ask Dipak's lesson videos: one switch and the approved videos, OFF until approved.

Owner, 19 Nov 2026 23:36 IST: "the videos are not approved for Ask Dipak, so make sure they
won't go live on the app in the next update". v1.88 showed the studio's PB03 and OB03 videos
with no switch and was rolled back. From now on a lesson shows a video only when:

- the switch is on (``admin.py ask-dipak videos on``), and
- that lesson has a video added (``admin.py ask-dipak add-video``), each one only after Dipak and
  the owner approve it.

Both live with Dipak's lessons, in the newest ``sales_xray_ask_dipak_library_versions`` row's
``source`` (``library.VIDEOS``): every change appends one row with the same lessons, the approver
and the issue, so the history is kept and an import of his docs carries the videos forward.
With no row, or no ``lesson_videos`` in it, the switch is off: a new environment (staging,
production) shows no video until someone turns it on as a recorded data change.

The app asks ``GET /v1/sales-xray/ask-dipak/videos`` once per visit and never keeps the answer,
so switching off takes effect at the next visit. The files are not in the web app's build; an
approved video is added with where it is served from.

``admin.py ask-dipak publish-video`` keeps a file here (25 Dec 2026): ``VideoFiles``, one folder
in the environment's private Sales XRay store, beside ``whatsapp-media`` and ``person-photos``.
A file is named by its own SHA-256 and served to signed-in people at ``FILES_PATH``, only while
the switch is on and a lesson's video names it (``is_served``).
"""

from __future__ import annotations

import hashlib
import os
import re
from collections.abc import Mapping
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import catalogue, library
from ac_platform.ask_dipak.models import SalesXrayAskDipakLibraryVersion as Version

OFF: dict[str, Any] = {"enabled": False, "videos": {}}
MAX_SECONDS = 600
MAX_URL = 300
# A same-origin path ("/dev-media/...") or an https address; never "//host" or "..".
_URL = re.compile(r"^(/(?!/)[A-Za-z0-9._~/-]+|https://[A-Za-z0-9.-]+(/[A-Za-z0-9._~%/-]*)?)$")
_VIDEO = (".mp4",)
_POSTER = (".jpg", ".jpeg", ".png", ".webp")
# Who speaks, when it is not the studio's AI voice: the app says so under the video.
RECORDED = ("dipak",)

FOLDER = "ask-dipak-videos"
FILES_PATH = "/v1/sales-xray/ask-dipak/videos/"
FILE_NAME = r"^[0-9a-f]{64}\.(mp4|jpg)$"
FILE_TYPES = {"mp4": "video/mp4", "jpg": "image/jpeg"}
MAX_FILE_BYTES = {"mp4": 60 * 1024 * 1024, "jpg": 1024 * 1024}


class VideoError(ValueError):
    """A video or a stored state that is not one the app can show."""


def _url(value: Any, ends: tuple[str, ...], what: str) -> str:
    if (
        not isinstance(value, str)
        or len(value) > MAX_URL
        or not _URL.fullmatch(value)
        or ".." in value
        or not value.lower().endswith(ends)
    ):
        raise VideoError(f"{what} must be a /path or https:// address ending {'/'.join(ends)}")
    return value


def check_video(
    lesson: str,
    src: Any,
    poster: Any,
    seconds: Any,
    *,
    wide: Any = None,
    recorded: Any = None,
) -> dict[str, Any]:
    """One lesson's video as stored and served, or VideoError. ``wide`` (a landscape picture)
    and ``recorded`` (whose own recording it is) are kept only when they say something."""
    if lesson not in catalogue.QUESTION_IDS:
        raise VideoError(f"{lesson} is not one of Dipak's questions")
    if isinstance(seconds, bool) or not isinstance(seconds, int) or not 1 <= seconds <= MAX_SECONDS:
        raise VideoError(f"seconds must be a whole number from 1 to {MAX_SECONDS}")
    if recorded is not None and recorded not in RECORDED:
        raise VideoError(f"recorded must be {' or '.join(RECORDED)}")
    video: dict[str, Any] = {
        "src": _url(src, _VIDEO, "src"),
        "poster": _url(poster, _POSTER, "poster"),
        "seconds": seconds,
    }
    if wide is True:
        video["wide"] = True
    if recorded is not None:
        video["recorded"] = recorded
    return video


def state_of(source: Any) -> dict[str, Any]:
    """The switch and the videos in a row's source; anything unreadable is OFF."""
    raw = source.get(library.VIDEOS) if isinstance(source, Mapping) else None
    if not isinstance(raw, Mapping) or not isinstance(raw.get("videos"), Mapping):
        return {"enabled": False, "videos": {}}
    videos: dict[str, Any] = {}
    for lesson, video in raw["videos"].items():
        try:
            if not isinstance(video, Mapping):
                raise VideoError("not a video")
            videos[lesson] = check_video(
                lesson,
                video.get("src"),
                video.get("poster"),
                video.get("seconds"),
                wide=video.get("wide"),
                recorded=video.get("recorded"),
            )
        except VideoError:
            continue
    return {"enabled": raw.get("enabled") is True, "videos": dict(sorted(videos.items()))}


def is_served(videos: Mapping[str, Any], name: str) -> bool:
    """Whether one of the videos the app may show is, or has as its poster, this file."""
    address = FILES_PATH + name
    return any(address in (video["src"], video["poster"]) for video in videos.values())


class VideoFiles:
    """The approved videos' files, one private folder in the environment's Sales XRay store.
    A name is the file's own SHA-256, so a name always means the same bytes."""

    def __init__(self, storage_root: str | os.PathLike[str] | None) -> None:
        root = Path(storage_root) if storage_root else None
        self.folder = (
            root / FOLDER if root is not None and root.is_absolute() and root.is_dir() else None
        )

    def find(self, name: str) -> Path | None:
        """The kept file with this name, or None."""
        if self.folder is None or not re.fullmatch(FILE_NAME, name):
            return None
        path = self.folder / name
        return path if path.is_file() and not path.is_symlink() else None

    def name_for(self, data: bytes, ending: str) -> str:
        """The name this file is kept under, or VideoError for one that isn't what it says."""
        real = data[4:8] == b"ftyp" if ending == "mp4" else data.startswith(b"\xff\xd8\xff")
        if not real:
            raise VideoError(f"that is not a real .{ending} file")
        if len(data) > MAX_FILE_BYTES[ending]:
            raise VideoError(f"keep a .{ending} under {MAX_FILE_BYTES[ending] // 1024**2} MB")
        return f"{hashlib.sha256(data).hexdigest()}.{ending}"

    def keep(self, data: bytes, ending: str) -> str:
        """Write the file once (temporary file, fsync, rename) and return its name."""
        name = self.name_for(data, ending)
        if self.folder is None:
            raise VideoError("this environment has no private store for files")
        if self.find(name) is not None:
            return name
        self.folder.mkdir(mode=0o700, exist_ok=True)
        temporary = self.folder / f".upload-{name}-{os.getpid()}.tmp"
        try:
            with open(temporary, "xb", opener=lambda p, f: os.open(p, f, 0o600)) as output:
                output.write(data)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, self.folder / name)
        finally:
            temporary.unlink(missing_ok=True)
        return name


async def _newest(db: AsyncSession) -> Version | None:
    return await db.scalar(  # type: ignore[no-any-return]
        select(Version).order_by(Version.created_at.desc(), Version.id.desc()).limit(1)
    )


async def current(db: AsyncSession) -> dict[str, Any]:
    """Where the switch and the videos stand (OFF with no row)."""
    row = await db.scalar(
        select(Version.source).order_by(Version.created_at.desc(), Version.id.desc()).limit(1)
    )
    return state_of(row)


async def served(db: AsyncSession) -> dict[str, Any]:
    """What the app may show: the videos when the switch is on, else none."""
    state = await current(db)
    return dict(state["videos"]) if state["enabled"] else {}


async def record(
    db: AsyncSession,
    *,
    state: Mapping[str, Any],
    approved_by: str,
    issue: str,
    note: str,
    now: datetime,
) -> dict[str, Any]:
    """Append the newest lessons again with ``state`` as their videos; the caller's transaction
    commits or rolls back. Returns before and after; nothing is written when they are equal."""
    after = state_of({library.VIDEOS: state})
    newest = await _newest(db)
    before = state_of(newest.source if newest is not None else None)
    if before == after:
        return {"status": "already_set", "before": before, "after": before}
    if newest is not None:
        lessons = dict(newest.lessons)
        source = dict(newest.source or {})
    else:
        lessons = dict(library.bundled().lessons)
        source = {"from": "bundled library.json"}
    library.check(lessons)
    if newest is not None and newest.created_at >= now:
        now = newest.created_at + timedelta(microseconds=1)  # stays the newest row
    source[library.VIDEOS] = after
    source["videos_note"] = note[:200]
    row = Version(
        id=uuid4(),
        content_sha256=library.content_sha256(lessons),
        lessons=lessons,
        source=source,
        lesson_count=len(lessons),
        approved_by=approved_by[:120],
        issue=issue[:120],
        created_at=now,
    )
    db.add(row)
    await db.flush()
    return {"status": "eligible", "before": before, "after": after, "row_id": str(row.id)}


__all__ = [
    "OFF",
    "VideoError",
    "VideoFiles",
    "check_video",
    "current",
    "is_served",
    "record",
    "served",
    "state_of",
]
