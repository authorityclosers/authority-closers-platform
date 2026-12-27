"""When one person hears one chat, without a database."""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from ac_platform.lead_desk import chat_push
from ac_platform.lead_desk.chat_push import Ears, _Due, _tell, key_of, on_the_phone, rings_now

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


# ----- a chat that needs them, and what the AI did, in one look --------------------------------


class Ledger:
    """What one person hears in one look."""

    def __init__(self) -> None:
        self.kept: dict[str, dict[str, Any]] = {}
        self.ai: dict[str, dict[str, Any]] = {}

    def due(self, did: Any = None, **more: Any) -> _Due:
        lead = uuid4()
        part = self.ai if did else self.kept
        part[key_of(lead, "whatsapp")] = {"at": NOW.isoformat(), "people": [], "heard": {}}
        what = {"late": False, "held": False, "urgent": False, "phone": True, **more}
        return _Due(NOW, (lead, "whatsapp"), "one", 1, did=did, **what)

    def tell(self, *chats: _Due, later: float = 0) -> list[tuple[UUID, Any]]:
        now = NOW + timedelta(minutes=later)
        alerts = _tell(uuid4(), ME, ["phone"], list(chats), self.kept, self.ai, now)
        return [(one.lead_id, one.did) for one in alerts]

    def mine(self, one: _Due) -> dict[str, Any]:
        part = self.ai if one.did else self.kept
        return dict(part[key_of(*one.chat)]["heard"][str(ME)])


def test_a_few_are_each_their_own_alert() -> None:
    look = Ledger()
    chats = [look.due(), look.due("start"), look.due("set")]
    assert look.tell(*chats) == [(one.chat[0], one.did) for one in chats]


def test_many_the_ai_answers_are_one_alert() -> None:
    look = Ledger()
    chats = [*(look.due("start") for _ in range(4)), look.due("set")]
    # The one with a time is named.
    assert look.tell(*chats) == [(chats[-1].chat[0], "set")]
    assert look.mine(chats[-1])["more"] == 4
    # The next ones come after a pause, and together.
    more = [look.due("start"), look.due("start")]
    assert look.tell(*more, later=1) == []
    assert look.tell(*more, later=9) == []
    assert len(look.tell(*more, later=11)) == 1


def test_a_time_the_ai_set_waits_no_longer_than_a_chat_that_needs_them() -> None:
    look = Ledger()
    assert len(look.tell(*(look.due("start") for _ in range(4)))) == 1
    chats = [look.due("start"), look.due("set")]
    assert look.tell(*chats, later=1) == []
    assert look.tell(*chats, later=3) == [(chats[1].chat[0], "set")]


def test_the_morning_is_one_alert_and_names_who_needs_them() -> None:
    look = Ledger()
    needs = look.due(held=True)
    others = [look.due("start", held=True), look.due("set", held=True)]
    assert look.tell(others[0], needs, others[1]) == [(needs.chat[0], None)]
    assert look.mine(needs)["ai"] == 2 and "more" not in look.mine(needs)
    assert all(look.mine(one)["rings"] == 1 for one in others)


def test_what_the_ai_did_never_makes_a_chat_that_needs_them_wait() -> None:
    look = Ledger()
    assert len(look.tell(*(look.due("start") for _ in range(6)))) == 1
    needs = look.due()
    assert look.tell(needs, later=0.5) == [(needs.chat[0], None)]


def test_an_open_screen_says_it_in_the_line_first() -> None:
    look = Ledger()
    one = look.due("start", phone=False)
    assert look.tell(one) == [] and look.mine(one)["line"] is True
    entry = look.ai[key_of(*one.chat)]
    away = Ears(phone=True, in_front=True)

    def again(minutes: float) -> bool:
        now = NOW + timedelta(minutes=minutes)
        return rings_now(entry, ME, away, message_id="one", message_at=NOW, now=now, most=1)[0]

    assert not again(4) and again(5)
    # On the phone it is told once, never a second time.
    look.tell(look.due("start"), later=5)
    entry["heard"][str(ME)] = {"at": NOW.isoformat(), "rings": 1}
    assert not again(5) and not again(60)


def test_only_the_push_for_what_the_ai_did_carries_the_word_for_it() -> None:
    ids = (uuid4(), ME, uuid4())
    assert "ai" not in chat_push.ChatAlert(*ids).data()
    assert chat_push.ChatAlert(*ids, did="start").data()["ai"] == "start"
