import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from ac_platform.application.settings import Settings
from ac_platform.ask_dipak import answer_clips

FIXTURE = Path(__file__).resolve().parents[2] / "fixtures/ask_dipak_answer_clips.json"


def test_answer_clips_settings_are_opt_in(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AC_ASK_DIPAK_ANSWER_CLIPS_ENABLED", raising=False)
    monkeypatch.delenv("AC_ASK_DIPAK_ANSWER_CLIPS_MEDIA_BASE_URL", raising=False)
    defaults = Settings(_env_file=None)
    assert defaults.ask_dipak_answer_clips_enabled is False
    assert defaults.ask_dipak_answer_clips_media_base_url is None

    monkeypatch.setenv("AC_ASK_DIPAK_ANSWER_CLIPS_ENABLED", "true")
    monkeypatch.setenv("AC_ASK_DIPAK_ANSWER_CLIPS_MEDIA_BASE_URL", "/ask-dipak-media")
    enabled = Settings(_env_file=None)
    assert enabled.ask_dipak_answer_clips_enabled is True
    assert enabled.ask_dipak_answer_clips_media_base_url == "/ask-dipak-media"


def test_fixture_matches_english_hindi_and_primary_with_cited_lesson_order() -> None:
    recording = answer_clips.Recording.model_validate(
        json.loads(FIXTURE.read_text(encoding="utf-8"))["videos"]["PB03"]
    )
    videos = {"OB03": {"seconds": 61}, "PB03": recording.model_dump(exclude_none=True)}
    cited = {"role": "assistant", "source": "ai", "lesson_id": "OB03", "lesson_ids": ["PB03"]}
    for text, clip in (
        ("Confirm the next step.", "next-step"),
        ("कीमत या तुलना", "clarify-budget"),
        ("qzx unik gzt", "clarify-budget"),
    ):
        assert answer_clips.pick({**cited, "text": text}, videos) == {
            "lesson_id": "PB03",
            "clip_id": clip,
        }
    answer = {**cited, "text": "price"}
    assert answer_clips.pick({**answer, "source": "diagnosis"}, videos) is None
    assert answer_clips.pick({**answer, "role": "user"}, videos) is None
    assert answer_clips.pick({**answer, "text": "  "}, videos) is None
    assert answer_clips.pick({**answer, "lesson_ids": []}, videos) is None


@pytest.mark.parametrize("invalid", ["outside", "short", "duplicate", "reversed", "unsafe-poster"])
def test_reviewed_recording_rejects_invalid_clip_metadata(invalid: str) -> None:
    recording = json.loads(FIXTURE.read_text(encoding="utf-8"))["videos"]["PB03"]
    clips = recording["clips"]
    if invalid == "outside":
        clips[0]["end"] = recording["seconds"] + 1
    elif invalid == "short":
        clips[0]["end"] = clips[0]["start"] + 2
    elif invalid == "duplicate":
        clips[1]["id"] = clips[0]["id"]
    elif invalid == "reversed":
        recording["transcript"][0]["start"] = recording["transcript"][0]["end"] + 1
    else:
        clips[0]["poster"] = "../image.jpg"
    with pytest.raises(ValidationError):
        answer_clips.Recording.model_validate(recording)


@pytest.mark.parametrize(
    "changes",
    [
        {"approved_by": None},
        {"approved_by": "someone-else"},
        {"approved_at": None},
        {"approved_at": "2026-12-13T12:36:00"},
        {"approved_at": 123},
        {"video_source": "ai_character", "voice": "own"},
        {"video_source": "other"},
        {"voice": "other"},
        {"approval_state": "other"},
    ],
)
def test_invalid_approval_or_provenance_is_rejected(changes: dict[str, object]) -> None:
    recording = json.loads(FIXTURE.read_text(encoding="utf-8"))["videos"]["PB03"]
    recording["clips"][0].update(changes)
    with pytest.raises(ValidationError):
        answer_clips.Recording.model_validate(recording)


@pytest.mark.parametrize("source", ["ai_character", "edit"])
def test_generated_video_defaults_preserve_explicit_approval(source: str) -> None:
    raw = json.loads(FIXTURE.read_text(encoding="utf-8"))["videos"]["PB03"]
    for item in [raw, *raw["clips"]]:
        if source == "edit":
            item["video_source"] = source
        else:
            del item["video_source"]
    for clip in raw["clips"]:
        del clip["voice"]

    reviewed = answer_clips.Recording.model_validate(raw)
    assert reviewed.video_source == source
    assert all(clip.video_source == source and clip.voice == "clone" for clip in reviewed.clips)
    assert all(clip.approval_state == "approved" for clip in reviewed.clips)

    del raw["clips"][0]["approval_state"]
    with pytest.raises(ValidationError, match="approval_state"):
        answer_clips.Recording.model_validate(raw)


def test_a_standalone_clip_cannot_point_at_the_full_recording() -> None:
    recording = json.loads(FIXTURE.read_text(encoding="utf-8"))["videos"]["PB03"]
    recording["clips"][0]["src"] = "/" + recording["src"]
    with pytest.raises(ValidationError, match="distinct object key"):
        answer_clips.Recording.model_validate(recording)
