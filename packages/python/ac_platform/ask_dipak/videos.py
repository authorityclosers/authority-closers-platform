"""Ask Dipak's lesson videos: one switch and the approved videos, OFF until approved.

Owner, 19 Nov 2026 23:36 IST: "the videos are not approved for Ask Dipak, so make sure they
won't go live on the app in the next update". v1.88 showed the studio's PB03 and OB03 videos
with no switch and was rolled back. From now on a lesson shows a video only when:

- the switch is on (``admin.py ask-dipak videos on``), and
- that lesson has a video added (``admin.py ask-dipak add-video``) and the viewer can see it.
  Pending answer clips are available only in allowlisted workspaces.

Both live with Dipak's lessons, in the newest ``sales_xray_ask_dipak_library_versions`` row's
``source`` (``library.VIDEOS``): every change appends one row with the same lessons, the approver
and the issue, so the history is kept and an import of his docs carries the videos forward.
With no row, or no ``lesson_videos`` in it, the switch is off: a new environment (staging,
production) shows no video until someone turns it on as a recorded data change.

The app asks ``GET /v1/sales-xray/ask-dipak/videos`` once per visit and never keeps the answer,
so switching off takes effect at the next visit. The files are not in the web app's build; an
approved video is added with where it is served from.

Optional ``answer_clips`` hold recording metadata and object keys. The answer-clips flag
enables catalogue URLs, picks and private media reads. An owner-authorised preview can
require the authenticated media route even when another delivery base is configured.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.application.settings import Settings
from ac_platform.ask_dipak import answer_clips, catalogue, library, r2_media
from ac_platform.ask_dipak.models import SalesXrayAskDipakLibraryVersion as Version

OFF: dict[str, Any] = {"enabled": False, "videos": {}}
MAX_SECONDS = 600
MAX_URL = 300
# Legacy OB03 rows stay withdrawn. The owner authorised a separate, pending org preview.
_PREVIEW_LESSON = "OB03"
_AI_PLACEHOLDER = {
    "placeholder": True,
    "video_source": "ai_character",
    "voice": "clone",
    "approval_state": "pending",
    "not_reviewed_by_dipak": True,
}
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
    if lesson == _PREVIEW_LESSON:
        recording = video.get("answer_clips", {})
        if not (
            recording.get("org_preview_only") is True
            and recording.get("video_source") == "recorded"
            and all(
                (clip["video_source"], clip["voice"], clip["approval_state"])
                == ("recorded", "own", "pending")
                for clip in recording["clips"]
            )
        ):
            raise VideoError(f"{lesson} has no approved video take")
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
    if recording.get("org_preview_only") and (not allow_pending or prefix != r2_media.BASE_PATH):
        return None

    def address(key: str, extensions: tuple[str, ...]) -> str:
        if prefix == r2_media.BASE_PATH and not r2_media.is_clip_key(key):
            raise VideoError("private clips must be under ask-dipak/")
        return _url(f"{prefix}/{key}", extensions, "clip media")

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
                media["src"] = address(media["src"], _VIDEO)
            if "poster" in media:
                media["poster"] = address(media["poster"], _POSTER)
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
                "src": address(recording["src"], _VIDEO),
                "poster": address(recording["poster"], _POSTER),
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
    visible = {
        lesson: deliverable
        for lesson, video in state["videos"].items()
        if (deliverable := _with_clips(video, clips_base_url, allow_pending=allow_pending))
        is not None
    }
    if clips_base_url and allow_pending and _PREVIEW_LESSON not in visible:
        visible[_PREVIEW_LESSON] = dict(_AI_PLACEHOLDER)
    return visible


async def served_for_workspace(
    db: AsyncSession, settings: Settings, tenant_id: UUID | None
) -> dict[str, Any]:
    base = (
        settings.ask_dipak_answer_clips_media_base_url
        if settings.ask_dipak_answer_clips_enabled
        else None
    )
    # Private delivery without its own complete credentials: no clips (fail closed).
    if base and base.rstrip("/") == r2_media.BASE_PATH and not r2_media.configured(settings):
        base = None
    return await served(
        db,
        clips_base_url=base,
        allow_pending=tenant_id in settings.ask_dipak_answer_clips_allowed_org_ids,
    )


def includes_clip_media(visible: Mapping[str, Any], url: str) -> bool:
    """Only URLs exposed by the clip catalogue can be requested from private R2."""
    return any(
        item.get(field) == url
        for video in visible.values()
        if video.get("clips")
        for item in (video, *video["clips"])
        for field in ("src", "poster")
    )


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
    has_withdrawn = (
        isinstance(raw_videos, Mapping)
        and _PREVIEW_LESSON in raw_videos
        and _PREVIEW_LESSON not in before["videos"]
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


__all__ = [
    "OFF",
    "VideoError",
    "check_video",
    "current",
    "includes_clip_media",
    "record",
    "served",
    "served_for_workspace",
    "state_of",
]
