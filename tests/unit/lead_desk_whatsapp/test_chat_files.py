"""What a chat keeps from Meta's webhook, and which files a phone may send in one."""

import asyncio
import io
import shutil
import subprocess
import zipfile
from typing import Any

import httpx
import pytest

from ac_platform.lead_desk.store import DeskError
from ac_platform.lead_desk.whatsapp import chatfile, cloud
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import cfg

SENDER = "919000000001"  # a fictional number


def _one(message: dict[str, Any]) -> cloud.Inbound:
    value = {
        "metadata": {"phone_number_id": "10001"},
        "contacts": [{"profile": {"name": "Asha"}, "wa_id": SENDER}],
        "messages": [{"from": SENDER, "id": "wamid.X", "timestamp": "1790000000", **message}],
    }
    return cloud.parse(
        {
            "object": "whatsapp_business_account",
            "entry": [{"id": "5550", "changes": [{"field": "messages", "value": value}]}],
        }
    ).inbound[0]


def test_a_place_keeps_its_point_and_its_name() -> None:
    named = _one(
        {
            "type": "location",
            "location": {
                "latitude": 18.5204,
                "longitude": 73.8567,
                "name": "Site office",
                "address": "Fictional Road",
            },
        }
    )
    assert named.body == "Site office"
    assert named.media == {
        "latitude": 18.5204,
        "longitude": 73.8567,
        "name": "Site office",
        "address": "Fictional Road",
    }
    pin = _one({"type": "location", "location": {"latitude": 18.5, "longitude": 73.8}})
    assert pin.body is None and pin.media == {"latitude": 18.5, "longitude": 73.8}
    assert _one({"type": "location", "location": {"latitude": 999, "longitude": "x"}}).media is None


def test_a_contact_card_keeps_who_and_the_numbers() -> None:
    card = _one(
        {
            "type": "contacts",
            "contacts": [
                {
                    "name": {"formatted_name": "Ravi Sample"},
                    "phones": [{"phone": "+91 90000 00002"}, {"wa_id": "919000000003"}],
                }
            ],
        }
    )
    assert card.body == "Ravi Sample"
    assert card.media == {
        "contacts": [{"name": "Ravi Sample", "phones": ["+91 90000 00002", "+919000000003"]}]
    }


def test_an_answer_keeps_what_it_answers_and_a_reaction_its_message() -> None:
    answer = _one({"type": "text", "text": {"body": "Yes, this one"}, "context": {"id": "wamid.Q"}})
    assert answer.body == "Yes, this one" and answer.media == {"context": "wamid.Q"}
    photo = _one(
        {
            "type": "image",
            "image": {"id": "123456", "mime_type": "image/jpeg"},
            "context": {"id": "wamid.Q"},
        }
    )
    assert photo.media == {"id": "123456", "mime_type": "image/jpeg", "context": "wamid.Q"}
    thumb = _one({"type": "reaction", "reaction": {"message_id": "wamid.T", "emoji": "👍"}})
    assert (thumb.body, thumb.media) == ("👍", {"target": "wamid.T"})
    taken_back = _one({"type": "reaction", "reaction": {"message_id": "wamid.T"}})
    assert (taken_back.body, taken_back.media) == (None, {"target": "wamid.T"})


def _office(folder: str) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr("[Content_Types].xml", "<x/>")
        archive.writestr(f"{folder}/document.xml", "<x/>")
    return out.getvalue()


OLD_OFFICE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"0" * 32
SHEET = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


@pytest.mark.parametrize(
    ("data", "name", "kind", "mime", "shown"),
    [
        (b"%PDF-1.7 x", "Price list.pdf", "document", "application/pdf", "Price list.pdf"),
        (b"\xff\xd8\xff\xe0abc", "IMG_1.HEIC", "image", "image/jpeg", "IMG_1.jpg"),
        (b"\x89PNG\r\n\x1a\nabc", "x.png", "image", "image/png", "x.png"),
        (_office("word"), "Offer.docx", "document", WORD, "Offer.docx"),
        (_office("xl"), "Rates.xlsx", "document", SHEET, "Rates.xlsx"),
        (OLD_OFFICE, "Rates.xls", "document", "application/vnd.ms-excel", "Rates.xls"),
        (b"a,b\n1,2\n", "leads.csv", "document", "text/plain", "leads.csv"),
        ("नमस्ते\n".encode(), "note.txt", "document", "text/plain", "note.txt"),
        (b"\0\0\0\x18ftypmp42" + b"0" * 20, "a.mp4", "video", "video/mp4", "a.mp4"),
        (b"\0\0\0\x18ftyp3gp4" + b"0" * 20, "a.3gp", "video", "video/3gpp", "a.3gp"),
        (b"\0\0\0\x1cftypM4A " + b"0" * 20, "a.m4a", "audio", "audio/mp4", "a.m4a"),
        (b"OggS\0\2" + b"0" * 22 + b"OpusHead", "a.ogg", "audio", "audio/ogg", "a.ogg"),
        (b"ID3\x04\0abc", "a.mp3", "audio", "audio/mpeg", "a.mp3"),
        (b"#!AMR\nabc", "a.amr", "audio", "audio/amr", "a.amr"),
    ],
)
def test_a_phone_file_goes_as_what_it_really_is(
    data: bytes, name: str, kind: str, mime: str, shown: str
) -> None:
    found = chatfile.identify(data, name)
    assert (found.kind, found.content_type, found.filename) == (kind, mime, shown)


def test_a_file_whatsapp_refuses_is_refused_in_plain_words() -> None:
    for data, name in (
        (b"MZ\x90\0\0\0", "setup.exe"),
        (b"PK\x03\x04junk", "photos.zip"),
        (b"\0\1\2\3", "x"),
    ):
        with pytest.raises(DeskError) as refused:
            chatfile.identify(data, name)
        assert refused.value.status == 422 and "PDF" in str(refused.value)
    with pytest.raises(DeskError):
        chatfile.identify(b"", "a.pdf")
    with pytest.raises(DeskError) as large:
        chatfile.identify(b"\xff\xd8\xff" + b"0" * (5 * 1024 * 1024), "a.jpg")
    assert "5 MB" in str(large.value)
    big_pdf = chatfile.identify(b"%PDF-" + b"0" * (12 * 1024 * 1024), "a.pdf")
    assert big_pdf.kind == "document"
    with pytest.raises(DeskError) as larger:
        chatfile.identify(b"%PDF-" + b"0" * (16 * 1024 * 1024), "a.pdf")
    assert "16 MB" in str(larger.value)


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
@pytest.mark.parametrize("wrapper", ["webm", "mp4", "ogg"])
def test_a_voice_note_becomes_the_sound_whatsapp_plays(wrapper: str, tmp_path: Any) -> None:
    source = tmp_path / f"note.{wrapper}"
    codec = "aac" if wrapper == "mp4" else "libopus"
    subprocess.run(  # noqa: S603 - fixed argv
        [
            shutil.which("ffmpeg") or "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=300:duration=1",
            "-ac",
            "2",
            "-c:a",
            codec,
            str(source),
        ],
        check=True,
    )
    made = chatfile.voice_note(source.read_bytes())
    assert made.startswith(b"OggS") and b"OpusHead" in made[:200]
    head = made[made.index(b"OpusHead") :]
    assert head[9] == 1  # one channel: WhatsApp shows two as a file, not a voice note


def test_a_voice_note_that_is_no_sound_is_refused() -> None:
    if not chatfile.voice_ready():
        pytest.skip("needs ffmpeg")
    playlist = b"#EXTM3U\n#EXTINF:1,\nfile:///etc/hostname\n"
    for source in (b"not a sound at all", playlist, b"\x1aE\xdf\xa3broken"):
        with pytest.raises(DeskError) as refused:
            chatfile.voice_note(source)
        assert refused.value.status == 422


def test_answers_and_reactions_carry_the_message_they_are_about(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio

    asked: list[dict[str, Any]] = []

    async def call(self: Any, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        asked.append(kwargs["json"])
        return {"messages": [{"id": "wamid.OUT"}]}

    monkeypatch.setattr(cloud.Cloud, "_call", call)
    api = cloud.Cloud(cfg())

    async def exercise() -> None:
        await api.send_text("10001", "t", to=SENDER, body="Yes", context="wamid.Q")
        await api.send_text("10001", "t", to=SENDER, body="Yes")
        await api.send_media(
            "10001", "t", to=SENDER, kind="audio", media_id="1", filename="a.ogg", caption="no"
        )
        await api.send_reaction("10001", "t", to=SENDER, target="wamid.Q", emoji="👍")

    asyncio.run(exercise())
    assert asked[0]["context"] == {"message_id": "wamid.Q"}
    assert "context" not in asked[1]
    assert asked[2]["audio"] == {"id": "1"}  # Meta takes no caption or name on a sound
    assert asked[3]["type"] == "reaction"
    assert asked[3]["reaction"] == {"message_id": "wamid.Q", "emoji": "👍"}


@pytest.mark.parametrize(
    ("broke", "unsure"),
    [
        (httpx.ReadTimeout("slow"), True),
        (httpx.RemoteProtocolError("gone"), True),
        (httpx.ConnectError("no line"), False),
        (httpx.ConnectTimeout("no line"), False),
    ],
)
def test_only_a_request_that_left_may_have_arrived(broke: Exception, unsure: bool) -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        raise broke

    async def go() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as client:
            await cloud.Cloud(cfg(), client).send_text("1", "t", to=SENDER, body="Hello")

    with pytest.raises(cloud.WhatsAppError) as caught:
        asyncio.run(go())
    assert caught.value.unsure is unsure
