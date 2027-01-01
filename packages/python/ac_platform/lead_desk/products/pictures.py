"""A product's picture: made light, kept with the workspace's private WhatsApp files, so it can
go into a chat as it is. It joins no list of files (it is put away from the start)."""

from __future__ import annotations

import hashlib
import io
import warnings
from collections.abc import Iterable, Mapping
from typing import Any, Final
from uuid import UUID, uuid4

from sqlalchemy import delete, event, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import LeadWhatsAppMedia
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.lead_desk.whatsapp import media as files

SIDE: Final = 1080
# A cover for a buyer's name, and the picture with the name on it: good on a phone, and at a
# book's size under 100 dots an inch, so nobody prints from it.
PREVIEW: Final = 800
MOST_BYTES: Final = 12 * 1024 * 1024
UNREAD: Final = "This picture can't be read. Use a JPEG, PNG or WebP."


def light(data: bytes, side: int = SIDE) -> bytes:
    """The whole picture as a JPEG of at most so many px: new pixels, no place or camera in it."""
    from PIL import Image, ImageOps

    if not 0 < len(data) <= MOST_BYTES:
        raise DeskError(422, "Keep the picture under 12 MB.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data), formats=["JPEG", "PNG", "WEBP"]) as source:
                image = ImageOps.exif_transpose(source)
                image.thumbnail((side, side), Image.Resampling.LANCZOS)
                if "A" in image.getbands() or image.mode == "P":
                    clear = image.convert("RGBA")
                    ground = Image.new("RGB", clear.size, "white")
                    ground.paste(clear, mask=clear.getchannel("A"))
                    image = ground
                output = io.BytesIO()
                image.convert("RGB").save(output, format="JPEG", quality=86, optimize=True)
                return output.getvalue()
    except (OSError, ValueError, Image.DecompressionBombWarning, Image.DecompressionBombError):
        raise DeskError(422, UNREAD) from None


async def keep(desk: LeadDesk, store: files.MediaStore, *, data: bytes, name: str) -> UUID:
    """Keeps one picture (already ``light``) and says its id."""
    desk._require_manager()
    return await stored(desk, store, data=data, name=name)


async def stored(desk: LeadDesk, store: files.MediaStore, *, data: bytes, name: str) -> UUID:
    """The same for who may do it here for another reason (a seller, on his own lead)."""
    if not store.available:
        raise DeskError(409, "Pictures can't be kept here yet.")
    row = LeadWhatsAppMedia(
        id=uuid4(),
        tenant_id=desk.tenant_id,
        label=" ".join(name.split())[:80] or "Product",
        kind="image",
        filename=files.clean_filename(name, "jpg"),
        content_type="image/jpeg",
        size_bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        storage_key="",
        meta_ids={},
        created_by_person_id=desk.viewer.person_id,
        created_at=desk.now,
        archived_at=desk.now,
    )
    try:
        row.storage_key = store.put(row.id, data)
    except files.MediaError as error:
        raise DeskError(409, str(error)) from None
    desk.db.add(row)
    await desk.db.flush()
    return row.id


async def one(desk: LeadDesk, media_id: UUID) -> LeadWhatsAppMedia:
    found = await desk.db.get(LeadWhatsAppMedia, media_id)
    if found is None or found.tenant_id != desk.tenant_id or found.kind != "image":
        raise DeskError(404, "This picture isn't here any more.")
    return found


async def forget(db: AsyncSession, tenant_id: UUID, names: Iterable[Mapping[str, Any]]) -> int:
    """Pictures with a buyer's name go for good: their rows now, the files once that is saved."""
    ids = {UUID(str(one["pic"])) for one in names if one.get("pic")}
    if not ids:
        return 0
    mine = (LeadWhatsAppMedia.tenant_id == tenant_id, LeadWhatsAppMedia.id.in_(ids))
    keys = list(await db.scalars(select(LeadWhatsAppMedia.storage_key).where(*mine)))
    await db.execute(
        delete(LeadWhatsAppMedia).where(*mine).execution_options(synchronize_session=False)
    )
    store = files.MediaStore.default()
    left = list(keys)

    def gone(session: Any) -> None:
        # A savepoint that is let go saves nothing yet.
        while left and not session.in_nested_transaction():
            store.drop(left.pop())

    event.listen(db.sync_session, "after_commit", gone)
    event.listen(db.sync_session, "after_rollback", lambda _: left.clear(), once=True)
    return len(keys)
