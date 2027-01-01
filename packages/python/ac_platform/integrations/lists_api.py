"""A company's lists for API keys and connected apps (26 Dec 2026).

Beside its sales leads a company may keep lists of partners, suppliers or experts
(lead_desk/purposes.py). They are in no sales number, and without ``pipeline`` every lead
request here means Sales.

- GET  /lists                     each list this caller may open: its key, name, what it is
                                  for, its word for one person, its stages and, for whoever
                                  sees the team, how many are in it (leads:read)
- POST /lists/move                people to another list, by id or by a filter: ``preview``
                                  first, then with its ``preview_sha``; won money that leaves
                                  Sales is repeated in ``confirm_amount``. An owner's or
                                  admin's organisation key, or an app they let change any lead
                                  (leads:manage). Undone for 48 hours by ``undo_request`` or
                                  /changes/{change_id}/undo
- POST /leads/{id}/signals        something they did elsewhere, such as a click to pay: it
                                  counts as interest from them (leads:notes)
"""

from __future__ import annotations

from typing import Any, Final, Literal
from uuid import UUID

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from ac_platform.http.routes import RouteContext
from ac_platform.integrations.api_http import (
    PRIVATE,
    ApiError,
    BulkFilter,
    Reader,
    make_opener,
    once_more,
)
from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.interest import PAY_CLICK
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import pipelines

_FIELDS: Final = (
    "to",
    "lead_ids",
    "filter",
    "places",
    "unarchive",
    "let_owners_open",
    "confirm_amount",
    "request_id",
    "preview",
    "preview_sha",
)


class MoveBody(BaseModel):
    """Who moves, by id or by a filter, and to which list (its key or name)."""

    model_config = ConfigDict(extra="forbid")
    to: str = Field(min_length=1, max_length=80)
    lead_ids: list[UUID] | None = Field(default=None, min_length=1, max_length=1000)
    filter: BulkFilter | None = None
    # A row's key in the preview's ``stages`` -> a stage key of the new list.
    places: dict[str, str] = Field(default_factory=dict, max_length=640)
    unarchive: bool = False
    let_owners_open: bool = False
    confirm_amount: int | None = Field(default=None, ge=0)
    request_id: str = Field(min_length=8, max_length=80)
    preview: bool = False
    preview_sha: str | None = Field(default=None, min_length=64, max_length=64)

    @model_validator(mode="after")
    def _one(self) -> MoveBody:
        if (self.lead_ids is None) == (self.filter is None):
            raise ValueError("Send lead_ids or a filter, one of them.")
        return self


class SignalBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["pay_click"] = PAY_CLICK
    at: AwareDatetime | None = None
    # Your own id for it: the same one again changes nothing.
    ref: str | None = Field(default=None, min_length=1, max_length=200)


async def lists(reader: Reader) -> dict[str, Any]:
    reader.require("leads:read")
    found, rules = await reader.lists_open()
    totals = (
        await pipelines.lead_totals(reader.session, reader.key.tenant_id)
        if reader.caller.sees_team
        else None
    )
    answer = []
    for item in found:
        journey = await journeys.read(reader.session, reader.key.tenant_id, item.key)
        rule = rules.get(item.key)
        answer.append(
            {
                "key": item.key,
                "name": item.name,
                "purpose": rule.purpose if rule else purposes.SALES,
                "word": rule.word if rule else purposes.WORDS[purposes.SALES],
                **({"leads": totals.get(item.key, 0)} if totals is not None else {}),
                "stages": [{"key": s.key, "label": s.label} for s in journey.board()],
            }
        )
    return {"lists": answer}


async def move(reader: Reader, body: MoveBody) -> dict[str, Any]:
    to = await reader.one_list(body.to)
    writes = await reader._writes()
    ids = list(body.lead_ids) if body.lead_ids is not None else []
    more: dict[str, Any] = {}
    if body.filter is not None:
        reader.require("leads:read")
        # A move already made answers for itself: its people are no longer where they were.
        if body.preview or not await writes.moved_before(body.request_id):
            ids, matching = await reader.chosen(body.filter)
            if not ids:
                raise ApiError(404, "no_leads", "No leads match that filter.")
            if matching > len(ids):
                more = {
                    "matching": matching,
                    "remaining": matching - len(ids),
                    "next_after": str(ids[-1]),
                }
    answer, _ = await reader._write(
        writes.move_to_list(
            ids,
            to,
            request_id=body.request_id,
            places=body.places,
            unarchive=body.unarchive,
            let_owners_open=body.let_owners_open,
            confirm_amount=body.confirm_amount,
            preview=body.preview,
            preview_sha=body.preview_sha,
        )
    )
    return {**answer, **more}


async def signal(reader: Reader, lead_id: UUID, body: SignalBody) -> tuple[dict[str, Any], int]:
    writes = await reader._writes()
    return await reader._write(writes.signal(lead_id, body.kind, at=body.at, ref=body.ref))


# ----- MCP -----------------------------------------------------------------------------------

_READS = {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False}
_WRITES = {
    "readOnlyHint": False,
    # It moves what stands, also where an undo exists.
    "destructiveHint": True,
    "idempotentHint": True,
    "openWorldHint": False,
}
TOOLS: tuple[dict[str, Any], ...] = (
    {
        "name": "list_lists",
        "title": "List the lists of people",
        "description": (
            "The lists this company keeps people in: Sales, and maybe partners, suppliers, "
            "experts or others, who are in no sales number. Each has its key, name, purpose, "
            "its word for one person and its stages. Pass a key as pipeline to list_leads, "
            "update_leads or import_leads; without it they mean Sales."
        ),
        "inputSchema": {"type": "object", "properties": {}},
        "annotations": _READS,
        "scope": "leads:read",
    },
    {
        "name": "move_to_list",
        "title": "Move people to another list",
        "description": (
            "Moves people from one of the company's lists to another, for example from Sales to "
            "Suppliers, by lead_ids or a filter (up to 1,000). Call it with preview first and "
            "tell the person what it says: how many leave the sales numbers, the won money that "
            "goes with them and where each stage goes (places changes that). After a yes, call "
            "it again with the same request_id, the preview_sha and, when won deals leave Sales, "
            "their amount in confirm_amount. Everything of theirs goes along. The whole move can "
            "be undone for 48 hours with undo_change. For an owner or admin only."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "to": {"type": "string", "description": "A list's key or name, from list_lists."},
                "lead_ids": {"type": "array", "items": {"type": "string"}, "maxItems": 1000},
                "filter": {
                    "type": "object",
                    "properties": {
                        "pipeline": {"type": "string", "description": "The list they are in now."},
                        "stage": {"type": "string"},
                        "search": {"type": "string"},
                        "unassigned": {"type": "boolean"},
                        "side": {"type": "string", "enum": ["inbound", "cold"]},
                        "source": {"type": "string"},
                        "tag": {"type": "string"},
                        "owner_id": {"type": "string"},
                        "import_id": {"type": "string"},
                        "after": {"type": "string"},
                    },
                },
                "places": {
                    "type": "object",
                    "additionalProperties": {"type": "string"},
                    "description": "Where a stage's people go when not as suggested: the key of "
                    "a row in the preview's stages, to a stage key of the new list.",
                },
                "unarchive": {
                    "type": "boolean",
                    "description": "true brings archived people back to work there.",
                },
                "let_owners_open": {
                    "type": "boolean",
                    "description": "true lets the salespeople who have them open the new list.",
                },
                "confirm_amount": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "The won rupees that leave revenue, as the preview said.",
                },
                "request_id": {
                    "type": "string",
                    "minLength": 8,
                    "maxLength": 80,
                    "description": "A new string of 8 to 80 characters for this move; the same "
                    "one again changes nothing.",
                },
                "preview": {
                    "type": "boolean",
                    "description": "true to see what would change, without changing it.",
                },
                "preview_sha": {"type": "string", "minLength": 64, "maxLength": 64},
            },
            "required": ["to", "request_id"],
        },
        "annotations": _WRITES,
        "scope": "leads:stage",
    },
)
NAMES = frozenset(tool["name"] for tool in TOOLS)


def _body(args: dict[str, Any]) -> MoveBody:
    extra = sorted(set(args) - set(_FIELDS))
    if extra:
        raise ApiError(422, "field_not_allowed", f"Not a field this tool takes: {extra[0]}.")
    try:
        return MoveBody.model_validate({k: v for k, v in args.items() if v is not None})
    except ValueError as error:
        first = error.errors()[0] if hasattr(error, "errors") else {}
        where = ".".join(str(part) for part in first.get("loc", ())) or "arguments"
        raise ApiError(422, "argument", f"{where}: {first.get('msg', 'not valid')}") from None


async def run_tool(reader: Reader, name: str, args: dict[str, Any]) -> Any:
    if name == "list_lists":
        return await lists(reader)
    if name == "move_to_list":
        return await move(reader, _body(args))
    raise KeyError(name)


# ----- routes --------------------------------------------------------------------------------


def install_lists_api(application: FastAPI, ctx: RouteContext) -> None:
    router = APIRouter(prefix="/v1/api", tags=["sales-xray-api"])
    open_reader = make_opener(ctx)

    @router.get("/lists")
    async def lists_route(request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            return JSONResponse(await lists(reader), headers=PRIVATE)

    @router.post("/lists/move")
    async def move_route(body: MoveBody, request: Request) -> JSONResponse:
        async def change() -> dict[str, Any]:
            async with open_reader(request) as reader:
                answer: dict[str, Any] = await move(reader, body)
                return answer

        return JSONResponse(await once_more(change), headers=PRIVATE)

    @router.post("/leads/{lead_id}/signals")
    async def signal_route(lead_id: UUID, body: SignalBody, request: Request) -> JSONResponse:
        async with open_reader(request) as reader:
            answer, status = await signal(reader, lead_id, body)
            return JSONResponse(answer, status_code=status, headers=PRIVATE)

    application.include_router(router)


__all__ = ["NAMES", "TOOLS", "install_lists_api", "run_tool"]
