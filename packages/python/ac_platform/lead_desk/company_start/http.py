"""The one way of a new company (/v1/lead-desk/company-start). The work is in ``start``.

- ``GET  /``: where the owner stands, what was found, what the brain still asks;
- ``POST /find``: open the website (or, without an address, look for one by the name) and read
  it; ``POST /find/more`` reads its contact page;
- ``POST /ours`` and ``POST /not-ours``: whether a page we guessed is theirs;
- ``PUT  /facts/{fact}``: correct a fact, leave it out, or take it back;
- ``POST /keep``: the facts go where they belong and Founders Brain opens; not while a guessed
  page waits for its yes or no (409);
- ``POST /step``: go on, or back.

Owners and admins only. A page is opened outside the database's hands, under
``website_check``'s rules: public addresses, https, one site, one megabyte, seconds.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import website_check
from ac_platform.lead_desk.company_profile.profile import JourneyError
from ac_platform.lead_desk.company_start import reading, start
from ac_platform.lead_desk.contracts import Command
from ac_platform.lead_desk.request_desk import PRIVATE, desk_of
from ac_platform.lead_desk.store import DeskError, LeadDesk
from ac_platform.organisations.settings import (
    OrganisationDetails,
    OrganisationSettingsService,
    settings_result,
)
from ac_platform.tenancy.models import Organisation, Tenant

GUESS_SECONDS = 7.0


class Nothing(Command):
    """An empty body."""


async def look(address: str, seconds: float = 20.0) -> tuple[str, reading.Reading | None]:
    host, page = await website_check.open_page(address, seconds=seconds)
    if page is None:
        return host, None
    return host, await asyncio.to_thread(reading.read, page.html, host)


async def guess(name: str) -> tuple[str, reading.Reading] | None:
    """The first page under the company's own name that says it is this company."""

    async def one(address: str) -> tuple[str, reading.Reading | None]:
        try:
            return await look(address, GUESS_SECONDS)
        except DeskError:
            return address, None

    for host, read in await asyncio.gather(*(one(item) for item in reading.guesses(name))):
        if read is not None and reading.says_name(read, name):
            return host, read
    return None


def install_company_start_http(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/lead-desk/company-start", tags=["lead-desk"])
    settings = ctx.settings

    @asynccontextmanager
    async def desk_for(
        request: Request, response: Response, *, write: bool = False
    ) -> AsyncIterator[LeadDesk]:
        try:
            async with desk_of(ctx, request, response, write=write) as desk:
                start._teaches(desk)
                yield desk
        except JourneyError as error:
            raise HTTPException(422, str(error), headers=PRIVATE) from None
        except DeskError as error:
            raise HTTPException(error.status, str(error), headers=PRIVATE) from None

    @router.get("", response_model=start.StartView)
    async def state(request: Request, response: Response) -> start.StartView:
        async with desk_for(request, response) as desk:
            return await start.view(desk)

    @router.post("/find", response_model=start.StartView)
    async def find(
        command: start.FindCommand, request: Request, response: Response
    ) -> start.StartView:
        async with desk_for(request, response, write=True) as desk:
            tenant = await desk.db.get(Tenant, desk.tenant_id)
            name = tenant.name if tenant is not None else ""
        if command.address:
            try:
                host, read = await look(command.address)
            except DeskError as error:
                raise HTTPException(error.status, str(error), headers=PRIVATE) from None
            async with desk_for(request, response, write=True) as desk:
                return await start.found(desk, host, read)
        guessed = await guess(name)
        async with desk_for(request, response, write=True) as desk:
            if guessed is None:
                return await start.nothing_found(desk)
            return await start.found(desk, *guessed, guessed=True)

    @router.post("/find/more", response_model=start.StartView)
    async def find_more(command: Nothing, request: Request, response: Response) -> start.StartView:
        async with desk_for(request, response, write=True) as desk:
            state = start.stored((await desk.settings())[1])
        more, before = state.get("more"), state.get("host")
        read = None
        if isinstance(more, str):
            try:
                host, read = await look(more, 12.0)
            except DeskError:
                host, read = "", None
            if host != before:
                read = None
        async with desk_for(request, response, write=True) as desk:
            now = start.stored((await desk.settings())[1])
            if not before or now.get("host") != before:
                return await start.view(desk)  # another address was typed meanwhile
            return await start.found(desk, str(before), read, more=True)

    @router.post("/ours", response_model=start.StartView)
    async def is_ours(command: Nothing, request: Request, response: Response) -> start.StartView:
        async with desk_for(request, response, write=True) as desk:
            return await start.ours(desk)

    @router.post("/not-ours", response_model=start.StartView)
    async def is_not_ours(
        command: Nothing, request: Request, response: Response
    ) -> start.StartView:
        async with desk_for(request, response, write=True) as desk:
            return await start.not_ours(desk)

    @router.put("/facts/{fact}", response_model=start.StartView)
    async def fact(
        fact: reading.FactId, command: start.FactCommand, request: Request, response: Response
    ) -> start.StartView:
        async with desk_for(request, response, write=True) as desk:
            return await start.change_fact(desk, fact, command)

    @router.post("/keep", response_model=start.StartView)
    async def keep(command: Nothing, request: Request, response: Response) -> start.StartView:
        async with desk_for(request, response, write=True) as desk:
            tenant = await desk.db.get(Tenant, desk.tenant_id)
            organisation = await desk.db.get(Organisation, desk.tenant_id)
            if tenant is None or organisation is None:
                raise DeskError(404, "Open your organisation first.")
            state = start.stored((await desk.settings())[1])
            start.answered(state)
            said = settings_result(tenant, organisation)
            before = {key: said[key] for key in OrganisationDetails.model_fields}
            after = start.details_from(before, state)
            if (
                after != before
                and settings.operations_tenant_id is not None
                and settings.public_learner_tenant_id is not None
            ):
                await OrganisationSettingsService(
                    desk.db,
                    operations_tenant_id=settings.operations_tenant_id,
                    public_learner_tenant_id=settings.public_learner_tenant_id,
                ).save(
                    desk.tenant_id,
                    start.keep_command(desk.tenant_id, {**after, "was": before["name"]}),
                    actor_person_id=desk.viewer.person_id,
                    details=OrganisationDetails.model_validate(after),
                )
            return await start.keep(desk)

    @router.post("/step", response_model=start.StartView)
    async def step(
        command: start.StepCommand, request: Request, response: Response
    ) -> start.StartView:
        async with desk_for(request, response, write=True) as desk:
            return await start.go(desk, command.step)

    application.include_router(router)


__all__ = ["install_company_start_http"]
