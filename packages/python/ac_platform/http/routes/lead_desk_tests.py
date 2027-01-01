"""Test leads of the open organisation (/v1/lead-desk/tests); lead_desk/practice_leads.py.

- ``GET  /``: the test leads here, how many, and how many cleared ones can come back;
- ``POST /leads``: make three made-up ones;
- ``PUT  /leads/{lead_id}``: this lead is a test, or is none;
- ``POST /clear`` and ``POST /back``: the made-up ones away (all of them, when it says how many
  others there are), and back.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import practice_leads
from ac_platform.lead_desk.request_desk import PRIVATE, desk_of
from ac_platform.lead_desk.store import DeskError, LeadDesk

ORDER = 1279


def install(app: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk/tests", tags=["lead-desk"])

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[LeadDesk]:
        try:
            async with desk_of(ctx, request, response, write=write) as desk:
                yield desk
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None

    @router.get("", response_model=practice_leads.TestsView)
    async def view(request: Request, response: Response) -> practice_leads.TestsView:
        async with desk_for(request, response) as desk:
            return await practice_leads.view(desk)

    @router.post("/leads", response_model=practice_leads.TestsView)
    async def make(
        command: practice_leads.CommandOnly, request: Request, response: Response
    ) -> practice_leads.TestsView:
        async with desk_for(request, response, write=True) as desk:
            return await practice_leads.make(desk, command)

    @router.put("/leads/{lead_id}")
    async def mark(
        lead_id: UUID,
        command: practice_leads.TestMarkCommand,
        request: Request,
        response: Response,
    ) -> dict[str, bool]:
        async with desk_for(request, response, write=True) as desk:
            return {"test": await practice_leads.mark(desk, lead_id, command)}

    @router.post("/clear", response_model=practice_leads.TestsView)
    async def clear(
        command: practice_leads.ClearCommand, request: Request, response: Response
    ) -> practice_leads.TestsView:
        async with desk_for(request, response, write=True) as desk:
            return await practice_leads.clear(desk, command)

    @router.post("/back", response_model=practice_leads.TestsView)
    async def back(
        command: practice_leads.CommandOnly, request: Request, response: Response
    ) -> practice_leads.TestsView:
        async with desk_for(request, response, write=True) as desk:
            return await practice_leads.bring_back(desk, command)

    app.include_router(router)
