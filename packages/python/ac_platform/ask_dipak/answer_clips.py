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
# Common words in English and Hindi carry little evidence about the sales point.
_COMMON = frozenset(
    (  # noqa: SIM905
        "the and you your yours they them their what that this with for are not but "
        "can will would should could have has had was were from into about when then "
        "than there here just also only very more most some any all its it's our out "
        "one two who how why which been being does did don't sir ask say said "
        "call customer sales prospect buyer seller client lesson "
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
    org_preview_only: Literal[True] | None = None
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


def _normalize(text: str) -> str:
    text = unicodedata.normalize("NFC", text.lower())
    tokens = "".join(
        char if unicodedata.category(char)[0] in "LMN" else " "
        for char in text.replace("'", "").replace("’", "")
    ).split()
    return " ".join(tokens)


def _words(normalized: str) -> set[str]:
    return {word for word in normalized.split() if len(word) >= 3 and word not in _COMMON}


def pick(
    message: Mapping[str, Any], videos: Mapping[str, Any], *, question: str = ""
) -> dict[str, Any] | None:
    """Find a relevant, timed transcript excerpt among the clips this workspace can see."""
    text = message.get("text")
    if (
        not videos
        or message.get("role") != "assistant"
        or message.get("source") == "diagnosis"
        or not isinstance(text, str)
        or not text.strip()
    ):
        return None
    cited = message.get("lesson_ids")
    references = (
        message.get("lesson_id"),
        *(cited if isinstance(cited, list | tuple) else ()),
        message.get("related_lesson_id"),
    )
    lessons = dict.fromkeys([ref for ref in references if isinstance(ref, str)] + list(videos))
    asked, answered = _normalize(question), _normalize(text)
    question_words, answer_words = _words(asked), _words(answered)
    query_words = question_words | answer_words
    best = None
    highest = (0, 0, False)
    for order, lesson in enumerate(lessons):
        video = videos.get(lesson, {})
        for clip in video.get("clips", []):
            lines = [
                line
                for line in video["transcript"]
                if clip["start"] <= line["start"] < line["end"] <= clip["end"]
            ]
            if not lines:
                continue
            keywords = {_normalize(keyword) for keyword in clip["keywords"]} - {""}
            asked_matches = sum(f" {key} " in f" {asked} " for key in keywords)
            answered_matches = sum(f" {key} " in f" {answered} " for key in keywords)
            spoken = [_words(_normalize(line["text"])) for line in lines]
            clip_words = set().union(*spoken)
            if not (asked_matches or answered_matches or len(query_words & clip_words) >= 2):
                continue
            score = (
                3 * (2 * asked_matches + answered_matches)
                + 2 * len(question_words & clip_words)
                + len(answer_words & clip_words)
            )
            rank = (score, -order, bool(clip.get("primary")))
            if rank > highest:
                matching = [
                    line for line, words in zip(lines, spoken, strict=True) if words & query_words
                ]
                # Keywords can match a translated reply even when the transcript is in Hindi.
                start = min(line["start"] for line in matching or lines)
                end = max(line["end"] for line in matching or lines)
                best = {
                    "lesson_id": lesson,
                    "clip_id": clip["id"],
                    "start": start,
                    "end": end,
                    "transcript": sorted(
                        (line for line in lines if start <= line["start"] and line["end"] <= end),
                        key=lambda line: line["start"],
                    ),
                }
                highest = rank
    return best
