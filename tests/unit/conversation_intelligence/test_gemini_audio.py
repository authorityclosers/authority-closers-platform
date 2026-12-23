"""C2 on Gemini 3.1 Flash-Lite: the bounded request, the Files API for long audio and the
transcript contract. Fake credentials, intercepted HTTPS, fictional words only."""

import base64
import dataclasses
import hashlib
import json
import shutil
import subprocess
import tempfile
import threading
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

import ac_platform.conversation_intelligence.providers as provider_transport
from ac_platform.conversation_intelligence import gemini_audio
from ac_platform.conversation_intelligence.admin_pricing import PRICING_SNAPSHOTS
from ac_platform.conversation_intelligence.alignment import _KNOWN_TRANSCRIPT_TIMEBASES
from ac_platform.conversation_intelligence.checkpoints import canonical
from ac_platform.conversation_intelligence.inference import transcription_recipe_for_route
from ac_platform.conversation_intelligence.inference_tasks import (
    prepare_scribe_input,
    validate_scribe_result,
)
from ac_platform.conversation_intelligence.provider_registry import DEFAULT_PROVIDER_CATALOG
from ac_platform.conversation_intelligence.providers import ProviderError, ProviderResult
from tests.unit.conversation_intelligence.test_providers import client, grant

ROOT = Path(__file__).resolve().parents[3]
MODEL = "gemini-3.1-flash-lite"
AUDIO = b"RIFF-synthetic-call-audio"
SPEECH = b"ID3-synthetic-speech"
ANSWER = {
    "segments": [
        {"speaker": "B", "start": "00:04", "end": "00:09", "text": "Haan ji, main Amit."},
        {"speaker": "A", "start": "00:00", "end": "00:04", "text": "Namaste, main Rohan."},
        {"speaker": "A", "start": "00:09", "end": "", "text": "Friday ko baat karte hain."},
        {"speaker": "B", "start": "01:30", "end": "01:35", "text": "After the call ended."},
        {"speaker": "A", "start": "bad", "end": "00:10", "text": "No time."},
    ]
}


def _grant():
    return grant(AUDIO, provider="gemini", model=MODEL, operation=gemini_audio.OPERATION)


def _funded(paise: int, model: str = MODEL + ":flex"):
    """A grant whose call may cost up to ``paise``."""
    plain = grant(AUDIO, provider="gemini", model=model, operation=gemini_audio.OPERATION)
    quote = dataclasses.replace(plain.quote, max_cost_paise=paise)
    permission = dataclasses.replace(plain.permission, quote_fingerprint=quote.fingerprint)
    return dataclasses.replace(plain, quote=quote, permission=permission)


def _response(answer=ANSWER, finish="STOP"):
    return {
        "candidates": [
            {"content": {"parts": [{"text": json.dumps(answer)}]}, "finishReason": finish}
        ],
        "usageMetadata": {"promptTokenCount": 640, "candidatesTokenCount": 90},
    }


def test_short_audio_goes_inline_with_the_strict_schema(monkeypatch) -> None:
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio: SPEECH)
    seen = []

    def handler(request):
        seen.append(request)
        assert request.url == gemini_audio.URL.format(model=MODEL)
        assert request.headers["x-goog-api-key"] == "fake-never-real"
        body = json.loads(request.read())
        part = body["contents"][0]["parts"][0]["inline_data"]
        assert part == {"mime_type": "audio/mpeg", "data": base64.b64encode(SPEECH).decode()}
        config = body["generationConfig"]
        assert config["responseJsonSchema"] == gemini_audio.SCHEMA
        assert config["maxOutputTokens"] == gemini_audio.MIN_OUTPUT_TOKENS
        assert config["temperature"] == 0.0
        assert body["systemInstruction"]["parts"][0]["text"] == gemini_audio.PROMPT
        return httpx.Response(200, json=_response())

    g = _grant()
    result = client(handler).transcribe(g, AUDIO)
    assert len(seen) == 1
    assert (result.provider, result.model) == ("gemini", MODEL)
    assert result.input_sha256 == g.quote.source.source_sha256
    assert result.usage["promptTokenCount"] == 640
    transcript = gemini_audio.gemini_audio_transcript(
        result, duration_ms=60_000, source_sha256=g.quote.source.source_sha256
    )
    assert transcript["revision"] == result.response_sha256
    assert transcript["timebase_id"] == "gemini-audio-mmss-v1"
    assert transcript["speaker_identity"] == "unverified_provider_labels"
    # Ordered; the first voice heard is speaker_0; no end gets a word-count guess (five
    # words, 2 s); a segment after the call's end and one without a time are left out.
    texts = [segment["text"] for segment in ANSWER["segments"]]
    assert transcript["segments"] == [
        {"id": "s1", "speaker_id": "speaker_0", "start_ms": 0, "end_ms": 4000, "text": texts[1]},
        {"id": "s2", "speaker_id": "speaker_1", "start_ms": 4000, "end_ms": 9000, "text": texts[0]},
        {
            "id": "s3",
            "speaker_id": "speaker_0",
            "start_ms": 9000,
            "end_ms": 11000,
            "text": texts[2],
        },
    ]


def test_long_audio_goes_through_the_files_api_and_is_removed(monkeypatch) -> None:
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio: SPEECH)
    monkeypatch.setattr(gemini_audio, "INLINE_AUDIO_BYTES", 4)
    upload = gemini_audio.UPLOAD_URL + "?upload_id=synthetic"
    uri = gemini_audio.FILES_URL + "files/synthetic"
    calls = []

    def handler(request):
        calls.append((request.method, str(request.url)))
        if request.url == gemini_audio.UPLOAD_URL:
            assert request.headers["x-goog-upload-header-content-length"] == str(len(SPEECH))
            return httpx.Response(200, headers={"x-goog-upload-url": upload}, json={})
        if str(request.url) == upload:
            assert "x-goog-api-key" not in request.headers
            assert request.read() == SPEECH
            return httpx.Response(
                200, json={"file": {"name": "files/synthetic", "uri": uri, "state": "ACTIVE"}}
            )
        if request.method == "DELETE":
            return httpx.Response(200, json={})
        body = json.loads(request.read())
        part = body["contents"][0]["parts"][0]
        assert part == {"file_data": {"mime_type": "audio/mpeg", "file_uri": uri}}
        return httpx.Response(200, json=_response())

    client(handler).transcribe(_grant(), AUDIO)
    assert [method for method, _ in calls] == ["POST", "POST", "POST", "DELETE"]
    assert calls[-1][1] == uri


def test_an_upload_address_elsewhere_or_a_failed_answer_still_cleans_up(monkeypatch) -> None:
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio: SPEECH)
    monkeypatch.setattr(gemini_audio, "INLINE_AUDIO_BYTES", 4)
    calls = []

    def elsewhere(request):
        calls.append(request.method)
        return httpx.Response(200, headers={"x-goog-upload-url": "https://elsewhere.test/u"})

    with pytest.raises(ProviderError, match="gemini_audio_upload_failed"):
        client(elsewhere).transcribe(_grant(), AUDIO)
    assert calls == ["POST"]  # nothing sent anywhere else, no generate request

    upload = gemini_audio.UPLOAD_URL + "?upload_id=synthetic"
    deleted = []

    def failing(request):
        if request.url == gemini_audio.UPLOAD_URL:
            return httpx.Response(200, headers={"x-goog-upload-url": upload})
        if str(request.url) == upload:
            info = {"name": "files/x", "uri": gemini_audio.FILES_URL + "files/x"}
            return httpx.Response(200, json={"file": info})
        if request.method == "DELETE":
            deleted.append(str(request.url))
            return httpx.Response(200)
        return httpx.Response(503, json={"error": {"status": "UNAVAILABLE"}})

    with pytest.raises(ProviderError, match="provider_http_503"):
        client(failing).transcribe(_grant(), AUDIO)
    assert deleted == [gemini_audio.FILES_URL + "files/x"]


def test_changed_audio_or_a_failed_transcode_never_reaches_the_network(monkeypatch) -> None:
    def never(_request):
        raise AssertionError("no network")

    transcoded = []
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio: transcoded.append(1) or SPEECH)
    with pytest.raises(ProviderError, match="provider_dispatch_not_authorized"):
        client(never).transcribe(_grant(), AUDIO + b"changed")
    assert transcoded == []

    def broken(_audio):
        raise gemini_audio.GeminiAudioError("gemini_audio_transcode_failed")

    monkeypatch.setattr(gemini_audio, "speech_mp3", broken)
    with pytest.raises(ProviderError, match="gemini_audio_transcode_failed"):
        client(never).transcribe(_grant(), AUDIO)


def _result(payload, *, model=MODEL, provider="gemini"):
    raw = json.dumps(payload).encode()
    source = hashlib.sha256(AUDIO).hexdigest()
    return ProviderResult(
        provider, model, None, hashlib.sha256(raw).hexdigest(), raw, payload, {}, source
    ), source


@pytest.mark.parametrize(
    ("payload", "code"),
    [
        (_response(finish="MAX_TOKENS"), "gemini_audio_answer_too_long"),
        ({"candidates": [{"content": {"parts": [{"text": "not json"}]}}]}, "unreadable"),
        ({"nothing": True}, "gemini_audio_response_invalid"),
        (_response({"segments": "x"}), "gemini_audio_segments_invalid"),
        (_response({"segments": [{"speaker": "A", "start": "99:00", "text": "x"}]}), "empty"),
    ],
)
def test_bad_answers_fail_closed_with_fixed_codes(payload, code) -> None:
    result, source = _result(payload)
    with pytest.raises(ProviderError, match=code):
        gemini_audio.gemini_audio_transcript(result, duration_ms=60_000, source_sha256=source)


def test_only_this_route_and_source_make_a_transcript() -> None:
    for kwargs in ({"model": "gemini-3.8-flash"}, {"provider": "elevenlabs"}):
        result, source = _result(_response(), **kwargs)
        with pytest.raises(ProviderError, match="gemini_audio_transcript_invalid"):
            gemini_audio.gemini_audio_transcript(result, duration_ms=60_000, source_sha256=source)
    result, _ = _result(_response())
    with pytest.raises(ProviderError, match="gemini_audio_transcript_invalid"):
        gemini_audio.gemini_audio_transcript(result, duration_ms=60_000, source_sha256="b" * 64)


def test_the_route_is_one_c2_recipe_priced_and_catalogued() -> None:
    source = hashlib.sha256(AUDIO).hexdigest()
    prepared = prepare_scribe_input(
        source, 60_000, content_type="audio/wav", provider="gemini", model=MODEL
    )
    assert prepared.operation == gemini_audio.OPERATION
    assert transcription_recipe_for_route("gemini", MODEL) == gemini_audio.RECIPE
    result, _ = _result(_response())
    output = validate_scribe_result(result, prepared, duration_ms=60_000)
    assert output.data()["timebase_id"] == gemini_audio.TIMEBASE
    assert gemini_audio.TIMEBASE in _KNOWN_TRANSCRIPT_TIMEBASES
    snapshot = PRICING_SNAPSHOTS[("gemini", MODEL)]
    evidence = ROOT / "docs/ops/pricing-evidence/gemini-3.1-flash-lite-audio-20261021.md"
    assert hashlib.sha256(evidence.read_bytes()).hexdigest() == snapshot.evidence_sha256
    assert snapshot.rate_basis == "per_minute" and str(snapshot.usd_per_minute) == "0.0030"
    gemini = next(p for p in DEFAULT_PROVIDER_CATALOG.providers if p.provider_id == "gemini")
    model = next(m for m in gemini.models if m.model_id == MODEL)
    assert model.support_for("asr") == "implemented"


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed here")
def test_speech_mp3_is_mono_speech_mp3(tmp_path) -> None:
    wav = tmp_path / "tone.wav"
    subprocess.run(  # noqa: S603
        [  # noqa: S607
            "ffmpeg",
            "-nostdin",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            str(wav),
        ],
        check=True,
        timeout=60,
    )
    mp3 = gemini_audio.speech_mp3(wav.read_bytes())
    assert mp3[:3] == b"ID3" or mp3[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xe3")
    part = gemini_audio.cut(mp3, 500, 1_000)
    assert part and len(part) < len(mp3)
    with pytest.raises(gemini_audio.GeminiAudioError, match="transcode_failed"):
        gemini_audio.speech_mp3(b"not audio at all")


needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="no ffmpeg here")
WORKER_TMP_BYTES = 64 * 1024 * 1024  # the production worker's whole writable /tmp
TEMPORARY_FILES = ("TemporaryDirectory", "NamedTemporaryFile", "TemporaryFile", "mkstemp")


def _make_audio(*args: str) -> None:
    subprocess.run(  # noqa: S603
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", *args],  # noqa: S607
        check=True,
        timeout=120,
    )


def _refuse_temporary_files(patch: pytest.MonkeyPatch) -> None:
    def refuse(*_args, **_kwargs):
        raise AssertionError("a temporary file was made")

    for name in TEMPORARY_FILES:
        patch.setattr(tempfile, name, refuse)


def _frames(mp3: bytes) -> bytes:
    """The MP3 without its leading ID3v2 tag."""
    if mp3[:3] != b"ID3":
        return mp3
    return mp3[10 + ((mp3[6] << 21) | (mp3[7] << 14) | (mp3[8] << 7) | mp3[9]) :]


@pytest.fixture(scope="module")
def long_call(tmp_path_factory):
    """A 320 kbps stereo MP3 bigger than the worker's whole /tmp (68 MB, 28.5 minutes: a
    30-second tone repeated frame for frame, untagged so the copies are one stream) and its
    speech MP3, made with every temporary file refused."""
    chunk = tmp_path_factory.mktemp("long-call") / "chunk.mp3"
    _make_audio(
        *("-f", "lavfi", "-i", "sine=frequency=440:duration=30", "-ac", "2", "-ar", "44100"),
        *("-b:a", "320k", "-write_xing", "0", "-id3v2_version", "0", "-f", "mp3", str(chunk)),
    )
    copies = -(-(WORKER_TMP_BYTES + 1) // chunk.stat().st_size)
    source = chunk.read_bytes() * copies
    with pytest.MonkeyPatch.context() as patch:
        _refuse_temporary_files(patch)
        speech = gemini_audio.speech_mp3(source)
    return SimpleNamespace(source=source, speech=speech)


@needs_ffmpeg
def test_a_call_bigger_than_the_workers_tmp_transcodes_without_temporary_files(long_call):
    """Dipak's 58-minute call (a 52.4 MB MP3, 17 Dec 2026) failed in production: the
    source and its speech MP3 written to the worker's 64 MB /tmp did not fit."""
    assert len(long_call.source) > WORKER_TMP_BYTES
    source_seconds = len(long_call.source) / 40_000  # 320 kbps
    assert abs(gemini_audio.speech_ms(long_call.speech) / 1000 - source_seconds) < 2
    assert gemini_audio.streams_from_pipe(long_call.source)


@needs_ffmpeg
def test_parts_cut_on_a_pipe_are_the_frames_a_file_gave(long_call, tmp_path, monkeypatch):
    _refuse_temporary_files(monkeypatch)
    speech = long_call.speech
    plan = gemini_audio.plan_parts(gemini_audio.speech_ms(speech))
    assert len(plan) == 3
    call, old = tmp_path / "call.mp3", tmp_path / "part.mp3"
    call.write_bytes(speech)
    for offset, length in plan:
        part = gemini_audio.cut(speech, offset, length)
        assert abs(gemini_audio.speech_ms(part) - length) < 100
        # The file-to-file cut this replaced: the same frames, plus the file's Info frame.
        seek = ("-ss", f"{offset / 1000:.3f}", "-t", f"{length / 1000:.3f}")
        _make_audio(*seek, "-i", str(call), "-c", "copy", "-f", "mp3", str(old))
        before = _frames(old.read_bytes())
        assert before.endswith(_frames(part))
        assert 0 <= len(before) - len(_frames(part)) <= 512


@needs_ffmpeg
def test_a_part_comes_from_the_speech_itself_and_is_as_long_as_it_was_asked(long_call, monkeypatch):
    def refuse(*_args):
        raise AssertionError("a second ffmpeg run")

    monkeypatch.setattr(gemini_audio, "_ffmpeg", refuse)
    speech = long_call.speech
    for offset, length in gemini_audio.plan_parts(gemini_audio.speech_ms(speech)):
        part = gemini_audio.cut(speech, offset, length)
        assert abs(gemini_audio.speech_ms(part) - length) < 100
        assert _frames(part)[:3] == gemini_audio.FRAME_START


def test_a_part_starts_with_the_frame_that_holds_its_offset():
    tag = b"ID3\x04\x00\x00\x00\x00\x00\x02ab"
    frames = [
        gemini_audio.FRAME_START + bytes([n % 256]) * (gemini_audio.FRAME_BYTES - 3)
        for n in range(1_000)
    ]
    for head in (b"", tag):
        speech = head + b"".join(frames)
        assert gemini_audio.cut(speech, 3_600, 7_200) == head + b"".join(frames[100:300])
        assert gemini_audio.cut(speech, 3_610, 7_200) == head + b"".join(frames[100:301])
        assert gemini_audio.cut(speech, 35_000, 9_000) == head + b"".join(frames[972:])


@needs_ffmpeg
def test_an_m4a_indexed_at_its_end_still_transcodes_from_a_small_temporary_file(
    tmp_path, monkeypatch
):
    late, early = tmp_path / "late.m4a", tmp_path / "early.m4a"
    _make_audio("-f", "lavfi", "-i", "sine=frequency=300:duration=20", "-c:a", "aac", str(late))
    _make_audio("-i", str(late), "-c", "copy", "-movflags", "+faststart", str(early))
    assert not gemini_audio.streams_from_pipe(late.read_bytes())
    assert gemini_audio.streams_from_pipe(early.read_bytes())
    folders = []
    real = tempfile.TemporaryDirectory
    monkeypatch.setattr(
        tempfile, "TemporaryDirectory", lambda **kwargs: folders.append(1) or real(**kwargs)
    )
    for source in (late, early):
        speech = gemini_audio.speech_mp3(source.read_bytes())
        assert abs(gemini_audio.speech_ms(speech) - 20_000) < 500
    assert folders == [1]  # only the one indexed at its end used a file

    monkeypatch.setattr(gemini_audio, "TEMPFILE_SOURCE_BYTES", late.stat().st_size - 1)
    with pytest.raises(gemini_audio.GeminiAudioError, match="^gemini_audio_transcode_failed$"):
        gemini_audio.speech_mp3(late.read_bytes())
    assert folders == [1]  # too big for /tmp: no file, the code it always had


def _box(kind: bytes, body: bytes = b"") -> bytes:
    return (8 + len(body)).to_bytes(4, "big") + kind + body


LARGE_FREE = b"\x00\x00\x00\x01free" + (16).to_bytes(8, "big")  # a 64-bit box size


@pytest.mark.parametrize(
    ("source", "streams"),
    [
        (b"ID3\x04\x00\x00" + bytes(40), True),
        (b"RIFF\x24\x00\x00\x00WAVEfmt ", True),
        (_box(b"ftyp", b"M4A ") + _box(b"moov") + _box(b"mdat", b"au"), True),
        (_box(b"ftyp", b"M4A ") + _box(b"free") + _box(b"mdat", b"au") + _box(b"moov"), False),
        (_box(b"wide") + _box(b"mdat", b"au") + _box(b"moov"), False),
        (_box(b"ftyp", b"isom") + _box(b"mdat") + _box(b"moov") + _box(b"mdat", b"au"), True),
        (_box(b"ftyp", b"3gp4") + LARGE_FREE + _box(b"moov") + _box(b"mdat", b"au"), True),
        (_box(b"ftyp", b"isom") + _box(b"mdat", b"au"), False),
        (_box(b"ftyp", b"isom") + b"\x00\x00\x00\x00mdat", False),
    ],
)
def test_only_mp4s_indexed_after_their_audio_do_not_stream_from_a_pipe(source, streams):
    assert gemini_audio.streams_from_pipe(source) is streams


def test_transcode_failures_keep_their_codes_and_a_timeout_is_final(monkeypatch) -> None:
    calls = []

    def timed_out(argv, **kwargs):
        calls.append((argv, kwargs))
        raise subprocess.TimeoutExpired(argv, kwargs["timeout"])

    monkeypatch.setattr(gemini_audio.subprocess, "run", timed_out)
    with pytest.raises(gemini_audio.GeminiAudioError, match="^gemini_audio_transcode_failed$"):
        gemini_audio.speech_mp3(b"ID3 a short call", ffmpeg="/usr/bin/ffmpeg", timeout=7)
    with pytest.raises(gemini_audio.GeminiAudioError, match="^gemini_audio_transcode_failed$"):
        gemini_audio.cut(b"ID3 its speech", 600_000, 630_000, ffmpeg="/usr/bin/ffmpeg", timeout=7)
    assert len(calls) == 2  # no second try from a temporary file after a timeout
    (speech_argv, speech_run), (cut_argv, cut_run) = calls
    assert speech_argv == [
        "/usr/bin/ffmpeg",
        *("-loglevel", "error", "-i", "pipe:0", "-vn", "-ac", "1", "-ar", "16000"),
        *("-b:a", "32k", "-f", "mp3", "pipe:1"),
    ]
    assert cut_argv == [
        "/usr/bin/ffmpeg",
        *("-loglevel", "error", "-ss", "600.000", "-t", "630.000", "-i", "pipe:0"),
        *("-c", "copy", "-f", "mp3", "pipe:1"),
    ]
    assert speech_run["input"] == b"ID3 a short call" and cut_run["input"] == b"ID3 its speech"
    for run in (speech_run, cut_run):
        assert run["timeout"] == 7 and run["env"] == {"PATH": "/usr/bin:/bin"}
        assert run["check"] is True and run["capture_output"] is True

    monkeypatch.setattr(gemini_audio.shutil, "which", lambda _name: None)
    with pytest.raises(
        gemini_audio.GeminiAudioError, match="^gemini_audio_transcoder_unavailable$"
    ):
        gemini_audio.speech_mp3(b"ID3 a short call")
    with pytest.raises(
        gemini_audio.GeminiAudioError, match="^gemini_audio_transcoder_unavailable$"
    ):
        gemini_audio.cut(b"ID3 its speech", 0, 1_000)


@pytest.mark.parametrize("big", [False, True])
def test_a_pipe_failure_retries_from_a_file_only_for_a_small_source(monkeypatch, big) -> None:
    calls = []

    source = b"ID3 a short call"

    def fails(argv, **kwargs):
        calls.append((argv, kwargs))
        if argv[argv.index("-i") + 1] != "pipe:0":
            assert Path(argv[argv.index("-i") + 1]).read_bytes() == source
        raise subprocess.CalledProcessError(1, argv)

    monkeypatch.setattr(gemini_audio.subprocess, "run", fails)
    monkeypatch.setattr(gemini_audio, "TEMPFILE_SOURCE_BYTES", len(source) - 1 if big else 1024)
    with pytest.raises(gemini_audio.GeminiAudioError, match="^gemini_audio_transcode_failed$"):
        gemini_audio.speech_mp3(source, ffmpeg="/usr/bin/ffmpeg", timeout=7)
    assert [argv[argv.index("-i") + 1] == "pipe:0" for argv, _run in calls] == (
        [True] if big else [True, False]
    )
    if not big:
        (_pipe, first), (file_argv, second) = calls
        assert file_argv[1] == "-nostdin" and file_argv[-1] == "pipe:1"
        assert second["input"] == b"" and 0 < second["timeout"] <= first["timeout"] == 7


def test_long_calls_are_planned_as_overlapping_parts() -> None:
    minute = 60_000
    assert gemini_audio.plan_parts(10 * minute - 1) == [(0, 10 * minute - 1)]
    assert gemini_audio.plan_parts(10 * minute) == [(0, 10 * minute)]
    assert gemini_audio.plan_parts(10 * minute + 1) == [(0, 315_000), (285_000, 315_001)]
    assert gemini_audio.plan_parts(11 * minute + 30_000) == [(0, 630_000), (600_000, 90_000)]
    assert gemini_audio.plan_parts(25 * minute) == [
        (0, 10 * minute + 30_000),
        (10 * minute, 10 * minute + 30_000),
        (20 * minute, 5 * minute),
    ]
    # A tail shorter than the overlap was already heard by the last part.
    assert [offset for offset, _ in gemini_audio.plan_parts(20 * minute + 20_000)] == [
        0,
        10 * minute,
    ]
    assert len(gemini_audio.plan_parts(120 * minute)) == 12
    with pytest.raises(gemini_audio.GeminiAudioError, match="too_long"):
        gemini_audio.plan_parts(150 * minute)
    assert gemini_audio.speech_ms(b"x" * 8_000) == 2_000


def _turns(*rows):
    return {"segments": [{"speaker": s, "start": a, "end": b, "text": t} for s, a, b, t in rows]}


FIRST = _turns(
    ("A", "00:00", "05:00", "Namaste, main Rohan bol raha hoon."),
    ("B", "05:00", "10:02", "Haan ji, boliye, main Amit."),
    ("A", "10:05", "10:20", "Aapki team kitne logon ki hai abhi?"),
)
# The second part's model happened to call the prospect A and the salesperson B.
SECOND = _turns(
    ("B", "00:05", "00:20", "Aapki team kitne logon ki hai abhi?"),
    ("A", "00:21", "00:40", "Aath log hain aur revenue chaar lakh."),
    ("B", "01:00", "01:30", "Theek hai, Friday ko baat karte hain."),
)


def test_parts_join_on_the_calls_clock_with_one_speaker_per_voice() -> None:
    rows = gemini_audio.stitched_rows([(0, FIRST), (600_000, SECOND)])
    segments, _ = gemini_audio.normalized_segments(duration_ms=700_000, rows=rows)
    assert [(s["speaker_id"], s["start_ms"], s["text"][:12]) for s in segments] == [
        ("speaker_0", 0, "Namaste, mai"),
        ("speaker_1", 300_000, "Haan ji, bol"),
        # The overlap turn heard by both parts is kept once (the second part's copy).
        ("speaker_0", 605_000, "Aapki team k"),
        ("speaker_1", 621_000, "Aath log hai"),
        ("speaker_0", 660_000, "Theek hai, F"),
    ]


# Dipak's 30-minute call (11 Dec 2026), fictional words in the same shape: three parts;
# the first two join on their overlap; at the end of the second part Flash-Lite heard the
# prospect and the seller's "okay okay" as the seller's voice (A), and the third part,
# hearing the prospect first (A), matched him to the seller through those turns. The
# third part's ten minutes then went to the wrong side: the seller's own office became
# the prospect's.
CALL_1 = _turns(
    ("A", "00:00", "00:20", "Hello, this is Ravi from Setu Fieldware."),
    ("B", "00:21", "00:40", "Haan ji, boliye, main Manoj."),
    ("A", "10:02", "10:12", "Aapki team mein abhi kitne sales log hain?"),
    ("B", "10:13", "10:25", "Abhi do log hain, dono naye hain."),
)
CALL_2 = _turns(
    ("A", "00:02", "00:12", "Aapki team mein abhi kitne sales log hain?"),
    ("B", "00:13", "00:25", "Abhi do log hain, dono naye hain."),
    ("A", "05:00", "05:30", "Hum hiring aur training dono karte hain."),
    ("B", "09:00", "09:40", "Hamara apna software product hai hospitals ke liye."),
    # The prospect, then the seller, then the prospect: all heard as A.
    ("A", "10:01", "10:10", "Hamara platform aath din mein naya software banata hai."),
    ("A", "10:11", "10:12", "Achha, okay okay."),
    ("A", "10:14", "10:25", "Pehle isme chhe mahine lagte the."),
)
CALL_3 = _turns(
    ("A", "00:01", "00:10", "Hamara platform aath din mein naya software banata hai."),
    ("B", "00:11", "00:12", "Achha, okay okay."),
    ("A", "00:14", "00:25", "Pehle isme chhe mahine lagte the."),
    ("B", "05:00", "05:20", "Main aapko do tarah se help kar sakta hoon."),
    ("A", "08:00", "08:10", "Aap Pune mein kahan ho?"),
    ("B", "08:11", "08:20", "Mera office Station Road pe hai."),
    ("A", "09:50", "09:55", "Theek hai Ravi, Monday baat karte hain."),
    ("B", "09:56", "09:59", "Thank you Manoj ji."),
)


def _said(segments: list[dict], text: str) -> str:
    return next(s["speaker_id"] for s in segments if s["text"] == text)


def test_an_overlap_that_merges_two_voices_does_not_carry_them_into_the_next_part() -> None:
    rows = gemini_audio.stitched_rows([(0, CALL_1), (600_000, CALL_2), (1_200_000, CALL_3)])
    segments, _ = gemini_audio.normalized_segments(duration_ms=1_800_000, rows=rows)
    seller, prospect = (
        _said(segments, CALL_1["segments"][0]["text"]),
        _said(segments, CALL_1["segments"][1]["text"]),
    )
    assert (seller, prospect) == ("speaker_0", "speaker_1")
    # The first two parts still join on their clean overlap.
    assert _said(segments, "Hum hiring aur training dono karte hain.") == seller
    assert _said(segments, "Hamara apna software product hai hospitals ke liye.") == prospect
    # The third part's voices stay its own: the seller's office is not the prospect's,
    # and the prospect's questions are not the seller's.
    office = _said(segments, "Mera office Station Road pe hai.")
    asked = _said(segments, "Aap Pune mein kahan ho?")
    assert office not in (seller, prospect) and asked not in (seller, prospect)
    assert office != asked
    assert _said(segments, "Thank you Manoj ji.") == office
    assert _said(segments, "Theek hai Ravi, Monday baat karte hain.") == asked
    assert {s["speaker_id"] for s in segments} == {
        "speaker_0",
        "speaker_1",
        "speaker_2",
        "speaker_3",
    }


def test_a_part_with_no_overlap_evidence_is_not_guessed_into_the_calls_speakers() -> None:
    # The first part wrote the overlap in Latin letters, the second in Devanagari: no
    # words match, and the second part happened to hear the prospect first (A). By order
    # of first speech the prospect would have become the seller.
    first = _turns(
        ("A", "00:00", "00:20", "Namaste, main Rohan bol raha hoon, Setu Fieldware se."),
        ("B", "00:21", "00:30", "Haan ji, boliye."),
        ("B", "10:02", "10:12", "Barobar, amhala don lok pahije."),
    )
    second = _turns(
        ("A", "00:02", "00:12", "बरोबर, आम्हाला दोन लोक पाहिजे."),
        ("B", "00:20", "00:40", "ठीक आहे, मी तुम्हाला प्लॅन पाठवतो."),
        ("A", "01:00", "01:10", "हो, पुढच्या आठवड्यात बोलूया."),
    )
    rows = gemini_audio.stitched_rows([(0, first), (600_000, second)])
    segments, _ = gemini_audio.normalized_segments(duration_ms=700_000, rows=rows)
    # The seller's promise is not the prospect's, nor the prospect's answer the seller's.
    assert _said(segments, "ठीक आहे, मी तुम्हाला प्लॅन पाठवतो.") not in ("speaker_0", "speaker_1")
    assert _said(segments, "हो, पुढच्या आठवड्यात बोलूया.") not in ("speaker_0", "speaker_1")
    assert {s["speaker_id"] for s in segments} == {
        "speaker_0",
        "speaker_1",
        "speaker_2",
        "speaker_3",
    }


def test_long_audio_goes_as_parts_at_once_and_one_receipt(monkeypatch) -> None:
    minute_bytes = 60 * gemini_audio.BYTES_PER_SECOND
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio: b"x" * (11 * minute_bytes * 2))
    monkeypatch.setattr(
        gemini_audio, "cut", lambda speech, offset, length: f"part-{offset}".encode()
    )
    answers = {
        b"part-0": FIRST,
        b"part-600000": SECOND,
        b"part-1200000": _turns(
            ("A", "00:10", "00:30", "Theek hai, Friday ko baat karte hain."),
            ("B", "00:40", "00:50", "Dhanyavaad, milte hain."),
        ),
    }
    seen = []

    def handler(request):
        body = json.loads(request.read())
        piece = base64.b64decode(body["contents"][0]["parts"][0]["inline_data"]["data"])
        seen.append(piece)
        return httpx.Response(200, json=_response(answers[piece]))

    g = _grant()
    result = client(handler).transcribe(g, AUDIO)
    assert sorted(seen) == sorted(answers)  # 22 minutes: three parts
    assert result.data["schema"] == gemini_audio.PARTS_SCHEMA
    assert [part["offset_ms"] for part in result.data["parts"]] == [0, 600_000, 1_200_000]
    assert result.response_sha256 == hashlib.sha256(result.raw_json).hexdigest()
    assert result.usage["promptTokenCount"] == 3 * 640
    transcript = gemini_audio.gemini_audio_transcript(
        result, duration_ms=22 * 60_000, source_sha256=g.quote.source.source_sha256
    )
    assert transcript["revision"] == result.response_sha256
    assert transcript["provider_part_count"] == 3
    speakers = [s["speaker_id"] for s in transcript["segments"]]
    # The second part joins the first on its overlap (one voice matched, the other the one
    # left); the third part's overlap has nothing the second part heard, so its voice stays
    # a new speaker rather than be guessed into the first two (11 Dec 2026).
    assert speakers == [
        "speaker_0",
        "speaker_1",
        "speaker_0",
        "speaker_1",
        "speaker_0",
        "speaker_2",
    ]
    assert transcript["segments"][-1]["start_ms"] == 1_200_000 + 40_000


@pytest.fixture
def synthetic_parts(monkeypatch):
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _, **kwargs: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 20 * 60_000)
    monkeypatch.setattr(
        gemini_audio, "cut", lambda _, offset, length, **kwargs: str(offset).encode()
    )
    delays = []
    monkeypatch.setattr(provider_transport, "time", SimpleNamespace(sleep=delays.append))
    return delays


def _part_offset(request: httpx.Request) -> int:
    body = json.loads(request.read())
    return int(base64.b64decode(body["contents"][0]["parts"][0]["inline_data"]["data"]))


@pytest.mark.parametrize("status", [429, 500, 502, 503, 504])
def test_retries_only_the_refused_part(synthetic_parts, status) -> None:
    sent = []
    error = {"code": status}
    if status == 429:
        error = {
            "code": status,
            "status": "RESOURCE_EXHAUSTED",
            "message": "Synthetic quota refusal. Please check your plan and billing details.",
            "details": [
                {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "7.001s"}
            ],
        }

    def handler(request):
        offset = _part_offset(request)
        sent.append(offset)
        if offset == 600_000 and sent.count(offset) == 1:
            return httpx.Response(status, headers={"Retry-After": "7"}, json={"error": error})
        return httpx.Response(200, json=_response())

    result = client(handler).transcribe(_grant(), AUDIO)
    assert Counter(sent) == {0: 1, 600_000: 2}
    assert synthetic_parts == ([8] if status == 429 else [7])
    assert result.usage["promptTokenCount"] == 2 * 640
    assert [part["offset_ms"] for part in result.data["parts"]] == [0, 600_000]


@pytest.mark.parametrize(
    ("status", "retry_after", "calls"),
    [(400, "0", 1), (503, "30", 1), (429, "0", 2)],
)
def test_part_refusal_survives_exhaustion_and_deadline(synthetic_parts, status, retry_after, calls):
    sent = []

    def handler(request):
        offset = _part_offset(request)
        sent.append(offset)
        if offset == 600_000:
            return httpx.Response(status, headers={"Retry-After": retry_after}, content=b"{}")
        return httpx.Response(200, json=_response())

    adapter = client(handler)
    ceiling = adapter._monotonic() + 20
    with pytest.raises(ProviderError, match=f"^provider_http_{status}$") as caught:
        adapter.transcribe(_grant(), AUDIO, broker_deadline=ceiling)
    assert Counter(sent) == {0: 1, 600_000: calls}
    assert synthetic_parts == ([gemini_audio.PART_RETRY_BACKOFF_SECONDS] if calls == 2 else [])
    observed = caught.value.failure_observation
    assert observed is not None
    assert observed.http_status == status
    assert observed.response_body_sha256 == hashlib.sha256(b"{}").hexdigest()
    assert observed.input_sha256 == hashlib.sha256(AUDIO).hexdigest()


def test_part_http_status_survives_error_body_and_stream_close_failure(synthetic_parts):
    class BrokenBody(httpx.SyncByteStream):
        def __iter__(self):
            yield b"partial"
            raise httpx.ReadError("synthetic body read failed")

        def close(self):
            raise httpx.CloseError("synthetic response close failed")

    def handler(request):
        if _part_offset(request) == 600_000:
            return httpx.Response(503, headers={"Retry-After": "300"}, stream=BrokenBody())
        return httpx.Response(200, json=_response())

    with pytest.raises(ProviderError, match="^provider_http_503$") as caught:
        client(handler).transcribe(_grant(), AUDIO)
    observed = caught.value.failure_observation
    assert observed is not None
    assert observed.http_status == 503
    assert observed.response_body_complete is False
    assert observed.response_body_observed_bytes == len(b"partial")
    assert observed.response_body_sha256 is None
    assert synthetic_parts == []


@pytest.mark.parametrize("flex", [False, True])
def test_ambiguous_sibling_is_never_masked_and_only_a_flex_one_goes_once_more(
    synthetic_parts, flex
):
    sent = []

    def handler(request):
        offset = _part_offset(request)
        sent.append((offset, json.loads(request.read()).get("service_tier")))
        if offset == 0:
            return httpx.Response(401, json={"error": {"code": 401}})
        raise httpx.RemoteProtocolError("synthetic disconnect after request body")

    reservation = _funded(4_000, MODEL + ":flex" if flex else MODEL)
    with pytest.raises(ProviderError, match="^provider_transport_or_response_failed$") as caught:
        client(handler).transcribe(reservation, AUDIO)
    assert caught.value.failure_observation is None
    if flex:
        assert Counter(sent) == {(0, "flex"): 1, (600_000, "flex"): 1, (600_000, None): 1}
        assert synthetic_parts == [gemini_audio.PART_RETRY_BACKOFF_SECONDS]
    else:
        assert Counter(sent) == {(0, None): 1, (600_000, None): 1}
        assert synthetic_parts == []


@pytest.mark.parametrize(
    ("disconnect", "code", "observed", "sends"),
    [
        (httpx.ConnectError, "provider_http_503", True, 5),
        (httpx.RemoteProtocolError, "provider_transport_or_response_failed", False, 2),
    ],
)
def test_refusal_followed_by_failed_retry_keeps_the_known_outcome_only(
    synthetic_parts, disconnect, code, observed, sends
):
    sent = []

    def handler(request):
        offset = _part_offset(request)
        sent.append(offset)
        if offset == 0:
            return httpx.Response(200, json=_response())
        if sent.count(offset) == 1:
            return httpx.Response(503, json={"error": {"code": 503}})
        raise disconnect("synthetic connection failure")

    with pytest.raises(ProviderError, match=f"^{code}$") as caught:
        client(handler).transcribe(_grant(), AUDIO)
    assert Counter(sent) == {0: 1, 600_000: sends}
    assert (caught.value.failure_observation is not None) is observed


def _busy_middle(outcomes, *, others=None):
    """A half-hour call whose middle part gets these outcomes in turn, then its answer."""
    sent = []

    def handler(request):
        offset = _part_offset(request)
        sent.append(offset)
        outcome = None
        if offset == 600_000 and sent.count(offset) <= len(outcomes):
            outcome = outcomes[sent.count(offset) - 1]
        elif offset == 1_200_000:
            outcome = others
        if isinstance(outcome, int):
            return httpx.Response(outcome, json={"error": {"code": outcome}})
        if outcome is not None:
            raise outcome("synthetic transport failure")
        return httpx.Response(200, json=_response())

    return handler, sent


@pytest.mark.parametrize(
    ("outcomes", "waits"),
    [
        ((503, 503), [2, 10]),
        ((429, 500, 503), [2, 10, 2]),
        ((httpx.ConnectError,) * 3, [2, 10, 10]),
    ],
)
def test_only_the_refused_part_goes_once_more_and_the_answered_ones_stay(
    synthetic_parts, monkeypatch, outcomes, waits
):
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 30 * 60_000)
    handler, sent = _busy_middle(outcomes)
    result = client(handler).transcribe(_grant(), AUDIO)
    assert Counter(sent) == {0: 1, 600_000: len(outcomes) + 1, 1_200_000: 1}
    assert synthetic_parts == waits
    assert [part["offset_ms"] for part in result.data["parts"]] == [0, 600_000, 1_200_000]
    assert result.usage["promptTokenCount"] == 3 * 640


@pytest.mark.parametrize(
    ("outcomes", "others", "code", "sends"),
    [
        ((503,) * 9, None, "provider_http_503", 4),
        # A part without an answer is never sent again, nor is the rest of the call for it.
        ((503,) * 9, httpx.ReadTimeout, "provider_transport_or_response_failed", 2),
        ((503, 503, httpx.ReadTimeout), None, "provider_transport_or_response_failed", 3),
        ((400,), None, "provider_http_400", 1),
    ],
)
def test_a_part_that_stays_refused_or_got_no_answer_fails_the_call(
    synthetic_parts, monkeypatch, outcomes, others, code, sends
):
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 30 * 60_000)
    handler, sent = _busy_middle(outcomes, others=others)
    with pytest.raises(ProviderError, match=f"^{code}$"):
        client(handler).transcribe(_grant(), AUDIO)
    assert Counter(sent) == {0: 1, 600_000: sends, 1_200_000: 1}


def test_parts_all_refused_go_no_further_than_their_own_retry(synthetic_parts):
    sent = []

    def handler(request):
        sent.append(_part_offset(request))
        return httpx.Response(503, json={"error": {"code": 503}})

    with pytest.raises(ProviderError, match="^provider_http_503$"):
        client(handler).transcribe(_grant(), AUDIO)
    assert Counter(sent) == {0: 2, 600_000: 2}


def test_a_failed_part_fails_the_whole_transcription(monkeypatch) -> None:
    monkeypatch.setattr(
        gemini_audio, "speech_mp3", lambda audio: b"x" * (20 * 60 * gemini_audio.BYTES_PER_SECOND)
    )
    monkeypatch.setattr(
        gemini_audio, "cut", lambda speech, offset, length: f"part-{offset}".encode()
    )

    seen = []

    def handler(request):
        body = json.loads(request.read())
        piece = base64.b64decode(body["contents"][0]["parts"][0]["inline_data"]["data"])
        seen.append(piece)
        if piece != b"part-0":
            return httpx.Response(200, json=_response(finish="MAX_TOKENS"))
        return httpx.Response(200, json=_response())

    result = client(handler).transcribe(_grant(), AUDIO)
    assert sorted(seen) == [b"part-0", b"part-600000", b"part-600000", b"part-885000"]
    assert result.usage["promptTokenCount"] == 4 * 640
    with pytest.raises(ProviderError, match="gemini_audio_answer_too_long"):
        gemini_audio.gemini_audio_transcript(
            result, duration_ms=20 * 60_000, source_sha256=result.input_sha256
        )


def test_max_tokens_retries_single_in_parts_and_splits_only_the_failed_part(monkeypatch) -> None:
    speech = b"x" * (9 * 60 * gemini_audio.BYTES_PER_SECOND)
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _: speech)
    monkeypatch.setattr(
        gemini_audio, "cut", lambda _, offset, length: f"{offset}:{length}".encode()
    )
    seen = []
    admissions = []
    grant = _grant()
    answers = {
        b"0:157500": _turns(
            ("A", "00:05", "00:08", "opening words"),
            ("A", "02:10", "02:12", "first shared words"),
            ("A", "02:25", "02:27", "second shared words"),
        ),
        b"127500:157500": _turns(
            ("B", "00:17.5", "00:19.5", "second shared words"),
            ("B", "00:02.5", "00:04.5", "first shared words"),
            ("B", "02:17.5", "02:19.5", "third shared words"),
        ),
        b"255000:285000": _turns(
            ("C", "00:10", "00:12", "third shared words"),
            ("C", "00:25", "00:28", "closing words"),
        ),
    }

    def handler(request):
        body = json.loads(request.read())
        piece = base64.b64decode(body["contents"][0]["parts"][0]["inline_data"]["data"])
        if piece == speech:
            piece = b"single"
        seen.append(piece)
        if piece in {b"single", b"0:285000"}:
            # Gemini can reach its budget before it emits any text.
            return httpx.Response(
                200, json={**_response(), "candidates": [{"finishReason": "MAX_TOKENS"}]}
            )
        return httpx.Response(200, json=_response(answers[piece]))

    result = client(handler, authorize=admissions.append).transcribe(grant, AUDIO)
    assert admissions == [grant]
    assert seen[0] == b"single"
    assert sorted(seen[1:]) == sorted([b"0:285000", *answers])
    assert [part["offset_ms"] for part in result.data["parts"]] == [0, 127_500, 255_000]
    assert len(result.data["discarded"]) == 2
    assert result.usage["promptTokenCount"] == 5 * 640
    assert result.usage["candidatesTokenCount"] == 5 * 90
    transcript = gemini_audio.gemini_audio_transcript(
        result, duration_ms=9 * 60_000, source_sha256=result.input_sha256
    )
    assert transcript["provider_part_count"] == 3
    assert [(s["start_ms"], s["text"], s["speaker_id"]) for s in transcript["segments"]] == [
        (5_000, "opening words", "speaker_0"),
        (130_000, "first shared words", "speaker_0"),
        (145_000, "second shared words", "speaker_0"),
        (265_000, "third shared words", "speaker_0"),
        (280_000, "closing words", "speaker_0"),
    ]


def test_max_tokens_does_not_subdivide_past_the_part_cap(monkeypatch) -> None:
    monkeypatch.setattr(gemini_audio, "MAX_PARTS", 2)
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 11 * 60_000)
    monkeypatch.setattr(gemini_audio, "cut", lambda _, offset, length: SPEECH)

    result = client(lambda _: httpx.Response(200, json=_response(finish="MAX_TOKENS"))).transcribe(
        _grant(), AUDIO
    )
    assert len(result.data["parts"]) == 2
    assert result.usage["promptTokenCount"] == 2 * 640
    assert gemini_audio.result_hit_token_limit(result)


@pytest.mark.parametrize(("ceiling", "timeouts"), [(225, [170]), (500, [170, 150, 150])])
def test_gemini_audio_recovery_requires_time_and_gets_a_fresh_wave(monkeypatch, ceiling, timeouts):
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _, **kwargs: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 9 * 60_000)
    monkeypatch.setattr(gemini_audio, "cut", lambda _, offset, length, **kw: b"part")
    clock = [0.0]
    read_timeouts = []

    def handler(request):
        read_timeouts.append(request.extensions["timeout"]["read"])
        if len(read_timeouts) == 1:
            clock[0] = 155
            return httpx.Response(200, json=_response(finish="MAX_TOKENS"))
        return httpx.Response(200, json=_response())

    adapter = client(handler)
    monkeypatch.setattr(adapter, "_monotonic", lambda: clock[0])
    result = adapter.transcribe(_grant(), AUDIO, broker_deadline=ceiling)
    assert read_timeouts == timeouts
    assert gemini_audio.result_hit_token_limit(result) is (len(timeouts) == 1)


@pytest.mark.parametrize("failure", ["timeout", "http_503", "never_left"])
@pytest.mark.parametrize("failed_wave", [2, 3])
def test_gemini_recovery_distinguishes_observed_refusal_and_unknown_delivery(
    monkeypatch, failure, failed_wave
):
    monkeypatch.setattr(provider_transport, "time", SimpleNamespace(sleep=lambda _: None))
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 9 * 60_000)
    monkeypatch.setattr(
        gemini_audio, "cut", lambda _, offset, length: f"{offset}:{length}".encode()
    )

    def handler(request):
        body = json.loads(request.read())
        piece = base64.b64decode(body["contents"][0]["parts"][0]["inline_data"]["data"])
        failed_piece = b"0:285000" if failed_wave == 2 else b"0:157500"
        if piece == failed_piece:
            if failure == "timeout":
                raise httpx.ReadTimeout("synthetic timeout")
            if failure == "never_left":
                raise httpx.ConnectError("synthetic refusal to connect")
            return httpx.Response(503, json={})
        truncated = piece == SPEECH or (failed_wave == 3 and piece == b"0:285000")
        return httpx.Response(200, json=_response(finish="MAX_TOKENS" if truncated else "STOP"))

    if failure == "timeout":
        with pytest.raises(
            ProviderError, match="^provider_transport_or_response_failed$"
        ) as caught:
            client(handler).transcribe(_grant(), AUDIO)
        assert caught.value.failure_observation is None
        return

    result = client(handler).transcribe(_grant(), AUDIO)
    assert result.usage["promptTokenCount"] == (2 if failed_wave == 2 else 4) * 640
    assert result.usage["candidatesTokenCount"] == (2 if failed_wave == 2 else 4) * 90
    assert gemini_audio.result_hit_token_limit(result)
    with pytest.raises(ProviderError, match=gemini_audio.ANSWER_TOO_LONG):
        gemini_audio.gemini_audio_transcript(
            result, duration_ms=9 * 60_000, source_sha256=result.input_sha256
        )


def test_gemini_retry_starts_with_smaller_requests(monkeypatch):
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 9 * 60_000)
    monkeypatch.setattr(
        gemini_audio, "cut", lambda _, offset, length: f"{offset}:{length}".encode()
    )
    sent = []

    def handler(request):
        body = json.loads(request.read())
        sent.append(base64.b64decode(body["contents"][0]["parts"][0]["inline_data"]["data"]))
        return httpx.Response(200, json=_response())

    result = client(handler).transcribe(_grant(), AUDIO, split_audio=True)
    assert sorted(sent) == [b"0:285000", b"255000:285000"]
    assert len(result.data["parts"]) == 2


@pytest.mark.parametrize(("minutes", "parts"), [(85, 9), (140, 14)])
def test_entire_long_audio_wave_has_concurrent_requests(monkeypatch, minutes, parts):
    clock = [0.0]

    def transcode(_, *, timeout):
        assert timeout == gemini_audio.TRANSCODE_SECONDS
        clock[0] += 210
        return SPEECH

    def cut(_, offset, length, *, timeout):
        assert timeout >= 150
        clock[0] += 1
        return b"part"

    monkeypatch.setattr(gemini_audio, "speech_mp3", transcode)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: minutes * 60_000)
    monkeypatch.setattr(gemini_audio, "cut", cut)
    simultaneous_requests = threading.Barrier(parts)

    def handler(request):
        assert 149 < request.extensions["timeout"]["read"] <= 150
        simultaneous_requests.wait(timeout=3)
        return httpx.Response(200, json=_response())

    adapter = client(handler)
    monkeypatch.setattr(adapter, "_monotonic", lambda: clock[0])
    result = adapter.transcribe(_grant(), AUDIO, broker_deadline=790)
    assert len(result.data["parts"]) == parts
    assert result.usage["promptTokenCount"] == parts * 640


def test_audio_http_phases_use_remaining_parent_time(monkeypatch):
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _, **kwargs: SPEECH)
    clock = [0.0]

    def handler(request):
        timeouts = request.extensions["timeout"]
        trace = request.extensions["trace"]
        clock[0] = 15
        tls_options = {"timeout": 15}
        trace("connection.start_tls.started", tls_options)
        assert tls_options["timeout"] == timeouts["connect"] == 10
        clock[0] = 21
        trace("http11.send_request_body.started", {})
        assert timeouts["write"] == 4
        clock[0] = 23
        trace("http11.receive_response_headers.started", {})
        assert timeouts["read"] == 2
        return httpx.Response(200, json=_response())

    adapter = client(handler)
    monkeypatch.setattr(adapter, "_monotonic", lambda: clock[0])
    assert adapter.transcribe(_grant(), AUDIO, broker_deadline=25).data == _response()


def test_legacy_multipart_answers_reproduce_their_original_checkpoint_shape() -> None:
    result, source = _result(
        {
            "schema": gemini_audio.LEGACY_PARTS_SCHEMA,
            "parts": [
                {"offset_ms": 0, "response": _response(FIRST)},
                {"offset_ms": 600_000, "response": _response(SECOND)},
            ],
        }
    )
    transcript = gemini_audio.gemini_audio_transcript(
        result, duration_ms=20 * 60_000, source_sha256=source
    )
    assert "provider_part_count" not in transcript
    assert transcript["segments"][-1]["start_ms"] > 600_000


def test_audio_above_nine_minutes_still_uses_one_request_on_success(monkeypatch) -> None:
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 10 * 60_000 - 1)
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(200, json=_response())

    result = client(handler).transcribe(_grant(), AUDIO)
    assert len(calls) == 1
    assert result.data == _response()


def test_a_flex_route_asks_flex_and_falls_back_once_to_standard(monkeypatch) -> None:
    """Flex is a request option on the base model: busy answers go once more on standard,
    and the receipt says so (gemini_tiers)."""
    from ac_platform.conversation_intelligence import gemini_tiers

    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 5 * 60_000)
    monkeypatch.setattr(gemini_audio, "sound_ms", lambda *_: 0)  # silent after the last word
    tiers: list[str | None] = []

    def handler(request):
        assert request.url == gemini_audio.URL.format(model=MODEL)  # the base model's URL
        tier = json.loads(request.read()).get("service_tier")
        tiers.append(tier)
        if tier == "flex":
            return httpx.Response(503, json={"error": {"status": "UNAVAILABLE"}})
        return httpx.Response(200, json=_response())

    g = grant(AUDIO, provider="gemini", model=MODEL + ":flex", operation=gemini_audio.OPERATION)
    result = client(handler).transcribe(g, AUDIO)
    assert tiers == ["flex", None]
    assert result.model == MODEL + ":flex"
    assert result.usage[gemini_tiers.FLEX_USAGE] == 1
    assert result.usage[gemini_tiers.FALLBACK_USAGE] == 1
    transcript = gemini_audio.gemini_audio_transcript(
        result, duration_ms=60_000, source_sha256=g.quote.source.source_sha256
    )
    assert transcript["segments"]

    # A Flex answer is kept as it is; a refused request is not retried on standard.
    def flex_ok(request):
        return httpx.Response(200, json=_response())

    ok = client(flex_ok).transcribe(g, AUDIO)
    assert ok.usage[gemini_tiers.FLEX_USAGE] == 1 and gemini_tiers.FALLBACK_USAGE not in ok.usage
    seen: list[str | None] = []

    def refused(request):
        seen.append(json.loads(request.read()).get("service_tier"))
        return httpx.Response(400, json={"error": {"status": "INVALID_ARGUMENT"}})

    with pytest.raises(ProviderError, match="provider_http_400"):
        client(refused).transcribe(g, AUDIO)
    assert seen == ["flex"]


@pytest.fixture
def five_minutes(monkeypatch):
    """A five-minute call, silent after its last word, whose waits are only noted."""
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio, **_: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 5 * 60_000)
    monkeypatch.setattr(gemini_audio, "sound_ms", lambda *_: 0)
    waits: list[float] = []
    monkeypatch.setattr(provider_transport, "time", SimpleNamespace(sleep=waits.append))
    return waits


def _tiers(sent: list[str | None], flex, standard):
    """A provider that notes each request's tier and gives each tier its own outcome."""

    def handler(request):
        tier = json.loads(request.read()).get("service_tier")
        sent.append(tier)
        outcome = flex if tier == "flex" else standard
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    return handler


@pytest.mark.parametrize(
    "lost",
    [httpx.ReadTimeout("synthetic timeout"), httpx.RemoteProtocolError("synthetic cut")],
)
def test_a_flex_hearing_without_an_answer_goes_once_more_on_standard_and_counts_both(
    five_minutes, lost
) -> None:
    from ac_platform.conversation_intelligence import gemini_tiers
    from ac_platform.conversation_intelligence.admin_pricing import estimate_provider_usage

    sent: list[str | None] = []
    g = _funded(4_000)
    handler = _tiers(sent, lost, httpx.Response(200, json=_response()))
    result = client(handler).transcribe(g, AUDIO)
    assert sent == ["flex", None]
    assert five_minutes == [gemini_audio.PART_RETRY_BACKOFF_SECONDS]
    transcript = gemini_audio.gemini_audio_transcript(
        result, duration_ms=60_000, source_sha256=g.quote.source.source_sha256
    )
    assert transcript["segments"]

    # The standard send at its full price, the Flex one as possibly charged at half of it.
    minutes = 5 * 60_000
    assert {key: result.usage[key] for key in result.usage if "TokenCount" not in key} == {
        gemini_tiers.FLEX_USAGE: 1,
        gemini_tiers.FALLBACK_USAGE: 1,
        gemini_audio.REQUEST_AUDIO_MS: minutes,
        gemini_audio.STANDARD_AUDIO_MS: minutes,
        gemini_audio.UNANSWERED_AUDIO_MS: minutes,
    }
    tokens = {"promptTokenCount": 640_000, "candidatesTokenCount": 90_000}

    def paise(model: str, *, planning: bool) -> int:
        usage = {**result.usage, **tokens}
        if model == MODEL:  # The answered audio alone, at its full price.
            del usage[gemini_audio.UNANSWERED_AUDIO_MS]
        return estimate_provider_usage("gemini", model, usage, planning=planning)["paise"]

    for planning in (True, False):
        both, standard = (paise(model, planning=planning) for model in (MODEL + ":flex", MODEL))
        assert both == pytest.approx(standard * 3 / 2, abs=1)


@pytest.mark.parametrize(
    "second",
    [
        httpx.ReadTimeout("synthetic timeout"),
        httpx.ConnectError("synthetic refusal to connect"),
        httpx.Response(503, json={"error": {"code": 503}}),
        httpx.Response(401, json={"error": {"code": 401}}),
    ],
)
def test_a_flex_hearing_without_an_answer_never_goes_a_third_time(five_minutes, second) -> None:
    sent: list[str | None] = []
    handler = _tiers(sent, httpx.ReadTimeout("synthetic timeout"), second)
    # The Flex request may have been charged, so the outcome stays unknown, as it was.
    with pytest.raises(ProviderError, match="^provider_transport_or_response_failed$") as caught:
        client(handler).transcribe(_funded(4_000), AUDIO)
    assert caught.value.failure_observation is None
    assert sent == ["flex", None]


def test_a_flex_hearing_without_an_answer_stops_where_the_ceiling_ends(five_minutes) -> None:
    # Five minutes on standard and as many on Flex: 5 x (30 + 15) paise at the planned rates.
    for paise, tiers in ((224, ["flex"]), (225, ["flex", None])):
        sent: list[str | None] = []
        handler = _tiers(
            sent, httpx.ReadTimeout("synthetic timeout"), httpx.Response(200, json=_response())
        )
        if paise == 224:
            with pytest.raises(ProviderError, match="^provider_transport_or_response_failed$"):
                client(handler).transcribe(_funded(paise), AUDIO)
        else:
            assert client(handler).transcribe(_funded(paise), AUDIO).data
        assert sent == tiers


@pytest.mark.parametrize(("model", "tier"), [(MODEL, None), (MODEL + ":flex", "flex")])
def test_a_hearing_whose_connection_never_opened_goes_again_as_it_was(
    five_minutes, model, tier
) -> None:
    sent: list[str | None] = []
    closed = [httpx.ConnectError("synthetic"), httpx.ConnectTimeout("synthetic")]

    def handler(request):
        sent.append(json.loads(request.read()).get("service_tier"))
        if closed:
            raise closed.pop(0)
        return httpx.Response(200, json=_response())

    result = client(handler).transcribe(_funded(4_000, model), AUDIO)
    assert result.data == _response()
    assert (sent, five_minutes) == ([tier] * 3, [2, 10])
    # Nothing was heard before the one that was answered, so only that one counts.
    assert gemini_audio.UNANSWERED_AUDIO_MS not in result.usage
    assert result.usage["promptTokenCount"] == 640


def test_a_hearing_that_can_never_connect_stops_and_says_nothing_was_sent(five_minutes) -> None:
    sent: list[str | None] = []
    handler = _tiers(sent, None, httpx.ConnectError("synthetic refusal to connect"))
    with pytest.raises(ProviderError, match="^provider_connection_failed_before_send$"):
        client(handler).transcribe(_grant(), AUDIO)
    assert (sent, five_minutes) == ([None] * 3, [2, 10])


def test_a_hearing_goes_again_only_while_its_step_has_time(five_minutes, monkeypatch) -> None:
    sent: list[str | None] = []
    adapter = client(_tiers(sent, None, httpx.ConnectError("synthetic refusal to connect")))
    monkeypatch.setattr(adapter, "_monotonic", lambda: 1_000.0)
    with pytest.raises(ProviderError, match="^provider_connection_failed_before_send$"):
        adapter.transcribe(_grant(), AUDIO, broker_deadline=1_010.0)
    assert (sent, five_minutes) == ([None] * 2, [2])


@pytest.mark.parametrize("model", [MODEL, MODEL + ":flex"])
def test_a_standard_hearing_without_an_answer_is_never_sent_again(five_minutes, model) -> None:
    sent: list[str | None] = []
    handler = _tiers(sent, AssertionError("not on Flex"), httpx.ReadTimeout("synthetic timeout"))
    # On the Flex route a call somebody waits for is a standard request too.
    options = {"person_waits": True} if model != MODEL else {}
    with pytest.raises(ProviderError, match="^provider_transport_or_response_failed$"):
        client(handler).transcribe(_funded(4_000, model), AUDIO, **options)
    assert sent == [None]
    assert five_minutes == []


def test_only_the_part_without_an_answer_goes_again_and_the_rest_of_the_call_is_on_standard(
    synthetic_parts, monkeypatch
) -> None:
    from ac_platform.conversation_intelligence import gemini_tiers

    sent: list[tuple[int, str | None]] = []
    allowed: list[float] = []
    # The second part's answer ends early, so its end is heard again, alone.
    early = {"segments": [{"speaker": "A", "start": "00:00", "end": "05:00", "text": "Namaste."}]}
    whole = {"segments": [{"speaker": "A", "start": "00:00", "end": "09:59", "text": "Haan ji."}]}

    def handler(request):
        offset = _part_offset(request)
        tier = json.loads(request.read()).get("service_tier")
        sent.append((offset, tier))
        if (offset, tier) == (0, "flex"):
            raise httpx.ReadTimeout("synthetic timeout")
        return httpx.Response(200, json=_response(early if offset == 600_000 else whole))

    monkeypatch.setattr(gemini_audio, "sound_ms", lambda *_: gemini_audio.TAIL_SOUND_MS)
    adapter = client(handler)
    monkeypatch.setattr(adapter, "_monotonic", lambda: 1_000.0)
    send = adapter._gemini_request

    def watched(*args, **kwargs):
        allowed.append(kwargs["deadline"] - 1_000.0)
        return send(*args, **kwargs)

    monkeypatch.setattr(adapter, "_gemini_request", watched)
    result = adapter.transcribe(_funded(4_000), AUDIO, broker_deadline=1_790.0)
    first = Counter(sent[:3])
    assert first == {(0, "flex"): 1, (0, None): 1, (600_000, "flex"): 1}
    later = sent[3:]
    assert later and {tier for _, tier in later} == {None}
    assert set(allowed[:2]) == {gemini_audio.WAVE_SECONDS + gemini_tiers.FLEX_WINDOW_SECONDS}
    assert set(allowed[2:]) == {gemini_audio.WAVE_SECONDS}
    # One part was asked twice; everything but the other first part went at standard's price.
    (_, twice), (_, once) = gemini_audio.plan_parts(20 * 60_000)
    assert result.usage[gemini_audio.UNANSWERED_AUDIO_MS] == twice
    asked, standard = (
        result.usage[key] for key in (gemini_audio.REQUEST_AUDIO_MS, gemini_audio.STANDARD_AUDIO_MS)
    )
    assert asked - standard == once


@pytest.mark.parametrize(
    ("left", "tiers", "windows"),
    [
        (790, ["flex", None], [300, 170]),  # the queue's five minutes, then standard's own time
        (270, ["flex", None], [120, 170]),  # less room: Flex waits less, standard keeps its time
        (200, [None], [170]),  # too little for both: at normal speed at once
    ],
)
def test_flex_and_the_send_after_it_share_the_time_the_step_has_left(
    five_minutes, monkeypatch, left, tiers, windows
) -> None:
    now = [1_000.0]
    sent: list[str | None] = []
    given: list[int] = []
    adapter = client(
        _tiers(sent, httpx.ReadTimeout("synthetic"), httpx.Response(200, json=_response()))
    )
    monkeypatch.setattr(adapter, "_monotonic", lambda: now[0])
    post = adapter._post

    def timed(*args, **kwargs):
        given.append(kwargs["deadline_seconds"])
        assert kwargs["deadline"] <= 1_000.0 + left
        try:
            return post(*args, **kwargs)
        except ProviderError:
            now[0] += kwargs["deadline_seconds"]  # the whole window went by without an answer
            raise

    monkeypatch.setattr(adapter, "_post", timed)
    result = adapter.transcribe(_funded(4_000), AUDIO, broker_deadline=1_000.0 + left)
    assert result.data and sent == tiers and given == windows


@pytest.mark.parametrize("minutes", [9, 25])
@pytest.mark.parametrize("waits", [True, False])
def test_a_call_somebody_waits_for_is_heard_on_standard_at_once_on_the_flex_route(
    monkeypatch, minutes, waits
) -> None:
    from ac_platform.conversation_intelligence import gemini_tiers
    from ac_platform.conversation_intelligence.admin_pricing import estimate_provider_usage

    lengths = {SPEECH: minutes * 60_000}

    def cut(_speech, start, length, **_):
        piece = f"piece-{start}".encode()
        lengths[piece] = length
        return piece

    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio, **_: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lengths.__getitem__)
    monkeypatch.setattr(gemini_audio, "sound_ms", lambda *_: 0)
    monkeypatch.setattr(gemini_audio, "cut", cut)
    asked: list[str | None] = []
    allowed: list[float] = []

    def handler(request):
        asked.append(json.loads(request.read()).get("service_tier"))
        return httpx.Response(200, json=_response())

    adapter = client(handler)
    monkeypatch.setattr(adapter, "_monotonic", lambda: 1_000.0)
    send = adapter._gemini_request

    def watched(*args, **kwargs):
        allowed.append(kwargs["deadline"] - 1_000.0)
        return send(*args, **kwargs)

    monkeypatch.setattr(adapter, "_gemini_request", watched)
    g = grant(AUDIO, provider="gemini", model=MODEL + ":flex", operation=gemini_audio.OPERATION)
    options = {"person_waits": True} if waits else {}
    result = adapter.transcribe(g, AUDIO, broker_deadline=1_790.0, **options)
    parts = len(gemini_audio.plan_parts(minutes * 60_000))
    assert parts == (1 if minutes == 9 else 3)
    assert asked == [None if waits else "flex"] * parts
    # Standard's own time for somebody who waits; the queue's five minutes on top otherwise.
    own = gemini_audio.DEADLINE_SECONDS if parts == 1 else gemini_audio.WAVE_SECONDS
    assert set(allowed) == {own + (0 if waits else gemini_tiers.FLEX_WINDOW_SECONDS)}
    # The route is still the Flex one, and its receipt prices the audio at the rate it went at.
    assert result.model == MODEL + ":flex"
    assert bool(result.usage.get(gemini_tiers.FLEX_USAGE)) is not waits
    heard = result.usage[gemini_audio.REQUEST_AUDIO_MS]
    assert result.usage[gemini_audio.STANDARD_AUDIO_MS] == (heard if waits else 0)
    tokens = {"promptTokenCount": 640_000, "candidatesTokenCount": 90_000}
    on_route, standard = (
        estimate_provider_usage("gemini", model, {**result.usage, **tokens}, duration_ms=heard)
        for model in (MODEL + ":flex", MODEL)
    )
    assert on_route["paise"] * (1 if waits else 2) == pytest.approx(standard["paise"], abs=1)


def test_somebody_waiting_changes_nothing_on_a_standard_route(monkeypatch) -> None:
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 5 * 60_000)
    monkeypatch.setattr(gemini_audio, "sound_ms", lambda *_: 0)
    bodies: list[dict] = []

    def handler(request):
        bodies.append(json.loads(request.read()))
        return httpx.Response(200, json=_response())

    plain = client(handler).transcribe(_grant(), AUDIO)
    waited = client(handler).transcribe(_grant(), AUDIO, person_waits=True)
    assert bodies[0] == bodies[1] and "service_tier" not in bodies[0]
    assert plain == waited


@pytest.mark.parametrize(("minutes", "tier"), [(1, None), (2.9, None), (3, "flex"), (9, "flex")])
def test_a_short_call_on_the_flex_route_does_not_wait_in_its_queue(
    monkeypatch, minutes, tier
) -> None:
    from ac_platform.conversation_intelligence import gemini_tiers
    from ac_platform.conversation_intelligence.admin_pricing import estimate_provider_usage

    length = round(minutes * 60_000)
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio: SPEECH)
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: length)
    monkeypatch.setattr(gemini_audio, "sound_ms", lambda *_: 0)
    asked: list[str | None] = []

    def handler(request):
        asked.append(json.loads(request.read()).get("service_tier"))
        return httpx.Response(200, json=_response())

    g = grant(AUDIO, provider="gemini", model=MODEL + ":flex", operation=gemini_audio.OPERATION)
    result = client(handler).transcribe(g, AUDIO)
    assert asked == [tier]
    assert result.model == MODEL + ":flex"
    assert bool(result.usage.get(gemini_tiers.FLEX_USAGE)) == (tier == "flex")
    # The receipt prices each request at the rate it went at.
    assert result.usage[gemini_audio.REQUEST_AUDIO_MS] == length
    assert result.usage[gemini_audio.STANDARD_AUDIO_MS] == (0 if tier else length)
    tokens = {"promptTokenCount": 640_000, "candidatesTokenCount": 90_000}
    flex, standard = (
        estimate_provider_usage("gemini", model, {**result.usage, **tokens}, duration_ms=length)
        for model in (MODEL + ":flex", MODEL)
    )
    assert flex["paise"] * (2 if tier else 1) == pytest.approx(standard["paise"], abs=1)


def test_the_flex_text_route_sends_the_same_prompt_to_the_base_model() -> None:
    from ac_platform.conversation_intelligence import gemini_tiers
    from ac_platform.conversation_intelligence.completion_limits import completion_ceiling
    from ac_platform.conversation_intelligence.qualitative_pack import (
        supports_coaching_v6_route,
    )

    flex = gemini_tiers.flex("gemini-3.8-flash")
    assert completion_ceiling("gemini", flex, "C5") == completion_ceiling(
        "gemini", "gemini-3.8-flash", "C5"
    )
    assert supports_coaching_v6_route("gemini", flex)
    body = {
        "systemInstruction": {"parts": [{"text": "S"}]},
        "contents": [{"role": "user", "parts": [{"text": "U"}]}],
        "generationConfig": {"maxOutputTokens": 100},
    }
    sent: list[dict] = []

    def handler(request):
        assert "gemini-3.8-flash:generateContent" in str(request.url)
        sent.append(json.loads(request.read()))
        return httpx.Response(200, json=_response({"ok": True}))

    g = grant(canonical(body), provider="gemini", model=flex)
    result = client(handler).generate(g, body)
    assert sent[0]["service_tier"] == "flex"
    assert {k: v for k, v in sent[0].items() if k != "service_tier"} == body
    assert result.usage[gemini_tiers.FLEX_USAGE] == 1


COMPACT = """[00:00] S1: Namaste, main Rohan.
[00:04] S2: Haan ji, main Amit.
aur aap kaise hain?
```
[00:09] S1: Friday ko baat karte hain.
[1:00:05] S2: Late in a long call."""


def _compact_grant():
    g = _grant()
    quote = dataclasses.replace(g.quote, recipe_revision=gemini_audio.FORMAT_RECIPES["compact"])
    permission = dataclasses.replace(g.permission, quote_fingerprint=quote.fingerprint)
    return dataclasses.replace(g, quote=quote, permission=permission)


def _text_response(text):
    return {
        "candidates": [{"content": {"parts": [{"text": text}]}, "finishReason": "STOP"}],
        "usageMetadata": {"promptTokenCount": 640, "candidatesTokenCount": 40},
    }


def test_this_route_keeps_the_json_recipe_root_sealed() -> None:
    # Root sealed this recipe and prompt revision (v0.72), and every Flash-Lite C2
    # checkpoint re-derives it from the route; compact is a different recipe.
    assert gemini_audio.TRANSCRIPT_FORMAT == "json"
    assert gemini_audio.RECIPE == "gemini-3.1-flash-lite-audio-v1"
    assert gemini_audio.PROMPT_REVISION == "gemini-audio-transcript/1"
    for model in gemini_audio.MODELS:
        assert transcription_recipe_for_route("gemini", model) == gemini_audio.RECIPE
    assert gemini_audio.FORMAT_RECIPES["compact"] != gemini_audio.RECIPE
    assert gemini_audio.format_of(gemini_audio.RECIPE) == "json"
    assert gemini_audio.format_of(gemini_audio.FORMAT_RECIPES["compact"]) == "compact"


def test_a_compact_recipe_asks_for_lines_without_a_schema(monkeypatch) -> None:
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda audio: SPEECH)
    sent = []

    def handler(request):
        sent.append(json.loads(request.read()))
        return httpx.Response(200, json=_text_response(COMPACT))

    g = _compact_grant()
    result = client(handler).transcribe(g, AUDIO)
    config = sent[0]["generationConfig"]
    assert "responseJsonSchema" not in config and "responseMimeType" not in config
    assert config["maxOutputTokens"] == gemini_audio.MIN_OUTPUT_TOKENS
    assert config["temperature"] == 0.0
    assert sent[0]["systemInstruction"]["parts"][0]["text"] == gemini_audio.COMPACT_PROMPT
    transcript = gemini_audio.gemini_audio_transcript(
        result, duration_ms=60_000, source_sha256=g.quote.source.source_sha256
    )
    # Each turn ends where the next starts; a line without a time continues its turn;
    # the fence is not speech; the last turn gets the word-count guess; a turn after the
    # call's end is left out.
    assert transcript["segments"] == [
        {
            "id": "s1",
            "speaker_id": "speaker_0",
            "start_ms": 0,
            "end_ms": 4000,
            "text": "Namaste, main Rohan.",
        },
        {
            "id": "s2",
            "speaker_id": "speaker_1",
            "start_ms": 4000,
            "end_ms": 9000,
            "text": "Haan ji, main Amit. aur aap kaise hain?",
        },
        {
            "id": "s3",
            "speaker_id": "speaker_0",
            "start_ms": 9000,
            "end_ms": 60_000,
            "text": "Friday ko baat karte hain.",
        },
    ]


def test_compact_lines_read_as_the_json_answers_segments() -> None:
    answer = gemini_audio.compact_answer(COMPACT)
    assert [(row["speaker"], row["start"], row["end"]) for row in answer["segments"]] == [
        ("S1", "00:00", "00:04"),
        ("S2", "00:04", "00:09"),
        ("S1", "00:09", "1:00:05"),
        ("S2", "1:00:05", None),
    ]
    assert gemini_audio.clock_ms("1:00:05") == 3_605_000
    # The same answer as JSON gives the same segments.
    as_json = gemini_audio.normalized_segments({"segments": answer["segments"]}, duration_ms=60_000)
    as_lines = gemini_audio.normalized_segments(
        gemini_audio.answer_of(_text_response(COMPACT)), duration_ms=60_000
    )
    assert as_json == as_lines
    with pytest.raises(gemini_audio.GeminiAudioError, match="unreadable"):
        gemini_audio.compact_answer("Here is the transcript:\n```\n```")
    with pytest.raises(gemini_audio.GeminiAudioError, match="too_long"):
        gemini_audio.answer_of(
            {
                **_text_response(COMPACT),
                "candidates": [
                    {"content": {"parts": [{"text": COMPACT}]}, "finishReason": "MAX_TOKENS"}
                ],
            }
        )


def test_compact_parts_join_with_one_speaker_per_voice() -> None:
    first = gemini_audio.compact_answer(
        "[00:00] S1: Namaste, main Rohan bol raha hoon.\n"
        "[05:00] S2: Haan ji, boliye, main Amit.\n"
        "[10:05] S1: Aapki team kitne logon ki hai abhi?"
    )
    # The second part's model happened to hear the prospect first.
    second = gemini_audio.compact_answer(
        "[00:05] S2: Aapki team kitne logon ki hai abhi?\n"
        "[00:21] S1: Aath log hain aur revenue chaar lakh.\n"
        "[01:00] S2: Theek hai, Friday ko baat karte hain."
    )
    rows = gemini_audio.stitched_rows([(0, first), (600_000, second)])
    segments, _ = gemini_audio.normalized_segments(duration_ms=700_000, rows=rows)
    assert [(s["speaker_id"], s["start_ms"]) for s in segments] == [
        ("speaker_0", 0),
        ("speaker_1", 300_000),
        ("speaker_0", 605_000),
        ("speaker_1", 621_000),
        ("speaker_0", 660_000),
    ]


def test_an_answer_may_only_be_as_long_as_its_call_can_need() -> None:
    minutes = {1: 4_000, 2: 7_000, 5: 17_500, 10: 35_000, 15: 52_500, 60: 60_000}
    assert {m: gemini_audio.output_tokens(m * 60_000) for m in minutes} == minutes
    # Real speech writes at most about 1,250 tokens a minute, so nothing real is cut.
    assert all(cap >= 2.5 * 1_250 * m for m, cap in minutes.items() if m <= 15)


@pytest.fixture
def cut_short(monkeypatch):
    """A call of so many minutes whose requests are answered by the audio they carry."""
    monkeypatch.setattr(provider_transport, "time", SimpleNamespace(sleep=lambda _: None))

    def call(
        minutes,
        answers,
        *,
        sound=None,
        finish="STOP",
        end_finish=None,
        paise=4_000,
        model=MODEL,
    ):
        speech = b"x" * (minutes * 60 * gemini_audio.BYTES_PER_SECOND)
        monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _: speech)
        monkeypatch.setattr(
            gemini_audio, "cut", lambda _, offset, length: f"{offset}:{length}".encode()
        )
        measured, seen = [], []

        def sound_ms(_, offset, length):
            measured.append((offset, length))
            return length if sound is None else sound

        monkeypatch.setattr(gemini_audio, "sound_ms", sound_ms)

        def handler(request):
            body = json.loads(request.read())
            piece = base64.b64decode(body["contents"][0]["parts"][0]["inline_data"]["data"])
            name = "whole" if piece == speech else piece.decode()
            seen.append(name)
            if answers[name] == "refused":
                return httpx.Response(503, json={})
            if answers[name] == "not accepted":
                return httpx.Response(400, json={})
            if answers[name] == "never left":
                raise httpx.ConnectError("synthetic refusal to connect")
            if answers[name] == "no answer":
                raise httpx.ReadTimeout("synthetic silence")
            if answers[name] == "blocked":
                blocked = {**_response(SILENT), "candidates": [{"finishReason": "SAFETY"}]}
                return httpx.Response(200, json=blocked)
            if answers[name] == "repeats":
                return httpx.Response(200, json=_response(SILENT, finish="MAX_TOKENS"))
            ended = finish if end_finish is None or name == "whole" else end_finish
            return httpx.Response(200, json=_response(answers[name], finish=ended))

        result = client(handler).transcribe(_funded(paise, model), AUDIO)
        return SimpleNamespace(result=result, seen=seen, measured=measured)

    return call


def _transcript(result, minutes):
    return gemini_audio.gemini_audio_transcript(
        result, duration_ms=minutes * 60_000, source_sha256=result.input_sha256
    )


STOPPED = _turns(
    ("A", "00:02", "00:06", "Namaste, main Rohan bol raha hoon."),
    ("B", "00:50", "00:58", "Haan ji, batao kya offer hai aapka."),
)
REST = _turns(
    ("X", "00:22", "00:30", "Haan ji, batao kya offer hai aapka."),
    ("Y", "00:40", "01:40", "Admission fees twelve lakh hai sir."),
    ("X", "02:20", "02:28", "Theek hai, Friday ko milte hain."),
)


def test_a_transcript_that_stops_early_hears_the_missing_end_and_is_whole(cut_short) -> None:
    call = cut_short(3, {"whole": STOPPED, "28000:152000": REST})
    # Only the end is paid for again, from 30 seconds before the words stop.
    assert call.seen == ["whole", "28000:152000"]
    assert call.result.usage["promptTokenCount"] == 2 * 640
    transcript = _transcript(call.result, 3)
    assert [(s["speaker_id"], s["start_ms"], s["text"]) for s in transcript["segments"]] == [
        ("speaker_0", 2_000, "Namaste, main Rohan bol raha hoon."),
        ("speaker_1", 50_000, "Haan ji, batao kya offer hai aapka."),
        ("speaker_0", 68_000, "Admission fees twelve lakh hai sir."),
        ("speaker_1", 168_000, "Theek hai, Friday ko milte hain."),
    ]


def test_a_silent_end_is_whole_and_costs_nothing_more(cut_short) -> None:
    call = cut_short(3, {"whole": STOPPED}, sound=2_000)
    assert (call.seen, call.measured) == (["whole"], [(58_000, 122_000)])
    assert call.result.usage["promptTokenCount"] == 640
    assert call.result.data == _response(STOPPED)


@pytest.mark.parametrize(
    "tail",
    [
        {"segments": []},  # music or noise: no words in it
        # Every word was there already; only the first answer's clock ran slow.
        _turns(
            ("X", "00:31", "00:36", "Namaste, main Rohan bol raha hoon."),
            ("Y", "01:50", "01:58", "Haan ji, batao kya offer hai aapka."),
        ),
    ],
)
def test_an_end_with_nothing_new_keeps_the_first_answer(cut_short, tail) -> None:
    call = cut_short(3, {"whole": STOPPED, "28000:152000": tail})
    assert call.seen == ["whole", "28000:152000"]
    assert call.result.data == _response(STOPPED)
    assert call.result.usage["promptTokenCount"] == 2 * 640  # both answers are counted
    assert len(_transcript(call.result, 3)["segments"]) == 2


def test_half_a_call_is_never_handed_on_as_the_whole_transcript(cut_short) -> None:
    said = (
        "Hostel aur mess ki fees alag lagegi.",
        "Mumbai campus mein seats bahut kam hain.",
        "Scholarship form Monday tak bhar dijiye please.",
    )
    assert len(said) == gemini_audio.TAIL_ROUNDS

    def stops_again(at):
        return _turns(("X", "00:31", "00:33", said[at]))

    answers = {"whole": STOPPED}
    start, minutes = 58_000, 9
    for index in range(gemini_audio.TAIL_ROUNDS):
        begin = start - min(30_000, start if index == 0 else 30_000)
        answers[f"{begin}:{minutes * 60_000 - begin}"] = stops_again(index)
        start = begin + 33_800
    with pytest.raises(ProviderError, match="^gemini_audio_transcript_incomplete$"):
        cut_short(minutes, answers)


@pytest.mark.parametrize(("finish", "requests"), [("STOP", 1), ("RECITATION", 2), ("OTHER", 2)])
def test_an_answer_the_provider_stopped_itself_needs_less_missing(
    cut_short, finish, requests
) -> None:
    almost = _turns(
        ("A", "00:02", "00:06", "Namaste, main Rohan bol raha hoon."),
        ("B", "00:46", "00:50", "Haan ji, batao kya offer hai aapka."),
    )
    end = {"segments": []}
    call = cut_short(1, {"whole": almost, "20000:40000": end}, finish=finish)
    assert len(call.seen) == requests


def test_an_end_that_only_repeats_itself_keeps_an_answer_that_ended_by_itself(cut_short) -> None:
    tune = _turns(*(("X", "00:35", "00:36", "La la la la.") for _ in range(9)))
    answers = {"whole": STOPPED, "28000:152000": tune}
    call = cut_short(3, answers, end_finish="MAX_TOKENS")
    assert call.seen == ["whole", "28000:152000"]
    assert call.result.data == _response(STOPPED)
    assert call.result.usage["promptTokenCount"] == 2 * 640  # both answers are counted
    # The provider cut the first answer off: its end is still missing.
    with pytest.raises(ProviderError, match="^gemini_audio_transcript_incomplete$"):
        cut_short(3, answers, finish="OTHER", end_finish="MAX_TOKENS")


@pytest.mark.parametrize("words", [False, True])
def test_the_end_of_a_call_in_the_most_parts_is_heard_again_too(cut_short, words) -> None:
    count = gemini_audio.MAX_PARTS
    minutes = count * gemini_audio.PART_MS // 60_000
    plan = gemini_audio.plan_parts(minutes * 60_000)
    assert len(plan) == count
    answers = {
        f"{offset}:{length}": _turns(
            ("A", "00:05", "00:09", "Namaste, main Rohan bol raha hoon."),
            ("B", "09:50", "09:59", "Aage batata hoon, ek minute rukiye."),
        )
        for offset, length in plan
    }
    offset, length = plan[-1]
    answers[f"{offset}:{length}"] = STOPPED
    more = REST if words else {"segments": []}
    answers[f"{offset + 28_000}:{length - 28_000}"] = more
    if words:  # there is no room for one more part, so the call does not go on without them
        with pytest.raises(ProviderError, match="^gemini_audio_transcript_incomplete$"):
            cut_short(minutes, answers)
        return
    call = cut_short(minutes, answers)
    assert len(call.seen) == count + 1
    assert len(call.result.data["parts"]) == count
    assert len(call.result.data["discarded"]) == 1


def test_only_the_part_that_stopped_early_is_heard_again(cut_short) -> None:
    def part(*rows):
        return _turns(*rows, ("B", "10:20", "10:29", "Aage batata hoon, ek minute rukiye."))

    middle = _turns(("A", "00:20", "02:00", "Placement report dikha dijiye mujhe please."))
    call = cut_short(
        22,
        {
            "0:630000": part(("A", "00:05", "09:40", "Namaste, main Rohan bol raha hoon.")),
            "600000:630000": middle,
            "1200000:120000": _turns(("B", "00:40", "01:58", "Dhanyavaad, kal phir call karunga.")),
            "690000:540000": part(("A", "00:40", "08:30", "Hostel fees alag se deni hogi.")),
        },
    )
    assert sorted(call.seen) == ["0:630000", "1200000:120000", "600000:630000", "690000:540000"]
    parts = call.result.data["parts"]
    assert [part["offset_ms"] for part in parts] == [0, 600_000, 690_000, 1_200_000]
    texts = " ".join(s["text"] for s in _transcript(call.result, 22)["segments"])
    assert "Hostel fees" in texts and "Dhanyavaad" in texts and "Placement report" in texts


SILENT = {"segments": []}
AROUND = {  # the first and the last part of a 22-minute call
    "0:630000": _turns(
        ("A", "00:05", "09:40", "Namaste, main Rohan bol raha hoon."),
        ("B", "10:20", "10:29", "Aage batata hoon, ek minute rukiye."),
    ),
    "1200000:120000": _turns(("B", "00:40", "01:58", "Dhanyavaad, kal phir call karunga.")),
}


def test_a_part_without_a_single_word_is_heard_again_in_halves(cut_short) -> None:
    halves = {
        "600000:330000": _turns(("A", "00:20", "05:20", "Placement report dikha dijiye please.")),
        "900000:330000": _turns(("A", "00:20", "05:20", "Hostel fees alag se deni hogi.")),
    }
    call = cut_short(22, {**AROUND, "600000:630000": SILENT, **halves})
    assert sorted(call.seen) == sorted([*AROUND, "600000:630000", *halves])
    parts = call.result.data["parts"]
    assert [part["offset_ms"] for part in parts] == [0, 600_000, 900_000, 1_200_000]
    assert [(s["start_ms"], s["text"]) for s in _transcript(call.result, 22)["segments"]][1:3] == [
        (620_000, "Placement report dikha dijiye please."),
        (920_000, "Hostel fees alag se deni hogi."),
    ]
    assert call.result.usage["promptTokenCount"] == 5 * 640  # every answer is counted


def test_a_silent_part_stays_as_it_is_and_costs_nothing_more(cut_short) -> None:
    call = cut_short(22, {**AROUND, "600000:630000": SILENT}, sound=2_000)
    assert sorted(call.seen) == sorted([*AROUND, "600000:630000"])
    # Only the audio that part alone answers for is measured.
    assert call.measured == [(615_000, 600_000)]
    assert [part["offset_ms"] for part in call.result.data["parts"]] == [0, 600_000, 1_200_000]


@pytest.mark.parametrize("said", [(), (("A", "00:10", "00:12", "[inaudible]"),)])
def test_a_part_twice_without_words_is_kept_once(cut_short, said) -> None:
    halves = {"600000:330000": SILENT, "900000:330000": _turns(*said)}
    call = cut_short(22, {**AROUND, "600000:630000": SILENT, **halves})
    assert sorted(call.seen) == sorted([*AROUND, "600000:630000", *halves])
    assert [part["offset_ms"] for part in call.result.data["parts"]] == [0, 600_000, 1_200_000]
    assert len(call.result.data["discarded"]) == 2
    assert call.result.usage["promptTokenCount"] == 5 * 640
    assert _transcript(call.result, 22)["segments"][-1]["start_ms"] == 1_240_000


def test_a_part_with_words_in_one_half_only_hears_the_other_half_once_more(cut_short) -> None:
    answers = {
        "600000:330000": _turns(("A", "00:20", "05:20", "Placement report dikha dijiye please.")),
        "900000:330000": SILENT,
        "900000:180000": SILENT,
        "1050000:180000": SILENT,
    }
    call = cut_short(22, {**AROUND, "600000:630000": SILENT, **answers})
    assert sorted(call.seen) == sorted([*AROUND, "600000:630000", *answers])
    offsets = [part["offset_ms"] for part in call.result.data["parts"]]
    assert offsets == [0, 600_000, 900_000, 1_200_000]


PLACEMENT = _turns(("A", "00:20", "05:20", "Placement report dikha dijiye please."))
UNREADABLE = ["no answer", "refused", "not accepted", "never left", "blocked", "repeats"]


@pytest.mark.parametrize("other", UNREADABLE)
def test_a_half_that_can_not_be_read_stays_without_words_beside_the_other(cut_short, other) -> None:
    halves = {"600000:330000": PLACEMENT, "900000:330000": other}
    call = cut_short(22, {**AROUND, "600000:630000": SILENT, **halves})
    # It is not asked for a second time, unless the provider refused it or never got it.
    again = {"refused": 4, "never left": 6}
    assert Counter(call.seen)["900000:330000"] == again.get(other, 1)
    assert [part["offset_ms"] for part in call.result.data["parts"]] == [
        0,
        600_000,
        900_000,
        1_200_000,
    ]
    texts = [segment["text"] for segment in _transcript(call.result, 22)["segments"]]
    assert texts[1:] == [
        "Placement report dikha dijiye please.",
        "Dhanyavaad, kal phir call karunga.",
    ]
    lost = call.result.usage.get(gemini_audio.UNANSWERED_AUDIO_MS, 0)
    assert lost == (2 * 330_000 if other == "no answer" else 0)
    answers = 5 if other in ("blocked", "repeats") else 4
    assert call.result.usage["promptTokenCount"] == answers * 640


@pytest.mark.parametrize("other", UNREADABLE)
def test_a_part_without_words_stays_as_it_came_when_its_halves_say_nothing(
    cut_short, other
) -> None:
    halves = {"600000:330000": SILENT, "900000:330000": other}
    call = cut_short(22, {**AROUND, "600000:630000": SILENT, **halves})
    assert [part["offset_ms"] for part in call.result.data["parts"]] == [0, 600_000, 1_200_000]
    assert _transcript(call.result, 22)["segments"][-1]["start_ms"] == 1_240_000


def test_a_part_with_words_here_and_there_is_whole_after_the_last_round(cut_short) -> None:
    halves = {
        "600000:330000": PLACEMENT,
        "900000:330000": SILENT,
        "900000:180000": _turns(("A", "00:20", "02:50", "Ek minute aur rukiye madam.")),
        "1050000:180000": SILENT,
        "1050000:105000": _turns(("A", "00:20", "01:40", "Bas ho gaya, line par rahiye.")),
        "1125000:105000": SILENT,
    }
    call = cut_short(22, {**AROUND, "600000:630000": SILENT, **halves})
    assert Counter(call.seen) == Counter([*AROUND, "600000:630000", *halves])
    texts = " ".join(s["text"] for s in _transcript(call.result, 22)["segments"])
    assert "Placement report" in texts and "rukiye madam" in texts and "line par" in texts


def test_a_long_call_that_uses_up_its_ceiling_is_not_heard_once_more(cut_short) -> None:
    halves = {"600000:330000": PLACEMENT, "900000:330000": SILENT}
    # 23 minutes are asked for already, and eleven more would cost 30 paise each.
    call = cut_short(22, {**AROUND, "600000:630000": SILENT, **halves}, paise=23 * 30)
    assert Counter(call.seen) == Counter([*AROUND, "600000:630000"])
    assert [part["offset_ms"] for part in call.result.data["parts"]] == [0, 600_000, 1_200_000]


GAP = _turns(
    ("A", "00:02", "00:06", "Namaste, main Rohan bol raha hoon."),
    ("B", "00:50", "00:58", "Haan ji, batao kya offer hai aapka."),
    ("A", "07:00", "08:50", "Theek hai, Friday ko milte hain."),
)
KNOWN = ("X", "00:22", "00:30", "Haan ji, batao kya offer hai aapka.")
LATER = ("Y", "06:32", "08:22", "Theek hai, Friday ko milte hain.")


def test_a_long_gap_between_two_turns_with_sound_in_it_is_heard_again(cut_short) -> None:
    missing = ("Y", "00:40", "06:20", "Admission fees twelve lakh hai sir.")
    call = cut_short(9, {"whole": GAP, "28000:512000": _turns(KNOWN, missing, LATER)})
    assert call.seen == ["whole", "28000:512000"]
    assert call.measured[0] == (58_000, 362_000)
    transcript = _transcript(call.result, 9)
    assert [(s["speaker_id"], s["start_ms"], s["text"]) for s in transcript["segments"]] == [
        ("speaker_0", 2_000, "Namaste, main Rohan bol raha hoon."),
        ("speaker_1", 50_000, "Haan ji, batao kya offer hai aapka."),
        ("speaker_0", 68_000, "Admission fees twelve lakh hai sir."),
        ("speaker_0", 420_000, "Theek hai, Friday ko milte hain."),
    ]
    assert call.result.usage["promptTokenCount"] == 2 * 640


@pytest.mark.parametrize(
    ("again", "sound", "paid"),
    [
        (None, 2_000, 1),  # a silent gap
        (_turns(KNOWN, LATER), None, 2),
        (_turns(KNOWN, ("Z", "01:00", "05:00", "[inaudible]"), LATER), None, 2),
        # New words, but not the end of the call that the first answer has.
        (_turns(KNOWN, ("Y", "00:40", "06:20", "Fees twelve lakh hai sir.")), None, 2),
        ("refused", None, 1),
        ("not accepted", None, 1),
        ("never left", None, 1),
        ("no answer", None, 1),
        ("blocked", None, 2),
        ("repeats", None, 2),
    ],
)
def test_a_gap_without_missing_words_keeps_the_first_answer(cut_short, again, sound, paid) -> None:
    call = cut_short(9, {"whole": GAP, "28000:512000": again}, sound=sound)
    assert call.result.data == _response(GAP)
    assert call.result.usage["promptTokenCount"] == paid * 640
    # Audio that got no answer may be charged in full: twice its length at half price.
    lost = call.result.usage.get(gemini_audio.UNANSWERED_AUDIO_MS, 0)
    assert lost == (2 * 512_000 if again == "no answer" else 0)


def test_a_gap_without_an_answer_on_either_speed_counts_both_and_keeps_the_first_answer(
    cut_short, monkeypatch
) -> None:
    lengths = gemini_audio.speech_ms
    monkeypatch.setattr(
        gemini_audio,
        "speech_ms",
        lambda piece: int(piece.split(b":")[1]) if b":" in piece else lengths(piece),
    )
    call = cut_short(9, {"whole": GAP, "28000:512000": "no answer"}, model=MODEL + ":flex")
    assert call.seen == ["whole", "28000:512000", "28000:512000"]
    assert call.result.data == _response(GAP)
    assert call.result.usage[gemini_audio.UNANSWERED_AUDIO_MS] == 3 * 512_000


def test_a_gap_is_not_heard_again_past_the_ceiling_of_its_call(cut_short) -> None:
    missing = ("Y", "00:40", "06:20", "Admission fees twelve lakh hai sir.")
    answers = {"whole": GAP, "28000:512000": _turns(KNOWN, missing, LATER)}
    assert cut_short(9, answers, paise=9 * 30 + 256).seen == ["whole", "28000:512000"]
    kept = cut_short(9, answers, paise=9 * 30 + 255)
    assert kept.seen == ["whole"]
    assert kept.result.data == _response(GAP)


def _spoken(result, minutes=9):
    segments = _transcript(result, minutes)["segments"]
    return [(s["speaker_id"], s["start_ms"] // 1_000, s["text"]) for s in segments]


def test_a_gap_gives_its_own_turns_and_leaves_every_other_one_as_it_was(cut_short) -> None:
    first = _turns(
        ("A", "00:02", "00:06", "Namaste, main Rohan bol raha hoon."),
        ("B", "00:50", "00:58", "Haan ji, batao kya offer hai aapka."),
        ("A", "03:00", "04:30", "Hostel fees alag se deni hogi sir."),
        ("B", "04:40", "06:50", "Budget mera pandrah lakh tak hai bas."),
        ("A", "07:00", "08:50", "Theek hai, Friday ko milte hain."),
    )
    # The second answer, on its own clock from 0:28 on, jumps over what came after the gap.
    again = _turns(
        KNOWN,
        ("X", "00:31", "00:35", "Haan ji, batao kya offer hai."),  # the same turn, later
        ("Y", "00:40", "03:30", "Ek minute rukiye main dekh raha hoon."),
        LATER,
    )
    call = cut_short(9, {"whole": first, "28000:512000": again})
    assert _spoken(call.result) == [
        ("speaker_0", 2, "Namaste, main Rohan bol raha hoon."),
        ("speaker_1", 50, "Haan ji, batao kya offer hai aapka."),
        ("speaker_0", 68, "Ek minute rukiye main dekh raha hoon."),
        ("speaker_0", 180, "Hostel fees alag se deni hogi sir."),
        ("speaker_1", 280, "Budget mera pandrah lakh tak hai bas."),
        ("speaker_0", 420, "Theek hai, Friday ko milte hain."),
    ]
    transcript = _transcript(call.result, 9)
    assert transcript["segments"][2]["end_ms"] == 180_000  # up to the next turn
    # Still one answer that told its voices apart, so they can be labelled by themselves.
    assert transcript["provider_part_count"] == 1
    assert call.result.usage["promptTokenCount"] == 2 * 640


def test_voices_in_a_gap_are_known_by_all_the_turns_both_answers_have(cut_short) -> None:
    first = _turns(
        ("A", "00:02", "00:06", "Namaste, main Rohan bol raha hoon."),
        # Nobody starts a turn in the half minute before the gap.
        ("B", "00:10", "01:10", "Haan ji, batao kya offer hai aapka."),
        ("A", "07:00", "08:00", "Course ki fees ek lakh bees hazaar hai."),
        ("B", "08:05", "08:50", "Theek hai, Friday ko milte hain."),
    )
    again = _turns(
        ("X", "00:35", "03:00", "Placement mein kaun si company aati hai."),
        ("Y", "03:10", "05:40", "Bees se zyada company har saal aati hain."),
        ("Y", "06:20", "07:20", "Course ki fees ek lakh bees hazaar hai."),
        ("X", "07:25", "08:10", "Theek hai, Friday ko milte hain."),
    )
    call = cut_short(9, {"whole": first, "40000:500000": again})
    assert _spoken(call.result)[2:4] == [
        ("speaker_1", 75, "Placement mein kaun si company aati hai."),
        ("speaker_0", 230, "Bees se zyada company har saal aati hain."),
    ]
    assert len({speaker for speaker, _, _ in _spoken(call.result)}) == 2


def test_music_in_a_gap_adds_nothing_to_the_call(cut_short) -> None:
    held = _turns(
        ("A", "00:02", "00:20", "Namaste, main Rohan bol raha hoon."),
        ("B", "00:22", "00:58", "Haan ji, ek minute hold kijiye."),
        ("B", "02:10", "03:00", "Haan boliye, hostel fees kitni hai."),
        ("A", "03:02", "04:30", "Hostel fees alag se deni hogi sir."),
        ("A", "07:00", "08:50", "Theek hai, Friday ko milte hain."),
    )
    song = ("S", "00:40", "01:30", "Neela aasmaan so gaya hai aaj.")
    call = cut_short(9, {"whole": held, "28000:512000": _turns(song, LATER)}, sound=5_000)
    assert call.seen == ["whole", "28000:512000"]
    assert call.result.data == _response(held)

    ringing = _turns(
        ("A", "01:12", "01:20", "Hello, Placement Cell se Rohan bol raha hoon."),
        ("B", "01:22", "01:40", "Haan ji Rohan, boliye kaise ho aap."),
        ("A", "02:00", "04:20", "Course ki fees ek lakh bees hazaar hai."),
        ("B", "05:00", "08:50", "Papa se baat karke batata hoon main."),
    )
    halves = {
        "0:285000": _turns(
            ("S", "00:10", "00:50", "Neela aasmaan so gaya hai aaj."),
            ("P", "01:12", "01:20", "Hello, Placement Cell se Rohan bol raha hoon."),
            ("Q", "01:22", "01:40", "Haan ji Rohan, boliye kaise ho aap."),
            ("P", "02:00", "04:20", "Course ki fees ek lakh bees hazaar hai."),
        ),
        "255000:285000": _turns(("P", "00:45", "04:35", "Papa se baat karke batata hoon main.")),
    }
    call = cut_short(9, {"whole": ringing, **halves})
    assert sorted(call.seen) == sorted(["whole", *halves])
    assert call.result.data == _response(ringing)


def test_each_gap_is_filled_on_its_own_and_a_voice_nobody_knows_leaves_it_empty() -> None:
    rows = gemini_audio.stitched_rows([(0, GAP), (600_000, SECOND)])
    again = _turns(
        KNOWN,
        ("Y", "01:00", "09:00", "Admission fees twelve lakh hai sir."),
        ("Z", "03:20", "03:30", "Neela aasmaan so gaya hai aaj."),
        ("X", "03:40", "03:50", "Scholarship form Monday tak bhar dijiye."),
        LATER,
    )
    gap = {
        "offset_ms": 28_000,
        "stretches": [[58_000, 200_000], [200_000, 420_000]],
        "response": _response(again),
    }
    filled = gemini_audio.with_gaps(rows, [gap])
    assert [row for row in filled if row in rows] == rows
    assert [
        (row["speaker"], row["start_ms"], row["end_ms"], row["text"])
        for row in filled
        if row not in rows
    ] == [("0:A", 88_000, 200_000, "Admission fees twelve lakh hai sir.")]


def test_one_voice_that_both_answers_divide_differently_does_not_say_who_talks_in_a_gap() -> None:
    first = _turns(
        ("A", "00:02", "00:06", "Namaste, main Rohan bol raha hoon."),
        ("B", "00:50", "00:58", "Haan ji, batao kya offer hai aapka."),
        ("A", "07:00", "07:20", "Course ki fees ek lakh bees hazaar hai."),
        ("A", "07:30", "08:50", "Papa se baat karke batata hoon main."),
    )
    again = _turns(
        ("X", "00:40", "06:20", "Admission fees twelve lakh hai sir."),
        ("X", "06:32", "06:52", "Course ki fees ek lakh bees hazaar hai."),
        ("Y", "07:02", "08:22", "Papa se baat karke batata hoon main."),
    )
    rows = gemini_audio.stitched_rows([(0, first)])
    gap = {
        "offset_ms": 28_000,
        "stretches": [[58_000, 420_000]],
        "response": _response(again),
    }
    assert gemini_audio.with_gaps(rows, [gap]) == rows


def test_a_call_whose_words_start_late_is_heard_again_in_halves(cut_short) -> None:
    late = _turns(("B", "06:00", "08:50", "Theek hai, Friday ko milte hain."))
    halves = {
        "0:285000": _turns(("A", "00:02", "04:40", "Namaste, main Rohan bol raha hoon.")),
        "255000:285000": _turns(
            ("A", "00:40", "01:40", "Admission fees twelve lakh hai sir."),
            ("B", "01:45", "04:40", "Theek hai, Friday ko milte hain."),
        ),
    }
    call = cut_short(9, {"whole": late, **halves})
    assert sorted(call.seen) == sorted(["whole", *halves])
    texts = [segment["text"] for segment in _transcript(call.result, 9)["segments"]]
    assert texts == [
        "Namaste, main Rohan bol raha hoon.",
        "Admission fees twelve lakh hai sir.",
        "Theek hai, Friday ko milte hain.",
    ]
    # Voices of several answers are not told apart by themselves, as in a call in parts.
    assert _transcript(call.result, 9)["provider_part_count"] > 1


@needs_ffmpeg
def test_sound_is_measured_apart_from_silence(tmp_path) -> None:
    source = tmp_path / "tone-then-silence.wav"
    tone = ("-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-af", "apad=pad_dur=20")
    _make_audio(*tone, str(source))
    speech = gemini_audio.speech_mp3(source.read_bytes())
    assert gemini_audio.sound_ms(speech, 0, 6_000) > 5_000
    assert gemini_audio.sound_ms(speech, 8_000, 16_000) < 500
    assert 2_500 < gemini_audio.sound_ms(speech, 3_000, 20_000) < 4_000
    assert gemini_audio.sound_ms(b"not audio", 0, 1_000) == 0
