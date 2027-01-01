"""A refund that Razorpay told of already, over the API: refused with what the app needs to ask
its person, and written once it names those refunds."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from typing import Any

import pytest

from ac_platform.integrations.ai_writes import CameBackError, RestOpenError
from ac_platform.integrations.api_http import ApiError, Reader, RefundBody, _error
from ac_platform.lead_desk.money.given import Sale
from ac_platform.lead_desk.razorpay.twice import CameBack, Told
from ac_platform.lead_desk.refunds import RestOpen

AT = datetime(2026, 12, 26, 20, 0, tzinfo=UTC)  # 1:30 on the 27th in India


def test_the_refusal_carries_the_refunds_to_ask_about() -> None:
    async def refused() -> dict[str, Any]:
        raise CameBackError(CameBack([Told("rfnd_fictional", 1000, AT)]))

    with pytest.raises(ApiError) as error:
        asyncio.run(Reader._write(Reader.__new__(Reader), refused()))
    answer = _error(error.value)
    said = json.loads(bytes(answer.body))["error"]
    assert (answer.status_code, said["code"]) == (409, "already_came_back")
    assert said["message"].startswith(
        "₹1,000 already came back through Razorpay on 27 Dec. Is this another one?"
    )
    assert said["came_back"] == [
        {"refund_id": "rfnd_fictional", "amount": 1000, "at": AT.isoformat()}
    ]


def test_the_question_says_how_often_and_when() -> None:
    two = CameBack([Told("rfnd_1", 125000, None), Told("rfnd_2", 125000, AT)])
    assert str(two) == (
        "₹1,25,000 already came back through Razorpay 2 times, last on 27 Dec. Is this another one?"
    )
    old = CameBack([Told("rfnd_1", 500, None)])
    assert str(old) == "₹500 already came back through Razorpay. Is this another one?"


def test_the_app_is_asked_whether_the_sale_is_off() -> None:
    async def refused() -> dict[str, Any]:
        raise RestOpenError(RestOpen(Sale("run", None, 995_000, came=497_500, left=497_500)))

    with pytest.raises(ApiError) as error:
        asyncio.run(Reader._write(Reader.__new__(Reader), refused()))
    answer = _error(error.value)
    said = json.loads(bytes(answer.body))["error"]
    assert (answer.status_code, said["code"]) == (409, "rest_open")
    assert said["message"] == (
        "₹4,975 is all that came in, and ₹4,975 is still to pay. Is the sale off, or do they "
        "still pay the rest? Send rest: off (the sale is off) or still_due (they still pay the "
        "rest)."
    )
    assert said["rest_open"] == {"came_in": 4975, "still_to_pay": 4975}
    body = {"amount": 4975, "request_id": "fictional-1"}
    assert RefundBody.model_validate(body).rest is None
    assert RefundBody.model_validate({**body, "rest": "off"}).rest == "off"
    with pytest.raises(ValueError):
        RefundBody.model_validate({**body, "rest": "maybe"})


def test_the_app_names_the_refunds() -> None:
    body = {"amount": 1000, "request_id": "fictional-1"}
    assert RefundBody.model_validate(body).another_than == ()
    named = RefundBody.model_validate({**body, "another_than": ["rfnd_1"]})
    assert named.another_than == ("rfnd_1",)
    with pytest.raises(ValueError):
        RefundBody.model_validate({**body, "another_than": [""]})
