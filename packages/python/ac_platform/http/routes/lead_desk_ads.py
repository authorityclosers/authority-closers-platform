"""Additive registration; the lead desk package owns Campaigns and tracking."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.ads_http import install_ads_http

ORDER = 1274


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_ads_http(app, ctx)
