"""The Founders Brain's routes (founders_brain.py), private to the signed-in workspace.

GET  /v1/sales-xray/founders-brain                  whether it is on here, and the interview
PUT  /v1/sales-xray/founders-brain/answers/{id}     the owner's or an admin's answer
PUT  /v1/sales-xray/founders-brain/skips/{id}       put a question aside for now
GET  /v1/sales-xray/founders-brain/search?q=        the answers that belong to these words
POST /v1/sales-xray/founders-brain/own              a question of the company's own
PUT  /v1/sales-xray/founders-brain/own/{id}         change it, in part or whole
POST /v1/sales-xray/founders-brain/own/{id}/archive put it away (kept, never deleted)

With the brain off the GET says only ``{"enabled": false}`` and the PUT refuses, so nothing
shows or changes for a workspace that hasn't been turned on.

An owner-only answer is for the owner and admins. To everyone else its question reads as not
answered: no text, no id, no count says otherwise.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from ac_platform.ask_dipak import founders_brain, founders_brain_notice, founders_brain_questions
from ac_platform.ask_dipak.http import PRIVATE
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.kernel.errors import DomainError


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=founders_brain.MAX_ANSWER)
    # Not given: who may see it stays as it was; a new answer is open to the team.
    owner_only: bool | None = None


class OwnQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    question: str = Field(min_length=1, max_length=founders_brain.MAX_QUESTION)
    answer: str = Field(min_length=1, max_length=founders_brain.MAX_ANSWER)
    topic: str = Field(default="", max_length=founders_brain.MAX_TOPIC)
    owner_only: bool = False


class OwnChange(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    question: str | None = Field(default=None, min_length=1, max_length=founders_brain.MAX_QUESTION)
    answer: str | None = Field(default=None, min_length=1, max_length=founders_brain.MAX_ANSWER)
    topic: str | None = Field(default=None, max_length=founders_brain.MAX_TOPIC)
    owner_only: bool | None = None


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
        owns = await manages(auth, tenant)
        answered = await founders_brain.kept(auth.database, tenant, private=owns)
        own = await founders_brain.own(auth.database, tenant, private=owns)
        closed = [q.id for q in founders_brain.QUESTIONS if q.id in answered]
        closed = [question_id for question_id in closed if answered[question_id].owner_only]
        count = sum(1 for q in founders_brain.QUESTIONS if q.id in answered)
        aside = await founders_brain.skipped(auth.database, tenant)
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
            "own": [item(entry) for entry in own],
            "owner_only": closed,
            "counts": {
                "answered": count,
                "total": len(founders_brain.QUESTIONS),
                "own": len(own),
                "owner_only": len(closed) + sum(entry.owner_only for entry in own),
            },
        }

    async def editable(request: Request, auth: AuthenticatedTransaction, tenant: UUID) -> None:
        try:
            require_safe_origin(request, settings)
        except DomainError:
            raise HTTPException(403, "Send this from Sales XRay.", headers=PRIVATE) from None
        if not await founders_brain.enabled(auth.database, tenant):
            raise HTTPException(404, "Not found.", headers=PRIVATE)
        if not await manages(auth, tenant):
            raise HTTPException(
                403, "Only the owner or an admin teaches the brain.", headers=PRIVATE
            )

    async def news(auth: AuthenticatedTransaction, tenant: UUID, changed: str) -> None:
        """The team hears of a changed answer, never of an owner-only one."""
        await founders_brain_notice.note(
            auth.database, tenant, changed, auth.resolved.actor.person_id, datetime.now(UTC)
        )

    async def own_item(
        auth: AuthenticatedTransaction, tenant: UUID, own_id: str
    ) -> founders_brain.Own:
        for entry in await founders_brain.own(auth.database, tenant, private=True):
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
        try:
            changed = await founders_brain.save(
                auth.database, tenant, question_id, command.text, command.owner_only
            )
        except ValueError:
            raise HTTPException(422, "Write an answer.", headers=PRIVATE) from None
        if changed and question_id in await founders_brain.kept(auth.database, tenant):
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
        try:
            changed = await founders_brain.save_own(auth.database, tenant, own_id, **words)
        except ValueError:
            raise HTTPException(422, "Write a question and its answer.", headers=PRIVATE) from None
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
        return await keep(auth, tenant, uuid4().hex, command.model_dump())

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
        after = {**before, **command.model_dump(exclude_none=True)}
        if after == before:
            return item(entry)
        # Changed here, so a later import of the same file leaves it alone.
        kept = {"language": entry.language, "source": entry.source}
        return await keep(auth, tenant, own_id, {**after, **kept})

    @router.post("/own/{own_id}/archive")
    async def archive_own(
        own_id: str,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = scope(request, response, auth)
        await editable(request, auth, tenant)
        if not await founders_brain.archive_own(auth.database, tenant, own_id):
            raise HTTPException(404, "No such question.", headers=PRIVATE)
        return {"id": own_id, "archived": True}

    app.include_router(router)
