"""Credential request parsing deliberately bypasses echoing validation errors."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response

from ac_platform.conversation_intelligence.application import ConversationError
from ac_platform.provider_hub.adapters import Failure
from ac_platform.provider_hub.control import Control
from ac_platform.provider_hub.keys import ProviderKeys


def install(router: APIRouter, settings: Any, dependency: Any, admit: Any, browser: Any) -> None:
    @router.get("/v1/admin/providers/control")
    async def view(request: Request, response: Response, auth: Any = dependency) -> dict[str, Any]:
        await admit(request, response, auth)
        try:
            return await Control(ProviderKeys(auth.database, settings)).view(auth.resolved.actor)
        except ConversationError as error:
            raise HTTPException(error.status, str(error)) from None

    @router.post("/v1/admin/providers/control/{action}")
    async def change(
        action: str, request: Request, response: Response, auth: Any = dependency
    ) -> dict[str, Any]:
        await admit(request, response, auth)
        browser(request)
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw) > 65536:
                raise HTTPException(413, "The request is too large.")
        try:
            body = json.loads(raw)
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            raise HTTPException(422, "Check the connection details.") from None
        try:
            return await Control(ProviderKeys(auth.database, settings)).change(
                auth.resolved.actor, action, body
            )
        except Failure as error:
            status = 409 if error.code == "route_conflict" else 422
            # Fixed local message: neither submitted input nor provider errors are returned.
            raise HTTPException(
                status, "The change could not be confirmed (" + error.code + ")."
            ) from None
        except ConversationError as error:
            raise HTTPException(error.status, str(error)) from None
