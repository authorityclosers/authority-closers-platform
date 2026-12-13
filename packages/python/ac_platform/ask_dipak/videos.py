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

Optional ``answer_clips`` on each approved video hold the reviewed recording metadata and
object keys. The API expands those keys against the configured R2 delivery base only when
answer clips are enabled. The delivery base may be a same-origin path to an R2 mount.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any
from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import answer_clips, catalogue, library
from ac_platform.ask_dipak.models import SalesXrayAskDipakLibraryVersion as Version

OFF: dict[str, Any] = {"enabled": False, "videos": {}}
MAX_SECONDS = 600
MAX_URL = 300
# OB03 stays without media until the content owner approves a new take.
_WITHDRAWN_LESSONS = frozenset({"OB03"})
# A same-origin path ("/dev-media/...") or an https address; never "//host" or "..".
_URL = re.compile(r"^(/(?!/)[A-Za-z0-9._~/-]+|https://[A-Za-z0-9.-]+(/[A-Za-z0-9._~%/-]*)?)$")
_VIDEO = (".mp4",)
_POSTER = (".jpg", ".jpeg", ".png", ".webp")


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


def _recording(lesson: str, seconds: int, clips: Any) -> dict[str, Any]:
    try:
        recording = answer_clips.Recording.model_validate(clips)
    except ValidationError as error:
        fields = ", ".join(
            ".".join(map(str, item["loc"])) or "recording" for item in error.errors()
        )
        raise VideoError(f"invalid answer clip metadata for {lesson}: {fields}") from None
    if recording.seconds != seconds:
        raise VideoError(f"answer clip recording duration differs from the video for {lesson}")
    return recording.model_dump(mode="json", exclude_none=True)


def check_video(
    lesson: str,
    src: Any,
    poster: Any,
    seconds: Any,
    *,
    clips: Any = None,
    video_source: Any = answer_clips.DEFAULT_VIDEO_SOURCE,
    approval_state: Any = "pending",
) -> dict[str, Any]:
    """One lesson's video as stored and served, or VideoError."""
    if lesson not in catalogue.QUESTION_IDS:
        raise VideoError(f"{lesson} is not one of Dipak's questions")
    if lesson in _WITHDRAWN_LESSONS:
        raise VideoError(f"{lesson} has no approved video take")
    if isinstance(seconds, bool) or not isinstance(seconds, int) or not 1 <= seconds <= MAX_SECONDS:
        raise VideoError(f"seconds must be a whole number from 1 to {MAX_SECONDS}")
    video: dict[str, Any] = {
        "src": _url(src, _VIDEO, "src"),
        "poster": _url(poster, _POSTER, "poster"),
        "seconds": seconds,
    }
    if clips is not None:
        video["answer_clips"] = _recording(lesson, seconds, clips)
    else:
        if video_source not in answer_clips.VIDEO_SOURCES:
            raise VideoError(f"invalid video source for {lesson}")
        if approval_state not in answer_clips.APPROVAL_STATES:
            raise VideoError(f"invalid approval state for {lesson}")
        video.update(video_source=video_source, approval_state=approval_state)
    return video


def state_of(source: Any) -> dict[str, Any]:
    """The switch and the videos in a row's source; anything unreadable is OFF."""
    raw = source.get(library.VIDEOS) if isinstance(source, Mapping) else None
    if not isinstance(raw, Mapping) or not isinstance(raw.get("videos"), Mapping):
        return {"enabled": False, "videos": {}}
    videos: dict[str, dict[str, Any]] = {}
    for lesson, video in raw["videos"].items():
        try:
            if not isinstance(video, Mapping):
                raise VideoError("not a video")
            checked = check_video(
                lesson,
                video.get("src"),
                video.get("poster"),
                video.get("seconds"),
                clips=video.get("answer_clips"),
                video_source=video.get("video_source", answer_clips.DEFAULT_VIDEO_SOURCE),
                approval_state=video.get("approval_state", "pending"),
            )
            if "answer_clips" in video and "answer_clips" not in checked:
                raise VideoError("empty answer clip metadata")
        except VideoError:
            continue
        videos[lesson] = checked
    return {"enabled": raw.get("enabled") is True, "videos": dict(sorted(videos.items()))}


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


def _with_clips(
    video: dict[str, Any], base: str | None, *, allow_pending: bool
) -> dict[str, Any] | None:
    recording = video.get("answer_clips")
    if recording is None:
        if video["approval_state"] == "approved" and video["video_source"] != "none":
            return video
        return None
    if not base or base.startswith("//") or "%" in base:
        return None
    prefix = base.rstrip("/")
    try:
        states = {"approved", "pending"} if allow_pending else {"approved"}
        eligible = [
            clip
            for clip in recording["clips"]
            if clip["approval_state"] in states and clip["video_source"] != "none"
        ]
        # A shared file is eligible only when this viewer may see every listed clip.
        shared = (
            len(eligible) == len(recording["clips"])
            and recording["video_source"] != "none"
            and all("src" not in clip for clip in eligible)
        )
        clips = []
        for clip in eligible:
            if not shared and "src" not in clip:
                continue
            media = dict(clip)
            if media["approval_state"] == "pending":
                media["not_reviewed_by_dipak"] = True
                media.pop("approved_by", None)
                media.pop("approved_at", None)
            if "src" in media:
                media["src"] = _url(f"{prefix}/{media['src']}", _VIDEO, "clip src")
            if "poster" in media:
                media["poster"] = _url(f"{prefix}/{media['poster']}", _POSTER, "clip poster")
            clips.append(media)
        if not clips:
            return None
        result = {
            "seconds": recording["seconds"],
            "video_source": recording["video_source"],
            "title": recording["title"],
            "clips": clips,
        }
        if shared:
            return {
                **result,
                "src": _url(f"{prefix}/{recording['src']}", _VIDEO, "src"),
                "poster": _url(f"{prefix}/{recording['poster']}", _POSTER, "poster"),
                "transcript": recording["transcript"],
            }
        return {
            **result,
            "transcript": [
                line
                for line in recording["transcript"]
                if any(
                    clip["start"] <= line["start"] <= line["end"] <= clip["end"] for clip in clips
                )
            ],
        }
    except VideoError:
        return None


async def served(
    db: AsyncSession, *, clips_base_url: str | None = None, allow_pending: bool = False
) -> dict[str, Any]:
    """What the app may show: the videos when the switch is on, else none."""
    state = await current(db)
    if not state["enabled"]:
        return {}
    return {
        lesson: deliverable
        for lesson, video in state["videos"].items()
        if (deliverable := _with_clips(video, clips_base_url, allow_pending=allow_pending))
        is not None
    }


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
    takes the library lock before reading the old state and commits or rolls back. A stored
    withdrawal is superseded even when it has already disappeared from the effective state."""
    after = state_of({library.VIDEOS: state})
    newest = await _newest(db)
    old_source = newest.source if newest is not None else None
    before = state_of(old_source)
    raw_state = old_source.get(library.VIDEOS) if isinstance(old_source, Mapping) else None
    raw_videos = raw_state.get("videos") if isinstance(raw_state, Mapping) else None
    has_withdrawn = isinstance(raw_videos, Mapping) and not _WITHDRAWN_LESSONS.isdisjoint(
        raw_videos
    )
    if before == after and not has_withdrawn:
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


__all__ = ["OFF", "VideoError", "check_video", "current", "record", "served", "state_of"]
