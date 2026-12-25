"""The shelf "Things to send" over HTTP (/v1/lead-desk/whatsapp/things).

- ``GET  ``: what is ready to go, for whoever writes to leads; owners, admins and managers also
  see what still misses its one part and the questions nobody answered yet;
- ``PUT  /{id}``: a manager changes one thing, at once;
- ``POST ``: a manager adds a thing of the company's own;
- ``PUT  /questions``: an answer to a question people ask.

The files themselves come and go by ``/whatsapp/media``. The rules are in ``things``.
"""

from __future__ import annotations

from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from ac_platform.lead_desk.store import LeadDesk
from ac_platform.lead_desk.whatsapp import things

DeskFor = Callable[..., AbstractAsyncContextManager[LeadDesk]]


class _Command(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


class _View(BaseModel):
    model_config = ConfigDict(populate_by_name=True)


class ThingFile(_View):
    id: UUID
    kind: str
    filename: str
    size: int


class ThingPlace(_View):
    latitude: float | None = None
    longitude: float | None = None
    name: str
    address: str | None = None
    link: str


class ThingView(_View):
    id: str
    kind: Literal["file", "link", "place", "text"]
    name: str
    # What goes with it unless the seller writes something else.
    words: str
    state: Literal["ready", "missing", "off"]
    file: ThingFile | None = None
    link: str | None = None
    place: ThingPlace | None = None
    text: str | None = None
    # The part that always goes with the words, as the customer reads it.
    fixed: str | None = None
    # Names what stands here now: a send of something changed since is refused.
    mark: str
    own: bool = False
    # It comes from what the company told us already.
    known: bool = False
    # A person picks it by hand; it stands on no button.
    person_only: bool = Field(default=False, alias="personOnly")
    question: bool = False
    takes: list[str] = Field(default_factory=list)


class ThingLimits(_View):
    name: int = things.NAME_LIMIT
    words: int = things.WORDS_LIMIT
    text: int = things.TEXT_LIMIT
    buttons: int = things.MOST_BUTTONS
    rows: int = things.MOST_ROWS
    row: int = things.ROW_LIMIT
    line: int = things.LINE_LIMIT
    body: int = things.BODY_LIMIT


class ThingsView(_View):
    things: list[ThingView]
    questions: list[ThingView]
    # Questions buyers ask that nobody answered yet; only for who may answer them.
    unanswered: list[str]
    can_manage: bool = Field(alias="canManage")
    limits: ThingLimits = Field(default_factory=ThingLimits)


class ThingCommand(_Command):
    name: str | None = Field(default=None, max_length=400)
    words: str | None = Field(default=None, max_length=2000)
    media_id: UUID | None = Field(default=None, alias="mediaId")
    link: str | None = Field(default=None, max_length=4000)
    place: str | None = Field(default=None, max_length=4000)
    text: str | None = Field(default=None, max_length=4000)
    on: bool | None = None
    seen: str | None = Field(default=None, max_length=64)

    def change(self) -> things.Change:
        return things.Change(
            name=self.name,
            words=self.words,
            media_id=self.media_id,
            link=self.link,
            place=self.place,
            text=self.text,
            on=self.on,
            seen=self.seen,
        )


class NewThingCommand(ThingCommand):
    command_id: UUID = Field(alias="commandId")
    kind: Literal["file", "link", "text"]


class QuestionCommand(_Command):
    question: str = Field(max_length=2000)
    answer: str = Field(max_length=8000)
    # The question it was before, when its own words change.
    was: str | None = Field(default=None, max_length=2000)


def thing_view(thing: things.Thing) -> ThingView:
    where = thing.place
    return ThingView(
        id=thing.id,
        kind=thing.kind,
        name=thing.name,
        words=thing.words,
        state=thing.state,
        file=ThingFile(
            id=thing.media.id,
            kind=thing.media.kind,
            filename=thing.media.filename,
            size=thing.media.size_bytes,
        )
        if thing.media is not None
        else None,
        link=thing.url or None,
        place=ThingPlace(
            latitude=where.latitude,
            longitude=where.longitude,
            name=thing.title,
            address=where.address or None,
            link=where.url,
        )
        if where is not None
        else None,
        text=thing.text or None,
        fixed=thing.fixed or None,
        mark=thing.mark,
        own=thing.own,
        known=thing.known is not None,
        person_only=thing.person_only,
        question=thing.question,
        takes=list(things.TAKES.get(thing.id, ("document", "image", "video")))
        if thing.kind == "file"
        else [],
    )


def things_view(desk: LeadDesk, now: things.Shelf) -> ThingsView:
    manages = desk.viewer.can_manage
    return ThingsView(
        things=[thing_view(one) for one in now.things if manages or one.ready],
        questions=[thing_view(one) for one in now.questions if manages or one.ready],
        unanswered=list(now.open_questions) if manages else [],
        can_manage=manages,
    )


def add_things_routes(router: APIRouter, desk_for: DeskFor) -> None:
    shape: dict[str, Any] = {"response_model": ThingsView, "response_model_by_alias": True}

    @router.get("/whatsapp/things", **shape)
    async def whatsapp_things(request: Request, response: Response) -> ThingsView:
        async with desk_for(request, response) as desk:
            return things_view(desk, await things.shelf(desk))

    @router.post("/whatsapp/things", **shape)
    async def whatsapp_thing_add(
        command: NewThingCommand, request: Request, response: Response
    ) -> ThingsView:
        async with desk_for(request, response, write=True) as desk:
            now = await things.add(desk, command.command_id, command.kind, command.change())
            return things_view(desk, now)

    # Before the next one, or "questions" would be a thing's id.
    @router.put("/whatsapp/things/questions", **shape)
    async def whatsapp_question(
        command: QuestionCommand, request: Request, response: Response
    ) -> ThingsView:
        async with desk_for(request, response, write=True) as desk:
            now = await things.answer(desk, command.question, command.answer, was=command.was)
            return things_view(desk, now)

    @router.put("/whatsapp/things/{thing_id}", **shape)
    async def whatsapp_thing(
        thing_id: str, command: ThingCommand, request: Request, response: Response
    ) -> ThingsView:
        async with desk_for(request, response, write=True) as desk:
            return things_view(desk, await things.change(desk, thing_id, command.change()))


__all__ = ["add_things_routes"]
