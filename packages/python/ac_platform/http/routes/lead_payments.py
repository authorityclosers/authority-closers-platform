"""Additive registration; the lead payments package owns implementation."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.payments.http import install as install_payments_http

ORDER = 1264


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_payments_http(app, ctx)
