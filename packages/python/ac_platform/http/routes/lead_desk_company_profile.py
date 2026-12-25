"""Additive registration; the lead desk package owns what a company sells and its set-up."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.company_profile.http import install_company_profile_http

ORDER = 1276


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_company_profile_http(app, ctx)
