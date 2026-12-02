"""Native speech contracts shared by the admin probe and approved call worker.

The probe sends generated silence only. Real calls still require the classic
source-bound reservation, price and permission and use its bounded transport.
No translation to chat, silent model change, additional retry or speech fallback.
"""

from __future__ import annotations

import io
import json
import wave
from dataclasses import dataclass
from typing import Any

from ac_platform.provider_hub.adapters import MODEL, Answer, Failure, HttpAdapter, Usage

MODELS = {"deepgram": frozenset({"nova-3"}), "elevenlabs": frozenset({"scribe_v2"})}


@dataclass(frozen=True, slots=True)
class NativeSpeech:
    operation: str
    suffix: str
    params: dict[str, str]
    fields: dict[str, str]
    binary: bool


def native_speech(provider: str, model: str) -> NativeSpeech:
    if provider not in MODELS or model not in MODELS[provider]:
        raise Failure("provider_speech_model_unsupported")
    if provider == "elevenlabs":
        return NativeSpeech(
            "transcribe_scribe_v2",
            "/speech-to-text",
            {},
            {
                "model_id": model,
                "timestamps_granularity": "word",
                "diarize": "true",
                "tag_audio_events": "false",
            },
            False,
        )
    return NativeSpeech(
        "transcribe_deepgram_nova3",
        "/listen",
        {
            "model": model,
            "language": "multi",
            "mip_opt_out": "true",
            "smart_format": "true",
            "punctuate": "true",
            "diarize": "true",
            "utterances": "true",
            "paragraphs": "true",
        },
        {},
        True,
    )


def synthetic_audio() -> bytes:
    """Quarter-second mono PCM WAV, generated locally without a recording."""
    stream = io.BytesIO()
    with wave.open(stream, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(b"\x00\x00" * 4000)
    return stream.getvalue()


class SpeechAdapter(HttpAdapter):
    def models(self) -> list[str] | None:
        kind = self.connection.kind
        if kind not in MODELS:
            raise Failure("provider_requires_speech")
        result = self._json("GET", "/models")
        if result is None:
            return None
        # ElevenLabs' public list mostly describes TTS; if Scribe is absent,
        # manual entry plus a real speech test is required, never a fake listing.
        items = result.get("stt") if kind == "deepgram" and isinstance(result, dict) else result
        if not isinstance(items, list):
            raise Failure("provider_models_invalid")
        values = [
            item.get("canonical_name") or item.get("name")
            if kind == "deepgram"
            else item.get("model_id")
            for item in items
            if isinstance(item, dict)
        ]
        supported = list(
            dict.fromkeys(
                value
                for value in values
                if isinstance(value, str)
                and MODEL.fullmatch(value)
                and value in MODELS[kind]
                and self.connection.key not in value
            )
        )
        return supported or None

    def test(self, model: str) -> Answer:
        options = native_speech(self.connection.kind, model)
        audio = synthetic_audio()
        payload: dict[str, Any] = {"params": options.params}
        if options.binary:
            payload["content"] = audio
        else:
            payload.update(data=options.fields, files={"file": ("probe.wav", audio, "audio/wav")})
        result = self._json("POST", options.suffix, **payload)
        try:
            # Decode before checking reflection, including JSON-unicode escapes.
            if self.connection.key in json.dumps(result, ensure_ascii=False):
                raise ValueError
            text = (
                result["text"]
                if self.connection.kind == "elevenlabs"
                else result["results"]["channels"][0]["alternatives"][0]["transcript"]
            )
            if not isinstance(text, str):
                raise ValueError
        except (KeyError, IndexError, TypeError, ValueError):
            raise Failure("provider_response_invalid") from None
        # A speech API does not report LLM tokens. Never present zero as measured
        # usage or return a remote transcript/error to the admin browser.
        return Answer("", [], Usage())
