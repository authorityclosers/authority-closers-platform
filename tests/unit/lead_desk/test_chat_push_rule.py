"""When one person hears one chat, without a database."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from ac_platform.lead_desk.chat_push import Ears, on_the_phone, rings_now

NOW = datetime(2026, 12, 25, 5, 30, tzinfo=UTC)
ME = uuid4()


def rule(ears: Ears, *, ago: float | None = None, rings: int = 1, line: bool = False) -> bool:
    entry = None
    if ago is not None:
        heard = {"at": (NOW - timedelta(minutes=ago)).isoformat(), "rings": rings, "line": line}
        entry = {"message": "one", "heard": {str(ME): heard}}
    return rings_now(entry, ME, ears, message_id="one", message_at=NOW, now=NOW)[0]


def test_nobody_hears_what_is_on_their_own_screen_or_read() -> None:
    assert rule(Ears(phone=True))
    assert not rule(Ears(phone=True, looking=True, in_front=True))
    assert not rule(Ears(phone=True, read=True))
    assert not rule(Ears(phone=True, on_call=True))


def test_twice_at_most_and_five_minutes_apart() -> None:
    ears = Ears(phone=True)
    assert not rule(ears, ago=4)
    assert rule(ears, ago=5)
    assert not rule(ears, ago=60, rings=2)
    assert not rule(Ears(phone=True, opened_at=NOW), ago=6)


def test_a_line_on_an_open_screen_ends_on_the_phone_once() -> None:
    away = Ears(phone=True, in_front=True)
    assert not rule(away, ago=4, rings=2, line=True)
    assert rule(away, ago=5, rings=2, line=True)
    entry = {"heard": {str(ME): {"at": (NOW - timedelta(minutes=5)).isoformat(), "line": True}}}
    assert on_the_phone(entry, ME, away, now=NOW)
    assert not on_the_phone(None, ME, away, now=NOW)
    # Said on the phone already: twice was enough.
    assert not rule(away, ago=30, rings=2)
