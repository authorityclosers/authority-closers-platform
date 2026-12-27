"""Additive registration; the lead desk's money package owns money to collect."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.money.http import install_money_http

ORDER = 1277


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_money_http(app, ctx)
