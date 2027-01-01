"""Additive registration; the lead desk's products package owns what a company sells."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.products.http import install_products_http

ORDER = 1278


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_products_http(app, ctx)
