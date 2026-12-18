"""The banner behind a person's own card on the You sheet (owner, 18 Dec 2026: "an option
to upload their own banner ... many custom banners they can pick from ... animated and GIF
too").

A ready-made banner is only its key: the app draws it. An uploaded one is kept as a
profile photo is (person_photos.PhotoFiles: the private folder, else the bytes column),
resized here to one WebP with no metadata. Only the person sees their banner. Choosing a
ready-made one removes the uploaded file.
"""

from __future__ import annotations

import hashlib
import io
import re
import warnings
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from anyio.to_thread import run_sync
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import undefer

from ac_platform.audit.service import AuditRepository
from ac_platform.identity.person_photos import FOLDER, PhotoFiles
from ac_platform.identity.sales_xray_profile_models import PersonBanner

MAX_BYTES = 5 * 1024 * 1024
KEPT_MAX_BYTES = 4 * 1024 * 1024
PATH = "/v1/me/sales-xray-profile/banner"
STILL = (960, 320)
MOVING = (720, 240)
# A long GIF keeps its length with fewer frames; its pixels are bounded before decoding.
MAX_FRAMES = 60
MAX_SOURCE_FRAMES = 600
MAX_SOURCE_PIXELS = 400_000_000
_FORMATS = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP", "image/gif": "GIF"}
_PRESET = re.compile(r"[a-z]{3,16}")
_UNREADABLE = "This file could not be read. Choose a JPG, PNG, WebP or GIF."


class BannerRejected(ValueError):
    """Not a banner Sales XRay takes; the message is shown as is."""


@dataclass(frozen=True, slots=True)
class Banner:
    preset: str | None
    url: str | None
    animated: bool


def fitted(data: bytes, declared: str) -> tuple[bytes, bool]:
    """The middle 3 to 1 of the picture as WebP, and whether it moves."""
    from PIL import Image, ImageOps

    kind = _FORMATS.get(declared)
    if kind is None:
        raise BannerRejected("Choose a JPG, PNG, WebP or GIF.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data), formats=[kind]) as source:
                count = int(getattr(source, "n_frames", 1))
                if (
                    count > MAX_SOURCE_FRAMES
                    or count * source.width * source.height > MAX_SOURCE_PIXELS
                ):
                    raise BannerRejected("That animation is too long. Choose a shorter one.")
                output = io.BytesIO()
                if count == 1:
                    still = ImageOps.exif_transpose(source).convert("RGBA")
                    ImageOps.fit(still, STILL, Image.Resampling.LANCZOS).save(
                        output, format="WEBP", quality=85, method=4
                    )
                    return output.getvalue(), False
                step = -(-count // MAX_FRAMES)
                frames: list[Image.Image] = []
                lengths: list[int] = []
                for index in range(count):
                    source.seek(index)
                    source.load()
                    # Browsers show a frame of 0 or 10 ms for 100 ms.
                    length = int(source.info.get("duration") or 0)
                    length = min(length, 10_000) if length > 10 else 100
                    if index % step == 0:
                        frames.append(
                            ImageOps.fit(source.convert("RGBA"), MOVING, Image.Resampling.BILINEAR)
                        )
                        lengths.append(length)
                    else:
                        lengths[-1] += length
                frames[0].save(
                    output,
                    format="WEBP",
                    save_all=True,
                    append_images=frames[1:],
                    duration=lengths,
                    loop=0,
                    quality=70,
                    method=2,
                )
    except BannerRejected:
        raise
    except (
        OSError,
        ValueError,
        SyntaxError,
        EOFError,
        Image.DecompressionBombWarning,
        Image.DecompressionBombError,
    ):
        raise BannerRejected(_UNREADABLE) from None
    if len(output.getvalue()) > KEPT_MAX_BYTES:
        raise BannerRejected("That animation is too heavy. Choose a smaller one.")
    return output.getvalue(), True


def first_frame(data: bytes) -> bytes:
    """For someone who asked their device for less motion."""
    from PIL import Image

    with Image.open(io.BytesIO(data), formats=["WEBP"]) as source:
        output = io.BytesIO()
        source.convert("RGBA").save(output, format="WEBP", quality=80, method=4)
        return output.getvalue()


def url_for(sha256: str) -> str:
    return f"{PATH}?v={sha256[:8]}"


async def read_banner(session: AsyncSession, person_id: UUID) -> Banner | None:
    """What the person chose, or None when they never did."""
    row = await session.scalar(select(PersonBanner).where(PersonBanner.person_id == person_id))
    if row is None:
        return None
    return Banner(row.preset, None if row.sha256 is None else url_for(row.sha256), row.animated)


async def read_picture(
    session: AsyncSession, person_id: UUID, files: PhotoFiles | None = None
) -> tuple[bytes, str] | None:
    """The uploaded banner's WebP and its SHA-256."""
    row = await session.scalar(
        select(PersonBanner)
        .where(PersonBanner.person_id == person_id)
        .options(undefer(PersonBanner.picture))
    )
    if row is None or row.sha256 is None:
        return None
    key, digest = row.storage_key, row.sha256
    data = (
        await run_sync(lambda: (files or PhotoFiles.default()).read(key, sha256=digest))
        if key
        else None
    )
    if data is None and row.picture is not None:
        data = bytes(row.picture)
    return None if data is None else (data, digest)


async def save_upload(
    session: AsyncSession,
    *,
    person_id: UUID,
    session_id: UUID | None,
    tenant_id: UUID,
    content_type: str,
    data: bytes,
    files: PhotoFiles | None = None,
) -> None:
    """Keep the person's own banner, resized here."""
    if not data or len(data) > MAX_BYTES:
        raise BannerRejected("Choose a file up to 5 MB.")
    picture, animated = await run_sync(fitted, data, content_type.split(";")[0].strip().lower())
    await _keep(
        session,
        person_id=person_id,
        session_id=session_id,
        tenant_id=tenant_id,
        preset=None,
        picture=picture,
        animated=animated,
        files=files,
    )


async def save_preset(
    session: AsyncSession,
    *,
    person_id: UUID,
    session_id: UUID | None,
    tenant_id: UUID,
    preset: str,
    files: PhotoFiles | None = None,
) -> None:
    """One of the app's own banners, or "none"."""
    if _PRESET.fullmatch(preset) is None:
        raise BannerRejected("Choose one of the banners.")
    await _keep(
        session,
        person_id=person_id,
        session_id=session_id,
        tenant_id=tenant_id,
        preset=preset,
        picture=None,
        animated=False,
        files=files,
    )


async def _keep(
    session: AsyncSession,
    *,
    person_id: UUID,
    session_id: UUID | None,
    tenant_id: UUID,
    preset: str | None,
    picture: bytes | None,
    animated: bool,
    files: PhotoFiles | None,
) -> None:
    now = datetime.now(UTC)
    store = files or PhotoFiles.default()
    row = await session.scalar(
        select(PersonBanner).where(PersonBanner.person_id == person_id).with_for_update()
    )
    if row is None:
        row = PersonBanner(person_id=person_id, revision=0)
        session.add(row)
    earlier = row.storage_key
    row.revision = (row.revision or 0) + 1
    row.preset, row.animated, row.updated_at = preset, animated, now
    row.storage_key, row.picture = None, None
    row.sha256 = None if picture is None else hashlib.sha256(picture).hexdigest()
    row.byte_size = None if picture is None else len(picture)
    if picture is not None and store.available:
        key = f"{FOLDER}/{person_id.hex}.banner.{row.revision}.webp"
        row.storage_key = await run_sync(store.write, key, picture)
    elif picture is not None:
        row.picture = picture
    await session.flush()
    if earlier and earlier != row.storage_key:
        await run_sync(store.remove, earlier)
    await AuditRepository(session).append(
        tenant_id=tenant_id,
        actor_person_id=person_id,
        session_id=session_id,
        action="sales_xray.profile.banner_updated.v1",
        resource_type="sales_xray_profile",
        resource_id=person_id,
        payload={
            "revision": row.revision,
            "preset": preset,
            "byte_size": row.byte_size,
            "animated": animated,
        },
        reason="Self-service profile banner.",
        now=now,
    )


async def erase_banner(session: AsyncSession, person_id: UUID) -> bool:
    """Account deletion: the banner goes with the account."""
    row = await session.scalar(select(PersonBanner).where(PersonBanner.person_id == person_id))
    if row is None:
        return False
    key = row.storage_key
    await session.delete(row)
    await session.flush()
    await run_sync(PhotoFiles.default().remove, key)
    return True


__all__ = [
    "MAX_BYTES",
    "Banner",
    "BannerRejected",
    "erase_banner",
    "first_frame",
    "fitted",
    "read_banner",
    "read_picture",
    "save_preset",
    "save_upload",
    "url_for",
]
