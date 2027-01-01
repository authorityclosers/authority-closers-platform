"""What an owner or admin lets their own connected app do across the team's leads: see who
is waiting for a salesperson and give them out, tag many at once, set the rules for new
leads, and change the lead stages (owner, 19 Dec 2026; docs/product/ai-writes.md,
"Amended 19 Dec").

Each tool needs its own line on the Allow screen (``scopes.MANAGER_SCOPES``) and the person
to be an owner or admin now: the role is read at every call. The owner's "Pause changes from
apps" stops them all. Moves and hand-overs go through ``AiWrites`` (its ledger, history line
and undo); tags, rules and stages write one event in the workspace's audit log with what was
there before, which ``undo_request`` puts back for 7 days unless someone changed it since.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import timedelta
from typing import Annotated, Any, Final, Literal
from uuid import UUID, uuid5

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy import func, select, text

from ac_platform.audit.models import AuditEvent
from ac_platform.audit.service import append_audit_event
from ac_platform.integrations import tiers, write_policy
from ac_platform.integrations.ai_writes import AiWrites
from ac_platform.integrations.api_http import ApiError, BulkFilter, Reader, UndoRequestBody
from ac_platform.integrations.scopes import (
    LEADS_GIVE,
    LEADS_MANAGE,
    MANAGER_SCOPES,
    STAGES_MANAGE,
)
from ac_platform.lead_desk import routing_rules, tags
from ac_platform.lead_desk.contracts import APP_CHANGE_UNDO_DAYS
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.history import worked
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.models import Lead, LeadTag
from ac_platform.lead_desk.sides import COLD
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.lead_desk.vocabulary import OPEN_STAGES, SOURCE_LABELS
from ac_platform.tenancy.roles import can

_NAMESPACE = UUID("0d2f6f0e-9a43-4b57-8d0f-51c7b2f3a619")
_LOCK: Final = 0x5358_4D47  # "SXMG": one set-up change at a time in a workspace
SETUPS_PER_DAY: Final = 200
CHANGED: Final = "ai_app.setup_changed"
UNDONE: Final = "ai_app.setup_undone"
_ORG_ONLY = (
    "Leads are kept in organisations, not Personal. Switch to the organisation in Sales XRay, "
    "then connect this app again."
)
_OWNER = "Only the organisation's owners and admins can do this."


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class _Change(_Body):
    request_id: str = Field(
        min_length=8,
        max_length=80,
        description="A new string of 8 to 80 characters for this change; the same one again "
        "changes nothing. Keep it: undo_request takes it.",
    )
    preview: bool = Field(
        default=False, description="true to see what would change, without changing it."
    )


class _ManyLeads(_Change):
    lead_ids: list[UUID] | None = Field(default=None, min_length=1, max_length=1000)
    where: BulkFilter | None = Field(
        default=None,
        description="Which leads, instead of lead_ids: unassigned true for the ones nobody has, "
        "source (the list's name from leads_to_give), side, stage, tag, owner_id or import_id. "
        "The first 1,000 that match are taken; when more remain, the answer's next_after goes "
        "in where.after with a new request_id.",
    )
    preview_sha: str | None = Field(
        default=None,
        min_length=64,
        max_length=64,
        description="Above 5 leads: the preview_sha the preview answered.",
    )

    @model_validator(mode="after")
    def _one(self) -> _ManyLeads:
        if (self.lead_ids is None) == (self.where is None):
            raise ValueError("Send lead_ids or where, one of them.")
        return self


class WaitingBody(_Body):
    pipeline: str | None = Field(
        default=None,
        max_length=40,
        description="One list's key, for a list beside sales; leave it out for sales leads.",
    )


class GiveBody(_ManyLeads):
    to: list[UUID] = Field(
        default_factory=list,
        max_length=50,
        description="The salespeople who get them: person_id from leads_to_give.",
    )
    how: Literal["one_person", "even", "balanced", "by_source", "by_city"] | None = Field(
        default=None,
        description="One person, or shared: even (the same number each), balanced (whoever has "
        "fewer open leads gets more), by_source or by_city (send groups). Left out: one_person "
        "for one name, even for more.",
    )
    groups: dict[str, list[UUID]] = Field(
        default_factory=dict,
        max_length=100,
        description="For by_source or by_city: the source or city, and who gets its leads.",
    )
    move_given: bool = Field(
        default=False,
        description="true also moves leads that one of these people already has (shares only).",
    )


TagName = Annotated[str, Field(min_length=1, max_length=32)]


class TagBody(_ManyLeads):
    add: list[TagName] = Field(
        default_factory=list, max_length=10, description="Tag names; a new name makes the tag."
    )
    remove: list[TagName] = Field(default_factory=list, max_length=10)


class RulesBody(_Change):
    rules: list[routing_rules.Rule] = Field(
        max_length=routing_rules.MAX_RULES,
        description="ALL the rules, top to bottom: what you leave out is removed, so start from "
        "get_lead_rules. The first that fits a new lead decides. Each has a name, enabled, "
        "when (conditions, all of which must fit; none means every new lead), give_to (one "
        "person_id, or several who take turns) and, to split by percent, shares (one whole "
        "number per person, adding up to 100). A condition is {field, values}: field is "
        "source, city, language, interest or form.",
    )


class NewStage(_Body):
    name: str = Field(min_length=1, max_length=40)
    after: str | None = Field(
        default=None, max_length=40, description="The key of the stage it comes after."
    )
    counts_as: Literal["follow_up", "interested", "not_connected", "won", "lost"] | None = Field(
        default=None, description="What it means; left out, read from its name."
    )


class StageName(_Body):
    key: str = Field(min_length=1, max_length=40)
    name: str = Field(min_length=1, max_length=40)


class StagesBody(_Change):
    add: list[NewStage] = Field(default_factory=list, max_length=10)
    rename: list[StageName] = Field(default_factory=list, max_length=30)
    order: list[str] | None = Field(
        default=None,
        max_length=60,
        description="Every stage's key from get_stages, in the order you want. Not with add.",
    )


_READS = {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False}
_WRITES = {
    "readOnlyHint": False,
    "destructiveHint": False,
    "idempotentHint": True,
    "openWorldHint": False,
}
# Writes that replace, move or take away something that stands; an undo doesn't change that.
_CHANGES = {**_WRITES, "destructiveHint": True}
_NONE = {"type": "object", "properties": {}, "additionalProperties": False}


def _schema(model: type[BaseModel]) -> dict[str, Any]:
    """A tool's input with every nested shape written out: not every AI app follows $ref."""
    whole = model.model_json_schema()
    shapes = whole.pop("$defs", {})

    def plain(value: Any) -> Any:
        if isinstance(value, list):
            return [plain(item) for item in value]
        if not isinstance(value, dict):
            return value
        if "$ref" in value:
            named = shapes[str(value["$ref"]).rsplit("/", 1)[-1]]
            # The class's own note is for this code's readers, not the app's.
            shape = {key: item for key, item in named.items() if key != "description"}
            return plain({**shape, **{k: v for k, v in value.items() if k != "$ref"}})
        return {key: plain(item) for key, item in value.items()}

    found = plain(whole)
    found.pop("description", None)
    assert isinstance(found, dict)
    return found


TOOLS: tuple[dict[str, Any], ...] = (
    {
        "name": "leads_to_give",
        "title": "Leads waiting for a salesperson",
        "description": (
            "For an owner or admin: the open leads nobody has yet, counted by side and by the "
            "list or source they came from, the salespeople with how many open leads each has, "
            "and whether lead rules are set. Salespeople can't see a lead until it is given."
        ),
        "inputSchema": _schema(WaitingBody),
        "annotations": _READS,
        "scope": LEADS_GIVE,
    },
    {
        "name": "give_leads",
        "title": "Give leads to salespeople",
        "description": (
            "Gives open leads to one salesperson, or shares them out (even, balanced, "
            'by_source, by_city), chosen by lead_ids or where, for example {"unassigned": true, '
            '"source": "Lead sheet: call first"}. With move_given, leads a colleague already '
            "has move too. Each new salesperson is told in Sales XRay. preview true answers the "
            "numbers and a preview_sha; above 5 leads the change needs that preview_sha. Closed "
            "leads never move. undo_request takes it all back for 7 days."
        ),
        "inputSchema": _schema(GiveBody),
        "annotations": _CHANGES,
        "scope": LEADS_GIVE,
    },
    {
        "name": "get_lead_rules",
        "title": "Read the rules for new leads",
        "description": (
            "Who gets a new lead: the rules from top to bottom, the sources and forms a rule "
            "can name, and the salespeople a rule can give to."
        ),
        "inputSchema": _NONE,
        "annotations": _READS,
        "scope": LEADS_GIVE,
    },
    {
        "name": "set_lead_rules",
        "title": "Set the rules for new leads",
        "description": (
            "Replaces the rules for who gets each new lead from now on; leads already here "
            "don't move. The list sent is the whole list: a rule left out is removed. preview "
            "true answers the result without saving. undo_request puts the old rules back for 7 "
            "days."
        ),
        "inputSchema": _schema(RulesBody),
        "annotations": _CHANGES,
        "scope": LEADS_GIVE,
    },
    {
        "name": "tag_leads",
        "title": "Tag leads",
        "description": (
            "Adds tags to one or many leads, or takes tags off, by tag name; a new name makes "
            "the tag. preview true answers what would change and a preview_sha; above 5 leads "
            "the change needs that preview_sha. undo_request takes it back for 7 days."
        ),
        "inputSchema": _schema(TagBody),
        "annotations": _CHANGES,
        "scope": LEADS_MANAGE,
    },
    {
        "name": "get_stages",
        "title": "Read the lead stages",
        "description": "The main pipeline's stages in order, with how many leads are in each.",
        "inputSchema": _NONE,
        "annotations": _READS,
        "scope": STAGES_MANAGE,
    },
    {
        "name": "set_stages",
        "title": "Change the lead stages",
        "description": (
            "Adds, renames or reorders the main pipeline's stages for the whole team; everyone "
            "sees the new list at once. A stage can't be removed here. preview true answers the "
            "new list without saving. undo_request puts the old list back for 7 days, unless a "
            "new stage has leads."
        ),
        "inputSchema": _schema(StagesBody),
        "annotations": _CHANGES,
        "scope": STAGES_MANAGE,
    },
    {
        "name": "undo_request",
        "title": "Undo everything one request changed",
        "description": (
            "Takes back all this connection changed with one request_id in the last 7 days: "
            "leads given out, moved or tagged, the lead rules or the stages. What someone "
            "changed since stays as it is, and the answer says so."
        ),
        "inputSchema": _schema(UndoRequestBody),
        "annotations": _CHANGES,
        "scope": tuple(MANAGER_SCOPES),
    },
)
NAMES = frozenset(tool["name"] for tool in TOOLS)


def eligible(reader: Reader) -> bool:
    """An owner's or admin's own app, in their organisation."""
    return (
        reader.caller.reach == "person"
        and not reader.caller.personal_workspace
        and can(reader.caller.role, "org.manage")
    )


def _require(reader: Reader, scope: str) -> None:
    if reader.caller.personal_workspace:
        raise ApiError(403, "organisation_only", _ORG_ONLY)
    if not eligible(reader):
        raise ApiError(403, "owners_admins_only", _OWNER)
    if scope not in reader.consented():
        if scope in reader.key.scopes:
            raise ApiError(403, "plan_scope", tiers.not_included(reader.platform, scope))
        raise ApiError(
            403,
            "scope_missing",
            f"This app wasn't allowed to: {MANAGER_SCOPES[scope]}. {write_policy.RECONNECT}",
        )


def _parse(model: Any, args: dict[str, Any]) -> Any:
    try:
        return model.model_validate(args)
    except ValidationError as error:
        first = error.errors(include_input=False, include_url=False)[0]
        where = ".".join(str(part) for part in first["loc"]) or "arguments"
        why = first["msg"].removeprefix("Value error, ")
        raise ApiError(422, "argument", f"{where}: {why}") from None


async def run(reader: Reader, name: str, args: dict[str, Any]) -> dict[str, Any]:
    tool = next(item for item in TOOLS if item["name"] == name)
    if name == "undo_request":
        if not reader.consented():
            _require(reader, LEADS_MANAGE)
        return await undo_request(reader, _parse(UndoRequestBody, args))
    _require(reader, tool["scope"])
    try:
        if name == "leads_to_give":
            return await leads_to_give(reader, _parse(WaitingBody, args).pipeline)
        if name == "give_leads":
            return await give_leads(reader, _parse(GiveBody, args))
        if name == "tag_leads":
            return await tag_leads(reader, _parse(TagBody, args))
        if name == "get_lead_rules":
            return _rules_view(await reader._desk().routing_view())
        if name == "set_lead_rules":
            return await set_lead_rules(reader, _parse(RulesBody, args))
        if name == "get_stages":
            return await get_stages(reader)
        return await set_stages(reader, _parse(StagesBody, args))
    except DeskError as error:
        raise ApiError(error.status, "lead_desk", str(error)) from None
    except journeys.JourneyError as error:
        raise ApiError(422, "stages", str(error)) from None


# ----- giving leads out -----------------------------------------------------------------------


async def _selected(reader: Reader, body: _ManyLeads) -> tuple[list[UUID], int]:
    if body.lead_ids is not None:
        ids = list(dict.fromkeys(body.lead_ids))
        return ids, len(ids)
    assert body.where is not None
    where = body.where
    if where.stage is None:
        # Only open leads are worked on and given out.
        where = where.model_copy(update={"stage": "open"})
    return await reader.chosen(where)


async def leads_to_give(reader: Reader, pipeline: str | None = None) -> dict[str, Any]:
    desk = reader._desk()
    in_list = await desk.list_leads(pipeline)
    side = func.coalesce(Lead.pipeline == COLD, False)
    rows = (
        await reader.session.execute(
            select(side, Lead.source, Lead.source_label, func.count())
            .where(
                Lead.tenant_id == reader.key.tenant_id,
                Lead.owner_person_id.is_(None),
                Lead.stage.in_(OPEN_STAGES),
                worked(),
                *in_list,
            )
            .group_by(side, Lead.source, Lead.source_label)
            .order_by(func.count().desc())
        )
    ).all()
    waiting = sum(int(count) for *_, count in rows)
    groups = [
        {
            # As give_leads' where.source takes it: the list's own name, else the kind.
            "source": label if label and label not in SOURCE_LABELS else source,
            "side": "cold" if cold else "inbound",
            "leads": int(count),
        }
        for cold, source, label, count in rows[:50]
    ]
    team = await reader.team()
    view = await desk.routing_view()
    on = [rule for rule in view.rules if rule.enabled]
    return {
        "waiting": waiting,
        "by_source": groups,
        "people": [
            {
                key: person[key]
                for key in ("person_id", "name", "role", "takes_new_leads", "open_leads")
            }
            for person in team["people"]
        ],
        "lead_rules": {"set": bool(on), "count": len(on)},
        "next_question": (
            f"{waiting:,} leads have no salesperson, so your salespeople can't see them. "
            "Who should get them?"
            if waiting
            else None
            if on
            else "Who should get each new lead from now on?"
        ),
    }


async def give_leads(reader: Reader, body: GiveBody) -> dict[str, Any]:
    ids, matching = await _selected(reader, body)
    how = body.how or ("one_person" if len(body.to) == 1 and not body.groups else "even")
    if how in ("by_source", "by_city"):
        if not body.groups:
            raise ApiError(422, "groups", "Say who gets each source or city (groups).")
    elif not body.to:
        raise ApiError(422, "to", "Say who gets them (to): person_id from leads_to_give.")
    if not body.preview and await _event(reader, CHANGED, _command(reader, body.request_id)):
        raise ApiError(409, "request_reused", "That request_id was used for another change.")
    writes = await reader._writes()
    answer, _ = await reader._write(
        writes.share_out(
            ids,
            rule=how,
            people=list(dict.fromkeys(body.to)),
            # leads_to_give names a list without a label by its kind; sharing by its words.
            groups={SOURCE_LABELS.get(name, name): who for name, who in body.groups.items()}
            if how == "by_source"
            else body.groups,
            spread_all=body.move_given,
            request_id=body.request_id,
            asked=body.where.model_dump(mode="json", exclude_none=True) if body.where else None,
            preview=body.preview,
            preview_sha=body.preview_sha,
        )
    )
    more = matching - len(ids)
    if more > 0 and not answer.get("replayed"):
        answer = {
            **answer,
            "matching": matching,
            "remaining": more,
            "next_after": str(ids[-1]),
            "next": f"{more:,} more match. Give these first, then the rest: where.after with "
            "this next_after, and a new request_id.",
        }
    return answer


# ----- one set-up change: its replay, its audit event, its undo -------------------------------


def _command(reader: Reader, request_id: str) -> UUID:
    if not write_policy.request_ok(request_id):
        raise ApiError(422, "request_id", "Use 8 to 80 visible characters for the request_id.")
    return uuid5(_NAMESPACE, f"{reader.key.tenant_id}:{reader.key.key_id}:{request_id}")


async def _event(reader: Reader, action: str, command: UUID) -> AuditEvent | None:
    found: AuditEvent | None = await reader.session.scalar(
        select(AuditEvent)
        .where(
            AuditEvent.tenant_id == reader.key.tenant_id,
            AuditEvent.action == action,
            AuditEvent.request_id == f"app:{command}",
        )
        .limit(1)
    )
    return found


async def _room(reader: Reader) -> None:
    """Set-up changes and tagged leads have a day's limit too, like an app's other changes."""
    desk = reader._desk()
    result = AuditEvent.payload["result"]
    count, minute, tagged = (
        await reader.session.execute(
            select(
                func.count(),
                func.count().filter(AuditEvent.occurred_at >= desk.now - timedelta(minutes=1)),
                func.coalesce(func.sum(result["changed"].as_integer()), 0),
            ).where(
                AuditEvent.tenant_id == reader.key.tenant_id,
                AuditEvent.action == CHANGED,
                AuditEvent.occurred_at >= desk.now - timedelta(hours=24),
            )
        )
    ).one()
    if minute >= write_policy.PER_MINUTE:
        raise ApiError(429, "cap_reached", "Too many changes this minute. Wait a minute.")
    if count >= SETUPS_PER_DAY or tagged >= write_policy.CONSENTED_PER_CONNECTION:
        raise ApiError(
            429,
            "cap_reached",
            "Apps changed as much here as they may in a day. Do the rest tomorrow, or in "
            "Sales XRay.",
        )


async def _begin(reader: Reader, *, preview: bool) -> None:
    """One set-up change at a time, and none while the owner has paused apps."""
    if not preview:
        await reader.session.execute(
            text("SELECT pg_advisory_xact_lock(:lock, hashtext(:tenant))"),
            {"lock": _LOCK, "tenant": str(reader.key.tenant_id)},
        )
    _, config = await reader._desk().settings()
    if write_policy.switch(config.get("ai_writes"))["paused"]:
        raise ApiError(403, "writes_paused", "An owner has paused changes from apps here.")


async def _replayed(
    reader: Reader, what: str, request_id: str, intent: dict[str, Any]
) -> dict[str, Any] | None:
    command = _command(reader, request_id)
    seen = await _event(reader, CHANGED, command)
    if seen is None:
        if await (await reader._writes()).used(request_id):
            raise ApiError(409, "request_reused", "That request_id was used for another change.")
        await _room(reader)
        return None
    if seen.payload.get("what") != what or seen.payload.get("intent") != intent:
        raise ApiError(409, "request_reused", "That request_id was used for another change.")
    again = {**seen.payload["result"], "replayed": True}
    if await _event(reader, UNDONE, command) is not None:
        again |= {"undone": True, "next": "It was undone. Use a new request_id to do it again."}
    return again


async def _keep(
    reader: Reader,
    action: str,
    command: UUID,
    what: str,
    *,
    intent: dict[str, Any],
    result: dict[str, Any],
    before: Any,
    after: Any,
) -> None:
    await append_audit_event(
        reader.session,
        tenant_id=reader.key.tenant_id,
        actor_person_id=reader.key.acting_person_id,
        actor_type="ai_app",
        action=action,
        resource_type="lead_setup",
        resource_id=what,
        payload={
            "what": what,
            "intent": intent,
            "result": result,
            "before": before,
            "after": after,
            "provenance": {
                "via": "connection",
                "connection_id": str(reader.key.key_id),
                "app": await reader.app_name(),
            },
        },
        request_id=f"app:{command}",
    )


def _until(desk: LeadDesk) -> str:
    return (desk.now + timedelta(days=APP_CHANGE_UNDO_DAYS)).isoformat()


async def undo_request(reader: Reader, body: UndoRequestBody) -> dict[str, Any]:
    command = _command(reader, body.request_id)
    event = await _event(reader, CHANGED, command)
    if event is None:
        return await reader.undo_request(body)
    what = event.payload["what"]
    _require(reader, {"tags": LEADS_MANAGE, "rules": LEADS_GIVE, "stages": STAGES_MANAGE}[what])
    await _begin(reader, preview=False)
    done = await _event(reader, UNDONE, command)
    if done is not None:
        return {**done.payload["result"], "replayed": True}
    desk = reader._desk()
    if event.occurred_at < desk.now - write_policy.UNDO_WINDOW:
        raise ApiError(409, "undo_over", "That was more than 7 days ago, so it stays.")
    before, after = event.payload["before"], event.payload["after"]
    try:
        async with reader.session.begin_nested():
            if what == "tags":
                result = await _undo_tags(reader, desk, command, before)
            elif what == "rules":
                result = await _undo_rules(desk, before, after)
            else:
                result = await _undo_stages(desk, before, after)
    except DeskError as error:
        raise ApiError(error.status, "lead_desk", str(error)) from None
    except journeys.JourneyError as error:
        raise ApiError(422, "stages", str(error)) from None
    result = {"undone": what, "request_id": body.request_id, **result}
    await _keep(reader, UNDONE, command, what, intent={}, result=result, before=after, after=before)
    return result


# ----- tags -----------------------------------------------------------------------------------


def _names(values: Sequence[str]) -> list[str]:
    found: dict[str, str] = {}
    for value in values:
        name = " ".join(write_policy.clean_text(value).split())[:32]
        if name:
            found.setdefault(name.casefold(), name)
    return list(found.values())


async def tag_leads(reader: Reader, body: TagBody) -> dict[str, Any]:
    add, remove = _names(body.add), _names(body.remove)
    if not add and not remove:
        raise ApiError(422, "tags", "Say which tags to add or take off.")
    if {name.casefold() for name in add} & {name.casefold() for name in remove}:
        raise ApiError(422, "tags", "The same tag can't be added and taken off.")
    command = _command(reader, body.request_id)
    intent = body.model_dump(mode="json", exclude={"preview", "preview_sha", "request_id"})
    await _begin(reader, preview=body.preview)
    if not body.preview:
        seen = await _replayed(reader, "tags", body.request_id, intent)
        if seen is not None:
            return seen
    desk = reader._desk()
    ids, matching = await _selected(reader, body)
    if not ids:
        raise ApiError(404, "no_leads", "No leads match that.")
    here = {
        tag.name.casefold(): tag
        for tag in await reader.session.scalars(
            select(LeadTag).where(LeadTag.tenant_id == reader.key.tenant_id)
        )
    }
    unknown = [name for name in remove if name.casefold() not in here]
    if unknown:
        raise ApiError(404, "tag_unknown", f"No tag called {unknown[0]} here.")
    sha = AiWrites.bulk_sha(ids, {"tags": {"add": add, "remove": remove}})
    base: dict[str, Any] = {
        "action": "tags",
        "add": add,
        "remove": remove,
        "new_tags": [name for name in add if name.casefold() not in here],
        "leads": len(ids),
        **(
            {
                "matching": matching,
                "remaining": matching - len(ids),
                "next_after": str(ids[-1]),
            }
            if matching > len(ids)
            else {}
        ),
    }
    if body.preview:
        return {"preview": True, **base, "preview_sha": sha}
    if len(ids) > write_policy.PREVIEW_ABOVE and body.preview_sha != sha:
        raise ApiError(
            409,
            "preview_first",
            f"Above {write_policy.PREVIEW_ABOVE} leads, preview first and send its preview_sha. "
            "If you did, the leads changed: preview again.",
        )
    made = [
        here.get(name.casefold())
        or await tags._make(desk, uuid5(command, f"tag:{name.casefold()}"), name, None)
        for name in add
    ]
    leads = list(
        await reader.session.scalars(
            select(Lead)
            .where(
                Lead.tenant_id == reader.key.tenant_id, Lead.id.in_(ids), Lead.binned_at.is_(None)
            )
            .order_by(Lead.id)
            .with_for_update()
        )
    )
    full: set[UUID] = set()
    changed = await tags.apply(
        desk,
        leads,
        add=made,
        remove=[here[name.casefold()] for name in remove],
        command_id=command,
        actor=reader.key.acting_person_id,
        extra={"by_app": {"label": (await reader.app_name() or "An app")[:80]}},
        over="skip",
        full=full,
    )
    result = {
        **base,
        "changed": len(changed),
        **({"full": len(full)} if full else {}),
        "request_id": body.request_id,
        "undo_until": _until(desk),
    }
    # Ids only, by what changed on them: the undo puts back exactly that.
    groups: dict[tuple[tuple[str, ...], tuple[str, ...]], list[str]] = {}
    for lead_id, (added, removed) in changed.items():
        key = (tuple(str(tag.id) for tag in added), tuple(str(tag.id) for tag in removed))
        groups.setdefault(key, []).append(str(lead_id))
    await _keep(
        reader,
        CHANGED,
        command,
        "tags",
        intent=intent,
        result=result,
        before=[
            {"added": list(added), "removed": list(removed), "leads": found}
            for (added, removed), found in groups.items()
        ],
        after=None,
    )
    return result


async def _undo_tags(
    reader: Reader, desk: LeadDesk, command: UUID, before: list[dict[str, Any]]
) -> dict[str, Any]:
    known = {
        str(tag.id): tag
        for tag in await reader.session.scalars(
            select(LeadTag).where(LeadTag.tenant_id == desk.tenant_id)
        )
    }
    count = 0
    for group in before:
        leads = list(
            await reader.session.scalars(
                select(Lead)
                .where(
                    Lead.tenant_id == desk.tenant_id,
                    Lead.id.in_([UUID(item) for item in group["leads"]]),
                    Lead.binned_at.is_(None),
                )
                .order_by(Lead.id)
                .with_for_update()
            )
        )
        count += len(
            await tags.apply(
                desk,
                leads,
                add=[known[item] for item in group["removed"] if item in known],
                remove=[known[item] for item in group["added"] if item in known],
                command_id=uuid5(command, "undo"),
                actor=desk.viewer.person_id,
                extra={"by_app": {"label": (await reader.app_name() or "An app")[:80]}},
                over="skip",
                full=set(),
            )
        )
    return {"leads": count}


# ----- the rules for new leads ------------------------------------------------------------------


def _rule_rows(rules: Sequence[routing_rules.Rule]) -> list[dict[str, Any]]:
    return [rule.model_dump(mode="json") for rule in rules]


def _in_words(rules: Sequence[routing_rules.Rule], names: dict[UUID, str]) -> list[str]:
    """Each rule in a sentence, to read back to the person."""
    lines = []
    for rule in rules:
        people = [names.get(person, "someone no longer here") for person in rule.give_to]
        if rule.shares:
            who = ", ".join(
                f"{name} {share}%" for name, share in zip(people, rule.shares, strict=True)
            )
        else:
            who = people[0] if len(people) == 1 else f"{', '.join(people)} in turn"
        when = " and ".join(
            f"{item.field} is {' or '.join(item.values)}"
            if item.values
            else f"{item.field} matches"
            for item in rule.when
        )
        off = "" if rule.enabled else " (off)"
        lines.append(f"{f'When {when}' if when else 'Every new lead'}: {who}{off}")
    return lines


def _rules_view(view: routing_rules.RoutingView) -> dict[str, Any]:
    names = {person.person_id: person.name for person in view.people}
    return {
        "rules": _rule_rows(view.rules),
        "in_words": _in_words(view.rules, names),
        "sources": view.sources,
        "forms": [{"id": form.id, "name": form.name} for form in view.forms],
        "people": [
            {
                "person_id": str(person.person_id),
                "name": person.name,
                "takes_new_leads": person.available,
                "open_leads": person.open_leads,
            }
            for person in view.people
        ],
        "next_question": None if view.rules else "Who should get each new lead from now on?",
    }


async def set_lead_rules(reader: Reader, body: RulesBody) -> dict[str, Any]:
    command = _command(reader, body.request_id)
    intent = body.model_dump(mode="json", exclude={"preview", "request_id"})
    await _begin(reader, preview=body.preview)
    if not body.preview:
        seen = await _replayed(reader, "rules", body.request_id, intent)
        if seen is not None:
            return seen
    desk = reader._desk()
    now = await desk.routing_view()
    names = {person.person_id: person.name for person in now.people}
    stranger = next((p for rule in body.rules for p in rule.give_to if p not in names), None)
    if stranger is not None:
        raise ApiError(
            422, "person_unknown", "A rule names someone who isn't a salesperson on this team."
        )
    words = {"before": _in_words(now.rules, names), "after": _in_words(body.rules, names)}
    if body.preview:
        return {"preview": True, "action": "rules", **words}
    saved = await desk.save_routing(
        routing_rules.RoutingCommand(
            expected_revision=now.revision,
            rules=tuple(body.rules),
            value_answer=now.value_answer,
        )
    )
    result = {
        "action": "rules",
        **words,
        "request_id": body.request_id,
        "undo_until": _until(desk),
    }
    await _keep(
        reader,
        CHANGED,
        command,
        "rules",
        intent=intent,
        result=result,
        before=_rule_rows(now.rules),
        after=_rule_rows(saved.rules),
    )
    return result


async def _undo_rules(
    desk: LeadDesk, before: list[dict[str, Any]], after: list[dict[str, Any]]
) -> dict[str, Any]:
    now = await desk.routing_view()
    if _rule_rows(now.rules) != after:
        raise ApiError(
            409, "changed_since", "Someone changed the lead rules since, so they stay as they are."
        )
    saved = await desk.save_routing(
        routing_rules.RoutingCommand(
            expected_revision=now.revision,
            rules=tuple(routing_rules.Rule.model_validate(rule) for rule in before),
            value_answer=now.value_answer,
        )
    )
    names = {person.person_id: person.name for person in saved.people}
    return {"now": _in_words(saved.rules, names)}


# ----- the stages -------------------------------------------------------------------------------


async def get_stages(reader: Reader) -> dict[str, Any]:
    journey = await journeys.read(reader.session, reader.key.tenant_id, journeys.MAIN_PIPELINE)
    counts = await journeys.lead_counts(reader.session, reader.key.tenant_id, journey)
    return {
        "stages": [
            {
                "key": stage.key,
                "name": stage.label,
                "counts_as": stage.kind,
                "leads": counts.get(stage.key, 0),
            }
            for stage in journey.live
        ]
    }


def _stage_list(
    body: StagesBody, before: journeys.Journey, counts: dict[str, int]
) -> tuple[journeys.Stage, ...]:
    live = [stage.key for stage in before.live]
    labels = {stage.key: stage.label for stage in before.live}
    for item in body.rename:
        if item.key not in labels:
            raise journeys.JourneyError(f"There is no stage with the key {item.key}.")
        labels[item.key] = write_policy.clean_text(item.name)
    if body.order is not None:
        if body.add:
            raise journeys.JourneyError("Add the stage first, then reorder them.")
        if sorted(body.order) != sorted(live):
            raise journeys.JourneyError("order names every stage here once, by its key.")
        live = list(body.order)
    wanted: list[dict[str, Any]] = [{"key": key, "label": labels[key]} for key in live]
    kinds = {stage.key: stage.kind for stage in before.live}
    for new in body.add:
        row: dict[str, Any] = {"label": write_policy.clean_text(new.name)}
        if new.counts_as is not None:
            row["kind"] = new.counts_as
        if new.after is not None:
            place = next((i for i, w in enumerate(wanted) if w.get("key") == new.after), None)
            if place is None:
                raise journeys.JourneyError(f"There is no stage with the key {new.after}.")
            # Several after the same stage keep the order they were sent in.
            place += 1
            while place < len(wanted) and "key" not in wanted[place]:
                place += 1
        else:
            # Before the first stage that closes a lead.
            place = next(
                (
                    i
                    for i, w in enumerate(wanted)
                    if "key" in w and kinds[w["key"]] in journeys.CLOSED_KINDS
                ),
                len(wanted),
            )
        wanted.insert(place, row)
    stages = journeys.build(wanted, before, counts)
    return _reachable(stages, before)


def _reachable(
    stages: tuple[journeys.Stage, ...], before: journeys.Journey
) -> tuple[journeys.Stage, ...]:
    """In a list whose stages say where a lead may go next, a new open stage can be reached
    from every open one; else no lead could ever be moved to it."""
    from dataclasses import replace

    new = [s.key for s in stages if s.key not in before.by_key and s.kind in journeys.OPEN_KINDS]
    if not new:
        return stages
    return tuple(
        replace(stage, moves=(*stage.moves, *(key for key in new if key not in stage.moves)))
        if stage.moves is not None and stage.kind not in journeys.CLOSED_KINDS
        else stage
        for stage in stages
    )


def _stage_rows(stages: Sequence[journeys.Stage]) -> list[dict[str, Any]]:
    return [stage.as_json() for stage in stages]


async def set_stages(reader: Reader, body: StagesBody) -> dict[str, Any]:
    if not (body.add or body.rename or body.order):
        raise ApiError(422, "stages", "Say what to add, rename or reorder.")
    command = _command(reader, body.request_id)
    intent = body.model_dump(mode="json", exclude={"preview", "request_id"})
    await _begin(reader, preview=body.preview)
    if not body.preview:
        seen = await _replayed(reader, "stages", body.request_id, intent)
        if seen is not None:
            return seen
    desk = reader._desk()
    before = await journeys.read(reader.session, desk.tenant_id, journeys.MAIN_PIPELINE)
    counts = await journeys.lead_counts(reader.session, desk.tenant_id, before)
    stages = _stage_list(body, before, counts)
    shown = {
        "before": [stage.label for stage in before.live],
        "after": [stage.label for stage in stages if not stage.archived],
        "added": [
            {"key": stage.key, "name": stage.label, "counts_as": stage.kind}
            for stage in stages
            if stage.key not in before.by_key
        ],
    }
    if body.preview:
        return {"preview": True, "action": "stages", **shown}
    saved = await journeys.save(
        reader.session,
        desk.tenant_id,
        stages=stages,
        industry=before.industry,
        expected_version=before.version,
        note=journeys.change_note(before, stages),
        by=desk.viewer.person_id,
        now=desk.now,
        pipeline=journeys.MAIN_PIPELINE,
    )
    result = {
        "action": "stages",
        **shown,
        "request_id": body.request_id,
        "undo_until": _until(desk),
    }
    await _keep(
        reader,
        CHANGED,
        command,
        "stages",
        intent=intent,
        result=result,
        before=_stage_rows(before.stages),
        after=_stage_rows(saved.stages),
    )
    return result


async def _undo_stages(
    desk: LeadDesk, before: list[dict[str, Any]], after: list[dict[str, Any]]
) -> dict[str, Any]:
    now = await journeys.read(desk.db, desk.tenant_id, journeys.MAIN_PIPELINE)
    if _stage_rows(now.stages) != after:
        raise ApiError(
            409, "changed_since", "Someone changed the stages since, so they stay as they are."
        )
    counts = await journeys.lead_counts(desk.db, desk.tenant_id, now)
    old = {stage["key"] for stage in before}
    used = next((s for s in now.stages if s.key not in old and counts.get(s.key, 0)), None)
    if used is not None:
        raise ApiError(
            409, "stage_in_use", f"{used.label} has leads in it now. Move them first, then undo."
        )
    stages = journeys.build(
        [
            {
                "key": stage["key"],
                "label": stage["label"],
                **({"moves": stage["moves"]} if "moves" in stage else {}),
            }
            for stage in before
            if not stage.get("archived")
        ],
        now,
        counts,
    )
    saved = await journeys.save(
        desk.db,
        desk.tenant_id,
        stages=stages,
        industry=now.industry,
        expected_version=now.version,
        note="Put the earlier stages back",
        by=desk.viewer.person_id,
        now=desk.now,
        pipeline=journeys.MAIN_PIPELINE,
    )
    return {"now": [stage.label for stage in saved.live]}


__all__ = ["CHANGED", "NAMES", "TOOLS", "UNDONE", "eligible", "run"]
