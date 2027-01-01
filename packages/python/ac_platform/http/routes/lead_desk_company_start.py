"""Additive registration; the lead desk package owns a new company's one way."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.company_start.http import install_company_start_http

ORDER = 1278


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_company_start_http(app, ctx)
