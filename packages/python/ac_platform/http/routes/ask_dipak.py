"""Additive registration: Ask Dipak's saved lessons and Next-call missions (ask_dipak/http.py)
its lessons and coaching loop (ask_dipak/coaching_http.py), and the same for API keys and
connected apps (ask_dipak/integration.py, /v1/api/ask-dipak). Questions have a limit per
person and per company (http/question_limits.py). Beside them the Founders Brain and the
training path made from it (ask_dipak/seller_path_http.py), and the company's own buyers to
practise with (ask_dipak/buyers_http.py)."""

import os
from dataclasses import replace

from fastapi import FastAPI

from ac_platform.ask_dipak.buyers_http import install_buyers_http
from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.ask_dipak.coaching_http import install_ask_dipak_coaching_http
from ac_platform.ask_dipak.founders_brain_http import install_founders_brain_http
from ac_platform.ask_dipak.http import install_ask_dipak_http
from ac_platform.ask_dipak.integration import install_ask_dipak_api
from ac_platform.ask_dipak.practice_http import install_ask_dipak_practice_http
from ac_platform.ask_dipak.seller_path_http import install_seller_path_http
from ac_platform.http.question_limits import QuestionLimits, kept_questions, limited
from ac_platform.http.routes import RouteContext

ORDER = 1620


def install(app: FastAPI, ctx: RouteContext) -> None:
    install_ask_dipak_http(app, ctx)
    limits = QuestionLimits(
        shared=ctx.settings.public_learner_tenant_id,
        kept=kept_questions,
        # What uvicorn starts (infra/application/compose.yaml).
        processes=max(1, int(os.environ.get("WEB_CONCURRENCY") or 1)),
    )
    asking = replace(ctx, require_actor=limited(ctx.require_actor, limits))
    install_ask_dipak_chat_http(app, asking)
    install_ask_dipak_coaching_http(app, asking)
    install_ask_dipak_practice_http(app, ctx)
    install_ask_dipak_api(app, ctx)
    install_founders_brain_http(app, ctx)
    install_seller_path_http(app, ctx)
    install_buyers_http(app, ctx)
