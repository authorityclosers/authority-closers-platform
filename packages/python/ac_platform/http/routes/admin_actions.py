"""Admin actions over REST (admin_actions/http.py): /v1/platform/actions for the superadmin and
platform operators on the Admin host, /v1/api/admin/actions for an organisation's own key."""

from __future__ import annotations

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext

ORDER = 2150


def install(app: FastAPI, ctx: RouteContext) -> None:
    from ac_platform.admin_actions.http import (
        install_admin_actions_api,
        install_platform_actions_http,
    )

    install_platform_actions_http(app, settings=ctx.settings, require_actor=ctx.require_actor)
    install_admin_actions_api(app, ctx)
