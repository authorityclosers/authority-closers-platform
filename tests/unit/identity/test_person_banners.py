"""The banner behind a person's own card (owner, 18 Dec 2026: ready-made ones, or their own
picture, animated too): what is taken, what is kept, and that only they can read it."""

from __future__ import annotations

import io
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI, HTTPException, Request
from httpx import ASGITransport, AsyncClient
from PIL import Image

from ac_platform.http.auth import AuthenticatedTransaction
from ac_platform.http.problem import register_problem_handlers
from ac_platform.http.request_limits import request_body_limit
from ac_platform.http.sales_xray_profile import install_sales_xray_profile_http
from ac_platform.identity import person_banners
from ac_platform.identity.application import ResolvedActorContext
from ac_platform.identity.person_photos import PhotoFiles
from ac_platform.identity.sales_xray_profile import erase_sales_xray_profile
from ac_platform.identity.sales_xray_profile_models import PersonBanner
from tests.unit.identity.test_sales_xray_profile import (  # noqa: F401
    OTHER_PERSON_ID,
    PERSON_ID,
    SESSION_ID,
    TENANT_ID,
    _actor,
    _AuditRecorder,
    _profile_settings,
    database,
)

ACTOR = {"person_id": PERSON_ID, "session_id": SESSION_ID, "tenant_id": TENANT_ID}


def _still(kind: str = "PNG", size: tuple[int, int] = (600, 600)) -> bytes:
    output = io.BytesIO()
    Image.new("RGB", size, (200, 40, 40)).save(output, format=kind)
    return output.getvalue()


def _gif(frames: int = 4, duration: int = 40, size: tuple[int, int] = (300, 100)) -> bytes:
    output = io.BytesIO()
    pictures = [Image.new("RGB", size, (index * 3 % 256, 90, 160)) for index in range(frames)]
    pictures[0].save(
        output, format="GIF", save_all=True, append_images=pictures[1:], duration=duration, loop=0
    )
    return output.getvalue()


def test_a_still_is_cut_to_the_banner_and_keeps_no_metadata() -> None:
    output = io.BytesIO()
    exif = Image.Exif()
    exif[0x010E] = "a private note"
    Image.new("RGB", (500, 900), (9, 90, 90)).save(output, format="JPEG", exif=exif)
    data, animated = person_banners.fitted(output.getvalue(), "image/jpeg")
    assert animated is False and b"private note" not in data
    with Image.open(io.BytesIO(data)) as kept:
        assert (kept.format, kept.size) == ("WEBP", person_banners.STILL)


def test_a_gif_stays_moving_with_its_length_and_has_a_still_first_frame() -> None:
    data, animated = person_banners.fitted(_gif(150, 40), "image/gif")
    assert animated is True
    with Image.open(io.BytesIO(data)) as kept:
        assert kept.size == person_banners.MOVING
        assert 1 < kept.n_frames <= person_banners.MAX_FRAMES
        total = 0
        for index in range(kept.n_frames):
            kept.seek(index)
            kept.load()
            total += kept.info["duration"]
    assert total == 150 * 40
    with Image.open(io.BytesIO(person_banners.first_frame(data))) as still:
        assert getattr(still, "n_frames", 1) == 1


@pytest.mark.parametrize(
    ("declared", "data", "words"),
    [
        ("image/svg+xml", b"<svg/>", "JPG, PNG, WebP or GIF"),
        ("image/gif", _still(), "could not be read"),  # the bytes decide, not the header
        ("image/png", b"\x89PNG\r\n\x1a\nbroken", "could not be read"),
        ("image/gif", _gif(4)[:200], "could not be read"),
    ],
)
def test_what_is_refused(declared: str, data: bytes, words: str) -> None:
    with pytest.raises(person_banners.BannerRejected, match=words):
        person_banners.fitted(data, declared)


def test_too_many_frames_are_refused_before_decoding(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(person_banners, "MAX_SOURCE_FRAMES", 3)
    with pytest.raises(person_banners.BannerRejected, match="too long"):
        person_banners.fitted(_gif(4), "image/gif")


def test_only_the_banner_upload_may_be_bigger_than_a_normal_request() -> None:
    base = "/v1/me/sales-xray-profile"
    assert request_body_limit({"type": "http", "path": f"{base}/banner"}) == 5 * 1024 * 1024
    assert request_body_limit({"type": "http", "path": f"{base}/banner/preset"}) == 1024 * 1024


@pytest.mark.asyncio
async def test_one_file_is_kept_and_goes_with_a_preset_or_the_account(
    database: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db, sync = database
    files = PhotoFiles(tmp_path)
    monkeypatch.setattr(person_banners.PhotoFiles, "default", classmethod(lambda _cls: files))

    def kept() -> list[Path]:
        return [item for item in tmp_path.rglob("*") if item.is_file()]

    await person_banners.save_upload(db, **ACTOR, content_type="image/png", data=_still())
    await person_banners.save_upload(db, **ACTOR, content_type="image/gif", data=_gif())
    assert len(kept()) == 1
    row = sync.get(PersonBanner, PERSON_ID)
    assert row.storage_key and row.picture is None and row.animated is True and row.revision == 2
    assert await person_banners.read_picture(db, PERSON_ID) is not None
    assert await person_banners.read_picture(db, OTHER_PERSON_ID) is None
    event = _AuditRecorder.events[-1]
    assert event["action"] == "sales_xray.profile.banner_updated.v1"

    await person_banners.save_preset(db, **ACTOR, preset="aurora")
    assert kept() == []
    assert await person_banners.read_banner(db, PERSON_ID) == person_banners.Banner(
        "aurora", None, False
    )
    assert await person_banners.read_picture(db, PERSON_ID) is None

    await person_banners.save_upload(db, **ACTOR, content_type="image/png", data=_still())
    assert await erase_sales_xray_profile(db, person_id=PERSON_ID) is True
    assert kept() == [] and await person_banners.read_banner(db, PERSON_ID) is None


@pytest.mark.asyncio
async def test_the_routes_save_serve_and_refuse(database: Any) -> None:  # noqa: F811
    async_database, _ = database
    settings = _profile_settings()
    person = PERSON_ID

    async def transaction_for(request: Request) -> AsyncIterator[AuthenticatedTransaction]:
        if request.cookies.get("ac_session") != "present":
            raise HTTPException(401, "Sign in required")
        yield AuthenticatedTransaction(
            database=async_database,
            identity=object(),  # type: ignore[arg-type]
            resolved=ResolvedActorContext(
                actor=_actor(person),
                membership_role="learner",
                person_revision=0,
                session_revision=0,
                tenant_revision=0,
                membership_revision=0,
            ),
            token="test-session-token",  # noqa: S106
        )

    transaction_for.read_only = transaction_for  # type: ignore[attr-defined]
    application = FastAPI()
    register_problem_handlers(application)
    install_sales_xray_profile_http(
        application,
        settings=settings,
        require_actor=transaction_for,  # type: ignore[arg-type]
    )
    base = "/v1/me/sales-xray-profile"
    write = {"origin": str(settings.public_app_url).rstrip("/")}
    cookies = {"ac_session": "present"}
    async with AsyncClient(
        transport=ASGITransport(app=application), base_url=str(settings.public_app_url)
    ) as client:
        assert (await client.get(base, cookies=cookies)).json()["banner"] is None
        assert (await client.get(f"{base}/banner", cookies=cookies)).status_code == 404

        chosen = await client.put(
            f"{base}/banner/preset", json={"preset": "voice"}, headers=write, cookies=cookies
        )
        assert chosen.status_code == 200, chosen.text
        assert chosen.json()["banner"] == {"preset": "voice", "url": None, "animated": False}
        for wrong in ({"preset": "No Such"}, {"preset": "voice", "extra": 1}):
            refused = await client.put(
                f"{base}/banner/preset", json=wrong, headers=write, cookies=cookies
            )
            assert refused.status_code == 422, wrong

        sent = await client.put(
            f"{base}/banner",
            content=_gif(),
            headers={**write, "content-type": "image/gif"},
            cookies=cookies,
        )
        assert sent.status_code == 200, sent.text
        banner = sent.json()["banner"]
        assert banner["preset"] is None and banner["animated"] is True
        picture = await client.get(banner["url"], cookies=cookies)
        assert picture.status_code == 200 and picture.headers["content-type"] == "image/webp"
        assert picture.headers["cache-control"] == "private, max-age=86400"
        still = await client.get(f"{banner['url']}&still=1", cookies=cookies)
        assert still.status_code == 200 and still.headers["etag"] != picture.headers["etag"]
        again = await client.get(
            banner["url"],
            headers={"if-none-match": picture.headers["etag"]},
            cookies=cookies,
        )
        assert again.status_code == 304
        assert (await client.get(f"{banner['url']}&who=x", cookies=cookies)).status_code == 404

        # Nobody else: signed out, another person, another site's page.
        assert (await client.get(banner["url"], cookies={})).status_code == 401
        foreign = await client.put(
            f"{base}/banner",
            content=_still(),
            headers={"origin": "https://elsewhere.example", "content-type": "image/png"},
            cookies=cookies,
        )
        assert foreign.status_code == 403
        too_big = await client.put(
            f"{base}/banner",
            content=b"x" * (person_banners.MAX_BYTES + 1),
            headers={**write, "content-type": "image/png"},
            cookies=cookies,
        )
        assert too_big.status_code == 413
        unread = await client.put(
            f"{base}/banner",
            content=b"not a picture",
            headers={**write, "content-type": "image/png"},
            cookies=cookies,
        )
        assert unread.status_code == 422 and "could not be read" in unread.json()["detail"]
        person = OTHER_PERSON_ID
        assert (await client.get(banner["url"], cookies=cookies)).status_code == 404
