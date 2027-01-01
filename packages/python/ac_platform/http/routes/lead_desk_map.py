"""Additive registration; the lead desk's lead_map package owns the map's reads."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.lead_map.http import install_lead_map_http

ORDER = 1278


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_lead_map_http(app, ctx)
