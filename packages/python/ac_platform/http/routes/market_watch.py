"""Additive registration: who else sells this, what changed this week, what to say
(market_watch/http.py). Off for every company until staff turn it on."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.market_watch.http import install_market_watch_http

ORDER = 1630


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_market_watch_http(app, ctx)
