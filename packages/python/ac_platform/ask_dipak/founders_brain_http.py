"""The Founders Brain's routes (founders_brain.py), private to the signed-in workspace.

GET  /v1/sales-xray/founders-brain                  whether it is on here, and the interview
PUT  /v1/sales-xray/founders-brain/answers/{id}     the owner's or an admin's answer
PUT  /v1/sales-xray/founders-brain/skips/{id}       put a question aside for now
GET  /v1/sales-xray/founders-brain/search?q=        the answers that belong to these words
POST /v1/sales-xray/founders-brain/own              a question of the company's own
PUT  /v1/sales-xray/founders-brain/own/{id}         change it, in part or whole
POST /v1/sales-xray/founders-brain/own/{id}/archive put it away (kept, never deleted)
POST /v1/sales-xray/founders-brain/talk             one free talk, cut into answers by the app
POST /v1/sales-xray/founders-brain/asks             a seller asks the founder
POST /v1/sales-xray/founders-brain/asks/{id}/answer the owner or an admin answers it, once
POST /v1/sales-xray/founders-brain/asks/{id}/away   the owner or an admin leaves it unanswered
POST /v1/sales-xray/founders-brain/asks/{id}/back   whoever asked takes it back
GET  /v1/sales-xray/founders-brain/review           what waits for a yes, card by card
POST /v1/sales-xray/founders-brain/review/approve   a yes to these, in the words they were seen
POST /v1/sales-xray/founders-brain/review/leave     leave a draft out, or put an answer away
PUT  /v1/sales-xray/founders-brain/approvers        the owner picks who may say yes for him
POST /v1/sales-xray/founders-brain/file/look?name=  what a file would bring; nothing is saved
POST /v1/sales-xray/founders-brain/file/keep?name=  the same file, kept as drafts

The last seven need the owner's switch (``founders_brain_review``) and are not there without it.

With the brain off the GET says only ``{"enabled": false}`` and the PUT refuses, so nothing
shows or changes for a workspace that hasn't been turned on.

An owner-only answer is for the owner and admins. To everyone else its question reads as not
answered: no text, no id, no count says otherwise. A seller reads only the questions they asked
themselves, never who else asked or how many.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from ac_platform.ask_dipak import (
    founders_brain,
    founders_brain_asks,
    founders_brain_import,
    founders_brain_notice,
    founders_brain_questions,
    founders_brain_review,
    founders_brain_talk,
    seller_path,
)
from ac_platform.ask_dipak.founders_brain_match import in_parts
from ac_platform.ask_dipak.http import PRIVATE
from ac_platform.ask_dipak.models import AskDipakConversation as Conversation
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk.say import clash


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=founders_brain.MAX_ANSWER)
    # Not given: who may see it stays as it was; a new answer is open to the team.
    owner_only: bool | None = None
    # The last day it is true, in India. Not given: as it was; null: it has none.
    last_day: date | None = None


class OwnQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    question: str = Field(min_length=1, max_length=founders_brain.MAX_QUESTION)
    answer: str = Field(min_length=1, max_length=founders_brain.MAX_ANSWER)
    topic: str = Field(default="", max_length=founders_brain.MAX_TOPIC)
    owner_only: bool = False
    last_day: date | None = None


class OwnChange(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    question: str | None = Field(default=None, min_length=1, max_length=founders_brain.MAX_QUESTION)
    answer: str | None = Field(default=None, min_length=1, max_length=founders_brain.MAX_ANSWER)
    topic: str | None = Field(default=None, max_length=founders_brain.MAX_TOPIC)
    owner_only: bool | None = None
    last_day: date | None = None


class Seen(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(min_length=1, max_length=80)
    # The version somebody looked at: a yes is to these very words.
    seen: str = Field(min_length=1, max_length=40)


class Yeses(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[Seen] = Field(min_length=1, max_length=founders_brain_review.MOST_AT_ONCE)
    # Only with one item: what the approver changed in it first.
    change: OwnChange | None = None
    # Only with one item: another answer's different price is right too.
    both: bool = False


class Approvers(BaseModel):
    model_config = ConfigDict(extra="forbid")
    people: list[UUID] = Field(max_length=50)


class TalkPiece(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=founders_brain.MAX_ANSWER)
    question_id: str | None = Field(default=None, max_length=8)
    question: str = Field(default="", max_length=founders_brain.MAX_QUESTION)
    topic: str = Field(default="", max_length=founders_brain.MAX_TOPIC)
    owner_only: bool = False
    key: int | None = Field(default=None, ge=0, le=100_000)


class Talk(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # The app's own mark for this talk: sent twice, it is kept once.
    talk: UUID
    pieces: list[TalkPiece] = Field(min_length=1, max_length=founders_brain_talk.MOST)


class Question(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    question: str = Field(min_length=1, max_length=founders_brain.MAX_QUESTION)
    # Asked from under a reply in their own chat: the answer comes back there too.
    chat: UUID | None = None
    message: UUID | None = None
    # The answer that is there already is not what they asked.
    anyway: bool = False


class Reply(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=founders_brain.MAX_ANSWER)
    to: Literal["everyone", "askers"]
    question: str | None = Field(default=None, min_length=1, max_length=founders_brain.MAX_QUESTION)
    topic: str = Field(default="", max_length=founders_brain.MAX_TOPIC)
    change: bool = False


REFUSED = {
    "day_full": (429, "You asked 10 questions today. Ask again tomorrow."),
    "full": (409, "Too many questions wait already. Ask your founder in person."),
    "answered": (409, "This is answered already."),
}


MAX_FILE_BYTES = 2 * 1024 * 1024
STALE = "These words changed meanwhile. Look at them again."
OVER = "Pick a last day from today on."
CLASH = "Another answer names a different price. Look at both."
NEEDS_YES = "Your owner says yes to answers here. Ask them."


async def file_body(request: Request) -> bytes:
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_FILE_BYTES:
            raise HTTPException(413, "The file is larger than 2 MB. Split it.", headers=PRIVATE)
        raw.extend(chunk)
    return bytes(raw)


async def busy(request: Request, error: Exception) -> JSONResponse:
    return JSONResponse(
        {"detail": "Somebody saved this at the same moment. Try again."}, 409, headers=PRIVATE
    )


def item(own: founders_brain.Own) -> dict[str, Any]:
    return {
        "id": own.id,
        "topic": own.topic,
        "question": own.question,
        "answer": own.answer,
        "owner_only": own.owner_only,
        "updated_at": own.at.isoformat(),
    }


def install_founders_brain_http(app: FastAPI, ctx: RouteContext) -> None:
    settings = ctx.settings
    read = Depends(getattr(ctx.require_actor, "read_only", ctx.require_actor), scope="function")
    write = Depends(ctx.require_actor, scope="function")
    router = APIRouter(prefix="/v1/sales-xray/founders-brain", tags=["sales-xray-founders-brain"])

    def scope(request: Request, response: Response, auth: AuthenticatedTransaction) -> UUID:
        response.headers.update(PRIVATE)
        actor = auth.resolved.actor
        if actor.tenant_id is None:
            raise HTTPException(409, "Open a workspace first.", headers=PRIVATE)
        return actor.tenant_id

    async def manages(auth: AuthenticatedTransaction, tenant: UUID) -> bool:
        return await founders_brain.sees_private(
            auth.database, tenant, auth.resolved.actor.person_id
        )

    async def state(auth: AuthenticatedTransaction, tenant: UUID) -> dict[str, Any]:
        if not await founders_brain.enabled(auth.database, tenant):
            return {"enabled": False}
        person, now = auth.resolved.actor.person_id, datetime.now(UTC)
        owns = await manages(auth, tenant)
        gate = await founders_brain_review.gate(auth.database, tenant, person, now)
        # Owners and admins still see an answer after its last day, to renew it.
        answered = await founders_brain.kept(auth.database, tenant, private=owns, ended=owns)
        own = await founders_brain.own(auth.database, tenant, private=owns, ended=owns)
        waits = owns and gate.on
        waiting = await founders_brain_review.drafts(auth.database, tenant) if waits else {}
        # Where yeses are off nothing else on the page says that an answer had its last day.
        over = {
            **{key: one.last_day for key, one in answered.items() if one.ended},
            **{f"own:{one.id}": one.last_day for one in own if one.ended},
        }
        closed = [q.id for q in founders_brain.QUESTIONS if q.id in answered]
        closed = [question_id for question_id in closed if answered[question_id].owner_only]
        count = sum(1 for q in founders_brain.QUESTIONS if q.id in answered)
        aside = await founders_brain.skipped(auth.database, tenant)
        # Their own seven days, for whoever is on them.
        training = await seller_path.brief(auth.database, tenant, person)
        guide = founders_brain_questions
        return {
            "enabled": True,
            "can_edit": owns,
            "title": guide.TITLE,
            "framing": guide.FRAMING,
            "per_sitting": guide.PER_SITTING,
            "days": [{"day": day, "theme": theme} for day, theme in guide.DAYS.items()],
            "questions": [
                {
                    "id": q.id,
                    "number": q.number,
                    "day": q.day,
                    "part": q.part,
                    "intro": guide.INTROS.get(q.part) or None,
                    "topic": q.topic,
                    "text": q.text,
                    "answer": answer.text if (answer := answered.get(q.id)) else None,
                    # When these words were given, and whether they changed earlier ones:
                    # the app shows a team what is new, and a founder what today brought.
                    "answered_at": answer.at.isoformat() if answer else None,
                    "edited": bool(answer and answer.edited),
                    "skipped": q.id in aside and q.id not in answered,
                }
                for q in founders_brain.QUESTIONS
            ],
            "next": founders_brain.next_open(answered, aside),
            "answered": count,
            "total": len(founders_brain.QUESTIONS),
            "own": [
                item(entry)
                for entry in in_parts(own, lambda one: one.topic, lambda one: one.question)
            ],
            "owner_only": closed,
            "asks": await (
                founders_brain_asks.for_founder(
                    auth.database,
                    tenant,
                    own,
                    now,
                    {draft.id for draft in waiting.values() if draft.kind == "own"},
                )
                if owns
                else founders_brain_asks.for_seller(auth.database, tenant, person, own, now)
            ),
            # Only owners and admins, and only once the owner switched it on.
            **(
                {"yes": await founders_brain_review.summary(auth.database, tenant, gate)}
                if waits
                else {"over": {key: day.isoformat() for key, day in over.items() if day}}
                if over
                else {}
            ),
            **({"training": training} if training else {}),
            "counts": {
                "answered": count,
                "total": len(founders_brain.QUESTIONS),
                "own": len(own),
                "owner_only": len(closed) + sum(entry.owner_only for entry in own),
            },
        }

    async def writable(request: Request, auth: AuthenticatedTransaction, tenant: UUID) -> None:
        try:
            require_safe_origin(request, settings)
        except DomainError:
            raise HTTPException(403, "Send this from Sales XRay.", headers=PRIVATE) from None
        if not await founders_brain.enabled(auth.database, tenant):
            raise HTTPException(404, "Not found.", headers=PRIVATE)

    async def editable(request: Request, auth: AuthenticatedTransaction, tenant: UUID) -> None:
        await writable(request, auth, tenant)
        if not await manages(auth, tenant):
            raise HTTPException(
                403, "Only the owner or an admin teaches the brain.", headers=PRIVATE
            )

    async def news(auth: AuthenticatedTransaction, tenant: UUID, changed: str) -> None:
        """The team hears of a changed answer, never of an owner-only one."""
        await founders_brain_notice.note(
            auth.database, tenant, changed, auth.resolved.actor.person_id, datetime.now(UTC)
        )

    async def gate_of(auth: AuthenticatedTransaction, tenant: UUID) -> founders_brain_review.Gate:
        return await founders_brain_review.gate(
            auth.database, tenant, auth.resolved.actor.person_id, datetime.now(UTC)
        )

    def day(command: Answer | OwnQuestion | OwnChange) -> Any:
        """The last day as given; not given, it stays as it was."""
        given = "last_day" in command.model_fields_set
        return command.last_day if given else founders_brain.AS_IT_IS

    async def own_item(
        auth: AuthenticatedTransaction, tenant: UUID, own_id: str
    ) -> founders_brain.Own:
        for entry in await founders_brain.own(auth.database, tenant, private=True, ended=True):
            if entry.id == own_id:
                return entry
        raise HTTPException(404, "No such question.", headers=PRIVATE)

    @router.get("")
    async def read_brain(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        return await state(auth, scope(request, response, auth))

    @router.put("/answers/{question_id}")
    async def answer(
        question_id: str,
        command: Answer,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        if question_id not in founders_brain.BY_ID:
            raise HTTPException(404, "No such question.", headers=PRIVATE)
        gate = await founders_brain_review.held_back(
            auth.database,
            tenant,
            await gate_of(auth, tenant),
            question_id,
            answer=command.text,
            owner_only=command.owner_only,
        )
        try:
            changed = await founders_brain_review.keep(
                auth.database,
                tenant,
                gate,
                question_id,
                answer=command.text,
                owner_only=command.owner_only,
                last_day=day(command),
            )
        except founders_brain_review.Over:
            raise HTTPException(422, OVER, headers=PRIVATE) from None
        except ValueError:
            raise HTTPException(422, "Write an answer.", headers=PRIVATE) from None
        if (
            changed
            and not gate.drafts
            and question_id in await founders_brain.kept(auth.database, tenant)
        ):
            await news(auth, tenant, question_id)
        return await state(auth, tenant)

    @router.put("/skips/{question_id}")
    async def skip(
        question_id: str,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        if question_id not in founders_brain.BY_ID:
            raise HTTPException(404, "No such question.", headers=PRIVATE)
        await founders_brain.skip(auth.database, tenant, question_id)
        return await state(auth, tenant)

    @router.get("/search")
    async def search(
        request: Request,
        response: Response,
        q: str = Query(default="", max_length=300),
        auth: AuthenticatedTransaction = read,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        if not await founders_brain.enabled(auth.database, tenant):
            return {"hits": []}
        private = await manages(auth, tenant)
        return {"hits": await founders_brain.search(auth.database, tenant, q, private=private)}

    async def keep(
        auth: AuthenticatedTransaction, tenant: UUID, own_id: str, words: dict[str, Any]
    ) -> dict[str, Any]:
        gate = await founders_brain_review.held_back(
            auth.database,
            tenant,
            await gate_of(auth, tenant),
            f"own:{own_id}",
            answer=words["answer"],
            question=words["question"],
            owner_only=words["owner_only"],
        )
        try:
            changed = await founders_brain_review.keep(
                auth.database, tenant, gate, f"own:{own_id}", **words
            )
        except founders_brain_review.Over:
            raise HTTPException(422, OVER, headers=PRIVATE) from None
        except ValueError:
            raise HTTPException(422, "Write a question and its answer.", headers=PRIVATE) from None
        if gate.drafts:
            # Not live: the words come back as they wait, and say so.
            draft = (await founders_brain_review.drafts(auth.database, tenant))[f"own:{own_id}"]
            return {
                "id": own_id,
                "topic": draft.topic,
                "question": draft.question,
                "answer": draft.answer,
                "owner_only": draft.owner_only,
                "updated_at": draft.at.isoformat(),
                "draft": True,
            }
        if changed and not words["owner_only"]:
            await news(auth, tenant, f"own:{own_id}")
        return item(await own_item(auth, tenant, own_id))

    @router.post("/own")
    async def add_own(
        command: OwnQuestion,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        words = {**command.model_dump(), "last_day": command.last_day}
        return await keep(auth, tenant, uuid4().hex, words)

    @router.put("/own/{own_id}")
    async def change_own(
        own_id: str,
        command: OwnChange,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        entry = await own_item(auth, tenant, own_id)
        before = {
            "question": entry.question,
            "answer": entry.answer,
            "topic": entry.topic,
            "owner_only": entry.owner_only,
        }
        after = {**before, **command.model_dump(exclude_none=True, exclude={"last_day"})}
        last_day = day(command)
        same_day = last_day in (founders_brain.AS_IT_IS, entry.last_day)
        # Past its last day, the same words saved again bring it back.
        if after == before and same_day and not entry.ended:
            return item(entry)
        # Changed here, so a later import of the same file leaves it alone.
        kept = {"language": entry.language, "source": entry.source}
        return await keep(auth, tenant, own_id, {**after, **kept, "last_day": last_day})

    @router.post("/own/{own_id}/archive")
    async def archive_own(
        own_id: str,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        if (await gate_of(auth, tenant)).drafts:
            raise HTTPException(403, NEEDS_YES, headers=PRIVATE)
        if not await founders_brain.archive_own(auth.database, tenant, own_id):
            raise HTTPException(404, "No such question.", headers=PRIVATE)
        return {"id": own_id, "archived": True}

    @router.post("/talk")
    async def talk(
        command: Talk,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        for piece in command.pieces:
            if piece.question_id is not None and piece.question_id not in founders_brain.BY_ID:
                raise HTTPException(404, "No such question.", headers=PRIVATE)
        gate = await gate_of(auth, tenant)
        try:
            landed = await founders_brain_talk.keep(
                auth.database,
                tenant,
                command.talk,
                [founders_brain_talk.Piece(**piece.model_dump()) for piece in command.pieces],
                gate,
            )
        except ValueError:
            raise HTTPException(422, "Write a question and its answer.", headers=PRIVATE) from None
        for one in landed:
            if one.changed and not one.owner_only and not gate.drafts:
                await news(auth, tenant, one.id if one.kind == "asked" else f"own:{one.id}")
        return {
            **await state(auth, tenant),
            "landed": [{"kind": one.kind, "id": one.id, "added": one.added} for one in landed],
        }

    def refused(error: founders_brain_asks.Refused) -> HTTPException:
        status, words = REFUSED[error.code]
        return HTTPException(status, words, headers=PRIVATE)

    async def chat_of(
        auth: AuthenticatedTransaction, tenant: UUID, command: Question
    ) -> Conversation | None:
        """The asker's own chat, with the reply they ask from under, held for the mark."""
        if command.chat is None and command.message is None:
            return None
        row: Conversation | None = await auth.database.scalar(
            select(Conversation)
            .where(
                Conversation.id == command.chat,
                Conversation.tenant_id == tenant,
                Conversation.person_id == auth.resolved.actor.person_id,
            )
            .with_for_update()
        )
        if row is None or not any(
            message.get("id") == str(command.message) and message.get("ask_founder")
            for message in row.messages
        ):
            raise HTTPException(404, "No such answer.", headers=PRIVATE)
        return row

    @router.post("/asks")
    async def ask(
        command: Question,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await writable(request, auth, tenant)
        if await manages(auth, tenant):
            raise HTTPException(403, "You can teach this yourself.", headers=PRIVATE)
        person, now = auth.resolved.actor.person_id, datetime.now(UTC)
        chat = await chat_of(auth, tenant, command)
        try:
            asked = await founders_brain_asks.ask(
                auth.database, tenant, person, command.question, now, anyway=command.anyway
            )
        except founders_brain_asks.Refused as error:
            raise refused(error) from None
        except ValueError:
            raise HTTPException(422, "Write your question.", headers=PRIVATE) from None
        if asked.ask is None:
            return {"known": asked.known}
        if asked.new:
            await founders_brain_notice.asked(auth.database, tenant, now)
        if chat is not None:
            chat.messages = [
                {**message, "founder_ask": asked.ask.id}
                if message.get("id") == str(command.message)
                else message
                for message in chat.messages
            ]
            await auth.database.flush()
        return {"ask": await founders_brain_asks.one_for(auth.database, tenant, person, asked.ask)}

    async def tell_askers(
        auth: AuthenticatedTransaction, tenant: UUID, done: founders_brain_asks.Ask, now: datetime
    ) -> None:
        person = auth.resolved.actor.person_id
        by = (await founders_brain_asks.names(auth.database, {person})).get(person)
        await founders_brain_notice.answered(
            auth.database,
            tenant,
            by or "Your founder",
            {one.person: done.said[one.said] for one in done.askers},
            now,
        )

    async def draft_answer(
        auth: AuthenticatedTransaction,
        tenant: UUID,
        gate: founders_brain_review.Gate,
        ask_id: str,
        command: Reply,
    ) -> None:
        """An admin whose words need a yes: the answer waits, and so do those who asked."""
        await founders_brain.lock(auth.database, tenant)
        found = await founders_brain_asks.get(auth.database, tenant, ask_id)
        if found is None:
            raise HTTPException(404, "No such question.", headers=PRIVATE)
        if command.to != "everyone":
            raise HTTPException(403, NEEDS_YES, headers=PRIVATE)
        if not found.open and not command.change:
            raise refused(founders_brain_asks.Refused("answered"))
        try:
            await founders_brain_review.keep(
                auth.database,
                tenant,
                gate,
                f"own:{founders_brain_asks.own_id_of(tenant, ask_id)}",
                question=command.question or found.said[0],
                answer=command.text,
                topic=command.topic,
                owner_only=False,
            )
        except ValueError:
            raise HTTPException(422, "Write an answer.", headers=PRIVATE) from None

    @router.post("/asks/{ask_id}/answer")
    async def answer_ask(
        ask_id: str,
        command: Reply,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        person, now = auth.resolved.actor.person_id, datetime.now(UTC)
        gate = await gate_of(auth, tenant)
        if gate.on and not gate.drafts and command.to == "everyone":
            asked = await founders_brain_asks.get(auth.database, tenant, ask_id)
            gate = await founders_brain_review.held_back(
                auth.database,
                tenant,
                gate,
                f"own:{founders_brain_asks.own_id_of(tenant, ask_id)}",
                answer=command.text,
                question=command.question or (asked.said[0] if asked else ""),
                owner_only=False,
            )
        if gate.drafts:
            await draft_answer(auth, tenant, gate, ask_id, command)
            return await state(auth, tenant)
        try:
            done, changed = await founders_brain_asks.answer(
                auth.database,
                tenant,
                person,
                ask_id,
                now,
                text=command.text,
                everyone=command.to == "everyone",
                question=command.question,
                topic=command.topic,
                change=command.change,
                approval=gate.approval,
            )
        except KeyError:
            raise HTTPException(404, "No such question.", headers=PRIVATE) from None
        except founders_brain_asks.Refused as error:
            raise refused(error) from None
        except ValueError:
            raise HTTPException(422, "Write an answer.", headers=PRIVATE) from None
        if gate.on and command.to == "everyone":
            own_id = founders_brain_asks.own_id_of(tenant, ask_id)
            await founders_brain_review.drop(auth.database, tenant, f"own:{own_id}")
        if changed:
            await tell_askers(auth, tenant, done, now)
        return await state(auth, tenant)

    @router.post("/asks/{ask_id}/away")
    async def put_away_ask(
        ask_id: str,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        try:
            await founders_brain_asks.put_away(auth.database, tenant, ask_id)
        except KeyError:
            raise HTTPException(404, "No such question.", headers=PRIVATE) from None
        except founders_brain_asks.Refused as error:
            raise refused(error) from None
        return await state(auth, tenant)

    @router.post("/asks/{ask_id}/back")
    async def take_ask_back(
        ask_id: str,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await writable(request, auth, tenant)
        try:
            await founders_brain_asks.take_back(
                auth.database, tenant, auth.resolved.actor.person_id, ask_id
            )
        except KeyError:
            raise HTTPException(404, "No such question.", headers=PRIVATE) from None
        except founders_brain_asks.Refused as error:
            raise refused(error) from None
        return await state(auth, tenant)

    # ----- the yes to an answer, and a file --------------------------------------------------

    async def switched(
        request: Request, auth: AuthenticatedTransaction, tenant: UUID, *, writing: bool = True
    ) -> founders_brain_review.Gate:
        """Owners and admins, where the owner switched it on."""
        if writing:
            await editable(request, auth, tenant)
        elif not await manages(auth, tenant):
            raise HTTPException(404, "Not found.", headers=PRIVATE)
        gate = await gate_of(auth, tenant)
        if not gate.on:
            raise HTTPException(404, "Not found.", headers=PRIVATE)
        return gate

    async def reviewed(auth: AuthenticatedTransaction, tenant: UUID) -> dict[str, Any]:
        gate = await gate_of(auth, tenant)
        return {
            "items": await founders_brain_review.queue(auth.database, tenant),
            "approves": not gate.drafts,
            "approvers": await founders_brain_review.approvers(auth.database, tenant),
        }

    @router.get("/review")
    async def review(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await switched(request, auth, tenant, writing=False)
        return await reviewed(auth, tenant)

    @router.post("/review/approve")
    async def approve(
        command: Yeses,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        gate = await switched(request, auth, tenant)
        if gate.approval is None:
            raise HTTPException(403, NEEDS_YES, headers=PRIVATE)
        words: dict[str, Any] = {}
        if command.both and len(command.items) != 1:
            raise HTTPException(422, "Look at one answer at a time.", headers=PRIVATE)
        if command.change is not None:
            if len(command.items) != 1:
                raise HTTPException(422, "Change one answer at a time.", headers=PRIVATE)
            words = command.change.model_dump(exclude_none=True, exclude={"last_day"})
            if "last_day" in command.change.model_fields_set:
                words["last_day"] = command.change.last_day
        now = datetime.now(UTC)
        for one in command.items:
            try:
                done = await founders_brain_review.approve(
                    auth.database, tenant, gate.approval, one.key, one.seen, words, command.both
                )
            except clash.Clash:
                # Among several, this one stays and shows the other price beside it.
                if len(command.items) > 1:
                    continue
                raise HTTPException(409, CLASH, headers=PRIVATE) from None
            except KeyError:
                raise HTTPException(404, "It no longer waits.", headers=PRIVATE) from None
            except founders_brain_review.Stale:
                raise HTTPException(409, STALE, headers=PRIVATE) from None
            except founders_brain_review.Over:
                raise HTTPException(422, OVER, headers=PRIVATE) from None
            except ValueError:
                raise HTTPException(
                    422, "Write a question and its answer.", headers=PRIVATE
                ) from None
            if done.changed and not done.owner_only:
                await news(auth, tenant, one.key)
            if done.ask is not None:
                await tell_askers(auth, tenant, done.ask, now)
        return await reviewed(auth, tenant)

    @router.post("/review/leave")
    async def leave(
        command: Seen,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        if (await switched(request, auth, tenant)).approval is None:
            raise HTTPException(403, NEEDS_YES, headers=PRIVATE)
        try:
            await founders_brain_review.leave_out(auth.database, tenant, command.key, command.seen)
        except KeyError:
            raise HTTPException(404, "It no longer waits.", headers=PRIVATE) from None
        except founders_brain_review.Stale:
            raise HTTPException(409, STALE, headers=PRIVATE) from None
        return await reviewed(auth, tenant)

    @router.put("/approvers")
    async def pick_approvers(
        command: Approvers,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await switched(request, auth, tenant)
        person = auth.resolved.actor.person_id
        if await founders_brain_review.role_of(auth.database, tenant, person) != "owner":
            raise HTTPException(403, "Only the owner picks who says yes.", headers=PRIVATE)
        try:
            await founders_brain_review.pick(auth.database, tenant, command.people)
        except KeyError:
            raise HTTPException(422, "Pick one of your admins.", headers=PRIVATE) from None
        return await reviewed(auth, tenant)

    async def sorted_file(
        request: Request, auth: AuthenticatedTransaction, tenant: UUID, name: str
    ) -> tuple[list[founders_brain_import.Placed], list[founders_brain_import.Unread]]:
        content = await file_body(request)
        try:
            items, unread = founders_brain_import.look(name, content)
        except founders_brain_import.ImportFileError as error:
            raise HTTPException(422, str(error), headers=PRIVATE) from None
        placed = await founders_brain_import.sort_out(
            auth.database, tenant, items, auth.resolved.actor.person_id
        )
        return placed, unread

    @router.post("/file/look")
    async def look_at_file(
        request: Request,
        response: Response,
        name: str = Query(min_length=1, max_length=200),
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await switched(request, auth, tenant)
        placed, unread = await sorted_file(request, auth, tenant, name)

        def shown(state: str) -> list[dict[str, Any]]:
            return [
                {
                    "topic": one.draft.topic,
                    "question": one.draft.question,
                    "answer": one.draft.answer,
                    "owner_only": one.draft.owner_only,
                    "last_day": one.draft.last_day.isoformat() if one.draft.last_day else None,
                    "old": one.old,
                }
                for one in placed
                if one.state == state
            ]

        states = [one.state for one in placed]
        return {
            "new": shown("new"),
            "changed": shown("changed"),
            "same": states.count("same"),
            "stays": states.count("edited") + states.count("away") + states.count("left"),
            "unread": [{"line": one.place, "why": one.why} for one in unread],
        }

    @router.post("/file/keep")
    async def keep_file(
        request: Request,
        response: Response,
        name: str = Query(min_length=1, max_length=200),
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await switched(request, auth, tenant)
        await founders_brain.lock(auth.database, tenant)
        placed, _ = await sorted_file(request, auth, tenant, name)
        kept = await founders_brain_import.as_drafts(auth.database, tenant, placed)
        return {"kept": kept, **await reviewed(auth, tenant)}

    app.add_exception_handler(founders_brain.Busy, busy)
    app.include_router(router)
