"""Private conversation API; never exposed through team/integration readers."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from ac_platform.ask_dipak import chat, library
from ac_platform.ask_dipak.chat_language import Choice
from ac_platform.ask_dipak.http import PRIVATE
from ac_platform.ask_dipak.models import AskDipakConversation as Conversation
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError


class Send(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    request_id: UUID
    text: str = Field(min_length=1, max_length=2000)
    language: Choice = "auto"
    suggestion_id: str | None = Field(default=None, max_length=32)
    after: str | None = Field(default=None, max_length=40)


class Rename(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=160)


def public(row: Conversation, *, messages: bool = True) -> dict[str, Any]:
    result: dict[str, Any] = {
        "id": str(row.id),
        "title": row.title,
        "created_at": row.created_at.isoformat(),
        "updated_at": row.updated_at.isoformat(),
    }
    if messages:
        result["messages"] = row.messages
    return result


def install_ask_dipak_chat_http(app: FastAPI, ctx: RouteContext) -> None:
    settings = ctx.settings
    read = Depends(getattr(ctx.require_actor, "read_only", ctx.require_actor), scope="function")
    write = Depends(ctx.require_actor, scope="function")
    router = APIRouter(
        prefix="/v1/sales-xray/ask-dipak/conversations", tags=["sales-xray-ask-dipak"]
    )

    def scope(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction,
        *,
        writing: bool = False,
    ) -> tuple[UUID, UUID]:
        response.headers.update(PRIVATE)
        if (
            request.url.hostname not in {settings.public_app_url.host, *settings.sales_xray_hosts}
            or request.query_params
        ):
            raise HTTPException(404, "Not found.", headers=PRIVATE)
        if writing:
            try:
                require_safe_origin(request, settings)
            except DomainError:
                raise HTTPException(403, "Send this from Ask Dipak.", headers=PRIVATE) from None
        actor = auth.resolved.actor
        if actor.tenant_id is None:
            raise HTTPException(409, "Open a workspace first.", headers=PRIVATE)
        return actor.tenant_id, actor.person_id

    async def owned(
        auth: AuthenticatedTransaction, thread: UUID, tenant: UUID, person: UUID
    ) -> Conversation:
        row = await auth.database.scalar(
            select(Conversation)
            .where(
                Conversation.id == thread,
                Conversation.tenant_id == tenant,
                Conversation.person_id == person,
            )
            .with_for_update()
        )
        if row is None:
            raise HTTPException(404, "No such conversation.", headers=PRIVATE)
        return row

    @router.get("")
    async def history(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth)
        rows = await auth.database.scalars(
            select(Conversation)
            .where(Conversation.tenant_id == tenant, Conversation.person_id == person)
            .order_by(Conversation.updated_at.desc(), Conversation.id.desc())
            .limit(100)
        )
        return {"conversations": [public(row, messages=False) for row in rows]}

    @router.get("/{thread}")
    async def resume(
        thread: UUID, request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth)
        # Read-only dependency cannot acquire row locks.
        row = await auth.database.scalar(
            select(Conversation).where(
                Conversation.id == thread,
                Conversation.tenant_id == tenant,
                Conversation.person_id == person,
            )
        )
        if row is None:
            raise HTTPException(404, "No such conversation.", headers=PRIVATE)
        return public(row)

    @router.post("/{thread}/messages")
    async def send(
        thread: UUID,
        command: Send,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        # Serialize creation as well as appends across devices, without global locks.
        await auth.database.scalar(select(Person.id).where(Person.id == person).with_for_update())
        row = await auth.database.get(Conversation, thread)
        if row is not None and (row.tenant_id != tenant or row.person_id != person):
            raise HTTPException(404, "No such conversation.", headers=PRIVATE)
        now = datetime.now(UTC)
        if row is None:
            row = Conversation(
                id=thread,
                tenant_id=tenant,
                person_id=person,
                title=command.text[:160],
                messages=[],
                created_at=now,
                updated_at=now,
            )
            auth.database.add(row)
        history = row.messages
        if any(m.get("request_id") == str(command.request_id) for m in history):
            return public(row)
        last = history[-1]["id"] if history else None
        if command.after != last:
            raise HTTPException(
                409,
                "This conversation changed. Resume it, then send again; your draft is kept.",
                headers=PRIVATE,
            )
        if len(history) >= 200:
            raise HTTPException(
                409,
                "This conversation is full. Start a new chat; this one stays in History.",
                headers=PRIVATE,
            )
        served = await library.served(auth.database)
        try:
            answer = chat.plan(
                command.text,
                served,
                history,
                choice=command.language,
                suggestion_id=command.suggestion_id,
            )
        except ValueError as error:
            raise HTTPException(409, str(error), headers=PRIVATE) from None
        if answer.pop("needs_ai", False):
            from ac_platform.provider_hub import features, mentor
            from ac_platform.provider_hub.adapters import Failure

            ids = answer.pop("retrieved")
            selected = None
            operations = settings.operations_tenant_id
            if operations is not None and not settings.external_side_effects_hold:
                selected = await auth.database.run_sync(
                    lambda db: features.latest(db, operations, settings.environment, "ask_dipak")
                )
            if selected is not None and selected.targets:
                try:
                    result = await asyncio.to_thread(
                        mentor.reply,
                        features.from_settings(settings),
                        tenant=tenant,
                        person=person,
                        question=f"Reply in {answer['language']}. {command.text}",
                        lessons={code: served.lessons[code] for code in ids},
                        version=served.version,
                        history=history,
                    )
                except Failure:
                    result = None
                if result:
                    answer.update(
                        text=result["answer"],
                        source="ai",
                        label=chat.AI_LABEL,
                        translated=False,
                        translation_unavailable=False,
                        lesson_ids=ids,
                    )
        row.messages = [
            *history,
            {
                "id": str(uuid4()),
                "role": "user",
                "text": command.text,
                "request_id": str(command.request_id),
                "created_at": now.isoformat(),
            },
            {"id": str(uuid4()), "role": "assistant", **answer, "created_at": now.isoformat()},
        ]
        row.updated_at = now
        await auth.database.flush()
        return public(row)

    @router.patch("/{thread}")
    async def rename(
        thread: UUID,
        command: Rename,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        row = await owned(auth, thread, tenant, person)
        row.title = command.title
        await auth.database.flush()
        return public(row)

    @router.delete("/{thread}")
    async def delete(
        thread: UUID, request: Request, response: Response, auth: AuthenticatedTransaction = write
    ) -> dict[str, bool]:
        tenant, person = scope(request, response, auth, writing=True)
        row = await owned(auth, thread, tenant, person)
        await auth.database.delete(row)
        await auth.database.flush()
        return {"deleted": True}

    app.include_router(router)
