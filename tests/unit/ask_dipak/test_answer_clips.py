import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from ac_platform.application.settings import Settings
from ac_platform.ask_dipak import answer_clips

FIXTURE = (
    Path(__file__).resolve().parents[3]
    / "apps/sales-xray-web/app/review-fixture/ask-dipak-video/ob03-video.json"
)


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
        json.loads(FIXTURE.read_text(encoding="utf-8"))["videos"]["OB03"]
    )
    videos = {"PB03": {"seconds": 61}, "OB03": recording.model_dump(exclude_none=True)}
    cited = {"role": "assistant", "source": "ai", "lesson_id": "PB03", "lesson_ids": ["OB03"]}
    for text, clip in (
        ("Ask for the details on WhatsApp, then ask when to follow up.", "what-i-say"),
        ("कीमत या तुलना", "whats-stopping"),
        ("qzx unik gzt", "whats-stopping"),
    ):
        assert answer_clips.pick({**cited, "text": text}, videos) == {
            "lesson_id": "OB03",
            "clip_id": clip,
        }
    answer = {**cited, "text": "price"}
    assert answer_clips.pick({**answer, "source": "diagnosis"}, videos) is None
    assert answer_clips.pick({**answer, "role": "user"}, videos) is None
    assert answer_clips.pick({**answer, "text": "  "}, videos) is None
    assert answer_clips.pick({**answer, "lesson_ids": []}, videos) is None


@pytest.mark.parametrize("invalid", ["outside", "short", "duplicate", "reversed", "unsafe-poster"])
def test_reviewed_recording_rejects_invalid_clip_metadata(invalid: str) -> None:
    recording = json.loads(FIXTURE.read_text(encoding="utf-8"))["videos"]["OB03"]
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
