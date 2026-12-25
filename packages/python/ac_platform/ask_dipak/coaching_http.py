"""Ask Dipak's lessons and coaching loop over HTTP, for the signed-in person in the app (13 Nov
2026 meeting, section 5; owner via the orchestrator, 14 Nov 2026; migration 0155).

GET  /v1/sales-xray/ask-dipak/lessons?q=            search Dipak's 150 questions (keywords only)
GET  /v1/sales-xray/ask-dipak/lessons/{id}          a question and its lesson (null while none),
                                                    from the newest import (migration 0157),
                                                    with the library's version
GET  /v1/sales-xray/ask-dipak/videos                the lessons' approved videos, none while
                                                    the switch is off (videos.py; owner, 19 Nov
                                                    2026: off until Dipak and the owner approve)
GET  /v1/sales-xray/ask-dipak/videos/{file}         one of those videos' own files, in parts when
                                                    the player asks (an iPhone needs that)
GET  /v1/sales-xray/ask-dipak/how-to-improve?skills=&objections=
                                                    Dipak's questions for a report's weaknesses
GET  /v1/sales-xray/ask-dipak/growth                my ticked and active missions, with counts
PUT  /v1/sales-xray/ask-dipak/focus/{id}  {active}  make a ticked mission active (max 6) or drop it
GET  /v1/sales-xray/ask-dipak/calls                 my latest calls from leads, with what each
                                                    still waits on
GET  /v1/sales-xray/ask-dipak/calls/{call}/check    the after-call question for one of my calls
PUT  /v1/sales-xray/ask-dipak/calls/{call}/check  {answers: [{question_id, done}]}
GET  /v1/sales-xray/ask-dipak/team                  per seller, per mission, the calls it was
                                                    done on (owner, admin, manager, viewer)

{call} is the lead's call event ID (right after a call from a lead) or the analysed call's ID.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Path, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ac_platform.ask_dipak import (
    catalogue,
    coaching,
    how_to_improve,
    library,
    store,
    team,
    videos,
)
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.kernel.errors import DomainError

PRIVATE = {"Cache-Control": "private, no-store"}
# A video's file never changes under its name, but it is for signed-in people only and can be
# switched off: the person's own phone may keep it for an hour, nothing in between may.
VIDEO_HEADERS = {
    "Cache-Control": "private, max-age=3600",
    "Vary": "Cookie",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
}
QUESTION = r"^([A-Z]{2}[0-9]{2}|NEW-[0-9]{3})$"
KEYS = r"^[a-z_,]{0,400}$"


class MentorQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=2000)
    lesson_id: str | None = Field(default=None, pattern=QUESTION, max_length=16)


class FocusChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    active: bool


class MissionAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question_id: str = Field(pattern=QUESTION)
    done: bool | None = None
    answer: Literal["yes", "partly", "not_yet", "no_opportunity"] | None = None

    @model_validator(mode="after")
    def compatible_answer(self) -> MissionAnswer:
        if self.done is None and self.answer is None:
            raise ValueError("Choose a practice answer")
        if (
            self.answer is not None
            and self.done is not None
            and self.done != (self.answer == "yes")
        ):
            raise ValueError("Practice answer and done disagree")
        return self


class CallAnswers(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answers: list[MissionAnswer] = Field(min_length=1, max_length=coaching.MAX_ACTIVE * 2)


def _keys(value: str | None) -> list[str]:
    return [key for key in (value or "").split(",") if key]


def refusal(error: Exception) -> HTTPException:
    """The coaching loop's refusals, in words the app can show."""
    if isinstance(error, store.UnknownQuestion):
        return HTTPException(404, "No such question.", headers=PRIVATE)
    if isinstance(error, store.NoMission):
        return HTTPException(422, "This question has no Next-call mission yet.", headers=PRIVATE)
    if isinstance(error, coaching.NotTicked):
        return HTTPException(422, "Tick this lesson's Next-call mission first.", headers=PRIVATE)
    if isinstance(error, coaching.TooManyActive):
        return HTTPException(
            409,
            f"{coaching.MAX_ACTIVE} missions are already active; drop one first.",
            headers=PRIVATE,
        )
    if isinstance(error, coaching.NotAsked):
        return HTTPException(
            422, "That mission isn't active, so this call wasn't asked about it.", headers=PRIVATE
        )
    raise error


def install_ask_dipak_coaching_http(app: FastAPI, ctx: RouteContext) -> None:
    settings = ctx.settings
    dependency = Depends(ctx.require_actor, scope="function")
    read_dependency = Depends(
        getattr(ctx.require_actor, "read_only", ctx.require_actor), scope="function"
    )
    router = APIRouter(prefix="/v1/sales-xray/ask-dipak", tags=["sales-xray-ask-dipak"])

    def on_app_host(request: Request, *, query: frozenset[str] = frozenset()) -> None:
        hosts = {settings.public_app_url.host}
        hosts.update(settings.sales_xray_hosts)
        if request.url.hostname not in hosts or set(request.query_params) - query:
            raise HTTPException(404, "Not found.", headers=PRIVATE)

    def writer(request: Request) -> None:
        on_app_host(request)
        try:
            require_safe_origin(request, settings)
        except DomainError:
            raise HTTPException(403, "Send this from Ask Dipak.", headers=PRIVATE) from None

    def workspace(auth: AuthenticatedTransaction) -> UUID:
        tenant_id = auth.resolved.actor.tenant_id
        if tenant_id is None:
            raise HTTPException(409, "Open a workspace first.", headers=PRIVATE)
        return tenant_id

    @router.get("/mentor")
    async def mentor_status(
        request: Request, response: Response, auth: AuthenticatedTransaction = read_dependency
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        from ac_platform.provider_hub import features

        operations = settings.operations_tenant_id
        if operations is None or settings.external_side_effects_hold:
            return {"enabled": False}
        selected = await auth.database.run_sync(
            lambda db: features.latest(db, operations, settings.environment, "ask_dipak")
        )
        return {"enabled": selected is not None and bool(selected.targets)}

    @router.post("/mentor")
    async def mentor_reply(
        command: MentorQuestion,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        writer(request)
        operations = settings.operations_tenant_id
        if settings.external_side_effects_hold or operations is None:
            return {"enabled": False}
        import asyncio

        from ac_platform.provider_hub import features, mentor
        from ac_platform.provider_hub.adapters import Failure

        selected = await auth.database.run_sync(
            lambda db: features.latest(db, operations, settings.environment, "ask_dipak")
        )
        if selected is None or not selected.targets:
            return {"enabled": False}
        served = await library.served(auth.database)
        ids = (
            [command.lesson_id]
            if command.lesson_id
            else [q.id for q in catalogue.search(command.question)[:3]]
        )
        lessons = {code: served.lessons[code] for code in ids if code in served.lessons}
        if not lessons:
            return {"enabled": True, "answer": None, "draft": False, "lesson_ids": []}
        actor = auth.resolved.actor
        runtime = await auth.database.run_sync(
            lambda db: mentor.choose(settings, db, question=command.question)
        )
        if runtime is None:
            return {"enabled": True, "answer": None, "draft": False, "lesson_ids": []}
        try:
            result = await asyncio.to_thread(
                mentor.reply,
                runtime,
                tenant=workspace(auth),
                person=actor.person_id,
                question=command.question,
                lessons=lessons,
                version=served.version,
            )
        except Failure:
            raise HTTPException(
                503,
                "The AI draft is unavailable. You can still open the approved lesson.",
                headers=PRIVATE,
            ) from None
        return {"enabled": result is not None, **(result or {})}

    @router.get("/lessons")
    async def lessons(
        request: Request,
        response: Response,
        q: str = Query(default="", max_length=200),
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request, query=frozenset({"q"}))
        return {"questions": [item.public() for item in catalogue.search(q)]}

    @router.get("/lessons/{question_id}")
    async def lesson(
        request: Request,
        response: Response,
        question_id: str = Path(pattern=QUESTION, max_length=16),
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        found = catalogue.question(question_id)
        if found is None:
            raise HTTPException(404, "No such question.", headers=PRIVATE)
        served = await library.served(auth.database)
        return {
            "version": served.version,
            "question": found.public(),
            "lesson": catalogue.lesson(question_id, served.lessons),
        }

    @router.get("/videos")
    async def lesson_videos(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        return {"videos": await videos.served(auth.database)}

    @router.get("/videos/{name}")
    async def lesson_video_file(
        request: Request,
        name: str = Path(pattern=videos.FILE_NAME, max_length=68),
        auth: AuthenticatedTransaction = read_dependency,
    ) -> FileResponse:
        on_app_host(request)
        path = None
        if videos.is_served(await videos.served(auth.database), name):
            path = videos.VideoFiles(settings.sales_xray_storage_root).find(name)
        if path is None:
            raise HTTPException(404, "No such video.", headers=PRIVATE)
        # FileResponse answers byte ranges; the database work is over before it streams.
        return FileResponse(
            path, media_type=videos.FILE_TYPES[name.rsplit(".", 1)[1]], headers=VIDEO_HEADERS
        )

    @router.get("/how-to-improve")
    async def improve(
        request: Request,
        response: Response,
        skills: str = Query(default="", pattern=KEYS),
        objections: str = Query(default="", pattern=KEYS),
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request, query=frozenset({"skills", "objections"}))
        return {
            "skills": _keys(skills),
            "objections": _keys(objections),
            "questions": how_to_improve.questions_for(_keys(skills), _keys(objections)),
        }

    @router.get("/growth")
    async def growth(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        return await coaching.my_growth(auth.database, person_id=auth.resolved.actor.person_id)

    @router.put("/focus/{question_id}")
    async def focus(
        command: FocusChange,
        request: Request,
        response: Response,
        question_id: str = Path(pattern=QUESTION, max_length=16),
        auth: AuthenticatedTransaction = dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        writer(request)
        actor = auth.resolved.actor
        try:
            await coaching.set_active(
                auth.database,
                person_id=actor.person_id,
                tenant_id=actor.tenant_id,
                question_id=question_id,
                on=command.active,
                now=datetime.now(UTC),
            )
        except (store.UnknownQuestion, store.NoMission, ValueError) as error:
            raise refusal(error) from None
        return await coaching.my_growth(auth.database, person_id=actor.person_id)

    @router.get("/calls")
    async def calls(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        actor = auth.resolved.actor
        return {
            "active": [
                coaching.mission_public(code)
                for code in await coaching.active_missions(auth.database, actor.person_id)
            ],
            "calls": await coaching.recent_calls(
                auth.database, person_id=actor.person_id, tenant_id=workspace(auth)
            ),
        }

    async def mine(auth: AuthenticatedTransaction, call_id: UUID) -> coaching.CallRef:
        call = await coaching.resolve_call(
            auth.database,
            person_id=auth.resolved.actor.person_id,
            tenant_id=workspace(auth),
            call_id=call_id,
        )
        if call is None:
            raise HTTPException(404, "No such call of yours here.", headers=PRIVATE)
        return call

    @router.get("/calls/{call_id}/check")
    async def check(
        call_id: UUID,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        call = await mine(auth, call_id)
        return await coaching.call_check(
            auth.database, person_id=auth.resolved.actor.person_id, call=call
        )

    @router.put("/calls/{call_id}/check")
    async def answer(
        call_id: UUID,
        command: CallAnswers,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        writer(request)
        call = await mine(auth, call_id)
        try:
            return await coaching.record_answers(
                auth.database,
                person_id=auth.resolved.actor.person_id,
                call=call,
                answers=[
                    (item.question_id, item.answer if item.answer is not None else bool(item.done))
                    for item in command.answers
                ],
                now=datetime.now(UTC),
            )
        except (store.UnknownQuestion, store.NoMission, ValueError) as error:
            raise refusal(error) from None

    @router.get("/team")
    async def team_read(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        tenant_id = workspace(auth)
        try:
            return await team.team_counts(
                auth.database, tenant_id=tenant_id, viewer_id=auth.resolved.actor.person_id
            )
        except team.NotTeamViewer:
            raise HTTPException(
                403, "Only owners, admins and managers see the team's missions.", headers=PRIVATE
            ) from None

    app.include_router(router)


__all__ = ["CallAnswers", "FocusChange", "install_ask_dipak_coaching_http", "refusal"]
