"""Additive email registration; implementation stays with Lead Desk."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.email.http import install as install_email
from ac_platform.lead_desk.email.runtime import attach

ORDER = 1265


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_email(app, ctx)
    attach(app, ctx)
