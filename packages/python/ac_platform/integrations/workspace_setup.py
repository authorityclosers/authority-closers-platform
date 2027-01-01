"""Onboarding for a person's connected app in its selected organisation."""

from __future__ import annotations

from datetime import timedelta
from typing import Annotated, Any, Literal
from uuid import UUID, uuid5

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ac_platform.integrations import tiers, write_policy
from ac_platform.integrations.api_http import ApiError, Reader
from ac_platform.integrations.scopes import WORKSPACE_SETUP
from ac_platform.kernel.errors import DomainError, ResourceConflict, ResourceNotFound
from ac_platform.lead_desk import routing_rules, sla
from ac_platform.lead_desk.connectors import meta
from ac_platform.lead_desk.contracts import APP_CHANGE_UNDO_DAYS
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.organisations.settings import (
    OrganisationDetails,
    OrganisationSettingsService,
    settings_result,
)
from ac_platform.tenancy.models import Organisation, Tenant
from ac_platform.tenancy.roles import can

_NAMESPACE = UUID("accf4d08-66af-40f1-98f9-6d19d260be39")
_ACTION = "organisation.setup_changed"
_UNDO = "organisation.setup_undone"
_COMPANY = "/settings/organisation"
_PERSONAL = (
    "Leads need an organisation workspace. In Sales XRay, use the workspace menu to "
    "open your organisation or choose Create an organisation. Then reconnect this app "
    "while that workspace is open."
)
_OWNER = "Only owners and admins can see or change organisation setup."
_SCOPE = "Reconnect this app and allow it to set up your organisation."
# Descriptions only. Real lead connections and routing keep their own settings and actions.
_SOURCE_FIELD = "lead_sources"
_HANDLING_FIELD = "lead_handling"
_SETUP_KEY = "workspace_onboarding"
_TARGET_FIELD = "first_call"
_RULE_FIELDS = frozenset({_SOURCE_FIELD, _HANDLING_FIELD, _TARGET_FIELD})
_DETAILS_FIELDS = frozenset(OrganisationDetails.model_fields)


class SetupBody(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    request_id: str = Field(min_length=8, max_length=80, description="A new ID for this change.")
    preview: bool = Field(default=False, description="Show the before and after without saving.")
    name: str | None = Field(default=None, min_length=2, max_length=80, description="Company name.")
    address: str | None = Field(default=None, max_length=1000)
    industry: str | None = Field(
        default=None, max_length=100, description="What the business sells."
    )
    legal_name: str | None = Field(default=None, max_length=200)
    gstin: str | None = Field(default=None, max_length=32)
    team_size: str | None = Field(default=None, max_length=80)
    website: str | None = Field(default=None, max_length=500)
    city: str | None = Field(default=None, max_length=100)
    lead_sources: list[Annotated[str, Field(min_length=1, max_length=120)]] | None = Field(
        default=None, max_length=20, description="Names of sources, such as Meta Ads or an expo."
    )
    lead_handling: str | None = Field(
        default=None, max_length=1000, description="How the team shares and follows up with leads."
    )
    first_call_minutes: Literal[5, 10, 15, 30, 60, 120] | None = Field(
        default=None, description="Enable the app's first-response limit with this many minutes."
    )
    undo_request_id: str | None = Field(
        default=None,
        min_length=8,
        max_length=80,
        description="Undo this connection's earlier setup request. Send no other setup fields.",
    )


def _input() -> dict[str, Any]:
    """What an app is asked to send. A tax number isn't: people type it in Company settings
    (a connection that sends one it was told about before is still answered)."""
    schema = SetupBody.model_json_schema()
    del schema["properties"]["gstin"]
    return schema


TOOLS: tuple[dict[str, Any], ...] = (
    {
        "name": "get_setup",
        "title": "Read workspace setup",
        "description": (
            "This workspace's company profile, how it says leads arrive and are handled, its "
            "first-call goal, the setup steps done and left, and the next setup question."
        ),
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False},
        "scope": WORKSPACE_SETUP,
    },
    {
        "name": "setup_workspace",
        "title": "Set up this organisation",
        "description": (
            "For owners and admins: saves company details, how leads arrive and are handled, or "
            "the first-response limit, replacing what was there. Only the fields sent change; "
            "name also renames the workspace for everyone. preview true answers the before and "
            "after without saving. A logo is uploaded in Company settings, at the link "
            "get_setup gives. undo_request_id puts an earlier setup change back."
        ),
        "inputSchema": _input(),
        "annotations": {
            "readOnlyHint": False,
            "destructiveHint": True,
            "idempotentHint": True,
            "openWorldHint": False,
        },
        "scope": WORKSPACE_SETUP,
    },
)
NAMES = frozenset(tool["name"] for tool in TOOLS)


def eligible(reader: Reader) -> bool:
    return reader.caller.reach == "person" and can(reader.caller.role, "org.manage")


def _require(reader: Reader) -> None:
    if reader.caller.personal_workspace:
        raise ApiError(403, "organisation_only", _PERSONAL)
    if not eligible(reader):
        raise ApiError(403, "owners_admins_only", _OWNER)
    if WORKSPACE_SETUP not in reader.key.scopes:
        raise ApiError(403, "scope_missing", _SCOPE)
    if not reader.tier.allows(WORKSPACE_SETUP):
        raise ApiError(403, "plan_scope", tiers.not_included(reader.platform, WORKSPACE_SETUP))


def _url(reader: Reader, path: str) -> str:
    return f"{reader.base or ''}{path}"


def _snapshot(profile: dict[str, object], config: dict[str, Any]) -> dict[str, Any]:
    answers = config.get(_SETUP_KEY) or {}
    return {
        **{key: profile[key] for key in _DETAILS_FIELDS},
        _SOURCE_FIELD: answers.get(_SOURCE_FIELD, []),
        _HANDLING_FIELD: answers.get(_HANDLING_FIELD, ""),
        _TARGET_FIELD: sla.as_config(sla.read(config)) if sla.KEY in config else None,
    }


def _questions(
    reader: Reader, profile: dict[str, object], answers: dict[str, Any]
) -> list[dict[str, str]]:
    questions = [
        ("name", profile["name"], "What name should Sales XRay show for your company?"),
        ("logo", profile["logo_url"], "Would you like to upload your company logo?"),
        ("address", profile["address"], "What's your company address?"),
        ("industry", profile["industry"], "What does your company sell?"),
        (_SOURCE_FIELD, answers[_SOURCE_FIELD], "Where do your leads come from?"),
        (_HANDLING_FIELD, answers[_HANDLING_FIELD], "How does your team handle a new lead?"),
        (
            "first_call_minutes",
            (answers[_TARGET_FIELD] or {}).get("on"),
            "How soon should someone call a new lead: 5, 10, 15, 30, 60 or 120 minutes?",
        ),
    ]
    return [
        {
            "field": field,
            "question": question,
            **({"upload_url": _url(reader, _COMPANY)} if field == "logo" else {}),
        }
        for field, value, question in questions
        if not value
    ]


async def get_setup(reader: Reader) -> dict[str, Any]:
    if reader.caller.personal_workspace:
        return {
            "workspace": {"kind": "personal", "name": "Personal"},
            "can_import_leads": False,
            "next_question": "Which organisation should we use for your leads?",
            "next_step": _PERSONAL,
            "app_url": _url(reader, "/"),
        }
    _require(reader)
    tenant_id = reader.key.tenant_id
    tenant = await reader.session.get(Tenant, tenant_id)
    organisation = await reader.session.get(Organisation, tenant_id)
    if tenant is None or organisation is None:
        raise ApiError(404, "organisation_missing", "No organisation selected.")
    desk = reader._desk()
    _, config = await desk.settings()
    profile = settings_result(tenant, organisation)
    answers = _snapshot(profile, config)
    if isinstance(profile["logo_url"], str):
        profile["logo_url"] = _url(reader, profile["logo_url"])

    # The same five checks as Home's setup card (dashboard/calm/team-home).
    pages = [
        page
        for page in await meta.workspace_sources(reader.session, tenant_id)
        if meta.connected(page)
        and page.active
        and (page.config or {}).get("removed") is not True
        and (page.config or {}).get("page_id")
    ]
    tests = await desk.leads(
        scope="team",
        stage=None,
        search=None,
        offset=0,
        limit=1,
        side="inbound",
        test_only=True,
        source="meta",
    )
    checks = [
        ("Invite team", len((await desk.team()).reps) > 1, "/settings/team"),
        ("Connect Facebook & Instagram", bool(pages), "/settings/sources"),
        ("Choose forms", any(meta.selected_forms(page) for page in pages), "/settings/sources"),
        (
            "Who gets new leads",
            any(rule.enabled and rule.give_to for rule in routing_rules.stored(config)),
            "/settings/lead-rules",
        ),
        ("Send a test lead", tests.total > 0, "/settings/apps"),
    ]
    steps = [{"name": name, "done": done, "url": _url(reader, path)} for name, done, path in checks]
    questions = _questions(reader, profile, answers)
    return {
        "workspace": {"kind": "organisation", "name": tenant.name, "id": str(tenant_id)},
        "profile": profile,
        "lead_sources": answers[_SOURCE_FIELD],
        "lead_handling": answers[_HANDLING_FIELD],
        "first_call_goal": answers[_TARGET_FIELD],
        "home_first_call_display_minutes": 60,
        "logo_upload_url": _url(reader, _COMPANY),
        "can_import_leads": "leads:write" in reader.key.scopes,
        "checklist": {
            "done": sum(done for _, done, _ in checks),
            "total": len(checks),
            "items": steps,
            "next": next((item for item in steps if not item["done"]), None),
        },
        "questions": questions,
        "next_question": questions[0]["question"] if questions else None,
    }


class WorkspaceSetup(OrganisationSettingsService):
    async def change(self, reader: Reader, desk: LeadDesk, body: SetupBody) -> dict[str, Any]:
        tenant_id, person_id = reader.key.tenant_id, reader.key.acting_person_id
        organisation = await self.authorize_edit(tenant_id, person_id)
        changes = body.model_dump(
            exclude={"preview", "request_id", "undo_request_id"}, exclude_none=True
        )
        action = _UNDO if body.undo_request_id else _ACTION
        # Use the same id across preview and save, scoped to this connection and tenant.
        command = self._command(reader, body.request_id)
        intent = {
            "action": action,
            "actor_person_id": str(person_id),
            "input": body.model_dump_json(exclude={"preview", "request_id"}, exclude_none=True),
        }
        prior = await self._replay(tenant_id, command, intent)
        if prior is not None and not body.preview:
            return {**prior.payload["result"], "replayed": True}

        undo_before: dict[str, Any] = {}
        if body.undo_request_id:
            original = await self._command_audit(
                tenant_id, self._command(reader, body.undo_request_id), _ACTION
            )
            if (
                original is None
                or original.occurred_at < desk.now - timedelta(days=APP_CHANGE_UNDO_DAYS)
                or not original.payload["after"]
            ):
                raise ResourceNotFound("No change from this connection to undo in the last 7 days.")
            changes = original.payload["before"]
            undo_before = original.payload["after"]

        # Match the app's company edit fence, then lock lead settings in the same order.
        company_fields = changes.keys() & _DETAILS_FIELDS
        tenant = (
            await self._lock_tenant(tenant_id)
            if company_fields and not body.preview
            else await self.session.get(Tenant, tenant_id)
        )
        assert tenant is not None
        row = (
            await desk.settings_for_edit()
            if not body.preview and changes.keys() & (_RULE_FIELDS | {"first_call_minutes"})
            else None
        )
        _, config = await desk.settings()
        if write_policy.switch(config.get("ai_writes"))["paused"]:
            raise ApiError(403, "writes_paused", "An owner has paused changes from apps here.")
        current = _snapshot(settings_result(tenant, organisation), config)
        if any(current[key] != value for key, value in undo_before.items()):
            raise ResourceConflict("These settings changed since then. Review the current setup.")
        if "first_call_minutes" in changes:
            value = sla.read(config)
            changes[_TARGET_FIELD] = sla.as_config(
                sla.SlaSettings(True, changes.pop("first_call_minutes"), value.alert_managers)
            )

        after = {key: value for key, value in changes.items() if current[key] != value}
        before = {key: current[key] for key in after}
        result = {
            "request_id": body.request_id,
            "preview": body.preview,
            "before": before,
            "after": after,
            "can_undo": bool(after) and action == _ACTION and not body.preview,
        }
        if body.preview:
            return result

        if company_fields & after.keys():
            self._apply_details(
                tenant,
                organisation,
                OrganisationDetails.model_validate(
                    {key: after.get(key, current[key]) for key in _DETAILS_FIELDS}
                ),
            )
        if row is not None and _RULE_FIELDS & after.keys():
            config = dict(row.config or {})
            answers = dict(config.get(_SETUP_KEY) or {})
            for field in (_SOURCE_FIELD, _HANDLING_FIELD):
                if field in after:
                    answers[field] = after[field]
            if answers:
                config[_SETUP_KEY] = answers
            if _TARGET_FIELD in after:
                if after[_TARGET_FIELD] is None:
                    config.pop(sla.KEY, None)
                else:
                    config[sla.KEY] = after[_TARGET_FIELD]
            row.config = config
            row.updated_by_person_id = person_id
            row.updated_at = desk.now

        await self._audit(
            tenant_id,
            command,
            action,
            "organisation",
            tenant_id,
            {
                "http_intent": intent,
                "result": result,
                "before": before,
                "after": after,
                "provenance": {
                    "via": "connection",
                    "connection_id": str(reader.key.key_id),
                    "app": await reader.app_name(),
                },
                **({"undo_request_id": body.undo_request_id} if body.undo_request_id else {}),
            },
            None,
            actor_person_id=person_id,
        )
        return result

    @staticmethod
    def _command(reader: Reader, request_id: str) -> UUID:
        return uuid5(_NAMESPACE, f"{reader.key.tenant_id}:{reader.key.key_id}:{request_id}")


async def setup_workspace(reader: Reader, args: dict[str, Any]) -> dict[str, Any]:
    _require(reader)
    try:
        body = SetupBody.model_validate(args)
    except ValidationError as error:
        first = error.errors(include_input=False)[0]
        field = first["loc"][0] if first["loc"] else "arguments"
        raise ApiError(422, "argument", f"{field}: {first['msg']}") from None
    if not write_policy.request_ok(body.request_id) or (
        body.undo_request_id is not None and not write_policy.request_ok(body.undo_request_id)
    ):
        raise ApiError(422, "request_id", "Use 8 to 80 visible characters for each request ID.")
    answers_given = any(
        getattr(body, name) is not None
        for name in SetupBody.model_fields.keys() - {"request_id", "preview", "undo_request_id"}
    )
    if answers_given == bool(body.undo_request_id):
        raise ApiError(422, "argument", "Send setup answers or an undo request ID.")
    settings = reader.settings
    if (
        settings is None
        or settings.operations_tenant_id is None
        or settings.public_learner_tenant_id is None
    ):
        raise ApiError(503, "not_ready", "Workspace setup isn't available on this server.")
    commands = WorkspaceSetup(
        reader.session,
        operations_tenant_id=settings.operations_tenant_id,
        public_learner_tenant_id=settings.public_learner_tenant_id,
    )
    try:
        # MCP handles tool errors inside the outer request transaction.
        async with reader.session.begin_nested():
            return await commands.change(reader, reader._desk(), body)
    except DomainError as error:
        raise ApiError(error.status, error.code, error.detail) from None
    except DeskError as error:
        raise ApiError(error.status, "lead_settings", str(error)) from None
