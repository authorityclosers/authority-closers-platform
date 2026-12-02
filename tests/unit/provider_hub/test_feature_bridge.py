"""The bridge must preserve feature requests until pre-admission routing is ready."""

from __future__ import annotations

import json

import httpx
import pytest

from ac_platform.provider_hub import runtime


@pytest.mark.parametrize(
    "feature",
    [
        "call_transcription",
        "call_facts",
        "call_report",
        "one_pass.transcription",
        "one_pass.analysis",
        "pointer_review",
        "brain4_shadow",
        "call_data.fast",
        "call_data.deep",
        "lead_desk_ai",
        "partner_quote_facts",
    ],
)
def test_each_existing_feature_keeps_native_request_until_explicit_activation(
    feature: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AC_AI_HUB_EXECUTION", raising=False)
    monkeypatch.setattr(
        runtime, "database", lambda: pytest.fail("must not touch database before activation")
    )
    body = {"contents": [{"parts": [{"text": "synthetic input"}]}], "service_tier": "flex"}
    expected = httpx.Response(200, json={"unchanged": True})
    calls = []

    def legacy() -> httpx.Response:
        calls.append(json.dumps(body))
        return expected

    assert runtime.gemini_post(feature, "existing-model", body, legacy) is expected
    assert len(calls) == 1 and body["service_tier"] == "flex"


def test_key_fallback_does_not_read_settings_or_replace_explicit_legacy_key_without_database(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(runtime, "database", lambda: None)
    monkeypatch.setattr(runtime, "scope", lambda: pytest.fail("no database configured"))
    assert runtime.saved_key("gemini", "fictional-key") == "fictional-key"
