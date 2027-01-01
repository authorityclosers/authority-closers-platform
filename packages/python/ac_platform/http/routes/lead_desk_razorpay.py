"""Additive registration; the lead desk's razorpay package owns a company's own payments."""

from fastapi import FastAPI

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.razorpay.http import install_company_razorpay_http

ORDER = 1279


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_company_razorpay_http(app, ctx)
