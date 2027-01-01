"""Practice over HTTP: the weekly test, a role play's score, and training for a team.

GET  /v1/sales-xray/ask-dipak/practice                  my own: what waits, my test, my buyers
GET  /v1/sales-xray/ask-dipak/practice/test             this week's test (null before a start)
POST /v1/sales-xray/ask-dipak/practice/test             start it, or go on with it
POST /v1/sales-xray/ask-dipak/practice/test/answers     {lesson_id, choice}: marked at once
POST /v1/sales-xray/ask-dipak/practice/role-play/{chat} how this role play went
POST /v1/sales-xray/ask-dipak/practice/given/{task}/done   {command_id}
POST /v1/sales-xray/ask-dipak/practice/given/{task}/take-back   {command_id} (managers)
GET  /v1/sales-xray/ask-dipak/practice/team             who practises what, who needs help
GET  /v1/sales-xray/ask-dipak/practice/team/{person}    one person
POST /v1/sales-xray/ask-dipak/practice/give             {person_id, lesson_id, day, command_id}

Whether a pinned lesson was heard in real calls is /v1/me/coaching/heard (coaching/http.py),
where a person's finished reports are read.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from ac_platform.ask_dipak import buyers, practice_store, role_play, team, training, weekly_test
from ac_platform.ask_dipak.chat_http import rendered
from ac_platform.ask_dipak.coaching_http import PRIVATE, QUESTION
from ac_platform.ask_dipak.models import AskDipakConversation as Conversation
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk.errors import DeskError

log = structlog.get_logger()

#: Scores a person may ask for in a day: each one is a question to the AI.
SCORES_A_DAY: Final = 6
#: Times the AI may be asked about the very same talk: each one costs, with or without a score.
TRIES: Final = 3
#: A score that did not come back in this time may be asked for again.
MARKING: Final = timedelta(seconds=120)


class TestAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lesson_id: str = Field(pattern=QUESTION)
    choice: Literal["a", "b", "c"]


class Give(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person_id: UUID
    lesson_id: str = Field(pattern=QUESTION)
    day: date
    command_id: UUID


class Once(BaseModel):
    model_config = ConfigDict(extra="forbid")

    command_id: UUID


def install_ask_dipak_practice_http(app: FastAPI, ctx: RouteContext) -> None:
    settings = ctx.settings
    write = Depends(ctx.require_actor, scope="function")
    read = Depends(getattr(ctx.require_actor, "read_only", ctx.require_actor), scope="function")
    router = APIRouter(prefix="/v1/sales-xray/ask-dipak/practice", tags=["sales-xray-ask-dipak"])

    def scope(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction,
        *,
        writing: bool = False,
    ) -> tuple[UUID, UUID]:
        response.headers.update(PRIVATE)
        hosts = {settings.public_app_url.host, *settings.sales_xray_hosts}
        if request.url.hostname not in hosts or request.query_params:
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

    async def seller(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction,
        *,
        writing: bool = False,
    ) -> tuple[UUID, UUID]:
        tenant, person = scope(request, response, auth, writing=writing)
        if not await training.practises(auth.database, tenant_id=tenant, person_id=person):
            raise HTTPException(403, "Practice is for people who sell.", headers=PRIVATE)
        return tenant, person

    @asynccontextmanager
    async def desk(
        auth: AuthenticatedTransaction, tenant: UUID, person: UUID
    ) -> AsyncIterator[Any]:
        """The desk as this person, for a task; its refusals in its own words."""
        from ac_platform.lead_desk.store import LeadDesk, Viewer, person_name

        role = await team.role_in(auth.database, tenant_id=tenant, person_id=person)
        if role is None:
            raise HTTPException(403, "Open a workspace first.", headers=PRIVATE)
        who = await auth.database.get(Person, person)
        try:
            yield LeadDesk(auth.database, Viewer(person, tenant, role, person_name(who)))
        except (DeskError, training.CannotGive) as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None

    async def ai_on(auth: AuthenticatedTransaction) -> bool:
        """Whether a role play can be played and marked here now: the switch of Ask Dipak's
        AI, on one that may read a talk with a buyer in it."""
        if settings.operations_tenant_id is None or settings.external_side_effects_hold:
            return False
        from ac_platform.provider_hub import mentor
        from ac_platform.provider_hub.adapters import Failure

        try:
            return (
                await auth.database.run_sync(lambda db: mentor.choose_for_task(settings, db))
                is not None
            )
        except Failure:
            return False

    @router.get("")
    async def mine(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, person = await seller(request, response, auth)
        return {
            **await training.mine(
                auth.database, tenant_id=tenant, person_id=person, now=datetime.now(UTC)
            ),
            "role_play_on": await ai_on(auth),
            "turns_needed": role_play.TURNS,
            "buyers": [
                # The company's own first (buyers.py); none until an approver said yes to one.
                *(
                    {
                        "id": f"own:{one.id}",
                        "name": one.name,
                        "line": one.line,
                        "ask": one.ask,
                        "lesson_id": buyers.LESSON,
                        "own": True,
                    }
                    for one in await buyers.cards(auth.database, tenant)
                ),
                *(
                    {
                        "id": buyer.id,
                        "name": buyer.name,
                        "line": buyer.line,
                        "ask": buyer.ask,
                        "lesson_id": buyer.lesson_id,
                    }
                    for buyer in role_play.BUYERS
                ),
            ],
        }

    @router.get("/test")
    async def test(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, person = await seller(request, response, auth)
        return {
            "test": await weekly_test.current(
                auth.database, tenant_id=tenant, person_id=person, now=datetime.now(UTC)
            )
        }

    @router.post("/test")
    async def start_test(
        request: Request, response: Response, auth: AuthenticatedTransaction = write
    ) -> dict[str, Any]:
        tenant, person = await seller(request, response, auth, writing=True)
        now = datetime.now(UTC)
        try:
            found = await weekly_test.start(
                auth.database,
                tenant_id=tenant,
                person_id=person,
                sources=await training.test_sources(
                    auth.database, tenant_id=tenant, person_id=person, now=now
                ),
                now=now,
            )
        except weekly_test.NoTest:
            raise HTTPException(409, "There is no test this week.", headers=PRIVATE) from None
        return {"test": found}

    @router.post("/test/answers")
    async def answer(
        command: TestAnswer,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = await seller(request, response, auth, writing=True)
        try:
            found = await weekly_test.answer(
                auth.database,
                tenant_id=tenant,
                person_id=person,
                lesson_id=command.lesson_id,
                choice=command.choice,
                now=datetime.now(UTC),
            )
        except weekly_test.NoTest:
            raise HTTPException(
                409, "A new week has started. Start this week's test.", headers=PRIVATE
            ) from None
        except weekly_test.NotInTest:
            raise HTTPException(422, "That is not in this test.", headers=PRIVATE) from None
        return {"test": found}

    async def owned(auth: AuthenticatedTransaction, chat: UUID, tenant: UUID, person: UUID) -> Any:
        row = await auth.database.scalar(
            select(Conversation)
            .where(
                Conversation.id == chat,
                Conversation.tenant_id == tenant,
                Conversation.person_id == person,
            )
            .with_for_update()
        )
        if row is None:
            raise HTTPException(404, "No such conversation.", headers=PRIVATE)
        return row

    def result(
        talk: role_play.Talk,
        state: str,
        score: dict[str, Any] | None,
        card: dict[str, Any] | None = None,
        facts: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if card is not None:
            return {
                **result(talk, state, score),
                "buyer": card["name"],
                "buyer_id": f"own:{card['id']}",
                # By rule, so it is there with the AI off too.
                "facts": facts,
            }
        return {
            "state": state,
            "buyer": talk.buyer.name if talk.buyer else None,
            "buyer_id": talk.buyer.id if talk.buyer else None,
            "turns": talk.seller_turns,
            "turns_needed": role_play.TURNS,
            "score": score,
        }

    @router.post("/role-play/{chat}")
    async def score(
        chat: UUID,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        """How this role play went. The same talk is marked once; asked again, the same score
        comes back. Too short a talk, the AI off or marks that do not stand on the talk give
        no score at all, and say which."""
        tenant, person = await seller(request, response, auth, writing=True)
        await practice_store.hold(auth.database, person)
        row = await owned(auth, chat, tenant, person)
        messages = rendered(row.messages)
        talk = role_play.talk_in(messages)
        if talk is None:
            raise HTTPException(409, "There is no role play in this chat.", headers=PRIVATE)
        # A buyer of the company's own: what the seller said of prices, days and promises is held
        # against the approved answers, once for a talk, and stays with it.
        card = buyers.card_of(messages, talk)
        last: dict[str, Any] = next(
            (item for item in messages if item.get("id") == talk.last_id), {}
        )
        facts: dict[str, Any] | None = last.get("practice_facts")
        if talk.score is not None:
            return result(talk, "scored", talk.score, card, facts)
        if messages and "_pending" in messages[-1]:
            raise HTTPException(
                409, "The buyer is still answering. Try again in a moment.", headers=PRIVATE
            )
        if not talk.enough:
            return result(talk, "too_short", None, card)
        now = datetime.now(UTC)
        if card is not None and facts is None:
            facts = await buyers.facts(
                auth.database, tenant, talk, now.astimezone(practice_store.IST).date()
            )
            last = {**last, "practice_facts": facts}
            messages = [last if item.get("id") == talk.last_id else item for item in messages]
            row.messages = messages
            await buyers.keep(auth.database, tenant, person, chat, talk, card, facts, now)
        if not await ai_on(auth):
            return result(talk, "off", None, card, facts)
        waiting = last.get("_marking")
        if waiting and now < datetime.fromisoformat(waiting):
            raise HTTPException(409, "It is being marked now.", headers=PRIVATE)
        tries = int(last.get("_tries") or 0)
        if tries >= TRIES:
            if card is not None:
                return result(talk, "later", None, card, facts)
            raise HTTPException(
                409,
                "This talk got no score. Answer the buyer once more, then ask.",
                headers=PRIVATE,
            )
        claim = practice_store.digest(practice_store.ROLE_PLAY, person, chat, talk.last_id)
        today = await practice_store.results(
            auth.database,
            tenant_id=tenant,
            people=[person],
            family=practice_store.ROLE_PLAY,
            since=now - timedelta(days=1),
        )
        if len(today) >= SCORES_A_DAY:
            if card is not None:
                return result(talk, "tomorrow", None, card, facts)
            raise HTTPException(
                429,
                f"{SCORES_A_DAY} scores a day. Keep practising; the next score is tomorrow.",
                headers=PRIVATE,
            )

        from ac_platform.ask_dipak import library
        from ac_platform.provider_hub import mentor
        from ac_platform.provider_hub.adapters import Failure

        served = await library.served(auth.database)
        task = role_play.request_for(talk, str(last.get("language") or "en"))
        try:
            runtime = await auth.database.run_sync(lambda db: mentor.choose_for_task(settings, db))
            prepared = (
                None
                if runtime is None
                else await auth.database.run_sync(
                    lambda db: mentor.prepare(
                        runtime,
                        db,
                        tenant=tenant,
                        person=person,
                        question="role play score",
                        lessons={},
                        version=served.version,
                        task=task,
                    )
                )
            )
        except Failure as error:
            log.info("ask_dipak_role_play_not_marked", code=error.code)
            return result(talk, "later", None, card, facts)
        if prepared is None or runtime is None:
            return result(talk, "later", None, card, facts)
        # The talk is kept as it is before the AI is asked, and no database connection waits
        # for its answer. After a commit this sign-in's transaction is over.
        row.messages = [
            {**item, "_marking": (now + MARKING).isoformat(), "_tries": tries + 1}
            if item.get("id") == talk.last_id
            else item
            for item in messages
        ]
        await auth.database.flush()
        await auth.database.commit()

        marks: dict[str, Any] | None = None
        try:
            marks = role_play.read_marks(
                await asyncio.to_thread(mentor.run_task, runtime, prepared), talk
            )
        except (Failure, role_play.Unusable) as error:
            log.info(
                "ask_dipak_role_play_not_marked",
                code=getattr(error, "code", None) or f"unusable_{error}",
            )
        async with asynccontextmanager(ctx.require_actor)(request) as fresh:
            if scope(request, Response(), fresh, writing=True) != (tenant, person):
                raise HTTPException(404, "No such conversation.", headers=PRIVATE)
            await practice_store.hold(fresh.database, person)
            row = await owned(fresh, chat, tenant, person)
            kept = rendered(row.messages)
            row.messages = [
                {
                    **{
                        key: value
                        for key, value in item.items()
                        if key != "_marking" and not (marks and key == "_tries")
                    },
                    **({"practice_score": marks} if marks else {}),
                }
                if item.get("id") == talk.last_id
                else item
                for item in kept
            ]
            if marks and not await practice_store.find(
                fresh.database, tenant_id=tenant, person_id=person, claim=claim
            ):
                done = datetime.now(UTC)
                attempt, _ = await practice_store.begin(
                    fresh.database,
                    tenant_id=tenant,
                    person_id=person,
                    family=practice_store.ROLE_PLAY,
                    claim=claim,
                    snapshot={
                        "buyer": card["name"]
                        if card
                        else (talk.buyer.name if talk.buyer else None),
                        "turns": talk.seller_turns,
                    },
                    now=done,
                )
                for number, thing in enumerate(marks["things"], 1):
                    practice_store.answer(
                        fresh.database,
                        attempt,
                        item=thing["id"],
                        sequence=number,
                        selections=[thing["level"]],
                        feedback={},
                        now=done,
                    )
                practice_store.finish(attempt, done)
            from ac_platform.ai_spend.ask_dipak import record_notice

            assert settings.operations_tenant_id is not None
            await record_notice(fresh.database, settings.operations_tenant_id, settings.environment)
            await fresh.database.flush()
        return result(talk, "scored" if marks else "later", marks, card, facts)

    @router.post("/given/{task_id}/done")
    async def done(
        task_id: UUID,
        command: Once,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = await seller(request, response, auth, writing=True)
        async with desk(auth, tenant, person) as lead_desk:
            await training.close(
                lead_desk, task_id=task_id, command_id=command.command_id, take_back=False
            )
        return {"done": True}

    @router.post("/given/{task_id}/take-back")
    async def take_back(
        task_id: UUID,
        command: Once,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        async with desk(auth, tenant, person) as lead_desk:
            await training.close(
                lead_desk, task_id=task_id, command_id=command.command_id, take_back=True
            )
        return {"taken_back": True}

    @router.post("/give")
    async def give(
        command: Give,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth, writing=True)
        async with desk(auth, tenant, person) as lead_desk:
            return {
                "given": await training.give(
                    lead_desk,
                    person_id=command.person_id,
                    lesson_id=command.lesson_id,
                    day=command.day,
                    command_id=command.command_id,
                )
            }

    @router.get("/team")
    async def team_page(
        request: Request, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth)
        try:
            return await training.team_training(
                auth.database, tenant_id=tenant, viewer_id=person, now=datetime.now(UTC)
            )
        except team.NotTeamViewer:
            raise HTTPException(
                403, "Only owners, admins and managers see the team's training.", headers=PRIVATE
            ) from None

    @router.get("/team/{person_id}")
    async def person_page(
        person_id: UUID,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read,
    ) -> dict[str, Any]:
        tenant, person = scope(request, response, auth)
        try:
            found = await training.person_training(
                auth.database,
                tenant_id=tenant,
                viewer_id=person,
                person_id=person_id,
                now=datetime.now(UTC),
            )
        except team.NotTeamViewer:
            raise HTTPException(
                403, "Only owners, admins and managers see the team's training.", headers=PRIVATE
            ) from None
        if found is None:
            raise HTTPException(404, "Nobody here by that name.", headers=PRIVATE)
        return found

    app.include_router(router)


__all__ = ["install_ask_dipak_practice_http"]
