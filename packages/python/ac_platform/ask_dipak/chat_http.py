"""Private conversation API; never exposed through team/integration readers."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from time import perf_counter
from typing import Any, get_args
from uuid import UUID, uuid4

import structlog
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import cast, select
from sqlalchemy.dialects.postgresql import JSONB

from ac_platform.ask_dipak import (
    buyers,
    chat,
    founders_brain,
    founders_brain_asks,
    library,
    role_play,
)
from ac_platform.ask_dipak.chat_language import Choice, Language
from ac_platform.ask_dipak.http import PRIVATE
from ac_platform.ask_dipak.models import AskDipakConversation as Conversation
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError

log = structlog.get_logger()
EVENT_STREAM = "text/event-stream"


class Send(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    request_id: UUID
    text: str = Field(min_length=1, max_length=2000)
    language: Choice = "auto"
    suggestion_id: str | None = Field(default=None, max_length=32)
    after: str | None = Field(default=None, max_length=40)
    # "More from Dipak" under a founder's answer: the question it answered goes to Dipak
    # in full, as any question did.
    more: bool = False


def answered_by_founder(history: list[dict[str, Any]]) -> str | None:
    """The question the chat's latest reply answered with the founder's own words."""
    for at in range(len(history) - 1, -1, -1):
        turn = history[at]
        if turn.get("role") == "user":
            reply = history[at + 1] if at + 1 < len(history) else {}
            return str(turn["text"]) if reply.get("source") == "founder" else None
    return None


def asks_for_lesson(text: str, answer: dict[str, Any], served: library.Served) -> bool:
    """Whether the message is the answered lesson's own title (or code), in any language it
    is written in: that person wants the lesson."""
    code = answer.get("lesson_id")
    if not isinstance(code, str) or code not in served.lessons:
        return False
    titles = {code, str(served.lessons[code].get("title", ""))}
    titles |= {chat.label(code, language, served.lessons) for language in get_args(Language)}
    return chat.normalize(text) in {chat.normalize(title) for title in titles}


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
    return [*messages[:-1], user, *pending.get("before", []), pending["fallback"]]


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
            {
                **{k: v for k, v in message.items() if not k.startswith("_")},
                # Of a company's own buyer only who it is, in talks kept before too.
                **buyers.seen(message),
            }
            for message in visible_messages
        ]
    return result


def milliseconds(seconds: float) -> float:
    return round(seconds * 1000, 2)


def event(frame: dict[str, Any]) -> str:
    return "data: " + json.dumps(frame, ensure_ascii=False) + "\n\n"


async def stream_answer(
    complete: Callable[[Callable[[str], None]], Awaitable[dict[str, Any]]],
    can_show_preview: Callable[[], Awaitable[bool]],
    active_turns: set[asyncio.Task[dict[str, Any]]],
    started: float,
) -> AsyncIterator[str]:
    loop = asyncio.get_running_loop()
    preview: asyncio.Future[str] = loop.create_future()

    def accept_preview(text: str) -> None:
        if not preview.done():
            preview.set_result(text)

    def forward_preview(text: str) -> None:
        loop.call_soon_threadsafe(accept_preview, text)

    async def finish() -> dict[str, Any]:
        return await complete(forward_preview)

    def forget(turn: asyncio.Task[dict[str, Any]]) -> None:
        active_turns.discard(turn)
        if not turn.cancelled():
            # Retrieve any exception even if the phone has already disconnected.
            turn.exception()

    turn = asyncio.create_task(finish())
    active_turns.add(turn)
    turn.add_done_callback(forget)
    try:
        await asyncio.wait((preview, turn), return_when=asyncio.FIRST_COMPLETED)
        if preview.done() and not turn.done():
            try:
                allowed = await can_show_preview()
            except HTTPException:
                allowed = False
            if allowed and not turn.done():
                log.info(
                    "ask_dipak_preview_timing",
                    first_preview_ms=milliseconds(perf_counter() - started),
                )
                yield event({"type": "preview", "text": preview.result()})
        final = await asyncio.shield(turn)
        yield event({"type": "final", "conversation": final})
    except HTTPException as error:
        yield event({"type": "error", "status": error.status_code, "detail": error.detail})
    except Exception:
        log.warning("ask_dipak_stream_failed")
        yield event({"type": "error", "status": 500})
    finally:
        preview.cancel()


def install_ask_dipak_chat_http(app: FastAPI, ctx: RouteContext) -> None:
    settings = ctx.settings
    read = Depends(getattr(ctx.require_actor, "read_only", ctx.require_actor), scope="function")
    write = Depends(ctx.require_actor, scope="function")
    active_turns: set[asyncio.Task[dict[str, Any]]] = set()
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

    async def closed_answers(auth: AuthenticatedTransaction, messages: Any) -> set[str]:
        """Which of the founder's answers are owner-only now, or had their last day; asked
        only where one stands."""
        tenant = auth.resolved.actor.tenant_id
        if tenant is None or not any(m.get("source") == "founder" for m in messages):
            return set()
        return await founders_brain.private_ids(
            auth.database, tenant
        ) | await founders_brain.ended_ids(auth.database, tenant)

    async def with_asks(
        auth: AuthenticatedTransaction, row: Conversation, messages: list[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        """What was asked of the founder from this chat, as it stands now, under the reply it
        was asked from (founders_brain_asks). Read here and never kept with the messages: the
        answer goes to nobody else and to no AI."""
        marks = {"ask_founder", "founder_ask"}
        if not any(marks & message.keys() for message in messages):
            return messages
        on = await founders_brain.enabled(auth.database, row.tenant_id)
        wanted = {str(m["founder_ask"]) for m in messages if m.get("founder_ask")} if on else set()
        asked = (
            await founders_brain_asks.in_chat(auth.database, row.tenant_id, row.person_id, wanted)
            if wanted
            else {}
        )
        return [
            {
                **{key: value for key, value in message.items() if key not in marks},
                **(
                    {"founder_asked": asked[str(message.get("founder_ask"))]}
                    if message.get("founder_ask") in asked
                    else {"ask_founder": True}
                    if on and message.get("ask_founder")
                    else {}
                ),
            }
            for message in messages
        ]

    async def shown(auth: AuthenticatedTransaction, row: Conversation) -> dict[str, Any]:
        """The chat as this person may read it now: an answer that is the owner's alone is
        not in it for anyone else, even where it was open, or they an admin, when asked."""
        result = public(row)
        messages = result["messages"]
        closed = await closed_answers(auth, messages)
        if any(founders_brain.is_private(m, closed) for m in messages) and not (
            await founders_brain.sees_private(auth.database, row.tenant_id, row.person_id)
        ):
            result["messages"] = founders_brain.without_private(messages, closed)
        result["messages"] = await with_asks(auth, row, result["messages"])
        return result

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
        return await shown(auth, row)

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
        return await shown(auth, row)

    async def begin_turn() -> float:
        return perf_counter()

    @router.post("/{thread}/messages", response_model=None)
    async def send(
        thread: UUID,
        command: Send,
        request: Request,
        response: Response,
        started: float = Depends(begin_turn),
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any] | StreamingResponse:
        authorized = perf_counter()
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
            return await shown(auth, row)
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
        context_started = perf_counter()
        served = await library.served(auth.database)
        library_finished = perf_counter()
        # Whether Ask Dipak's AI route is on decides the planner, not only the fallback.
        selected: Any = None
        operations = settings.operations_tenant_id
        if operations is not None and not settings.external_side_effects_hold:
            from ac_platform.provider_hub import features

            selected = settings.ask_dipak_gemini_enabled or await auth.database.run_sync(
                lambda db: features.latest(db, operations, settings.environment, "ask_dipak")
            )
        ai_on = bool(selected and (selected is True or selected.targets))
        asked = command.text
        if command.more:
            original = answered_by_founder(history)
            if original is None:
                raise HTTPException(
                    409, "That answer is no longer the latest one.", headers=PRIVATE
                )
            asked = original
        try:
            answer = chat.plan(
                asked,
                served,
                history,
                choice=command.language,
                suggestion_id=command.suggestion_id,
                ai_first=ai_on,
            )
        except ValueError as error:
            raise HTTPException(409, str(error), headers=PRIVATE) from None
        retrieval_finished = perf_counter()
        needs_ai = answer.pop("needs_ai", False)
        about = answer.pop("about", answer.get("lesson_id") or answer.get("related_lesson_id"))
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
        # A buyer of the company's own (buyers.py) plays by their card. While the AI can't, the
        # reply says so plainly, and never in the buyer's name.
        card = (
            await buyers.playing(auth.database, tenant, history, command.text)
            if answer.get("practice")
            else None
        )
        if card is not None:
            assistant = {
                "id": assistant["id"],
                "role": "assistant",
                "text": buyers.NO_REPLY if ai_on else buyers.OFF,
                "source": "diagnosis",
                "language": answer["language"],
                "version": served.version,
                "practice": True,
                "suggestions": [],
                buyers.KEPT: card,
                "created_at": now.isoformat(),
            }
        # Founders Brain (founders_brain.py): with the workspace's brain on and an answer
        # to this very question, that answer is the reply. Under it stands Dipak's tip in
        # his lesson's own words; no second full answer is written, so the two never
        # disagree. An answer that only touches on the question is a note above Dipak's own
        # full answer. A practice turn stays the buyer's, a lesson picked or named by its
        # title is that lesson, and "More from Dipak" asks him as before.
        his_own = bool(
            command.more
            or command.suggestion_id
            or answer.get("practice")
            or asks_for_lesson(asked, answer, served)
        )
        teaches = not his_own and await founders_brain.sees_private(auth.database, tenant, person)
        found = (
            None
            if his_own
            else await founders_brain.answer_for(auth.database, tenant, asked, private=teaches)
        )
        if (
            not his_own
            and not teaches
            and not (found and found["alone"])
            and founders_brain_asks.worth_asking(command.text)
            and await founders_brain.enabled(auth.database, tenant)
        ):
            # The founder hasn't answered this one: the seller may ask, from under the reply.
            assistant["ask_founder"] = True
        language = answer["language"]
        founder = (
            [founders_brain.founder_message(found, now.isoformat(), language)] if found else []
        )
        before = founder if found and not found["alone"] else []
        replies = [*before, assistant]
        if found and found["alone"]:
            needs_ai = False
            replies = founder
            # No tip where the library has nothing about the question.
            if about in served.lessons:
                read = {turn["lesson_id"] for turn in history if turn.get("lesson_id")}
                tip = founders_brain.tip_text(
                    found["question_id"], chat.quick_answer(about, language, served)
                )
                replies.append(
                    {
                        "id": str(uuid4()),
                        "role": "assistant",
                        **chat.tip_reply(about, language, served, read, tip),
                        # Prices and what is sold: his lesson's words are not quoted.
                        **(
                            {}
                            if tip
                            else {
                                "text": founders_brain.GO_BY_FOUNDER[language],
                                # The web of today shows only the way to the lesson.
                                "way_only": True,
                                "translated": False,
                                "translation_reviewed": None,
                            }
                        ),
                        "created_at": now.isoformat(),
                    }
                )
        question = f"Reply in {answer['language']}. {asked}"
        # An owner-only answer never leaves for an AI provider, not even in the owner's chat.
        closed = await closed_answers(auth, history)
        away = founders_brain.private_places(history, closed)
        told = [m for at, m in enumerate(history) if at not in away]
        if command.more and len(told) == len(history):
            question += (
                " The company's own answer stands above in this chat: add what helps beyond "
                "it, and never contradict it."
            )
        if answer.get("practice"):
            question = (
                f"Reply in {answer['language']}. Continue practice as a clearly labelled "
                "fictional buyer, one turn at a time. The seller's latest message is: "
                + command.text
            )
        if card is not None:
            question = buyers.question_for(
                card,
                answer["language"],
                command.text,
                first=chat.practice_requested(command.text),
            )
        runtime, prepared = None, None
        if needs_ai:
            from ac_platform.provider_hub import mentor
            from ac_platform.provider_hub.adapters import Failure

            if ai_on:
                try:
                    chosen = runtime = await auth.database.run_sync(
                        lambda db: mentor.choose(settings, db, question=question, history=history)
                    )
                    if chosen is not None:
                        prepared = await auth.database.run_sync(
                            lambda db: mentor.prepare(
                                chosen,
                                db,
                                tenant=tenant,
                                person=person,
                                question=question,
                                lessons={code: served.lessons[code] for code in ids},
                                version=served.version,
                                history=told,
                            )
                        )
                except Failure as error:
                    if error.code == "feature_daily_cap" and card is not None:
                        assistant["text"] = buyers.FULL
                    elif error.code == "feature_daily_cap":
                        assistant["text"] = (
                            "Detailed AI answers are paused for today; "
                            "here's Dipak's lesson\n\n"
                            + chat.lesson_reply(ids[0], answer["language"], served, set())["text"]
                        )
        row.messages = [*history, user, *replies]
        row.updated_at = now
        if prepared is None:
            if needs_ai and settings.operations_tenant_id is not None:
                from ac_platform.ai_spend.ask_dipak import record_notice

                await record_notice(
                    auth.database, settings.operations_tenant_id, settings.environment
                )
            await auth.database.flush()
            log.info(
                "ask_dipak_turn_timing",
                outcome="stored_reply",
                auth_dependency_ms=milliseconds(authorized - started),
                pre_context_ms=milliseconds(context_started - authorized),
                library_ms=milliseconds(library_finished - context_started),
                retrieval_ms=milliseconds(retrieval_finished - library_finished),
                total_ms=milliseconds(perf_counter() - started),
            )
            return await shown(auth, row)
        # Persist acceptance + deterministic recovery before provider work. The auth
        # dependency owns a begin() block: after commit it must never be reused.
        user["_pending"] = {
            "until": (now + timedelta(seconds=240)).isoformat(),
            "fallback": assistant,
            **({"before": before} if before else {}),
        }
        assert runtime is not None
        (plan, authorize), provider_request = prepared

        def still_owned(db: Any, source: Any, target: Any) -> Any:
            # The committed accepted turn is the dispatch fence. A deletion or
            # recovery before dispatch refuses before opening the identity.
            messages = db.scalar(
                select(Conversation.messages).where(
                    Conversation.id == thread,
                    Conversation.tenant_id == tenant,
                    Conversation.person_id == person,
                )
            )
            if (
                not messages
                or messages[-1].get("id") != user["id"]
                or "_pending" not in messages[-1]
                or "_pending" not in rendered(messages)[-1]
            ):
                raise Failure("route_source_changed")
            return authorize(db, source, target)

        prepared = (plan, still_owned), provider_request
        row.messages = [*history, user]
        await auth.database.flush()
        await auth.database.commit()
        accepted_id = user["id"]
        provider_runtime = runtime

        async def complete(preview: Callable[[str], None] | None = None) -> dict[str, Any]:
            provider_started = perf_counter()
            result = None
            try:
                result = await asyncio.to_thread(
                    mentor.reply,
                    provider_runtime,
                    tenant=tenant,
                    person=person,
                    question=question,
                    lessons={code: served.lessons[code] for code in ids},
                    version=served.version,
                    history=told,
                    prepared=prepared,
                    **({"preview": preview} if preview is not None else {}),
                )
            except Failure as error:
                if error.code == "feature_daily_cap" and card is not None:
                    assistant["text"] = buyers.FULL
                elif error.code == "feature_daily_cap":
                    assistant["text"] = (
                        "Detailed AI answers are paused for today; here's Dipak's lesson\n\n"
                        + chat.lesson_reply(ids[0], answer["language"], served, set())["text"]
                    )
            provider_finished = perf_counter()
            # Reauthenticate after network latency; deletion/logout/workspace removal
            # cannot be undone by a late provider response. Never recreate the row.
            async with asynccontextmanager(ctx.require_actor)(request) as fresh:
                if scope(request, Response(), fresh, writing=True) != (tenant, person):
                    raise HTTPException(404, "No such conversation.", headers=PRIVATE)
                row = await owned(fresh, thread, tenant, person)
                current = rendered(row.messages)
                if (
                    not current
                    or current[-1].get("id") != user["id"]
                    or "_pending" not in current[-1]
                ):
                    row.messages = current
                    return await shown(fresh, row)
                if result:
                    reply = result["answer"]
                    if card is not None:
                        here = await buyers.known(fresh.database, tenant)
                        reply = await asyncio.to_thread(
                            buyers.shown,
                            role_play.blocks_free(reply),
                            language,
                            here,
                            history,
                            command.text,
                            card,
                        )
                    assistant.update(
                        text=reply,
                        source="ai",
                        label=chat.AI_LABEL,
                        translated=False,
                        translation_unavailable=False,
                        lesson_ids=ids,
                    )
                user.pop("_pending", None)
                row.messages = [*current[:-1], user, *before, assistant]
                row.updated_at = datetime.now(UTC)
                from ac_platform.ai_spend.ask_dipak import record_notice

                assert settings.operations_tenant_id is not None
                await record_notice(
                    fresh.database, settings.operations_tenant_id, settings.environment
                )
                await fresh.database.flush()
                final = await shown(fresh, row)
            log.info(
                "ask_dipak_turn_timing",
                outcome="ai" if result else "fallback",
                auth_dependency_ms=milliseconds(authorized - started),
                pre_context_ms=milliseconds(context_started - authorized),
                library_ms=milliseconds(library_finished - context_started),
                retrieval_ms=milliseconds(retrieval_finished - library_finished),
                pre_provider_ms=milliseconds(provider_started - started),
                provider_ms=milliseconds(provider_finished - provider_started),
                total_ms=milliseconds(perf_counter() - started),
            )
            return final

        # A company's buyer is read whole before anything of the reply is shown.
        if (
            card is not None
            or not settings.ask_dipak_gemini_enabled
            or request.headers.get("accept") != EVENT_STREAM
        ):
            return await complete()

        async def can_show_preview() -> bool:
            dependency = getattr(ctx.require_actor, "read_only", ctx.require_actor)
            async with asynccontextmanager(dependency)(request) as fresh:
                # Read the current ownership and pending fence again just before delivery.
                # The response has already started. Never mutate its headers here.
                if scope(request, Response(), fresh, writing=True) != (tenant, person):
                    return False
                messages = await fresh.database.scalar(
                    select(Conversation.messages).where(
                        Conversation.id == thread,
                        Conversation.tenant_id == tenant,
                        Conversation.person_id == person,
                    )
                )
                current = rendered(messages or [])
                return bool(
                    current and current[-1].get("id") == accepted_id and "_pending" in current[-1]
                )

        return StreamingResponse(
            stream_answer(complete, can_show_preview, active_turns, started),
            media_type=EVENT_STREAM,
            headers={"Cache-Control": "private, no-store, no-transform", "Vary": "Accept"},
        )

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
        return await shown(auth, row)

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
