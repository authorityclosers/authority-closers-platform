"""A file someone picks on their phone or computer for one WhatsApp chat.

It joins no shared list and is not kept here: it is checked, put at Meta for this number
and sent; the message keeps Meta's id, so the chat shows it for as long as Meta has it
(30 days). What the file is comes from its own bytes; the name decides only between types
that look the same inside (old Word and Excel, plain text).

WhatsApp plays a voice note only as mono Opus in an Ogg file. Phones record WebM or MP4,
so a recording is converted first; without ffmpeg the chat offers no microphone.
"""

from __future__ import annotations

import io
import re
import shutil
import subprocess
import tempfile
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from ac_platform.lead_desk.store import DeskError

_MB: Final[int] = 1024 * 1024
# Meta takes larger documents; 16 MB keeps a send short on a phone's line.
LIMITS: Final[dict[str, int]] = {
    "image": 5 * _MB,
    "video": 16 * _MB,
    "audio": 16 * _MB,
    "document": 16 * _MB,
}
MOST: Final[int] = max(LIMITS.values())
VOICE_SECONDS: Final[int] = 30
_WORDS: Final[dict[str, str]] = {
    "image": "picture",
    "video": "video",
    "audio": "sound",
    "document": "file",
}
REFUSED: Final[str] = (
    "WhatsApp can't take this file. Send a photo, video, sound, PDF, Word, Excel,"
    " PowerPoint or text file."
)
_OFFICE: Final[str] = "application/vnd.openxmlformats-officedocument."
_ZIPPED: Final[tuple[tuple[str, str, str], ...]] = (
    ("word/", f"{_OFFICE}wordprocessingml.document", "docx"),
    ("xl/", f"{_OFFICE}spreadsheetml.sheet", "xlsx"),
    ("ppt/", f"{_OFFICE}presentationml.presentation", "pptx"),
)
_OLD_OFFICE: Final[dict[str, str]] = {
    "doc": "application/msword",
    "xls": "application/vnd.ms-excel",
    "ppt": "application/vnd.ms-powerpoint",
}
_TEXT: Final[tuple[str, ...]] = ("txt", "csv")
_UNSAFE: Final[re.Pattern[str]] = re.compile(r'[\x00-\x1f\x7f/\\:*?"<>|]+')


@dataclass(frozen=True, slots=True)
class PhoneFile:
    kind: str
    content_type: str
    filename: str
    data: bytes
    # Spoken into the app: they get it as a voice note, not as a sound file.
    voice: bool = False


def _ending(name: str | None) -> str:
    found = re.search(r"\.([A-Za-z0-9]{1,5})$", (name or "").strip())
    return found.group(1).lower() if found else ""


def _zipped(data: bytes) -> tuple[str, str, str] | None:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names = archive.namelist()[:2000]
    except (zipfile.BadZipFile, ValueError, OSError, NotImplementedError):
        return None
    for folder, mime, ending in _ZIPPED:
        if any(name.startswith(folder) for name in names):
            return "document", mime, ending
    return None


def _boxed(data: bytes) -> tuple[str, str, str]:
    """MP4's family: the brand says whether it is a sound, a 3GP or a video."""
    brand = data[8:12]
    if brand in (b"M4A ", b"M4B ", b"M4P "):
        return "audio", "audio/mp4", "m4a"
    if brand[:2] == b"3g":
        return "video", "video/3gpp", "3gp"
    return "video", "video/mp4", "mp4"


def _plain(data: bytes) -> bool:
    if b"\0" in data[:4096]:
        return False
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def _type(data: bytes, ending: str) -> tuple[str, str, str] | None:
    """(kind, type, ending) of a file Meta takes, or None."""
    if data.startswith(b"%PDF-"):
        return "document", "application/pdf", "pdf"
    if data.startswith(b"\xff\xd8\xff"):
        return "image", "image/jpeg", "jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image", "image/png", "png"
    if data.startswith(b"PK\x03\x04"):
        return _zipped(data)
    if data.startswith(b"\xd0\xcf\x11\xe0") and ending in _OLD_OFFICE:
        return "document", _OLD_OFFICE[ending], ending
    if data[4:8] == b"ftyp" and data[8:12] not in (b"heic", b"heix", b"mif1", b"avif"):
        return _boxed(data)
    if data.startswith(b"OggS") and b"OpusHead" in data[:256]:
        return "audio", "audio/ogg", "ogg"
    if data.startswith(b"#!AMR"):
        return "audio", "audio/amr", "amr"
    if data.startswith(b"ID3") or data[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"):
        return "audio", "audio/mpeg", "mp3"
    if data[:2] in (b"\xff\xf1", b"\xff\xf9"):
        return "audio", "audio/aac", "aac"
    if ending in _TEXT and data and _plain(data):
        return "document", "text/plain", ending
    return None


def clean_name(name: str | None, ending: str) -> str:
    """The name they will read, in any script, with the ending the file really has."""
    base = " ".join(_UNSAFE.sub(" ", name or "").split()).strip(" .")
    stem = base.rsplit(".", 1)[0] if _ending(base) else base
    return f"{stem.strip(' .')[:100] or 'file'}.{ending}"


def identify(data: bytes, name: str | None) -> PhoneFile:
    """What this file is, checked against WhatsApp's own types and sizes."""
    if not data:
        raise DeskError(422, "This file is empty. Pick another one.")
    found = _type(data, _ending(name))
    if found is None:
        raise DeskError(422, REFUSED)
    kind, mime, ending = found
    if len(data) > LIMITS[kind]:
        raise DeskError(422, f"Send a {_WORDS[kind]} under {LIMITS[kind] // _MB} MB.")
    return PhoneFile(kind, mime, clean_name(name, ending), data)


def voice_ready() -> bool:
    return shutil.which("ffmpeg") is not None


def _recording(source: bytes) -> str | None:
    """The container a phone records in, as ffmpeg names it. Only these three are ever read:
    a playlist or any other format could make ffmpeg open something else."""
    if source.startswith(b"\x1aE\xdf\xa3"):
        return "matroska"
    if source[4:8] == b"ftyp":
        return "mov"
    if source.startswith(b"OggS"):
        return "ogg"
    return None


def voice_note(source: bytes) -> bytes:
    """A recording as WhatsApp plays it: mono Opus in an Ogg file. It goes through a private
    temporary file, because an MP4 from an iPhone can't be read from a pipe."""
    tool = shutil.which("ffmpeg")
    if tool is None:
        raise DeskError(409, "Voice notes can't be sent from here yet.")
    if not source:
        raise DeskError(422, "Nothing was recorded. Try again.")
    if len(source) > LIMITS["audio"]:
        raise DeskError(422, "Send a voice note under 16 MB.")
    container = _recording(source)
    if container is None:
        raise DeskError(422, "This voice note can't be read. Record it again.")
    with tempfile.TemporaryDirectory(prefix="sx-voice-") as folder:
        path = Path(folder) / "source"
        path.write_bytes(source)
        try:
            made = subprocess.run(  # noqa: S603 - fixed argv, no shell
                [
                    tool,
                    "-v",
                    "error",
                    "-nostdin",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-f",
                    container,
                    "-i",
                    str(path),
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    "48000",
                    "-c:a",
                    "libopus",
                    "-b:a",
                    "32k",
                    "-application",
                    "voip",
                    "-f",
                    "ogg",
                    "pipe:1",
                ],
                check=True,
                capture_output=True,
                timeout=VOICE_SECONDS,
                env={"PATH": "/usr/bin:/bin"},
            ).stdout
        except (subprocess.SubprocessError, OSError):
            raise DeskError(422, "This voice note can't be read. Record it again.") from None
    if not made.startswith(b"OggS"):
        raise DeskError(422, "This voice note can't be read. Record it again.")
    return made
