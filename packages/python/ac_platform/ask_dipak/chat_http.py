"""Private conversation API; never exposed through team/integration readers."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import cast, select
from sqlalchemy.dialects.postgresql import JSONB

from ac_platform.ask_dipak import chat, chat_tools, library
from ac_platform.ask_dipak.chat_language import Choice, Language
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


class SaveAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    saved: bool


class Rename(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=160)


def rendered(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Recover a timed-out pending turn deterministically, without another dispatch."""
    if not messages or "_pending" not in messages[-1]:
        return messages
    pending = messages[-1]["_pending"]
    if datetime.now(UTC) < datetime.fromisoformat(pending["until"]):
        return messages
    user = {k: v for k, v in messages[-1].items() if k != "_pending"}
    return [*messages[:-1], user, pending["fallback"]]


def public(row: Conversation, *, messages: bool = True) -> dict[str, Any]:
    result: dict[str, Any] = {
        "id": str(row.id),
        "title": row.title,
        "created_at": row.created_at.isoformat(),
        "updated_at": row.updated_at.isoformat(),
        "saved_answers": sum(bool(m.get("saved")) for m in row.messages),
    }
    if messages:
        visible_messages = rendered(row.messages)
        result["pending"] = bool(visible_messages and "_pending" in visible_messages[-1])
        result["messages"] = [
            {k: v for k, v in message.items() if k != "_pending"} for message in visible_messages
        ]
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

    @router.get("/saved")
    async def saved_history(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth)
        rows = await auth.database.scalars(
            select(Conversation)
            .where(
                Conversation.tenant_id == tenant,
                Conversation.person_id == person,
                cast(Conversation.messages, JSONB).contains([{"role": "assistant", "saved": True}]),
            )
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

    @router.put("/{thread}/messages/{message}/saved")
    async def save_answer(
        thread: UUID,
        message: UUID,
        command: SaveAnswer,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        await auth.database.scalar(select(Person.id).where(Person.id == person).with_for_update())
        row = await owned(auth, thread, tenant, person)
        # A timed-out turn may have been recovered for display by GET. Persist that
        # same fallback before saving it, without dispatching the provider again.
        row.messages = rendered(row.messages)
        if not any(m["id"] == str(message) and m["role"] == "assistant" for m in row.messages):
            raise HTTPException(404, "No such answer.", headers=PRIVATE)
        # Keep the exact rendered answer and its provenance. Never regenerate on Save.
        row.messages = [
            {**m, "saved": command.saved} if m["id"] == str(message) else m for m in row.messages
        ]
        await auth.database.flush()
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
        history = rendered(row.messages)
        row.messages = history
        if any(m.get("request_id") == str(command.request_id) for m in history):
            return public(row)
        if history and "_pending" in history[-1]:
            raise HTTPException(
                409,
                "The previous answer is still being prepared. Resume this chat.",
                headers=PRIVATE,
            )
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
        # Whether Ask Dipak's AI route is on decides the planner, not only the fallback.
        selected: Any = None
        operations = settings.operations_tenant_id
        if operations is not None and not settings.external_side_effects_hold:
            from ac_platform.provider_hub import features

            selected = settings.ask_dipak_gemini_enabled or await auth.database.run_sync(
                lambda db: features.latest(db, operations, settings.environment, "ask_dipak")
            )
        ai_on = bool(selected and (selected is True or selected.targets))
        try:
            answer = chat.plan(
                command.text,
                served,
                history,
                choice=command.language,
                suggestion_id=command.suggestion_id,
                ai_first=ai_on,
            )
        except ValueError as error:
            raise HTTPException(409, str(error), headers=PRIVATE) from None
        needs_ai = answer.pop("needs_ai", False)
        ids = answer.pop("retrieved", [])
        user: dict[str, Any] = {
            "id": str(uuid4()),
            "role": "user",
            "text": command.text,
            "request_id": str(command.request_id),
            "created_at": now.isoformat(),
        }
        assistant = {
            "id": str(uuid4()),
            "role": "assistant",
            **answer,
            "created_at": now.isoformat(),
        }
        language: Language = answer["language"]
        question = f"Reply in {language}. {command.text}"
        practising = answer.get("practice", False)
        if practising:
            question = (
                f"Reply in {language}. Continue practice as a clearly labelled "
                "fictional buyer, one turn at a time. The seller's latest message is: "
                + command.text
            )
        tools, turn = None, None
        if needs_ai and not practising:
            turn = chat_tools.ToolTurn(chat.unquoted_intent(command.text), language)
            if ai_on or turn.grounding_required:
                tools = await chat_tools.ChatTools.open(auth, settings, request.url.hostname)
                if tools is not None:
                    await turn.prime(tools)

        def data_reply(text: str, *, generated: bool = False) -> None:
            assistant.pop("lesson_id", None)
            assistant.pop("related_lesson_id", None)
            assistant.update(
                text=text,
                source="ai",
                label="Dipak (AI) · Sales X-Ray" if generated else "Sales X-Ray",
                translated=False,
                translation_unavailable=False,
                suggestions=[],
                sales_xray_data=True,
            )

        if turn is not None and turn.grounding_required:
            # Even if the route, budget or report is unavailable, never
            # substitute a general lesson for a claimed fact about the app.
            data_reply(turn.fallback())

        from ac_platform.provider_hub import mentor
        from ac_platform.provider_hub.adapters import Failure

        kwargs: dict[str, Any] = dict(
            tenant=tenant,
            person=person,
            question=question,
            lessons={code: served.lessons[code] for code in ids},
            version=served.version,
            history=history,
        )
        cap_text = None
        if needs_ai and (turn is None or not turn.grounding_required):
            cap_text = (
                "Detailed AI answers are paused for today; here's Dipak's lesson\n\n"
                + chat.lesson_reply(ids[0], language, served, set())["text"]
            )
        ready = not (turn and (turn.blocked or turn.lead_total))
        runtime, prepared = None, None
        if needs_ai and ai_on and ready:
            try:
                runtime = mentor.runtime_for(settings)
                initial = (
                    turn.context(tools, final=turn.latest)
                    if turn is not None and tools is not None
                    else None
                )
                prepared = await auth.database.run_sync(
                    lambda db: mentor.prepare(runtime, db, **kwargs, sales_xray=initial)
                )
            except Failure as error:
                if error.code == "feature_daily_cap" and cap_text is not None:
                    assistant["text"] = cap_text
        row.messages = [*history, user, assistant]
        row.updated_at = now
        if prepared is None:
            if needs_ai and settings.operations_tenant_id is not None:
                from ac_platform.ai_spend.ask_dipak import record_notice

                await record_notice(
                    auth.database, settings.operations_tenant_id, settings.environment
                )
            await auth.database.flush()
            return public(row)
        # Commit the accepted turn before any model dispatch. Each later read
        # uses a fresh authenticated transaction, with no DB lock held over IO.
        user["_pending"] = {
            "until": (now + timedelta(seconds=240)).isoformat(),
            "fallback": dict(assistant),
        }
        role = auth.resolved.membership_role

        def same_scope(fresh: AuthenticatedTransaction) -> None:
            if (
                scope(request, response, fresh, writing=True) != (tenant, person)
                or fresh.resolved.membership_role != role
            ):
                raise HTTPException(404, "No such conversation.", headers=PRIVATE)

        def pending_turn(messages: list[dict[str, Any]] | None) -> bool:
            visible = rendered(messages or [])
            return bool(visible and visible[-1]["id"] == user["id"] and "_pending" in visible[-1])

        def fence(plan_and_request: Any) -> Any:
            (plan, authorize), provider_request = plan_and_request

            def still_owned(db: Any, source: Any, target: Any) -> Any:
                messages = db.scalar(
                    select(Conversation.messages).where(
                        Conversation.id == thread,
                        Conversation.tenant_id == tenant,
                        Conversation.person_id == person,
                    )
                )
                if not pending_turn(messages):
                    raise Failure("route_source_changed")
                return authorize(db, source, target)

            return (plan, still_owned), provider_request

        assert runtime is not None
        row.messages = [*history, user]
        await auth.database.flush()
        await auth.database.commit()
        result = None
        try:
            async with asyncio.timeout(205):
                for batch in range(chat_tools.MAX_BATCHES + 1):
                    draft = await asyncio.to_thread(
                        mentor.reply, runtime, **kwargs, prepared=fence(prepared)
                    )
                    if draft is None:
                        break
                    calls = chat_tools.tool_calls(draft["answer"]) if tools is not None else None
                    if calls is None:
                        result = draft["answer"]
                        break
                    assert turn is not None
                    if not calls or turn.latest or batch == chat_tools.MAX_BATCHES:
                        turn.failed = True
                        break
                    async with asynccontextmanager(ctx.require_actor)(request) as fresh:
                        same_scope(fresh)
                        pending = await owned(fresh, thread, tenant, person)
                        if not pending_turn(pending.messages):
                            break
                        next_tools = await chat_tools.ChatTools.open(
                            fresh, settings, request.url.hostname
                        )
                        if next_tools is None:
                            turn.failed = True
                            break
                        for call in calls:
                            observed = await next_tools.read(call, breakdown=turn.breakdown)
                            turn.record(call, observed)
                        next_context = turn.context(
                            next_tools, final=batch + 1 == chat_tools.MAX_BATCHES
                        )
                        prepared = await fresh.database.run_sync(
                            partial(mentor.prepare, runtime, **kwargs, sales_xray=next_context)
                        )
                    if prepared is None:
                        turn.failed = True
                        break
        except Failure as error:
            if error.code == "feature_daily_cap" and cap_text is not None:
                assistant["text"] = cap_text
        except TimeoutError:
            pass

        # Reauthenticate after network latency. A late reply cannot restore
        # a deleted conversation or persist data after the caller's role changed.
        async with asynccontextmanager(ctx.require_actor)(request) as fresh:
            same_scope(fresh)
            row = await owned(fresh, thread, tenant, person)
            current = rendered(row.messages)
            if not pending_turn(current):
                row.messages = current
                return public(row)
            if turn is not None and (turn.grounding_required or turn.results or turn.failed):
                text = turn.finish(result) if result else turn.fallback()
                data_reply(text, generated=bool(result and turn.grounded))
            elif result:
                assistant.update(
                    text=result,
                    source="ai",
                    label=chat.AI_LABEL,
                    translated=False,
                    translation_unavailable=False,
                    lesson_ids=ids,
                )
            user.pop("_pending", None)
            row.messages = [*current[:-1], user, assistant]
            row.updated_at = datetime.now(UTC)
            from ac_platform.ai_spend.ask_dipak import record_notice

            assert settings.operations_tenant_id is not None
            await record_notice(fresh.database, settings.operations_tenant_id, settings.environment)
            await fresh.database.flush()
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
