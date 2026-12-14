#!/usr/bin/env python3
"""Inspect effective Report scoring through the former workspace scoring command.

Brain 4.0 is now effective for every workspace. The old command-line arguments
remain accepted for existing operator tooling, and this command only reads.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Callable, Coroutine
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import select

SCORING = "brain4_beta"


class Refused(RuntimeError):
    """A stable, content-free reason the change was not made."""


@dataclass(frozen=True)
class Command:
    environment: str
    control_email: str
    scoring: str
    approver: str
    issue: str
    reason: str
    tenant_id: UUID | None = None
    every_workspace: bool = False
    apply: bool = False


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="report-scoring", allow_abbrev=False)
    parser.add_argument("--environment", required=True)
    parser.add_argument("--allow-production", action="store_true")
    parser.add_argument("--control-email", required=True)
    parser.add_argument("--scoring", required=True)
    parser.add_argument("--tenant-id", type=UUID)
    parser.add_argument("--every-workspace", action="store_true")
    parser.add_argument("--approver", required=True)
    parser.add_argument("--issue", required=True)
    parser.add_argument("--reason", required=True, help="the approval, in the approver's words")
    parser.add_argument("--apply", action="store_true")
    return parser


def check(command: Command) -> Command:
    """The command, or why it can't run (before anything is read)."""
    if command.scoring != SCORING:
        raise Refused("scoring_must_be_brain4_beta")
    reason = " ".join(command.reason.split())
    if not 1 <= len(reason) <= 300:
        raise Refused("reason_must_be_1_to_300_characters")
    approver, issue = command.approver.strip(), command.issue.strip()
    if not 1 <= len(approver) <= 120 or not 1 <= len(issue) <= 60:
        raise Refused("approver_and_issue_are_required")
    if command.every_workspace and command.tenant_id is not None:
        raise Refused("every_workspace_takes_no_tenant_id")
    return Command(
        environment=command.environment,
        control_email=command.control_email,
        scoring=command.scoring,
        approver=approver,
        issue=issue,
        reason=reason,
        tenant_id=command.tenant_id,
        every_workspace=command.every_workspace,
        apply=command.apply,
    )


async def _actor(database: Any, command: Command, operations_tenant_id: UUID) -> Any:
    """The control account's newest current Admin session in the operations workspace."""
    from ac_platform.conversation_intelligence.provider_admin import CONTROL_ACCOUNTS
    from ac_platform.identity.models import Person
    from ac_platform.identity.models import Session as IdentitySession
    from ac_platform.kernel.authz import ActorContext

    email = command.control_email.strip().casefold()
    if email not in CONTROL_ACCOUNTS:
        raise Refused("control_email_is_not_a_provider_control_account")
    people = list(await database.scalars(select(Person).where(Person.email.ilike(email)).limit(2)))
    if len(people) != 1:
        raise Refused("exactly_one_person_must_match_the_control_email")
    now = datetime.now(UTC)
    session = await database.scalar(
        select(IdentitySession)
        .where(
            IdentitySession.person_id == people[0].id,
            IdentitySession.revoked_at.is_(None),
            IdentitySession.expires_at > now,
            IdentitySession.selected_tenant_id == operations_tenant_id,
        )
        .order_by(IdentitySession.created_at.desc())
        .limit(1)
    )
    if session is None:
        raise Refused("no_current_admin_session_sign_in_to_admin_once")
    return ActorContext(
        person_id=people[0].id,
        session_id=session.id,
        tenant_id=operations_tenant_id,
        permissions=frozenset({"admin_surface"}),
    )


async def _company(
    database: Any, command: Command, operations_tenant_id: UUID, personal_tenant_id: UUID | None
) -> Any:
    from ac_platform.organisations.workspace_kinds import classify_workspaces

    workspaces = await classify_workspaces(
        database,
        operations_tenant_id=operations_tenant_id,
        personal_tenant_id=personal_tenant_id,
    )
    company = [w for w in workspaces.values() if w.kind == "company" and w.status == "active"]
    if command.tenant_id is not None:
        company = [w for w in company if w.tenant_id == command.tenant_id]
        if not company:
            raise Refused("tenant_is_not_our_own_company_workspace")
    if len(company) != 1:
        raise Refused("exactly_one_company_workspace_is_required_name_it_with_tenant_id")
    return company[0]


async def execute(
    database: Any,
    command: Command,
    *,
    operations_tenant_id: UUID,
    personal_tenant_id: UUID | None = None,
    clock: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    """Report the effective setting in the caller's transaction."""
    from ac_platform.conversation_intelligence.application import ConversationApplication
    from ac_platform.conversation_intelligence.report_settings_admin import ReportSettingsAdmin

    command = check(command)
    actor = await _actor(database, command, operations_tenant_id)
    if command.every_workspace:
        return await _everyone(
            database,
            actor,
            operations_tenant_id=operations_tenant_id,
            personal_tenant_id=personal_tenant_id,
            now=clock or (lambda: datetime.now(UTC)),
        )
    workspace = await _company(database, command, operations_tenant_id, personal_tenant_id)
    tenant = workspace.tenant_id
    now = clock or (lambda: datetime.now(UTC))
    admin = ReportSettingsAdmin(
        ConversationApplication(database, clock=now),
        operations_tenant_id=operations_tenant_id,
        organisation_ids=(tenant,),
        personal_tenant_id=personal_tenant_id,
    )
    await admin.admit(actor)
    before = await admin.store.effective(tenant)
    scoring_before = before["settings"]["report"]["scoring"]
    result: dict[str, Any] = {
        "workspace": {"tenant_id": str(tenant), "name": workspace.name, "kind": workspace.kind},
        "before": {
            "version": before["version"]["number"],
            "source": before["source"],
            "scoring": scoring_before,
        },
    }
    return {**result, "after": result["before"], "status": "no_op"}


async def _everyone(
    database: Any,
    actor: Any,
    *,
    operations_tenant_id: UUID,
    personal_tenant_id: UUID | None,
    now: Callable[[], datetime],
) -> dict[str, Any]:
    """List the effective setting for every active workspace."""
    from ac_platform.conversation_intelligence.application import ConversationApplication
    from ac_platform.conversation_intelligence.report_settings_admin import ReportSettingsAdmin
    from ac_platform.organisations.workspace_kinds import classify_workspaces, ordered

    kinds = await classify_workspaces(
        database,
        operations_tenant_id=operations_tenant_id,
        personal_tenant_id=personal_tenant_id,
    )
    served = [
        w
        for w in ordered(kinds.values())
        if w.kind in ("company", "customer", "personal") and w.status == "active"
    ]
    admin = ReportSettingsAdmin(
        ConversationApplication(database, clock=now),
        operations_tenant_id=operations_tenant_id,
        organisation_ids=tuple(w.tenant_id for w in served),
        personal_tenant_id=personal_tenant_id,
    )
    await admin.admit(actor)

    rows = []
    for workspace in served:
        effective = await admin.store.effective(workspace.tenant_id)
        rows.append(
            {
                "tenant_id": str(workspace.tenant_id),
                "name": workspace.name,
                "kind": workspace.kind,
                "version": effective["version"]["number"],
                "source": effective["source"],
                "scoring": effective["settings"]["report"]["scoring"],
            }
        )

    general = await admin.store.latest("general")
    current = None if general is None else general.version_number
    setting = {"version": current, "scoring": SCORING}
    return {
        "scope": "general",
        "before": setting,
        "after": setting,
        "workspaces": rows,
        "not_on_target": [],
        "status": "no_op",
    }


async def _run(command: Command, settings: Any) -> dict[str, Any]:
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    engine = create_async_engine(settings.database_url, pool_pre_ping=True, hide_parameters=True)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            transaction = await db.begin()
            try:
                return await execute(
                    db,
                    command,
                    operations_tenant_id=settings.operations_tenant_id,
                    personal_tenant_id=settings.public_learner_tenant_id,
                )
            finally:
                # Admin admission takes identity locks. This command has no writes.
                await transaction.rollback()
    finally:
        await engine.dispose()


def main(
    argv: list[str] | None = None,
    runner: Callable[..., Coroutine[Any, Any, dict[str, Any]]] | None = None,
) -> int:
    try:
        args = _parser().parse_args(argv)
        command = check(
            Command(
                environment=args.environment,
                control_email=args.control_email,
                scoring=args.scoring,
                approver=args.approver,
                issue=args.issue,
                reason=args.reason,
                tenant_id=args.tenant_id,
                every_workspace=bool(args.every_workspace),
                apply=bool(args.apply),
            )
        )
        from ac_platform.application.asyncio_runtime import run_async
        from ac_platform.application.release_identity import require_baked_release_id
        from ac_platform.application.settings import Settings

        settings = Settings(_env_file=None)
        if command.environment != settings.environment:
            raise Refused("environment_must_match_the_container_settings")
        if command.environment == "production" and not args.allow_production:
            raise Refused("production_requires_allow_production")
        if settings.operations_tenant_id is None:
            raise Refused("an_explicit_operations_tenant_is_required")
        if command.environment in {"staging", "production"}:
            require_baked_release_id(settings.release_id)
        result = run_async((runner or _run)(command, settings))
    except Refused as refused:
        print(f"data change refused: {refused}", file=sys.stderr)
        return 2
    except (Exception, KeyboardInterrupt) as error:
        # Settings and driver failures can contain secrets; name the type only.
        print(f"data change failed: {type(error).__name__}", file=sys.stderr)
        return 2
    print(json.dumps(result, sort_keys=True, default=str, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
