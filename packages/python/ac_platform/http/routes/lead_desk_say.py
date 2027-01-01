"""Additive registration; the lead desk's say package owns "What do I say?" on a lead."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.say.http import install_say_http

ORDER = 1279


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_say_http(app, ctx)
