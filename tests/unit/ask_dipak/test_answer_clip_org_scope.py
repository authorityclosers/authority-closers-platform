"""The OB03 preview clip reaches the allowlisted organisation only (owner, 17 Dec 2026:
live in the Authority Closers org only; every other org stays off)."""

import asyncio
import json
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from pydantic import SecretStr

from ac_platform.application.settings import Settings
from ac_platform.ask_dipak import r2_media, videos

ROOT = Path(__file__).resolve().parents[3]
PREVIEW = ROOT / "scripts/data-changes/ask-dipak/ob03-preview.json"
AC_ORG = uuid4()
OTHER_ORG = uuid4()


def _stored() -> dict[str, Any]:
    clips = json.loads(PREVIEW.read_text(encoding="utf-8"))["videos"]
    ob03 = videos.check_video(
        "OB03",
        "/dev-media/ask-dipak/ob03/lesson.mp4",
        "/dev-media/ask-dipak/ob03/lesson.jpg",
        182,
        clips=clips["OB03"],
    )
    return {"enabled": True, "videos": {"OB03": ob03}}


def _settings(**update: Any) -> Settings:
    unset: dict[str, Any] = {
        "ask_dipak_answer_clips_enabled": False,
        "ask_dipak_answer_clips_media_base_url": None,
        "ask_dipak_answer_clips_allowed_org_ids": frozenset(),
        "ask_dipak_media_r2_endpoint": "",
        "ask_dipak_media_r2_bucket": "",
        "ask_dipak_media_r2_access_key_id": SecretStr(""),
        "ask_dipak_media_r2_secret_access_key": SecretStr(""),
    }
    return Settings.model_construct(**{**unset, **update})


def _served(settings: Settings, tenant: UUID | None) -> dict[str, Any]:
    return asyncio.run(videos.served_for_workspace(None, settings, tenant))  # type: ignore[arg-type]


@pytest.fixture(autouse=True)
def _catalogue(monkeypatch: pytest.MonkeyPatch) -> None:
    stored = _stored()

    async def current(_db: Any) -> dict[str, Any]:
        return stored

    monkeypatch.setattr(videos, "current", current)


def _has_dipak_clip(visible: dict[str, Any]) -> bool:
    video = visible.get("OB03") or {}
    return bool(video.get("clips")) and not video.get("placeholder")


MEDIA_TOKEN = {
    "ask_dipak_media_r2_endpoint": f"https://{'0' * 32}.r2.cloudflarestorage.com",
    "ask_dipak_media_r2_bucket": "ac-ask-dipak-media",
    "ask_dipak_media_r2_access_key_id": SecretStr("synthetic-key"),
    "ask_dipak_media_r2_secret_access_key": SecretStr("synthetic-secret"),
}
ON = {
    "ask_dipak_answer_clips_enabled": True,
    "ask_dipak_answer_clips_media_base_url": r2_media.BASE_PATH,
    **MEDIA_TOKEN,
}


def test_with_the_env_unset_no_org_gets_the_clip() -> None:
    for tenant in (AC_ORG, OTHER_ORG, None):
        assert _served(_settings(), tenant) == {}


def test_only_the_allowlisted_org_gets_dipaks_clip() -> None:
    settings = _settings(**ON, ask_dipak_answer_clips_allowed_org_ids=frozenset({AC_ORG}))
    ac = _served(settings, AC_ORG)
    assert _has_dipak_clip(ac)
    assert ac["OB03"]["src"].startswith(f"{r2_media.BASE_PATH}/ask-dipak/ob03/")
    for tenant in (OTHER_ORG, None):
        assert "OB03" not in _served(settings, tenant)


def test_a_different_org_id_on_the_list_keeps_ac_off() -> None:
    settings = _settings(**ON, ask_dipak_answer_clips_allowed_org_ids=frozenset({OTHER_ORG}))
    assert "OB03" not in _served(settings, AC_ORG)
    assert _has_dipak_clip(_served(settings, OTHER_ORG))


def test_without_its_own_media_token_ac_gets_no_clip() -> None:
    no_token = {**ON, "ask_dipak_media_r2_secret_access_key": SecretStr("")}
    settings = _settings(**no_token, ask_dipak_answer_clips_allowed_org_ids=frozenset({AC_ORG}))
    assert "OB03" not in _served(settings, AC_ORG)


def test_switch_off_or_a_public_base_keeps_everyone_off() -> None:
    allowed = frozenset({AC_ORG})
    off = _settings(
        ask_dipak_answer_clips_enabled=False,
        ask_dipak_answer_clips_media_base_url=r2_media.BASE_PATH,
        ask_dipak_answer_clips_allowed_org_ids=allowed,
        **MEDIA_TOKEN,
    )
    assert "OB03" not in _served(off, AC_ORG)
    public = _settings(
        ask_dipak_answer_clips_enabled=True,
        ask_dipak_answer_clips_media_base_url="https://media.example.test",
        ask_dipak_answer_clips_allowed_org_ids=allowed,
    )
    assert not _has_dipak_clip(_served(public, AC_ORG))
