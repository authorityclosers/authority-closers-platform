"""A buyer's name on a product: a picture of it, the place of the name and how it looks.

One product can have several (one per language), each switched on when the company sells it.
Places are parts of ten thousand of the picture's width and height, sizes of letters parts of
its height, so they hold for the picture at any size. The name is drawn where it is typed, by
the browser (``name-draw.ts``): it joins the letters of every script by itself. Kept with the
product, in the workspace's settings. Pure: no database."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Annotated, Any, Final, Literal
from uuid import UUID

from pydantic import Field, ValidationError, model_validator

from ac_platform.lead_desk.contracts import Command

WHOLE: Final = 10_000
MOST: Final = 6
LINES: Final = 4
LETTERS: Final = 80

Part = Annotated[int, Field(ge=0, le=WHOLE, strict=True)]
Box = tuple[Part, Part, Part, Part]  # from the left, from the top, how wide, how high
Font = Literal["plain", "book", "strong"]
Align = Literal["left", "center", "right"]
Colour = Annotated[str, Field(pattern=r"^#[0-9a-f]{6}$")]
CoverId = Annotated[str, Field(pattern=r"^[0-9a-f]{12}$")]


class _Look(Command):
    font: Font = "book"
    colour: Colour = "#ffffff"
    align: Align = "center"


class FixedLine(_Look):
    """Words of the company's own that always stand there."""

    text: str = Field(min_length=1, max_length=LETTERS)
    box: Box


class CoverIn(_Look):
    picture: UUID
    label: str = Field(default="", max_length=40)
    # Sellers have it once it is on.
    on: bool = True
    box: Box
    letters: int = Field(default=40, ge=1, le=LETTERS)
    # The largest and the smallest letters, of the picture's height.
    big: int = Field(default=1000, ge=50, le=5000)
    small: int = Field(default=230, ge=100, le=5000)
    # A logo's own place; without one it takes the name's.
    logo: Box | None = None
    lines: tuple[FixedLine, ...] = Field(default=(), max_length=LINES)
    # Nothing leaves it; without one, the whole picture.
    safe: Box | None = None

    @model_validator(mode="after")
    def _fits(self) -> CoverIn:
        places = [self.box, *(line.box for line in self.lines)]
        places += [one for one in (self.logo, self.safe) if one is not None]
        if not all(_inside(one, (0, 0, WHOLE, WHOLE)) and min(one[2:]) >= 50 for one in places):
            raise ValueError("Mark the place on the picture again.")
        if self.safe is not None and not all(_inside(one, self.safe) for one in places):
            raise ValueError("Something stands outside the safe area.")
        if self.small > self.big:
            raise ValueError("The smallest letters are larger than the largest.")
        return self


class Cover(CoverIn):
    cover_id: CoverId


def _inside(one: Box, other: Box) -> bool:
    return (
        one[0] >= other[0]
        and one[1] >= other[1]
        and one[0] + one[2] <= other[0] + other[2]
        and one[1] + one[3] <= other[1] + other[3]
    )


def read(raw: Any) -> tuple[Cover, ...]:
    """Kept covers; one that can't be read is left out."""
    found: dict[str, Cover] = {}
    for one in raw if isinstance(raw, list) else ():
        try:
            cover = Cover.model_validate(one)
        except ValidationError:
            continue
        found.setdefault(cover.cover_id, cover)
    return tuple(found.values())[:MOST]


def kept(covers: Iterable[Cover]) -> list[dict[str, Any]]:
    return [one.model_dump(mode="json", exclude_defaults=True) for one in covers]
