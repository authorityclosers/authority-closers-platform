"""The monthly limit's sums and rules, with no database: prices, the month, bad values."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import httpx
import pytest

from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import budget, cloud, dispatch, reach
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import ENV

INDIA, ABROAD = "919811100001", "12025550123"


def test_prices_have_gst_in_and_doubt_counts_high() -> None:
    assert budget.price("marketing", INDIA) == budget.price("MARKETING", INDIA) == 1_018_458
    for kind in ("utility", "authentication", "service"):
        assert budget.price(kind, INDIA) == 135_700
    # A template we no longer know, or a new kind of Meta's: the dearest kind.
    assert budget.price(None, INDIA) == budget.price("NEW_KIND", INDIA) == 1_018_458
    for kind in ("service", "marketing", None):
        assert budget.price(kind, ABROAD) == 29_500_000


def test_exactly_at_the_limit_fits_and_a_paisa_over_does_not() -> None:
    paisa = budget.RUPEE // 100
    assert budget.fits(499 * budget.RUPEE, budget.RUPEE, 500)
    assert not budget.fits(499 * budget.RUPEE + paisa, budget.RUPEE, 500)
    assert not budget.fits(499 * budget.RUPEE + 1, budget.RUPEE, 500)
    assert budget.fits(10**12, budget.RUPEE, None)


def test_the_month_turns_at_midnight_in_india() -> None:
    turn = datetime(2026, 11, 30, 18, 30, tzinfo=UTC)  # 1 December, 00:00 in India
    assert budget.month_start(turn) == turn
    before = budget.month_start(turn - timedelta(microseconds=1))
    assert before == datetime(2026, 10, 31, 18, 30, tzinfo=UTC)


def test_what_the_settings_say() -> None:
    month = budget.Month(limit=500, used=399_999_999, revision=1)
    assert not month.near and not month.full and month.takes(budget.RUPEE)
    assert budget.Month(500, 400_000_000, 1).near
    assert budget.Month(500, 499_900_000, 1).full
    lowered = budget.Month(100, 400_000_000, 2)
    assert lowered.left == 0 and lowered.full and lowered.near
    free = budget.Month(None, 400_000_000, 0)
    assert free.left is None and not free.near and not free.full
    assert budget.rupees(1) == 0.01 and budget.rupees(1_018_458) == 1.02


@pytest.mark.parametrize("raw", [None, "x", {}, {budget.KEY: 5}, {budget.KEY: {"rupees": "9"}}])
def test_no_limit_is_kept_as_none(raw: Any) -> None:
    assert budget.setting(raw) == {"limit": None, "revision": 0}
    budget.check(SimpleNamespace(info={}), raw, None)  # type: ignore[arg-type]


def _desk(role: str) -> LeadDesk:
    db: Any = SimpleNamespace(scalar=AsyncMock())
    return LeadDesk(db, Viewer(uuid4(), uuid4(), role, "Fictional"))


@pytest.mark.parametrize("limit", [0, -1, "500", 2.5, True, budget.MOST + 1, 10**30])
async def test_bad_values_are_refused(limit: Any) -> None:
    desk = _desk("admin")
    with pytest.raises(DeskError) as error:
        await budget.change(desk, uuid4(), limit=limit, revision=0, command_id=uuid4())
    assert error.value.status == 422
    desk.db.scalar.assert_not_called()  # type: ignore[attr-defined]


async def test_a_member_cannot_change_it() -> None:
    desk = _desk("member")
    with pytest.raises(DeskError) as error:
        await budget.change(desk, uuid4(), limit=500, revision=0, command_id=uuid4())
    assert error.value.status == 403
    desk.db.scalar.assert_not_called()  # type: ignore[attr-defined]


async def test_under_a_limit_nothing_leaves_without_its_place(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "0")
    monkeypatch.setenv("AC_WHATSAPP_STOP_FILE", "/nonexistent/stop")
    found = SimpleNamespace(config={budget.KEY: {"rupees": 500, "revision": 1}}, status="active")
    tenant = uuid4()
    db: Any = SimpleNamespace(
        execute=AsyncMock(return_value=Mock()), scalars=AsyncMock(return_value=[tenant]), info={}
    )
    db.execute.return_value.one_or_none.return_value = found
    message = uuid4()
    about: dict[str, Any] = {
        "tenant_id": tenant,
        "number_id": uuid4(),
        "to": INDIA,
        "automatic": False,
    }
    for unknown in ({}, {"message_id": message}):
        with pytest.raises(cloud.WhatsAppError, match="limit"):
            await dispatch.guard(db, **about, **unknown)
    db.info[budget._HELD] = {message}
    await dispatch.guard(db, **about, message_id=message)


def test_the_reason_is_one_the_screens_know() -> None:
    assert reach.cause("refused", budget.REACHED) == "budget"
    assert "budget" in reach.REASONS and "budget" in reach.CHOICES
    message: Any = SimpleNamespace(
        status="failed", error_code="refused", error_title=budget.REACHED
    )
    assert (reach.plain(message) or "").startswith("This month's WhatsApp limit is reached.")


@pytest.mark.parametrize(
    ("answer", "counted"),
    [
        (httpx.ReadTimeout("slow"), True),
        (httpx.Response(502, text="<html>Bad gateway</html>"), True),
        (httpx.Response(504, json={}), True),
        (httpx.Response(200, text="?"), True),
        (httpx.Response(500, json={"error": {"code": 131000}}), False),
        (httpx.Response(400, json={"error": {"code": 131026}}), False),
        # No connection at all: it never left.
        (httpx.ConnectError("no route"), False),
        (httpx.ConnectTimeout("no route"), False),
    ],
)
async def test_only_what_may_have_left_stays_counted(
    monkeypatch: pytest.MonkeyPatch, answer: Any, counted: bool
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    cfg = cloud.config()
    assert cfg is not None

    def meta(_: httpx.Request) -> httpx.Response:
        if isinstance(answer, Exception):
            raise answer
        return cast(httpx.Response, answer)

    async with httpx.AsyncClient(transport=httpx.MockTransport(meta)) as client:
        with pytest.raises(cloud.WhatsAppError) as error:
            await cloud.Cloud(cfg, client).send_text("1", "fictional", to=INDIA, body="Hello")
    assert (str(error.value) in (cloud.NO_ANSWER, cloud.NOT_TAKEN)) is counted
