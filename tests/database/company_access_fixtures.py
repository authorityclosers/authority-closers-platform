"""In-process Sales XRay route fixtures with two companies and sample data."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterable, Iterator
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
from sqlalchemy import JSON, Table, select, text
from sqlalchemy import types as sql
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.db.models import model_metadata
from ac_platform.http.conversation import install_conversation_http
from ac_platform.http.conversation_insights import install_insights_routes
from ac_platform.http.conversation_minutes import install_minutes_routes
from ac_platform.http.native_devices import install_native_devices_http
from ac_platform.http.organisation_domains import install_organisation_domains_http
from ac_platform.http.platform_organisations import install_platform_organisations_http
from ac_platform.http.routes import RouteContext, discover_routes, install_routes
from ac_platform.http.sales_xray_profile import install_sales_xray_profile_http
from ac_platform.http.sales_xray_workspaces import install_sales_xray_workspaces_http

MARK = "zzinside"
OUTSIDE = "zzoutside"
# The learner app, sign-in and staff tools have separate tests.
ELSEWHERE = re.compile(
    r"/v1/(auth|learning|programs|activities|evidence|enrollments|certificates|media|profile"
    r"|community|planning|reviewer|onboarding|context|sessions|app-web)|account-deletion"
)
STAFF = re.compile(r"/v1/(admin|platform)/")
# Whose ids a route's parameter takes: the first table that has some.
TABLES = {
    "submission": "conversation_guest_submissions",
    "recording": "conversation_recordings",
    "lead": "lead_desk_leads",
    "task": "lead_desk_tasks",
    "event": "lead_desk_events",
    "call": "lead_desk_events",
    "meeting": "lead_desk_meetings",
    "tag": "lead_desk_tags",
    "view": "lead_desk_saved_views",
    "source": "lead_desk_sources",
    "site": "lead_desk_sites",
    "sender": "lead_desk_outreach_senders",
    "number": "lead_desk_whatsapp_numbers",
    "account": "lead_desk_social_accounts",
    "campaign": "lead_email_campaigns",
    "template": "lead_email_templates",
    "mailbox": "lead_email_mailboxes",
    "message": "lead_desk_whatsapp_messages",
    "prospect": "conversation_prospects",
    "thread": "sales_xray_ask_dipak_conversations",
    "chat": "sales_xray_ask_dipak_conversations",
    "invite": "organisation_invites",
    "key": "integration_api_keys",
    "grant": "integration_oauth_grants",
    "app": "integration_oauth_clients",
    "object": "call_objects",
    "item": "call_objects",
    "upload": "app_call_uploads",
    "bug": "bug_reports",
    "import": "integration_lead_imports",
    "device": "companion_devices",
}
# An invented row here would hide the call, or break the page, for its own company too.
LEFT_EMPTY = {
    "conversation_canary_submissions",
    "conversation_sensitive_segment_marks",
    "conversation_speaker_map_revisions",
    "organisation_domain_settings",
}
# Values a table's checks ask for.
NEEDS: dict[str, dict[str, Any]] = {
    "integration_api_keys": {"revoked_at": None, "revoked_by_person_id": None},
    "lead_desk_social_accounts": {
        "page_id": "1234567890",
        "ig_user_id": None,
        "ig_username": None,
        "disconnected_at": None,
    },
    "lead_desk_whatsapp_numbers": {
        "waba_id": "1234567890",
        "phone_number_id": "9876543210",
        "disconnected_at": None,
    },
    "lead_desk_whatsapp_messages": {"wa_id": "919800000011"},
    "notifications": {"href": "/leads"},
    "companion_devices": {"revoked_at": None},
    "call_object_decisions": {"actor": "person", "decision": "accepted"},
}


def install_sales_xray(setup: Any) -> None:
    """The rest of the API on the submission suite's app, in create_app's order."""
    app, settings, actor = setup.app, setup.settings, setup.require_actor
    shared: dict[str, Any] = {"settings": settings, "require_actor": actor}
    context, routes = RouteContext(settings, actor, setup.sessions), discover_routes()
    install_native_devices_http(app, **shared, sessions=setup.sessions)
    install_routes(app, context, routes, stop=200)
    install_organisation_domains_http(app, **shared)
    install_routes(app, context, routes, start=200, stop=500)
    install_sales_xray_profile_http(app, **shared, intake=setup.runtime)
    install_sales_xray_workspaces_http(app, **shared, intake=setup.runtime)
    install_conversation_http(app, **shared, intake_runtime=setup.runtime)
    install_insights_routes(app, **shared, intake=setup.runtime, acquisition_intake=setup.runtime)
    install_minutes_routes(app, **shared, intake=setup.runtime)
    install_routes(app, context, routes, start=500, stop=1400)
    install_platform_organisations_http(app, **shared)
    install_routes(app, context, routes, start=1400)


def _flat(name: str) -> str:
    return name.lower().replace("_", "")


class Known:
    """The ids a company has, by table, and the one a parameter or field would take."""

    def __init__(self, person: UUID) -> None:
        self.person, self.tables = str(person), dict[str, list[str]]()

    def learn(self, rows: dict[str, list[dict[str, Any]]]) -> None:
        for table, found in rows.items():
            key = "submission_id" if table == "conversation_guest_submissions" else "id"
            self.tables[table] = [str(row[key]) for row in found if row.get(key)]

    def all(self) -> set[str]:
        return {value for values in self.tables.values() for value in values}

    def some(self, name: str) -> list[str]:
        low = _flat(name)
        if re.search("person|owner|seller|assignee|member", low):
            return [self.person]
        found = [
            value
            for word, table in TABLES.items()
            if word in low
            for value in self.tables.get(table, ())[:2]
        ]
        return list(dict.fromkeys(found))[:3]


class Body:
    """A plausible body from a route's own schema; its ids are the inside company's."""

    def __init__(self, document: dict[str, Any], known: Known, word: str) -> None:
        self.schemas = document["components"]["schemas"]
        self.known, self.word = known, word

    def make(self, schema: dict[str, Any], name: str = "", depth: int = 0) -> Any:
        if depth > 7:
            return None
        if "$ref" in schema:
            return self.make(self.schemas[schema["$ref"].rsplit("/", 1)[-1]], name, depth + 1)
        if "const" in schema or "enum" in schema:
            return schema["const"] if "const" in schema else schema["enum"][0]
        for union in ("anyOf", "oneOf", "allOf"):
            if union in schema:
                real = [option for option in schema[union] if option.get("type") != "null"]
                return self.make(real[0], name, depth + 1) if real else None
        kind = schema.get("type")
        if kind == "object":
            made = {
                key: self.make(value, key, depth + 1)
                for key, value in schema.get("properties", {}).items()
                if depth == 0 or key in schema.get("required", ())
            }
            return {key: value for key, value in made.items() if value is not None}
        if kind == "array":
            one = self.make(schema.get("items") or {}, name.rstrip("s"), depth + 1)
            return [] if one is None else [one]
        if kind in ("integer", "number"):
            return max(schema.get("minimum", 0 if "evision" in name or "ersion" in name else 1), 0)
        if kind == "boolean":
            return True
        return self.words(schema, name) if kind == "string" else None

    def words(self, schema: dict[str, Any], name: str) -> str:
        low, pattern = _flat(name), schema.get("pattern") or ""
        if schema.get("format") == "uuid" or low.endswith("id"):
            own = low in ("commandid", "deviceid", "clientid", "deviceuuid")
            return str(uuid4()) if own else next(iter(self.known.some(name)), str(uuid4()))
        if schema.get("format") == "date-time" or low.endswith(("at", "start", "due")):
            return (datetime.now(UTC) + timedelta(days=1)).isoformat()
        if schema.get("format") == "date" or low in ("date", "day"):
            return (datetime.now(UTC) + timedelta(days=1)).date().isoformat()
        if "{64}" in pattern:
            return uuid4().hex * 2
        if "email" in low:
            return f"{self.word}-{uuid4().hex[:8]}@example.test"
        if "phone" in low or "number" in low:
            return f"+9198000{uuid4().int % 100_000:05d}"
        made = f"{self.word} {name}"[: schema.get("maxLength", 60)]
        return made.ljust(schema.get("minLength", 0), "z")


def requests(app: Any) -> Iterator[dict[str, Any]]:
    """Every route the API states: method, path, its parameters and its JSON body's schema."""
    for path, operations in app.openapi()["paths"].items():
        for method, stated in operations.items():
            content = (stated.get("requestBody") or {}).get("content", {})
            parameters = stated.get("parameters", [])
            yield {
                "name": f"{method.upper()} {path}",
                "method": method.upper(),
                "path": path,
                "in_path": [p["name"] for p in parameters if p["in"] == "path"],
                "in_query": [p["name"] for p in parameters if p["in"] == "query"],
                "needed": [
                    p["name"] for p in parameters if p["in"] == "query" and p.get("required")
                ],
                "schema": (content.get("application/json") or {}).get("schema"),
            }


async def rows_of(db: AsyncSession, tenant: UUID) -> dict[str, list[dict[str, Any]]]:
    """Every row that carries this company's id."""
    found = {}
    tables = await db.scalars(
        text(
            "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t"
            " USING (table_schema, table_name) WHERE c.table_schema = current_schema()"
            " AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'"
        )
    )
    for table in sorted(tables.all()):
        rows = await db.scalars(
            # Table names come from the catalogue just read, never from input.
            text(f'SELECT to_jsonb(t) FROM "{table}" t WHERE tenant_id = :tenant'),  # noqa: S608
            {"tenant": tenant},
        )
        if everything := rows.all():
            found[table] = sorted(everything, key=lambda row: json.dumps(row, sort_keys=True))
    return found


def _stands_for(column: Any, checks: list[str], turn: int) -> Any:
    """A value of the column's type that its IN and length checks accept."""
    name, kind, now = column.name, column.type, datetime.now(UTC)
    for check in checks:
        quoted = rf'\(?\(?"?{re.escape(name)}"?\)?(?:::text)? = '
        listed = re.search(quoted + r"ANY \(+ARRAY\[(.*?)\]", check)
        if listed and (choices := re.findall(r"'([^']*)'", listed.group(1))):
            return choices[turn % len(choices)]
        if single := re.search(quoted + r"'([^']*)'", check):
            return single.group(1)
    if isinstance(kind, sql.Uuid):
        return uuid4()
    if isinstance(kind, sql.Boolean):
        return bool(turn % 2)
    if isinstance(kind, sql.Integer | sql.Numeric):
        return 1
    if isinstance(kind, sql.DateTime):
        if re.search("revoked|ended|deleted|erased|closed|cancel|binned|archived|retired", name):
            return None
        late = re.search("expire|until|ends|due", name)
        return now + timedelta(days=2) if late else now - timedelta(minutes=5)
    if isinstance(kind, sql.Date):
        return now.date()
    if isinstance(kind, JSON):
        return [] if turn % 2 else {"text": MARK}
    if isinstance(kind, ARRAY):
        return []
    if isinstance(kind, sql.LargeBinary):
        return hashlib.sha256(uuid4().bytes).digest()
    if re.search("sha256|hash|digest|fingerprint", name):
        return hashlib.sha256(uuid4().bytes).hexdigest()
    if "email" in name:
        return f"{MARK}-{uuid4().hex[:8]}@example.test"
    if "url" in name:
        return f"https://{MARK}.example.test/"
    return f"{MARK}-{name}-{uuid4().hex[:6]}"[: getattr(kind, "length", None) or 200]


async def fill_tables(
    sessions: Any, tenant: UUID, person: UUID, prefixes: Iterable[str]
) -> list[str]:
    """One invented row in each still empty table of this company, where the checks allow."""
    checks: dict[str, list[str]] = {}
    async with sessions() as db:
        for table, check in await db.execute(
            text(
                "SELECT conrelid::regclass::text, pg_get_constraintdef(oid) FROM pg_constraint"
                " WHERE contype = 'c' AND connamespace = current_schema()::regnamespace"
            )
        ):
            checks.setdefault(table.strip('"'), []).append(check)

    async def row(db: AsyncSession, table: Table, turn: int) -> dict[str, Any]:
        made: dict[str, Any] = {"tenant_id": tenant}
        for constraint in table.foreign_key_constraints:
            pairs = [(element.parent.name, element.column) for element in constraint.elements]
            target = pairs[0][1].table
            if target.name in ("tenants", "persons", "memberships"):
                found: Any = [
                    tenant if column.name == "tenant_id" else person for _, column in pairs
                ]
                found = [tenant] if target.name == "tenants" else found
            else:
                wanted = select(*(column for _, column in pairs)).limit(1)
                if "tenant_id" in target.c:
                    wanted = wanted.where(target.c.tenant_id == tenant)
                found = (await db.execute(wanted)).first() or [None] * len(pairs)
            for (name, _), value in zip(pairs, found, strict=True):
                made.setdefault(name, value)
        made.update(NEEDS.get(table.name, {}))
        for column in table.c:
            if column.name in made or (column.nullable and turn >= 3):
                continue
            if column.name.endswith("person_id"):
                made[column.name] = person
            elif column.server_default is None or not column.nullable:
                made[column.name] = _stands_for(column, checks.get(table.name, []), turn)
        return {
            name: value
            for name, value in made.items()
            if value is not None or name in NEEDS.get(table.name, {})
        }

    filled = []
    tables = [
        table
        for table in model_metadata().sorted_tables
        if "tenant_id" in table.c
        and table.name.startswith(tuple(prefixes))
        and table.name not in LEFT_EMPTY
    ]
    for table in tables:
        for turn in range(6):
            with suppress(SQLAlchemyError):
                async with sessions() as db, db.begin():
                    there = select(table.c.tenant_id).where(table.c.tenant_id == tenant).limit(1)
                    if await db.scalar(there) is None:
                        await db.execute(table.insert().values(**await row(db, table, turn)))
                        filled.append(table.name)
                break
    return filled


class Asked:
    """One person's requests for the inside company's things, and what came back."""

    def __init__(self, app: Any, known: Known, names: set[str]) -> None:
        self.routes = [route for route in requests(app) if not ELSEWHERE.search(route["path"])]
        self.known, self.ids = known, known.all() | names
        self.body = Body(app.openapi(), known, OUTSIDE)
        self.codes: dict[str, set[int]] = {}
        # Sample values in responses, successful reads and successful writes.
        self.matches: list[str] = []
        self.opened: list[str] = []
        self.entered: list[str] = []

    async def everything(self, client: httpx.AsyncClient, *, staff: bool, api: bool) -> None:
        mine = [
            route
            for route in self.routes
            if bool(STAFF.match(route["path"])) is staff
            and route["path"].startswith("/v1/api/") is api
        ]
        # Reads first, removals last.
        for route in sorted(mine, key=lambda r: (r["method"] != "GET", r["method"] == "DELETE")):
            first = route["in_path"][0] if route["in_path"] else None
            for value in (self.known.some(first) if first else None) or [None]:
                await self.one(client, route, {first: value} if first and value else {})
            if route["method"] == "GET":
                for name in route["in_query"]:
                    if re.search("person|owner|seller|lead|member|tag|source", name):
                        for value in self.known.some(name)[:1]:
                            await self.one(client, route, {}, {name: value})

    async def one(
        self,
        client: httpx.AsyncClient,
        route: dict[str, Any],
        chosen: dict[str, str],
        query: dict[str, str] | None = None,
    ) -> None:
        path = route["path"]
        for name in route["in_path"]:
            value = chosen.get(name) or next(iter(self.known.some(name)), str(uuid4()))
            path = path.replace(f"{{{name}}}", value)
        query = {
            **{name: next(iter(self.known.some(name)), "1") for name in route["needed"]},
            **(query or {}),
        }
        body = self.body.make(route["schema"]) if route["schema"] else None
        answer = await client.request(
            route["method"],
            path,
            params=query or None,
            json=body if body is not None or route["method"] in ("GET", "DELETE") else {},
            headers={"Idempotency-Key": str(uuid4())},
        )
        self.codes.setdefault(route["name"], set()).add(answer.status_code)
        said, shown = f"{path} {query} {json.dumps(body)}", answer.content.decode(errors="replace")
        # A refused body is repeated to its sender.
        names = MARK in shown.lower() and answer.status_code != 422
        if names or any(value in shown and value not in said for value in self.ids):
            self.matches.append(f"{route['name']} -> {answer.status_code}")
        if answer.is_success and chosen:
            went = self.opened if route["method"] == "GET" else self.entered
            went.append(route["name"])


def no_network(monkeypatch: Any) -> None:
    """Connected apps are never asked: these checks stay on this machine."""

    async def refuse(_: Any, request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("No network in this test.", request=request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", refuse)


__all__ = [
    "MARK",
    "OUTSIDE",
    "Asked",
    "Known",
    "fill_tables",
    "install_sales_xray",
    "no_network",
    "rows_of",
]
