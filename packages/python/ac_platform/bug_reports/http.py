"""Bug reports over HTTP (owner, 23 Oct 2026: "bug catcher for everyone").

- POST /v1/bug-reports                     any signed-in person on Sales XRay: their words,
                                           the screen, app and device, recent client errors,
                                           an optional picture of the screen and voice note
- GET  /v1/bug-reports/mine                that person's own recent reports and where each
                                           stands, so the app can say when one is fixed
- GET  /v1/admin/bugs                      the team's list: filters for status, severity,
                                           area and organisation, counts per status
- GET  /v1/admin/bugs/{id}                 one report with everything captured and its history
- GET  /v1/admin/bugs/{id}/screenshot      its picture (same origin, private)
- GET  /v1/admin/bugs/{id}/voice           its voice note (same origin, private)
- POST /v1/admin/bugs/{id}/events          change status, severity or area, or add a note
- POST /v1/admin/bugs/mcp                  the same work as MCP tools (admin_tools.py)

The advanced reporter (owner, 31 Oct 2026; access.py):
- GET  /v1/bug-reports/advanced            whether this person may use it: on, requested, off
- POST /v1/bug-reports/advanced/request    ask the owner to let them in
- POST /v1/bug-reports/{id}/files          a file that follows the person's own report, sent
                                           in the half hour after it, the file as the body
- GET  /v1/admin/bugs/{id}/files/{place}   one of a report's files (same origin, private)
- GET  /v1/admin/bugs/reporter-access      who asked, who is in, who was turned down
- POST /v1/admin/bugs/reporter-access/{person}  let someone in, turn them down, take it away

A report is its id or its number (9, #9) on the read and change routes, and a staff key
holding bugs:read and bugs:write reaches them (v0.93): ac-bugs and agents work without the
browser. A list for a key masks the words; the change is audited naming the key.

Everything the device sends is scrubbed again here (scrub.py). Admin routes follow the
other Admin areas: Admin host, the AC operations workspace, a Sales XRay control account;
each change is audited in the operations chain.
"""

from __future__ import annotations

import base64
import binascii
import json
import re
from collections.abc import Callable, Coroutine
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from urllib.parse import unquote
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from ac_platform.bug_reports import access as reporter_access
from ac_platform.bug_reports import admin_tools
from ac_platform.bug_reports.issues import BugIssueNotFound, BugIssueRefused, IssueStore
from ac_platform.bug_reports.models import AREAS, FILE_ROLES, MAX_FILES, SEVERITIES, STATUSES
from ac_platform.bug_reports.screenshots import (
    ScreenshotError,
    ScreenshotStore,
    check_voice,
    clean_file,
    clean_screenshot,
)
from ac_platform.bug_reports.scrub import (
    HALF_CHARACTER,
    area_for,
    clean_advanced,
    clean_context,
    clean_errors,
    scrub_route,
    scrub_text,
)
from ac_platform.bug_reports.store import (
    BugReportNotFound,
    BugReportRefused,
    BugReportStore,
    NewReport,
)
from ac_platform.conversation_intelligence.application import (
    ConversationApplication,
    ConversationError,
)
from ac_platform.conversation_intelligence.provider_admin import ConversationProviderAdmin
from ac_platform.http.auth import (
    AuthenticatedTransaction,
    require_admin_surface,
    require_safe_origin,
)
from ac_platform.http.rate_limits import InMemoryTokenBucketLimiter, RateLimitRule
from ac_platform.http.routes import RouteContext
from ac_platform.identity.application import has_platform_staff_membership
from ac_platform.kernel.errors import DomainError

PRIVATE = {"Cache-Control": "private, no-store", "Vary": "Cookie"}
MAX_BODY_BYTES = 6 * 1024 * 1024
# Control characters, and half an emoji (a lone surrogate, which PostgreSQL refuses: such a
# report answered 500, orchestrator 1 Nov 2026).
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]")
_LIST_QUERY = frozenset({"status", "severity", "area", "organisation", "offset"})
# Files follow a report as it is sent; later, the report is as it was sent.
FILE_WINDOW = timedelta(minutes=30)


class Screenshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content_type: Literal["image/png", "image/jpeg", "image/webp"]
    data: str = Field(min_length=8, max_length=5_600_000)
    source: Literal["auto", "upload"]


class Voice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content_type: Literal["audio/webm", "audio/ogg", "audio/mp4"]
    data: str = Field(min_length=8, max_length=2_100_000)
    seconds: int = Field(ge=1, le=120)


class NewBugReport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    command_id: UUID
    words: str = Field(min_length=1, max_length=4000)
    blocks_work: bool = False
    route: str = Field(min_length=1, max_length=2048)
    area: str | None = Field(default=None, max_length=32)
    context: dict[str, Any] = Field(default_factory=dict)
    client_errors: list[Any] = Field(default_factory=list, max_length=50)
    screenshot: Screenshot | None = None
    voice: Voice | None = None
    # The advanced reporter's parts (steps, comments, calls, speed): cleaned in scrub.py.
    advanced: dict[str, Any] | None = None


class AccessDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decision: Literal["granted", "denied", "revoked"]
    note: str | None = Field(default=None, max_length=500)


class IssueChange(BaseModel):
    """An issue's new status, with an optional note, fixing commit and release."""

    model_config = ConfigDict(extra="forbid")

    status: Literal["new", "fixing", "fixed_next", "solved"]
    note: str | None = Field(default=None, max_length=2000)
    commit: str | None = Field(default=None, max_length=40)
    release: str | None = Field(default=None, max_length=32)
    app_update: bool = False


class BugChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["new", "triaged", "in_progress", "fixed", "verified", "closed"] | None = None
    severity: Literal["blocker", "high", "medium", "low"] | None = None
    area: str | None = Field(default=None, max_length=32)
    note: str | None = Field(default=None, max_length=2000)


def _whole(value: Any) -> Any:
    """``value`` with half an emoji gone from every string in it, keys too."""
    if isinstance(value, str):
        return HALF_CHARACTER.sub("", value)
    if isinstance(value, list):
        return [_whole(item) for item in value]
    if isinstance(value, dict):
        return {_whole(key): _whole(item) for key, item in value.items()}
    return value


class _WholeTextRequest(Request):
    async def json(self) -> Any:
        if not hasattr(self, "_whole_json"):
            self._whole_json = _whole(json.loads(await self.body()))
        return self._whole_json


class WholeTextRoute(APIRoute):
    """Reads a JSON body without half an emoji before it is validated: a lone surrogate
    fails the string check, and the 422 that echoes it back cannot be written, so a report
    or a comment carrying one answered 500 (orchestrator, 1 Nov 2026)."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def whole(request: Request) -> Response:
            return await handler(_WholeTextRequest(request.scope, request.receive))

        return whole


def _words(value: str) -> str:
    return _CONTROL.sub("", value).strip()[:4000]


def install_bug_reports_http(app: FastAPI, ctx: RouteContext) -> None:
    settings = ctx.settings
    dependency = Depends(ctx.require_actor, scope="function")
    read_dependency = Depends(
        getattr(ctx.require_actor, "read_only", ctx.require_actor), scope="function"
    )
    pictures = ScreenshotStore(settings.sales_xray_storage_root)
    limiter = InMemoryTokenBucketLimiter()
    per_person = RateLimitRule("bug-report", "POST", re.compile(".*"), 60, 3600)

    # ---------- Sales X-Ray: send a report ----------

    reports = APIRouter(prefix="/v1/bug-reports", tags=["bug-reports"], route_class=WholeTextRoute)

    def on_app_host(request: Request) -> None:
        hosts = {settings.public_app_url.host}
        hosts.update(settings.sales_xray_hosts)
        if request.url.hostname not in hosts or request.query_params:
            raise HTTPException(404, "Not found.", headers=PRIVATE)

    @reports.post("", status_code=201)
    async def send(
        command: NewBugReport,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        try:
            require_safe_origin(request, settings)
        except DomainError:
            raise HTTPException(403, "Send this from the app.", headers=PRIVATE) from None
        actor = auth.resolved.actor
        store = BugReportStore(auth.database)
        earlier = await store.find_command(actor.person_id, command.command_id)
        if earlier is not None:
            response.status_code = 200
            return {
                "bug_id": str(earlier.id),
                "screenshot": "kept" if earlier.screenshot_key else "none",
                "voice": "kept" if await store.voice_kept(earlier.id) else "none",
            }
        words = _words(command.words)
        if not words:
            raise HTTPException(422, "Say what went wrong.", headers=PRIVATE)
        if not await has_platform_staff_membership(auth.database, actor.person_id):
            allowed, retry, _remaining = await limiter.consume(str(actor.person_id), per_person)
            if not allowed:
                raise HTTPException(
                    429,
                    "That's a lot of reports in an hour. Send again a little later.",
                    headers={**PRIVATE, "Retry-After": str(retry)},
                )
        route = scrub_route(command.route)
        context = clean_context(command.context)
        context["server"] = {
            "environment": settings.environment,
            "release": settings.release_id[:40],
        }
        if auth.resolved.membership_role:
            context["workspace"] = {"role": str(auth.resolved.membership_role)[:32]}
        # The advanced reporter's parts, from those who may use it.
        if (
            command.advanced is not None
            and await reporter_access.access_for(auth.database, actor.person_id) == "on"
        ):
            advanced = clean_advanced(command.advanced)
            if advanced is not None:
                context["advanced"] = advanced
        bug_id = uuid4()
        now = datetime.now(UTC)
        picture: dict[str, Any] | None = None
        kept = "none"
        if command.screenshot is not None:
            kept = "skipped"
            try:
                raw = base64.b64decode(command.screenshot.data, validate=True)
                if not pictures.available:
                    raise ScreenshotError("Pictures are not kept here.")
                clean = await run_in_threadpool(
                    clean_screenshot, raw, command.screenshot.content_type
                )
                key = await run_in_threadpool(pictures.put, bug_id, clean)
            except (ScreenshotError, binascii.Error, ValueError):
                picture = None
            else:
                picture = {
                    "screenshot_key": key,
                    "screenshot_type": clean.content_type,
                    "screenshot_bytes": len(clean.data),
                    "screenshot_sha256": clean.sha256,
                    "screenshot_source": command.screenshot.source,
                }
                kept = "kept"
        voice: dict[str, Any] | None = None
        spoken = "none"
        if command.voice is not None:
            spoken = "skipped"
            try:
                raw = base64.b64decode(command.voice.data, validate=True)
                if not pictures.available:
                    raise ScreenshotError("Voice notes are not kept here.")
                note = check_voice(raw, command.voice.content_type, command.voice.seconds)
                key = await run_in_threadpool(pictures.put_voice, bug_id, note)
            except (ScreenshotError, binascii.Error, ValueError):
                voice = None
            else:
                voice = {
                    "storage_key": key,
                    "content_type": note.content_type,
                    "bytes": len(note.data),
                    "sha256": note.sha256,
                    "seconds": note.seconds,
                }
                spoken = "kept"
        report = await store.create(
            NewReport(
                person_id=actor.person_id,
                tenant_id=actor.tenant_id,
                command_id=command.command_id,
                words=words,
                blocks_work=command.blocks_work,
                area=area_for(route, command.area),
                route=route,
                context=context,
                client_errors=clean_errors(command.client_errors),
                user_agent=(request.headers.get("user-agent") or "")[:512],
            ),
            bug_id=bug_id,
            now=now,
            screenshot=picture,
            voice=voice,
        )
        # One problem, one issue (v0.93): the report joins the issue it looks like.
        await IssueStore(auth.database).assign(report, now=now)
        return {"bug_id": str(bug_id), "screenshot": kept, "voice": spoken}

    @reports.get("/advanced")
    async def advanced_state(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        person = auth.resolved.actor.person_id
        return {"access": await reporter_access.access_for(auth.database, person)}

    @reports.post("/advanced/request")
    async def advanced_request(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        try:
            require_safe_origin(request, settings)
        except DomainError:
            raise HTTPException(403, "Ask from the app.", headers=PRIVATE) from None
        state = await reporter_access.ask(
            auth.database, auth.resolved.actor.person_id, now=datetime.now(UTC)
        )
        return {"access": state}

    @reports.post("/{bug_id}/files", status_code=201)
    async def add_file(
        bug_id: UUID,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        try:
            require_safe_origin(request, settings)
        except DomainError:
            raise HTTPException(403, "Send this from the app.", headers=PRIVATE) from None
        actor = auth.resolved.actor
        store = BugReportStore(auth.database)
        report = await store.own(bug_id, actor.person_id)
        if report is None:
            raise HTTPException(404, "That report is not here.", headers=PRIVATE)
        now = datetime.now(UTC)
        if now - report.created_at > FILE_WINDOW:
            raise HTTPException(409, "Files go with a report as it is sent.", headers=PRIVATE)
        if await reporter_access.access_for(auth.database, actor.person_id) != "on":
            raise HTTPException(403, "Files go with the advanced reporter.", headers=PRIVATE)
        role = request.headers.get("x-file-role", "")
        if role not in FILE_ROLES:
            raise HTTPException(422, "Say what the file is.", headers=PRIVATE)
        part: int | None = None
        if role == "element":
            raw_part = request.headers.get("x-file-n", "")
            part = int(raw_part) if raw_part.isdigit() and 1 <= int(raw_part) <= 50 else None
            if part is None:
                raise HTTPException(422, "Say which comment the picture is for.", headers=PRIVATE)
        name = scrub_text(unquote(request.headers.get("x-file-name", "")), 120) or role
        content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
        if not pictures.available:
            raise HTTPException(503, "Files are not kept here.", headers=PRIVATE)
        declared = (report.context or {}).get("advanced", {}).get("files", 0)
        try:
            position = await store.next_file_place(bug_id)
        except BugReportRefused as error:
            raise HTTPException(409, str(error), headers=PRIVATE) from None
        if position > min(int(declared or 0), MAX_FILES):
            raise HTTPException(409, "This report has all its files.", headers=PRIVATE)
        body = await request.body()
        try:
            clean = await run_in_threadpool(clean_file, body, content_type)
            key = await run_in_threadpool(pictures.put_file, bug_id, position, clean)
        except ScreenshotError as error:
            raise HTTPException(422, str(error), headers=PRIVATE) from None
        await store.add_file(
            bug_id,
            position=position,
            role=role,
            part=part,
            name=name,
            content_type=clean.content_type,
            size=len(clean.data),
            sha256=clean.sha256,
            storage_key=key,
            now=now,
        )
        return {"position": position, "content_type": clean.content_type}

    @reports.get("/mine")
    async def mine(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        response.headers.update(PRIVATE)
        on_app_host(request)
        actor = auth.resolved.actor
        if actor.company_login and actor.tenant_id is None:
            return {"items": []}
        items = await BugReportStore(auth.database).mine(
            actor.person_id,
            tenant_id=actor.tenant_id if actor.company_login else None,
        )
        return {"items": items}

    app.include_router(reports)

    # ---------- Admin: the team's list ----------

    admin = APIRouter(prefix="/v1/admin/bugs", tags=["bug-reports-admin"])

    async def admit(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction,
        *,
        write: bool,
        query: frozenset[str] = frozenset(),
    ) -> Any:
        require_admin_surface(request, settings)
        response.headers.update(PRIVATE)
        if write:
            try:
                require_safe_origin(request, settings)
            except DomainError:
                raise HTTPException(403, "Use this Admin page to continue.") from None
        if set(request.query_params) - query:
            raise HTTPException(422, "This view takes other filters.")
        actor = auth.resolved.actor
        if (
            settings.operations_tenant_id is None
            or actor.tenant_id != settings.operations_tenant_id
        ):
            raise HTTPException(403, "Use the AC operations workspace.")
        try:
            await ConversationProviderAdmin(ConversationApplication(auth.database)).admit(actor)
        except ConversationError as error:
            raise HTTPException(error.status, str(error)) from None
        return actor

    @admin.get("")
    async def listing(
        request: Request,
        response: Response,
        status: str | None = None,
        severity: str | None = None,
        area: str | None = None,
        organisation: UUID | None = None,
        offset: int = 0,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        await admit(request, response, auth, write=False, query=_LIST_QUERY)
        if status is not None and status not in (*STATUSES, "open"):
            raise HTTPException(422, "Choose a status from the list.")
        if severity is not None and severity not in (*SEVERITIES, "none"):
            raise HTTPException(422, "Choose a severity from the list.")
        if area is not None and area not in AREAS:
            raise HTTPException(422, "Choose an area from the list.")
        if not 0 <= offset <= 100_000:
            raise HTTPException(422, "That page is out of range.")
        page = await BugReportStore(auth.database).page(
            status=status,
            severity=severity,
            area=area,
            organisation=organisation,
            offset=offset,
        )
        # A staff key (ac-bugs, agents) gets the words masked, and no reporter email.
        if getattr(request.state, "staff_key_row", None) is not None:
            page["items"] = [admin_tools.masked(item) for item in page["items"]]
        return page

    # Issues (v0.93): reports that look like one problem, with their reports.
    @admin.get("/issues")
    async def issue_list(
        request: Request,
        response: Response,
        which: str = "open",
        since: datetime | None = None,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        await admit(request, response, auth, write=False, query=frozenset({"which", "since"}))
        if which not in ("new", "open", "solved", "all"):
            raise HTTPException(422, "Choose new, open, solved or all.")
        return {"issues": await IssueStore(auth.database).issues(which=which, since=since)}

    @admin.get("/issues/{ref}")
    async def issue_one(
        ref: str,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        await admit(request, response, auth, write=False)
        try:
            return await IssueStore(auth.database).detail(ref)
        except BugIssueNotFound:
            raise HTTPException(404, "That issue is not here.") from None

    @admin.post("/issues/{ref}/status")
    async def issue_status(
        ref: str,
        change: IssueChange,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = dependency,
    ) -> dict[str, Any]:
        actor = await admit(request, response, auth, write=True)
        # With a staff key (ac-bugs), the issue's history names the key.
        key = getattr(request.state, "staff_key_row", None)
        try:
            return await IssueStore(auth.database).set_status(
                ref,
                status=change.status,
                now=datetime.now(UTC),
                actor="staff",
                actor_person_id=actor.person_id,
                actor_name=f"key {key.prefix}" if key is not None else None,
                note=change.note,
                commit=change.commit,
                release=change.release,
                app_update=change.app_update,
            )
        except BugIssueNotFound:
            raise HTTPException(404, "That issue is not here.") from None
        except BugIssueRefused as error:
            raise HTTPException(422, str(error)) from None

    # Who may use the advanced reporter: the owner lets people in or turns them down.
    @admin.get("/reporter-access")
    async def access_list(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        await admit(request, response, auth, write=False)
        return {"people": await reporter_access.people(auth.database)}

    @admin.post("/reporter-access/{person_id}")
    async def access_decide(
        person_id: UUID,
        decision: AccessDecision,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = dependency,
    ) -> dict[str, Any]:
        actor = await admit(request, response, auth, write=True)
        try:
            await reporter_access.decide(
                auth.database,
                person_id,
                kind=decision.decision,
                actor_person_id=actor.person_id,
                note=_words(decision.note)[:500] if decision.note else None,
                now=datetime.now(UTC),
            )
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        return {"people": await reporter_access.people(auth.database)}

    # The same work as MCP tools, for staff and staff keys only (admin_tools.py).
    @admin.get("/mcp")
    async def mcp_no_stream() -> Response:
        return Response(status_code=405, headers={"Allow": "POST", **PRIVATE})

    @admin.post("/mcp")
    async def mcp(
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = dependency,
    ) -> Response:
        actor = await admit(request, response, auth, write=True)
        raw = await request.body()
        if len(raw) > admin_tools.MAX_BODY:
            raise HTTPException(413, "One message at a time.")
        try:
            message = json.loads(raw)
        except ValueError:
            return JSONResponse(
                admin_tools.failure(None, -32700, "Parse error"), status_code=400, headers=PRIVATE
            )
        key = getattr(request.state, "staff_key_row", None)
        answer = await admin_tools.answer(auth.database, actor, key, message)
        if answer is None:
            return Response(status_code=202, headers=PRIVATE)
        return JSONResponse(answer, headers=PRIVATE)

    @admin.get("/{bug_id}")
    async def one(
        bug_id: str,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> dict[str, Any]:
        await admit(request, response, auth, write=False)
        try:
            found = await admin_tools.report_id(auth.database, bug_id)
            return await BugReportStore(auth.database).detail(found)
        except BugReportNotFound:
            raise HTTPException(404, "That report is not here.") from None

    @admin.get("/{bug_id}/voice")
    async def voice_note(
        bug_id: UUID,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> Response:
        await admit(request, response, auth, write=False)
        try:
            key, digest, content_type = await BugReportStore(auth.database).voice(bug_id)
            data = await run_in_threadpool(pictures.read, key, expected_sha256=digest)
        except (BugReportNotFound, ScreenshotError):
            raise HTTPException(404, "That voice note is not here.") from None
        return Response(
            content=data,
            media_type=content_type,
            headers={
                **PRIVATE,
                "X-Content-Type-Options": "nosniff",
                "Cross-Origin-Resource-Policy": "same-origin",
            },
        )

    @admin.get("/{bug_id}/files/{position}")
    async def report_file(
        bug_id: UUID,
        position: int,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> Response:
        await admit(request, response, auth, write=False)
        try:
            key, digest, content_type, name = await BugReportStore(auth.database).file(
                bug_id, position
            )
            data = await run_in_threadpool(pictures.read, key, expected_sha256=digest)
        except (BugReportNotFound, ScreenshotError):
            raise HTTPException(404, "That file is not here.") from None
        shown = content_type.startswith(("image/", "video/"))
        return Response(
            content=data,
            media_type=content_type,
            headers={
                **PRIVATE,
                "X-Content-Type-Options": "nosniff",
                "Cross-Origin-Resource-Policy": "same-origin",
                # Text and PDFs download; pictures and recordings show in the page.
                "Content-Disposition": "inline"
                if shown
                else f'attachment; filename="report-file-{position}"',
                "Content-Security-Policy": "sandbox; default-src 'none'",
            },
        )

    @admin.get("/{bug_id}/screenshot")
    async def picture(
        bug_id: UUID,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = read_dependency,
    ) -> Response:
        await admit(request, response, auth, write=False)
        try:
            key, digest, content_type = await BugReportStore(auth.database).screenshot(bug_id)
            data = await run_in_threadpool(pictures.read, key, expected_sha256=digest)
        except (BugReportNotFound, ScreenshotError):
            raise HTTPException(404, "That picture is not here.") from None
        return Response(
            content=data,
            media_type=content_type,
            headers={
                **PRIVATE,
                "X-Content-Type-Options": "nosniff",
                "Cross-Origin-Resource-Policy": "same-origin",
            },
        )

    @admin.post("/{bug_id}/events")
    async def change(
        bug_id: str,
        command: BugChange,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = dependency,
    ) -> dict[str, Any]:
        actor = await admit(request, response, auth, write=True)
        if command.area is not None and command.area not in AREAS:
            raise HTTPException(422, "Choose an area from the list.")
        try:
            return await admin_tools.apply_change(
                auth.database,
                actor,
                getattr(request.state, "staff_key_row", None),
                await admin_tools.report_id(auth.database, bug_id),
                status=command.status,
                severity=command.severity,
                area=command.area,
                note=command.note,
            )
        except BugReportNotFound:
            raise HTTPException(404, "That report is not here.") from None
        except BugReportRefused as error:
            raise HTTPException(422, str(error)) from None

    app.include_router(admin)
