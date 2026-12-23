"""C2 transcription on Gemini 3.1 Flash-Lite: the request, the audio and the transcript.

Owner, 21 Oct 2026 ("So at least get this on prod now!!!"): production's one-pass saving
is its transcription. Gemini 3.1 Flash-Lite tied the best Indian-language speech-to-text
on real Hindi and Marathi (cost research, 20 Oct 2026) at about a third of Scribe's
list price, and the one-pass trial ran it on real calls on development.

Pure helpers; the bounded transport (``providers.BoundedProviders``) does the network:

- ``speech_mp3``: the source as mono 16 kHz 32 kbps MP3 (bounded ffmpeg, no shell, stdin
  to stdout), the shape the research measured; it also keeps an hour of speech under the
  inline limit;
- ``plan_parts`` / ``cut``: a call longer than 10 minutes goes as overlapping parts heard 30
  seconds into each other, sent at once (the broker allows 180 seconds for the whole call);
- ``request_body``: the research's prompt and strict schema (speaker, start, end, text),
  or the compact format (cost research v2.3, 21 Oct 2026): one ``[MM:SS] S1: words``
  line per turn, no schema, fewer output tokens, each turn ending where the next starts.
  The request's recipe picks the format; this route's recipe is the JSON one;
- ``gemini_audio_transcript``: the answer as today's C2 transcript contract. Times come
  back as MM:SS and are normalised: ordered, at least 300 ms, inside the call; speakers
  (A, B, ...) become ``speaker_0``, ``speaker_1`` in order of first speech. Parts are
  joined on the call's clock, each overlap cut at its middle, and a part's voices are
  matched to the previous part's from the turns both heard; a voice the overlap does not
  clearly match stays a new speaker (``stitched_rows``). A gap that was heard once more
  gives only its own turns (``with_gaps``). The revision is the provider response's own
  digest (all parts' responses together), as for Scribe and Deepgram.

Nothing here logs audio, prompts or transcript text.
"""

from __future__ import annotations

import base64
import json
import math
import re
import shutil
import subprocess
import tempfile
import time
from collections import Counter
from collections.abc import Mapping, Sequence
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final, Literal

if TYPE_CHECKING:
    from ac_platform.conversation_intelligence.providers import ProviderResult

TranscriptFormat = Literal["json", "compact"]

MODEL: Final = "gemini-3.1-flash-lite"
# The same model on Flex is its own approved route (gemini_tiers).
MODELS: Final = frozenset({MODEL, MODEL + ":flex"})
OPERATION: Final = "transcribe_gemini_audio"
FORMAT_RECIPES: Final[dict[TranscriptFormat, str]] = {
    "json": "gemini-3.1-flash-lite-audio-v1",
    "compact": "gemini-3.1-flash-lite-audio-compact-v1",
}
FORMAT_PROMPT_REVISIONS: Final[dict[TranscriptFormat, str]] = {
    "json": "gemini-audio-transcript/1",
    "compact": "gemini-audio-transcript-compact/1",
}
# This route's format, recipe and prompt revision (what Root sealed in v0.72). They never
# change for this route: every C2 checkpoint and every report read re-derives its recipe
# from the route (provider, model), so a changed recipe would fail the integrity check of
# every transcript already made. A compact route in production is a route of its own (a
# model suffix, as Flex is), sealed by Root; a request carries its format in its recipe.
TRANSCRIPT_FORMAT: Final[TranscriptFormat] = "json"
RECIPE: Final = FORMAT_RECIPES["json"]
PROMPT_REVISION: Final = FORMAT_PROMPT_REVISIONS["json"]
TIMEBASE: Final = "gemini-audio-mmss-v1"
MIN_SEGMENT_MS: Final = 300
MS_PER_WORD: Final = 400  # when a segment comes back without a usable end
# Real calls write 500-1,330 output tokens a minute (dev trial, 21 Oct 2026); a request
# answers up to 60,000 (Flash-Lite's own limit is 65,536), so long calls go in parts.
MAX_OUTPUT_TOKENS: Final = 60_000
# Real answers write at most about 1,250 tokens a minute, and 1,060 for a call under a
# minute (60 days, 22 Dec 2026). An answer far past that is repeating itself: it stops here,
# and the audio goes in halves.
MIN_OUTPUT_TOKENS: Final = 4_000
OUTPUT_TOKENS_PER_MINUTE: Final = 3_500
SINGLE_MAX_MS: Final = 10 * 60_000
PART_MS: Final = 10 * 60_000
OVERLAP_MS: Final = 30_000
MAX_PARTS: Final = 14
PARALLEL: Final = MAX_PARTS
ANSWER_TOO_LONG: Final = "gemini_audio_answer_too_long"
BYTES_PER_SECOND: Final = 4_000  # 32 kbps
# That MP3 is one 144-byte frame (MPEG-2 layer III, 32 kbps, 16 kHz) every 36 ms.
FRAME_START: Final = b"\xff\xf3\x48"
FRAME_BYTES: Final = 144
FRAME_MS: Final = 36
LEGACY_PARTS_SCHEMA: Final = "ac.sales-xray.gemini-audio-parts/1"
PARTS_SCHEMA: Final = "ac.sales-xray.gemini-audio-parts/2"
# base64 grows a third; a request stays under Gemini's 20 MB inline limit.
INLINE_AUDIO_BYTES: Final = 14 * 1024 * 1024
DEADLINE_SECONDS: Final = 170
PART_RETRY_BACKOFF_SECONDS: Final = 2
WAVE_SECONDS: Final = 150
MIN_SPLIT_SECONDS: Final = 75
BROKER_MARGIN_SECONDS: Final = 10
REQUEST_AUDIO_MS: Final = "geminiAudioDurationMs"
STANDARD_AUDIO_MS: Final = "geminiStandardAudioDurationMs"
# Audio that was sent and got no answer the call could use. The provider may have heard it, so
# it counts as charged beside the answered audio, in milliseconds at half price: a Flex request
# counts its length once, a standard one twice.
UNANSWERED_AUDIO_MS: Final = "geminiUnansweredAudioDurationMs"
TRANSCODE_SECONDS: Final = 300
MAX_SEGMENTS: Final = 5_000
# An answer whose words stop well before its audio does is heard again from there on: this
# much of the end without words, or less when the answer says itself that it stopped early.
TAIL_MIN_MS: Final = 20_000
TAIL_SURE_MS: Final = 60_000
TAIL_SHARE: Final = 0.15
STOPPED_TAIL_MIN_MS: Final = 5_000
# Less sound than this in the wordless end is a silent end: nothing is asked or paid.
TAIL_SOUND_MS: Final = 3_000
TAIL_ROUNDS: Final = 3
# A voice heard in a gap is one of the call's own when this much of what both answers have
# says so.
GAP_VOICE_SHARE: Final = 0.75
TRANSCRIPT_INCOMPLETE: Final = "gemini_audio_transcript_incomplete"
URL: Final = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
UPLOAD_URL: Final = "https://generativelanguage.googleapis.com/upload/v1beta/files"
FILES_URL: Final = "https://generativelanguage.googleapis.com/v1beta/"

PROMPT: Final = """Transcribe this recorded phone call verbatim, every word, from start to end.
- Speakers: label them A, B, C… consistently by voice (the first voice heard is A).
- Language: write exactly what is said. Hindi and Marathi in Devanagari script; English words (including English
  words inside Hindi/Marathi sentences) in Latin script. Do not translate, correct, summarise or skip anything.
- Numbers: write amounts, dates and times as digits when spoken as numbers ("12.5 lakh", "27 October", "2:30").
- One segment per speaker turn; split a turn longer than ~30 seconds. start and end are MM:SS from the start.
- If something is inaudible write [inaudible]; never guess words."""  # noqa: E501 - the measured prompt

_S: Final = {"type": "string"}
SCHEMA: Final[dict[str, Any]] = {
    "type": "object",
    "properties": {
        "segments": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"speaker": _S, "start": _S, "end": _S, "text": _S},
                "required": ["speaker", "start", "end", "text"],
            },
        }
    },
    "required": ["segments"],
}
COMPACT_PROMPT: Final = """Transcribe this recorded phone call verbatim, every word, from start to end.
Write ONE line per speaker turn, nothing else, in exactly this form:
[MM:SS] S1: words
- [MM:SS]: when the turn starts, minutes and seconds from the start of the call.
- S1, S2, S3...: the speaker, decided by the voice and kept consistent for the whole call (the first voice heard is
  S1). Start a new line with the other label every time the voice changes; sales calls mostly alternate between two
  voices.
- words: exactly what is said. Hindi and Marathi in Devanagari script; English words (including English words inside
  Hindi/Marathi sentences) in Latin script. Do not translate, correct, summarise or skip anything.
- Numbers: write amounts, dates and times as digits when spoken as numbers ("12.5 lakh", "27 October", "2:30").
- Split a turn longer than ~30 seconds into lines. If something is inaudible write [inaudible]; never guess words.
- Never repeat a line you have already written. No JSON, no headings, no blank lines."""  # noqa: E501 - the measured prompt
_CLOCK = re.compile(r"^\s*(?:(\d{1,2}):)?(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\s*$")
# One compact line: "[MM:SS] S1: words" (or "[H:MM:SS]"); the research harness's rule.
_SILENCE_START = re.compile(r"silence_start: (-?\d+(?:\.\d+)?)")
_SILENCE_DURATION = re.compile(r"silence_duration: (\d+(?:\.\d+)?)")
_LINE = re.compile(r"^\s*\[(\d{1,3}):(\d{2})(?::(\d{2}))?\]\s*(S\d+|[A-Z])\s*:\s*(.+?)\s*$")


class GeminiAudioError(ValueError):
    """A stable, content-free code."""


# The production worker's only writable path is a 64 MB /tmp (a hardened tmpfs, pinned by
# infra), so ffmpeg reads the audio on stdin and writes the MP3 on stdout. Only a source a
# pipe cannot carry goes through a private file there, and only up to this size: up to 8
# provider stages run at once in that one worker.
TEMPFILE_SOURCE_BYTES: Final = 20 * 1024 * 1024
# A pipe that gave less than a quarter second of speech did not read the source.
PIPE_MIN_SPEECH_BYTES: Final = 1_024
_STDIN: Final = "pipe:0"
_STDOUT: Final = "pipe:1"
# The top-level boxes an MP4, M4A, MOV or 3GP file (ISO base media) starts with.
_BMFF_BOXES: Final = frozenset(
    {b"ftyp", b"styp", b"free", b"skip", b"wide", b"pnot", b"uuid", b"moov", b"mdat"}
)
_MAX_BOXES: Final = 64


def streams_from_pipe(source: bytes) -> bool:
    """Whether ffmpeg can read the source front to back, as from stdin.

    Every format checked on 17 Dec 2026 can (MP3, WAV, AIFF, FLAC, Ogg Vorbis, Opus,
    WebM, Matroska, WMA, ADTS AAC, PCM CAF and MP4s indexed up front) except an MP4, M4A,
    MOV or 3GP whose index (``moov``) comes after its audio (``mdat``), as phones often
    write a recording: ffmpeg needs the index first, cannot go back on a pipe, and then
    writes an almost empty MP3 without failing."""
    if source[4:8] not in _BMFF_BOXES:
        return True
    offset = 0
    for _ in range(_MAX_BOXES):
        header = source[offset : offset + 16]
        if len(header) < 8:
            return False  # no index at all: only ffmpeg reading a file can say more
        size, kind = int.from_bytes(header[:4], "big"), header[4:8]
        if size == 1 and len(header) == 16:
            size = int.from_bytes(header[8:16], "big")
        if kind == b"moov":
            return True
        if (kind == b"mdat" and size != 8) or size < 8:
            return False
        offset += size
    return False


def _speech_argv(tool: str, source: str) -> list[str]:
    """The fixed argv: the source (stdin or a private file) as mono 16 kHz 32 kbps MP3
    on stdout. ``-nostdin`` only for a file: from a pipe, stdin is the audio."""
    return [
        tool,
        *(() if source == _STDIN else ("-nostdin",)),
        "-loglevel",
        "error",
        "-i",
        source,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "32k",
        "-f",
        "mp3",
        _STDOUT,
    ]


def _ffmpeg(argv: list[str], stdin: bytes, timeout: float) -> bytes:
    """ffmpeg's stdout for these stdin bytes; raises its failure as it comes."""
    return subprocess.run(  # noqa: S603 - fixed argv, no shell
        argv,
        input=stdin,
        check=True,
        capture_output=True,
        timeout=timeout,
        env={"PATH": "/usr/bin:/bin"},
    ).stdout


def _speech_mp3_from_file(tool: str, source: bytes, timeout: float) -> bytes:
    if timeout <= 0:
        raise subprocess.TimeoutExpired(tool, 0)
    with tempfile.TemporaryDirectory(prefix="ac-c2-gemini-") as folder:
        path = Path(folder) / "source"
        path.write_bytes(source)
        return _ffmpeg(_speech_argv(tool, str(path)), b"", timeout)


def speech_mp3(
    source: bytes, *, ffmpeg: str | None = None, timeout: float = TRANSCODE_SECONDS
) -> bytes:
    """Mono 16 kHz 32 kbps MP3 of any input the C1 audio check accepted.

    The source goes to ffmpeg on stdin and the MP3 comes back on stdout; nothing touches
    the disk. With both written to the worker's 64 MB /tmp, every upload over about 45 MB
    failed: a call of more than an hour, sent as one large MP3, stopped with
    ``gemini_audio_transcode_failed`` after 19 seconds, and the largest call that ever
    transcribed was 8.9 MB. An hour's source and its MP3 in memory sit well inside the
    worker's 1.5 GB, as the source already did.

    A source a pipe cannot carry (``streams_from_pipe``), or one ffmpeg fails on or reads
    almost nothing of from a pipe, is transcoded from a private temporary file as before,
    within the same timeout, but only up to ``TEMPFILE_SOURCE_BYTES``; a larger one fails
    with the same code as ever."""
    tool = ffmpeg or shutil.which("ffmpeg")
    if not tool:
        raise GeminiAudioError("gemini_audio_transcoder_unavailable")
    deadline = time.monotonic() + timeout
    audio = b""
    try:
        if streams_from_pipe(source):
            try:
                audio = _ffmpeg(_speech_argv(tool, _STDIN), source, timeout)
            except subprocess.CalledProcessError:
                audio = b""
        if len(audio) < PIPE_MIN_SPEECH_BYTES:
            audio = (
                _speech_mp3_from_file(tool, source, deadline - time.monotonic())
                if len(source) <= TEMPFILE_SOURCE_BYTES
                else b""
            )
    except (subprocess.SubprocessError, OSError):
        raise GeminiAudioError("gemini_audio_transcode_failed") from None
    if not audio:
        raise GeminiAudioError("gemini_audio_transcode_failed")
    return audio


def plan_parts(total_ms: int) -> list[tuple[int, int]]:
    """(offset_ms, length_ms) for one request or overlapping 10-minute parts."""
    if total_ms <= SINGLE_MAX_MS:
        return [(0, total_ms)]
    if total_ms <= PART_MS + OVERLAP_MS:
        return split_part(0, total_ms)
    parts: list[tuple[int, int]] = []
    offset = 0
    while offset < total_ms:
        parts.append((offset, min(PART_MS + OVERLAP_MS, total_ms - offset)))
        offset += PART_MS
        if total_ms - offset <= OVERLAP_MS:
            break  # the last part already heard the rest
    if len(parts) > MAX_PARTS:
        raise GeminiAudioError("gemini_audio_too_long")
    return parts


def split_part(offset: int, length: int) -> list[tuple[int, int]]:
    """Bisect one interval with up to 30 seconds heard by both children."""
    if length < 2:
        return [(offset, length)]
    overlap = min(OVERLAP_MS, length // 3)
    midpoint = (length - overlap) // 2
    return [(offset, midpoint + overlap), (offset + midpoint, length - midpoint)]


def retry_parts(plan: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Split the longest pieces first when only some fit under MAX_PARTS."""
    longest = sorted(range(len(plan)), key=lambda index: -plan[index][1])
    split_indices = set(longest[: MAX_PARTS - len(plan)])
    return [
        part
        for index, interval in enumerate(plan)
        for part in (split_part(*interval) if index in split_indices else [interval])
    ]


def speech_ms(speech: bytes) -> int:
    """The speech MP3's length from its constant 32 kbps rate."""
    return round(len(speech) * 1000 / BYTES_PER_SECOND)


def _frames_of(speech: bytes, offset_ms: int, length_ms: int) -> bytes | None:
    """The frames of one stretch of ``speech_mp3``'s MP3, behind its own ID3v2 tag; None for
    any other MP3. The same frames ffmpeg copies: from the one that holds ``offset_ms``."""
    start = 0
    if speech[:3] == b"ID3" and len(speech) > 10:
        start = 10 + ((speech[6] << 21) | (speech[7] << 14) | (speech[8] << 7) | speech[9])
    count, rest = divmod(len(speech) - start, FRAME_BYTES)
    first = offset_ms // FRAME_MS
    last = min(count, -(-(offset_ms + length_ms) // FRAME_MS))
    if rest or first >= last:
        return None
    if any(
        speech[at : at + len(FRAME_START)] != FRAME_START
        for at in range(start, len(speech), FRAME_BYTES)
    ):
        return None
    return speech[:start] + speech[start + first * FRAME_BYTES : start + last * FRAME_BYTES]


def cut(
    speech: bytes,
    offset_ms: int,
    length_ms: int,
    *,
    ffmpeg: str | None = None,
    timeout: float = TRANSCODE_SECONDS,
) -> bytes:
    """One part of the speech MP3, frame by frame (no second encode). ``speech`` is always
    ``speech_mp3``'s own MP3: its frames are taken from it as they are, so a part is always
    as long as it was asked (22 Dec 2026). ffmpeg copies the part of any other MP3, stdin to
    stdout like ``speech_mp3``."""
    frames = _frames_of(speech, offset_ms, length_ms)
    if frames is not None:
        return frames
    tool = ffmpeg or shutil.which("ffmpeg")
    if not tool:
        raise GeminiAudioError("gemini_audio_transcoder_unavailable")
    argv = [
        tool,
        "-loglevel",
        "error",
        "-ss",
        f"{offset_ms / 1000:.3f}",
        "-t",
        f"{length_ms / 1000:.3f}",
        "-i",
        _STDIN,
        "-c",
        "copy",
        "-f",
        "mp3",
        _STDOUT,
    ]
    try:
        part = _ffmpeg(argv, speech, timeout)
    except (subprocess.SubprocessError, OSError):
        raise GeminiAudioError("gemini_audio_transcode_failed") from None
    if not part:
        raise GeminiAudioError("gemini_audio_transcode_failed")
    return part


def sound_ms(
    speech: bytes,
    offset_ms: int,
    length_ms: int,
    *,
    ffmpeg: str | None = None,
    timeout: float = TRANSCODE_SECONDS,
) -> int:
    """How much of a stretch of ``speech_mp3``'s MP3 is not silence; 0 when it cannot be
    measured. A phone line's own hiss is under -45 dB."""
    tool = ffmpeg or shutil.which("ffmpeg")
    if not tool or timeout <= 0:
        return 0
    stretch = _frames_of(speech, offset_ms, length_ms)
    where = ("-ss", f"{offset_ms / 1000:.3f}", "-t", f"{length_ms / 1000:.3f}")
    argv = [
        tool,
        "-hide_banner",
        "-nostats",
        *(where if stretch is None else ()),
        "-i",
        _STDIN,
        "-af",
        "silencedetect=noise=-45dB:d=0.5",
        "-f",
        "null",
        "-",
    ]
    try:
        log = subprocess.run(  # noqa: S603 - fixed argv, no shell
            argv,
            input=speech if stretch is None else stretch,
            check=True,
            capture_output=True,
            timeout=timeout,
            env={"PATH": "/usr/bin:/bin"},
        ).stderr.decode("utf-8", "replace")
    except (subprocess.SubprocessError, OSError):
        return 0
    starts = [float(value) for value in _SILENCE_START.findall(log)]
    silent = [float(value) for value in _SILENCE_DURATION.findall(log)]
    if len(starts) > len(silent):  # silent to the end
        silent.append(max(0.0, length_ms / 1000 - starts[-1]))
    return max(0, length_ms - round(sum(silent) * 1000))


def audio_part(audio: bytes, *, file_uri: str | None = None) -> dict[str, Any]:
    if file_uri is not None:
        return {"file_data": {"mime_type": "audio/mpeg", "file_uri": file_uri}}
    return {
        "inline_data": {"mime_type": "audio/mpeg", "data": base64.b64encode(audio).decode("ascii")}
    }


def format_of(recipe: str) -> TranscriptFormat:
    """The answer format a C2 recipe asks for."""
    return "compact" if recipe == FORMAT_RECIPES["compact"] else "json"


def output_tokens(audio_ms: int) -> int:
    """The longest answer this much speech may write."""
    by_length = math.ceil(audio_ms / 60_000 * OUTPUT_TOKENS_PER_MINUTE)
    return min(MAX_OUTPUT_TOKENS, max(MIN_OUTPUT_TOKENS, by_length))


def request_body(
    part: Mapping[str, Any],
    *,
    fmt: TranscriptFormat = TRANSCRIPT_FORMAT,
    audio_ms: int | None = None,
) -> dict[str, Any]:
    """The research's prompt with its strict schema, or the compact prompt with none;
    temperature 0, thinking low; at most ``output_tokens`` for this much audio."""
    config: dict[str, Any] = {
        "candidateCount": 1,
        "maxOutputTokens": MAX_OUTPUT_TOKENS if audio_ms is None else output_tokens(audio_ms),
        "temperature": 0.0,
    }
    if fmt == "json":
        config["responseMimeType"] = "application/json"
        config["responseJsonSchema"] = SCHEMA
    config["thinkingConfig"] = {"thinkingLevel": "LOW", "includeThoughts": False}
    return {
        "systemInstruction": {"parts": [{"text": COMPACT_PROMPT if fmt == "compact" else PROMPT}]},
        "contents": [
            {"role": "user", "parts": [dict(part), {"text": "Transcribe the call above."}]}
        ],
        "generationConfig": config,
    }


def clock_ms(value: Any) -> int | None:
    """'MM:SS', 'MM:SS.s' or 'H:MM:SS' as milliseconds; None when unreadable."""
    if not isinstance(value, str):
        return None
    match = _CLOCK.match(value)
    if match is None:
        return None
    hours, minutes, seconds = match.groups()
    total = (int(hours or 0) * 60 + int(minutes)) * 60 + float(seconds)
    return round(total * 1000)


def compact_answer(text: str) -> dict[str, Any]:
    """Compact lines as the JSON answer's segments: each turn ends where the next one
    starts (the last one's end is left to ``normalized_segments``). A line without a
    time continues the turn before it; code fences and text before the first turn are
    not speech."""
    rows: list[dict[str, Any]] = []
    for line in text.splitlines():
        match = _LINE.match(line)
        if match is None:
            words = " ".join(line.split())
            if rows and words and not words.startswith("```"):
                rows[-1]["text"] += " " + words
            continue
        first, second, third, speaker, words = match.groups()
        clock = f"{first}:{second}:{third}" if third else f"{first}:{second}"
        rows.append({"speaker": speaker, "start": clock, "text": words})
    if not rows:
        raise GeminiAudioError("gemini_audio_answer_unreadable")
    for row, following in zip(rows, rows[1:], strict=False):
        row["end"] = following["start"]
    rows[-1]["end"] = None
    return {"segments": rows}


def hit_token_limit(response: Mapping[str, Any]) -> bool:
    candidates = response.get("candidates")
    return (
        isinstance(candidates, list)
        and bool(candidates)
        and isinstance(candidates[0], Mapping)
        and candidates[0].get("finishReason") == "MAX_TOKENS"
    )


def result_hit_token_limit(result: ProviderResult) -> bool:
    if result.provider != "gemini" or result.model not in MODELS:
        return False
    data = result.data
    if data.get("schema") not in (LEGACY_PARTS_SCHEMA, PARTS_SCHEMA):
        return hit_token_limit(data)
    parts = data.get("parts")
    return isinstance(parts, list) and any(
        isinstance(part, Mapping)
        and isinstance(part.get("response"), Mapping)
        and hit_token_limit(part["response"])
        for part in parts
    )


def answer_of(response: Mapping[str, Any]) -> dict[str, Any]:
    """The answer inside a generateContent response (thoughts left out): the JSON object
    the schema asked for, or compact lines read as the same segments."""
    if hit_token_limit(response):
        raise GeminiAudioError(ANSWER_TOO_LONG)
    try:
        candidate = response["candidates"][0]
        text = "".join(
            part.get("text", "")
            for part in candidate["content"]["parts"]
            if isinstance(part, Mapping) and not part.get("thought")
        )
    except (KeyError, IndexError, TypeError, AttributeError):
        raise GeminiAudioError("gemini_audio_response_invalid") from None
    if not text.lstrip().startswith("{"):
        return compact_answer(text)
    try:
        value = json.loads(text)
    except ValueError:
        raise GeminiAudioError("gemini_audio_answer_unreadable") from None
    if not isinstance(value, dict):
        raise GeminiAudioError("gemini_audio_answer_unreadable")
    return value


def _rows(answer: Mapping[str, Any], *, offset_ms: int = 0) -> list[dict[str, Any]]:
    """One answer's readable turns: provider label, call-relative times, text."""
    raw = answer.get("segments")
    if not isinstance(raw, list) or len(raw) > MAX_SEGMENTS:
        raise GeminiAudioError("gemini_audio_segments_invalid")
    rows: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, Mapping):
            continue
        text = " ".join(str(item.get("text") or "").split())
        start = clock_ms(item.get("start"))
        if not text or start is None:
            continue
        end = clock_ms(item.get("end"))
        rows.append(
            {
                "label": " ".join(str(item.get("speaker") or "?").split())[:32] or "?",
                "start_ms": start + offset_ms,
                "end_ms": None if end is None else end + offset_ms,
                "text": text,
            }
        )
    rows.sort(key=lambda row: row["start_ms"])
    return rows


def _said_to_ms(row: Mapping[str, Any]) -> int:
    """Where a turn's words end."""
    spoken: int = row["start_ms"] + MS_PER_WORD * len(row["text"].split())
    return max(row["end_ms"] or 0, spoken)


def _heard_to_ms(response: Mapping[str, Any]) -> int | None:
    """Where an answer's last words end on its own audio's clock: 0 when it has none, None
    when it cannot be read."""
    try:
        return max(map(_said_to_ms, _rows(answer_of(response))), default=0)
    except GeminiAudioError:
        return None


def stopped_early(response: Mapping[str, Any]) -> bool:
    """The provider ended the answer itself, before the words did."""
    candidates = response.get("candidates")
    first = candidates[0] if isinstance(candidates, list) and candidates else None
    return isinstance(first, Mapping) and first.get("finishReason") not in (None, "STOP")


def readable(response: Mapping[str, Any]) -> bool:
    """A whole answer in the asked format, with or without words."""
    return _heard_to_ms(response) is not None


def wordless(response: Mapping[str, Any]) -> bool:
    """A whole answer without a single word."""
    return _heard_to_ms(response) == 0


def unheard_ends(
    plan: list[tuple[int, int]], responses: Sequence[Mapping[str, Any]]
) -> list[tuple[int, int, int]]:
    """(part, from_ms, to_ms) on the call's clock for every part whose words stop well
    before the audio it alone answers for: its own up to the middle of the next overlap.
    One of several parts may have no words at all; a whole call without any is no
    transcript, which its reader says."""
    ends: list[tuple[int, int, int]] = []
    for index, ((offset, length), response) in enumerate(zip(plan, responses, strict=True)):
        heard = _heard_to_ms(response)
        if heard is None or (not heard and len(plan) == 1):
            continue
        since, until = own_audio(plan, index)
        least = (
            STOPPED_TAIL_MIN_MS
            if stopped_early(response)
            else min(TAIL_SURE_MS, max(TAIL_MIN_MS, round(length * TAIL_SHARE)))
        )
        start = offset + min(heard, length) if heard else since
        if until - start >= least:
            ends.append((index, start, until))
    return ends


def unheard_middles(
    plan: list[tuple[int, int]], responses: Sequence[Mapping[str, Any]]
) -> list[tuple[int, int, int]]:
    """(part, from_ms, to_ms) on the call's clock for every minute or more without words
    before a turn, in the audio the part alone answers for."""
    middles: list[tuple[int, int, int]] = []
    for index, ((offset, _), response) in enumerate(zip(plan, responses, strict=True)):
        try:
            rows = _rows(answer_of(response), offset_ms=offset)
        except GeminiAudioError:
            continue
        said_to, until = own_audio(plan, index)
        for row in rows:
            if min(row["start_ms"], until) - said_to >= TAIL_SURE_MS:
                middles.append((index, said_to, min(row["start_ms"], until)))
            said_to = max(said_to, _said_to_ms(row))
    return middles


def own_audio(plan: list[tuple[int, int]], index: int) -> tuple[int, int]:
    """What a part alone answers for: its audio between the middles of its two overlaps."""
    offset, length = plan[index]
    since, until = offset, offset + length
    if index:
        since += max(0, sum(plan[index - 1]) - offset) // 2
    if index + 1 < len(plan):
        until -= max(0, until - plan[index + 1][0]) // 2
    return since, until


def again_parts(part: tuple[int, int], start_ms: int, *, room: bool) -> list[tuple[int, int]]:
    """The audio to hear again for words missing from ``start_ms`` on: from up to 30 seconds
    before it, so that the speakers carry over, to the end of the part. Where that is all of
    the part, its halves if there is ``room`` for them: the same request would say the same."""
    offset, length = part
    begin = start_ms - min(OVERLAP_MS, start_ms - offset)
    if begin == offset and room:
        return split_part(offset, length)
    return [(begin, offset + length - begin)]


def adds_words(
    before: Mapping[str, Any],
    again: Sequence[tuple[int, Mapping[str, Any]]],
    *,
    start_ms: int,
    until_ms: int | None = None,
) -> bool:
    """Whether the audio heard again (each answer with its offset) has words from
    ``start_ms`` on the call's clock that the first answer does not. An answer can hold
    every word and only run slow on its clock; its end then says nothing new. Where it has
    no words at all, or up to its next turn (``until_ms``), only three words or more count."""
    after: list[dict[str, Any]] = []
    for offset, response in again:
        with suppress(GeminiAudioError):
            after += _rows(answer_of(response), offset_ms=offset)
    after = [
        row
        for row in after
        if row["start_ms"] >= start_ms and (until_ms is None or row["start_ms"] < until_ms)
    ]
    known = [_words(row["text"]) for row in _rows(answer_of(before))]
    said = [words for row in after if len(words := _words(row["text"])) >= 3]
    if not said:
        return bool(after and known and until_ms is None)
    repeated = sum(any(len(words & other) >= 0.7 * len(words) for other in known) for words in said)
    return repeated < 0.6 * len(said)


def _words(text: str) -> set[str]:
    return {word for word in re.findall(r"\w+", text.casefold()) if len(word) > 1}


def _shared_turns(
    before: list[dict[str, Any]], after: list[dict[str, Any]], window: tuple[float, float]
) -> Counter[tuple[str, str]]:
    """How many turns each label of ``after`` shares with each speaker of ``before``: the same
    words at about the same time; of two that read alike, the nearer in time."""
    low, high = window
    heard = [row for row in before if low <= row["start_ms"] <= high]
    votes: Counter[tuple[str, str]] = Counter()
    for row in after:
        if not low <= row["start_ms"] <= high:
            continue
        words = _words(row["text"])
        best: dict[str, Any] | None = None
        rank = (0.0, 0)
        for other in heard:
            distance = abs(other["start_ms"] - row["start_ms"])
            if distance > 10_000:
                continue
            union = words | _words(other["text"])
            similar = len(words & _words(other["text"])) / len(union) if union else 0.0
            if similar >= 0.3 and (best is None or (similar, -distance) > rank):
                best, rank = other, (similar, -distance)
        if best is not None:
            votes[row["label"], best["speaker"]] += 1
    return votes


def _speaker_map(
    before: list[dict[str, Any]], after: list[dict[str, Any]], window: tuple[int, int]
) -> tuple[dict[str, str], bool]:
    """The next part's labels as the previous part's speakers, from the turns both parts
    heard in their overlap (``_shared_turns``); one to one, best first.

    The flag says the overlap contradicts itself: one of the next part's voices matched
    turns of two speakers, or two of its voices matched turns of one speaker, so one of the
    parts heard two people as one voice there. Then neither label can be trusted to carry
    a speaker across: Dipak's 30-minute call (11 Dec 2026) had its second part call the
    prospect by the seller's label in its last 50 seconds, overlap included, and the third
    part inherited that, swapping the two sides for its whole ten minutes."""
    votes = _shared_turns(before, after, window)
    labels = [label for label, _speaker in votes]
    speakers = [speaker for _label, speaker in votes]
    contested = len(set(labels)) < len(labels) or len(set(speakers)) < len(speakers)
    mapping: dict[str, str] = {}
    for (label, speaker), _count in sorted(votes.items(), key=lambda item: -item[1]):
        if label not in mapping and speaker not in mapping.values():
            mapping[label] = speaker
    return mapping, contested


def stitched_rows(
    parts: list[tuple[int, Mapping[str, Any]]], *, overlaps: list[int] | None = None
) -> list[dict[str, Any]]:
    """Every part's turns on the call's own clock, each overlap cut at its middle, with one
    speaker identity across parts where the overlap shows it (``speaker`` keys, not yet
    numbered).

    A part's voice carries an earlier speaker only on evidence: its own turns in the
    overlap matched that speaker's, or it is the one voice left once the other was matched
    (two voices on each side). With no evidence (the overlap silent, or the two parts
    writing the same words in different scripts) or evidence that contradicts itself, the
    part's voices stay new speakers: guessed by order of first speech, a whole part's
    words went to the wrong side of the call (11 Dec 2026). A split voice is one more
    speaker to name; a wrong join cannot be undone by naming speakers."""
    rows: list[dict[str, Any]] = []
    previous: list[dict[str, Any]] = []
    voices: list[str] = []
    for index, (offset, answer) in enumerate(parts):
        overlap = OVERLAP_MS if overlaps is None else overlaps[index]
        current = _rows(answer, offset_ms=offset)
        if index == 0:
            for row in current:
                row["speaker"] = f"0:{row['label']}"
        else:
            window = (offset, offset + overlap)
            mapping, contested = _speaker_map(previous, current, window)
            if contested:
                mapping = {}
            unsettled = [
                label
                for label in dict.fromkeys(row["label"] for row in current)
                if label not in mapping
            ]
            spare = [key for key in voices if key not in mapping.values()]
            if mapping and len(unsettled) == 1 and len(spare) == 1:
                mapping[unsettled[0]] = spare[0]
            for row in current:
                row["speaker"] = mapping.get(row["label"], f"{index}:{row['label']}")
        # This part's voices, for the one left over at the next part's overlap.
        voices = list(dict.fromkeys(row["speaker"] for row in current))
        if index:
            cut = offset + overlap // 2
            rows = [row for row in rows if row["start_ms"] < cut]
            current = [row for row in current if row["start_ms"] >= cut]
        rows.extend(current)
        # This part's turns, for matching the next part's voices in their overlap.
        previous = [row for row in rows if row["start_ms"] >= offset]
    rows.sort(key=lambda row: row["start_ms"])
    return rows


def with_gaps(
    rows: list[dict[str, Any]], gaps: Sequence[Mapping[str, Any]]
) -> list[dict[str, Any]]:
    """The call's turns with those that second answers have for its gaps. Each says which
    ``stretches`` of the call (from_ms, until_ms) without words it is for, its ``response``
    and where its audio starts (``offset_ms``).

    Every turn of the first answer stays as it is, with its speaker. A turn is taken only when
    it starts in a gap and is not one the call has there already. Its voice is known by all
    the turns that both answers have, before the gap and after it. Where another voice talks (a
    song, an announcement) the gap stays as it was. Only a call whose first answer has one
    voice may get new ones."""
    alone = len({row["speaker"] for row in rows}) == 1
    for index, gap in enumerate(gaps):
        offset = int(gap["offset_ms"])
        again = _rows(answer_of(gap["response"]), offset_ms=offset)
        votes = _shared_turns(
            rows, [row for row in again if len(_words(row["text"])) >= 3], (offset, math.inf)
        )
        labels: Counter[str] = Counter()
        speakers: Counter[str] = Counter()
        for (label, speaker), count in votes.items():
            labels[label] += count
            speakers[speaker] += count
        voices = {
            label: speaker
            for (label, speaker), count in votes.items()
            if count >= GAP_VOICE_SHARE * max(labels[label], speakers[speaker])
        }
        if alone:
            voices = {row["label"]: f"gap{index}:{row['label']}" for row in again} | voices
        found: list[dict[str, Any]] = []
        for since, until in gap["stretches"]:
            turns = []
            for row in again:
                words = _words(row["text"])
                if not words or not since <= row["start_ms"] < until:
                    continue
                if any(
                    abs(other["start_ms"] - row["start_ms"]) <= OVERLAP_MS
                    and len(words & _words(other["text"])) >= 0.7 * len(words)
                    for other in rows
                ):
                    continue
                if row["label"] in voices:
                    to = None if row["end_ms"] is None else min(row["end_ms"], until)
                    turns.append({**row, "end_ms": to, "speaker": voices[row["label"]]})
                elif len(words) >= 3:
                    turns = []
                    break
            found += turns
        rows = sorted([*rows, *found], key=lambda row: row["start_ms"])
    return rows


def normalized_segments(
    answer: Mapping[str, Any] | None = None,
    *,
    duration_ms: int,
    rows: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], bool]:
    """Ordered C2 segments and whether speech overlapped."""
    if rows is None:
        rows = _rows(answer or {})
        for row in rows:
            row["speaker"] = row["label"]
    # Speakers in order of first speech, like the other providers' labels.
    speakers: dict[str, str] = {}
    for row in rows:
        row["speaker_id"] = speakers.setdefault(row["speaker"], f"speaker_{len(speakers)}")
    segments: list[dict[str, Any]] = []
    furthest = 0
    overlap = False
    for index, row in enumerate(rows):
        start = row["start_ms"]
        if start >= duration_ms:
            continue
        end = row["end_ms"]
        following = rows[index + 1]["start_ms"] if index + 1 < len(rows) else None
        if end is None or end <= start:
            guess = start + max(MIN_SEGMENT_MS, MS_PER_WORD * len(row["text"].split()))
            end = min(guess, following) if following and following > start else guess
        end = min(max(end, start + MIN_SEGMENT_MS), duration_ms)
        if end <= start:
            start = max(0, end - MIN_SEGMENT_MS)
        overlap = overlap or start < furthest
        furthest = max(furthest, end)
        segments.append(
            {
                "id": f"s{len(segments) + 1}",
                "speaker_id": row["speaker_id"],
                "start_ms": start,
                "end_ms": end,
                "text": row["text"],
            }
        )
    if not segments:
        raise GeminiAudioError("gemini_audio_transcript_empty")
    return segments, overlap


def gemini_audio_transcript(
    result: ProviderResult, *, duration_ms: int, source_sha256: str
) -> dict[str, Any]:
    """Today's C2 transcript contract from a Gemini audio response."""
    from ac_platform.conversation_intelligence.providers import ProviderError

    if (
        result.provider != "gemini"
        or result.model not in MODELS
        or result.input_sha256 != source_sha256
        or type(duration_ms) is not int
        or duration_ms <= 0
    ):
        raise ProviderError("gemini_audio_transcript_invalid")
    if result_hit_token_limit(result):
        raise ProviderError(ANSWER_TOO_LONG)
    schema = result.data.get("schema")
    part_count: int | None = None
    try:
        if schema in (LEGACY_PARTS_SCHEMA, PARTS_SCHEMA):
            parts = result.data.get("parts")
            gaps = result.data.get("gaps", [])
            if (
                not isinstance(parts, list)
                or not isinstance(gaps, list)
                or not (0 if gaps else 1) < len(parts) <= MAX_PARTS
                or not all(isinstance(part, Mapping) for part in [*parts, *gaps])
            ):
                raise GeminiAudioError("gemini_audio_parts_invalid")
            part_count = len(parts)
            overlaps = [part.get("overlap_ms", OVERLAP_MS) for part in parts]
            if any(
                type(overlap) is not int or not 0 <= overlap <= OVERLAP_MS for overlap in overlaps
            ):
                raise GeminiAudioError("gemini_audio_parts_invalid")
            rows = stitched_rows(
                [(int(part["offset_ms"]), answer_of(part["response"])) for part in parts],
                overlaps=overlaps,
            )
            voices = {row["speaker"] for row in rows}
            rows = with_gaps(rows, gaps)
            if any(row["speaker"] not in voices for row in rows):
                # Voices that no single answer told apart, as with one more part.
                part_count += len(gaps)
            segments, overlap = normalized_segments(duration_ms=duration_ms, rows=rows)
        else:
            segments, overlap = normalized_segments(answer_of(result.data), duration_ms=duration_ms)
    except (GeminiAudioError, KeyError, TypeError, ValueError) as error:
        code = str(error) if isinstance(error, GeminiAudioError) else "gemini_audio_parts_invalid"
        raise ProviderError(code) from None
    return {
        "source_sha256": source_sha256,
        "revision": result.response_sha256,
        "raw_text": " ".join(segment["text"] for segment in segments),
        "raw_response_sha256": result.response_sha256,
        "timebase_id": TIMEBASE,
        "alignment_to_audioatlas": "unverified",
        "speaker_identity": "unverified_provider_labels",
        **({"provider_part_count": part_count} if schema == PARTS_SCHEMA else {}),
        "overlap_observed": overlap,
        "segments": segments,
    }
