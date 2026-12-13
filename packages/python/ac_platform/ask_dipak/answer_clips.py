"""Reviewed recording metadata and deterministic answer matching."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping
from datetime import datetime
from typing import Annotated, Any, Literal, get_args

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

_OBJECT_KEY = re.compile(r"[A-Za-z0-9._~/-]+")
_IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")
# Keep the common words in the same groups as the web matcher for comparison.
_COMMON = frozenset(
    (  # noqa: SIM905
        "the and you your yours they them their what that this with for are not but "
        "can will would should could have has had was were from into about when then "
        "than there here just also only very more most some any all its it's our out "
        "one two who how why which been being does did don't sir ask say said "
        "है हैं में के की को से और नहीं भी तो कि एक यह वह आप हम ये वो पर था थी "
        "करें करो करना होता होती कोई कुछ अगर लिए साथ बात"
    ).split()
)
DisplayTitle = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]
Second = Annotated[float, Field(ge=0, allow_inf_nan=False)]
VideoSource = Literal["none", "recorded", "ai_character", "edit"]
ApprovalState = Literal["pending", "approved", "rejected"]
DEFAULT_VIDEO_SOURCE: VideoSource = "ai_character"
VIDEO_SOURCES = get_args(VideoSource)
APPROVAL_STATES = get_args(ApprovalState)


def _object_key(value: str, suffixes: tuple[str, ...]) -> str:
    key = value.removeprefix("/")
    if (
        not _OBJECT_KEY.fullmatch(key)
        or ".." in key
        or any(part in {"", "."} for part in key.split("/"))
        or not key.lower().endswith(suffixes)
    ):
        raise ValueError("expected an R2 object key with a supported file extension")
    return key


class TranscriptLine(BaseModel):
    model_config = ConfigDict(strict=True)
    start: Second
    end: Second
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]


class LessonClip(BaseModel):
    model_config = ConfigDict(strict=True)
    id: str = Field(pattern=r"^[a-z0-9-]{1,40}$")
    start: Second
    end: Second
    title: DisplayTitle
    keywords: list[
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    ] = Field(max_length=40)
    primary: bool | None = None
    src: str | None = Field(default=None, max_length=300)
    poster: str | None = Field(default=None, max_length=300)
    voice: Literal["own", "clone"]
    video_source: VideoSource = DEFAULT_VIDEO_SOURCE
    approval_state: ApprovalState
    approved_by: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)] | None = (
        Field(default=None, max_length=120)
    )
    approved_at: AwareDatetime | None = Field(default=None, strict=False)

    @field_validator("src")
    @classmethod
    def video_key(cls, value: str | None) -> str | None:
        return _object_key(value, (".mp4",)) if value is not None else None

    @field_validator("poster")
    @classmethod
    def poster_key(cls, value: str | None) -> str | None:
        return _object_key(value, _IMAGE_SUFFIXES) if value is not None else None

    @field_validator("approved_at", mode="before")
    @classmethod
    def approval_timestamp(cls, value: Any) -> Any:
        if value is not None and not isinstance(value, str | datetime):
            raise ValueError("expected an ISO 8601 timestamp with a timezone")
        if isinstance(value, str):
            return datetime.fromisoformat(value)
        return value

    @model_validator(mode="before")
    @classmethod
    def default_generated_voice(cls, data: Any) -> Any:
        if (
            isinstance(data, Mapping)
            and "voice" not in data
            and data.get("video_source") != "recorded"
        ):
            return {**data, "voice": "clone"}
        return data

    @model_validator(mode="after")
    def check_provenance(self) -> LessonClip:
        if self.video_source == "ai_character" and self.voice != "clone":
            raise ValueError("an AI character requires Dipak's voice clone")
        if self.approval_state == "approved" and (
            self.approved_by != "dipak" or self.approved_at is None
        ):
            raise ValueError("an approved clip requires Dipak's approval and a timestamp")
        return self


class Recording(BaseModel):
    """One recording in the review JSON, with media paths relative to the R2 base."""

    model_config = ConfigDict(strict=True)
    src: str = Field(max_length=300)
    poster: str = Field(max_length=300)
    seconds: int = Field(gt=0)
    video_source: VideoSource = DEFAULT_VIDEO_SOURCE
    title: DisplayTitle
    transcript: list[TranscriptLine] = Field(min_length=1, max_length=400)
    clips: list[LessonClip] = Field(min_length=1, max_length=24)

    @field_validator("src")
    @classmethod
    def video_key(cls, value: str) -> str:
        return _object_key(value, (".mp4",))

    @field_validator("poster")
    @classmethod
    def poster_key(cls, value: str) -> str:
        return _object_key(value, _IMAGE_SUFFIXES)

    @model_validator(mode="after")
    def check_ranges(self) -> Recording:
        if any(not line.start <= line.end <= self.seconds for line in self.transcript):
            raise ValueError("transcript line is outside the recording")
        if any(clip.end > self.seconds or clip.end - clip.start < 3 for clip in self.clips):
            raise ValueError("clip is outside the recording or shorter than three seconds")
        if len({clip.id for clip in self.clips}) != len(self.clips):
            raise ValueError("clip IDs must be unique within a recording")
        keys = [clip.src for clip in self.clips if clip.src is not None]
        # The cut must be its own file. A fragment of the shared recording exposes the whole file.
        if self.src in keys or len(set(keys)) != len(keys):
            raise ValueError("each standalone clip needs a distinct object key")
        if any(
            clip.src is None
            and clip.video_source != "none"
            and clip.video_source != self.video_source
            for clip in self.clips
        ):
            raise ValueError("a clip from the shared recording must have the same video source")
        return self


def _words(text: str) -> set[str]:
    # Match the letters, marks, numbers and apostrophes used by the web matcher.
    tokens = "".join(
        char if char == "'" or unicodedata.category(char)[0] in "LMN" else " " for char in text
    ).split()
    words = {word.replace("'", "") for word in tokens}
    return {word for word in words - _COMMON if len(word) >= 3}


def _pick(video: Mapping[str, Any], text: str) -> str:
    text = unicodedata.normalize("NFC", text.lower())
    words = _words(text)
    clips = video["clips"]
    best = next((clip for clip in clips if clip.get("primary")), clips[0])
    highest = 0
    for clip in clips:
        keywords = [unicodedata.normalize("NFC", keyword.lower()) for keyword in clip["keywords"]]
        matches = sum(keyword in (text if " " in keyword else words) for keyword in keywords)
        spoken = " ".join(
            line["text"]
            for line in video["transcript"]
            if line["end"] > clip["start"] + 0.2 and line["start"] < clip["end"] - 0.2
        )
        score = 3 * matches + len(words & _words(unicodedata.normalize("NFC", spoken.lower())))
        if score > highest or (score == highest and score > 0 and clip.get("primary")):
            best, highest = clip, score
    return str(best["id"])


def pick(message: Mapping[str, Any], videos: Mapping[str, Any]) -> dict[str, str] | None:
    """Match an assistant answer to the first cited lesson with approved clips."""
    text = message.get("text")
    if (
        not videos
        or message.get("role") != "assistant"
        or message.get("source") == "diagnosis"
        or not isinstance(text, str)
        or not text.strip()
    ):
        return None
    lessons = message.get("lesson_ids")
    for lesson in (
        message.get("lesson_id"),
        *(lessons if isinstance(lessons, list | tuple) else ()),
        message.get("related_lesson_id"),
    ):
        if isinstance(lesson, str) and (video := videos.get(lesson)) and video.get("clips"):
            return {"lesson_id": lesson, "clip_id": _pick(video, text)}
    return None
