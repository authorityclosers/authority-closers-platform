"""AI replies in trouble: a bad key, a silent company, little money left, a switch back.

Made-up chats and made-up keys; nothing here reaches a real company.
"""

from __future__ import annotations

import asyncio
import time
from decimal import Decimal
from typing import Any

import httpx
import pytest

from ac_platform.call_data import provider as text_models
from ac_platform.conversation_intelligence.admin_pricing import usage_inr
from ac_platform.lead_desk.ai_replies import (
    admin_http,
    admin_settings,
    claude,
    companies,
    registry,
    service,
)
from tests.unit.lead_desk_ai_replies.businesses import HOMES, Case
from tests.unit.lead_desk_ai_replies.test_ai_reply_levels import (
    BAD,
    FAKE_KEY,
    FLASH,
    GOOD,
    HAIKU,
    PLAIN,
    SONNET,
    TWO,
    Net,
    said,
    think,
)
from tests.unit.lead_desk_ai_replies.test_ai_reply_think import ready


@pytest.fixture(autouse=True)
def named(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))


@pytest.mark.parametrize("key", ["fictional-kéy", "two\nlines", "a key", "", "  "])
def test_a_key_that_cannot_be_one_leaves_google_alone(
    key: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Such a key can't even be sent: it must never stop the runner, and so Google's answers.
    assert not claude.Claude(key).ready
    monkeypatch.setenv(claude.KEY, key)
    assert not claude.Claude().ready
    net = Net()
    done = think(net, monkeypatch, key=key)
    assert done.outcome == "drafted" and net.models == [FLASH]


def test_a_saved_key_with_a_line_break_at_its_end_works() -> None:
    assert claude.Claude(f"{FAKE_KEY}\n").ready


def _runner(net: Net, clock: list[float], **config: Any) -> Any:
    """One runner's life: a model for each pass, and what it remembers between them."""
    rest = registry.Rest(clock=lambda: clock[0])

    def answer(message: str = PLAIN) -> service.Outcome:
        model = registry.ProviderModel(
            config, client=lambda: net, claude_client=lambda: claude.Claude(FAKE_KEY), rest=rest
        )
        return asyncio.run(service.think(model, ready(Case(HOMES, message, "reply"))))

    return answer


def test_a_silent_company_does_not_hold_up_every_chat(monkeypatch: pytest.MonkeyPatch) -> None:
    slow = httpx.ReadTimeout("slow")
    net, clock = Net(slow, slow, slow, said(GOOD), said(GOOD), slow, said(GOOD)), [0.0]
    monkeypatch.setattr(claude.httpx, "post", net.post)
    answer = _runner(net, clock)
    assert [answer().outcome for _ in range(4)] == ["drafted"] * 4
    # Silent twice: the next chats go straight to Google, hard ones and refused drafts too.
    assert net.models == [HAIKU, FLASH, HAIKU, FLASH, FLASH, FLASH]
    answer(TWO)
    assert net.models[-1] == FLASH and len(net.models) == 7
    net.google = BAD
    assert answer().reason == "blocked_reply" and net.models[7:] == [FLASH, FLASH]
    net.google = GOOD
    # Two minutes later one chat tries again; still silent, so it rests again at once.
    clock[0] = registry.REST_SECONDS + 1
    del net.asked[:]
    answer(), answer()
    assert net.models == [HAIKU, FLASH, FLASH]
    # And once it answers, it is the first one asked again, also after a single miss.
    clock[0] *= 2.5
    del net.asked[:]
    for _ in range(4):
        assert answer().outcome == "drafted"
    assert net.models == [HAIKU, HAIKU, HAIKU, FLASH, HAIKU]


def test_a_wrong_key_costs_nothing_and_soon_no_time(monkeypatch: pytest.MonkeyPatch) -> None:
    net, clock = Net(*(httpx.Response(401, json={}) for _ in range(9))), [0.0]
    monkeypatch.setattr(claude.httpx, "post", net.post)
    answer = _runner(net, clock)
    done = [answer() for _ in range(5)]
    assert net.models.count(HAIKU) == 2 and net.models.count(FLASH) == 5
    google = usage_inr("gemini", FLASH, fresh=1000, output=50)
    assert all(one.completion and one.completion.cost_inr == google for one in done)


def test_both_silent_still_asks_each_once(monkeypatch: pytest.MonkeyPatch) -> None:
    down = httpx.ConnectError("down")
    net = Net(*(down for _ in range(9)), google=text_models.ProviderFailure("transport_error"))
    monkeypatch.setattr(claude.httpx, "post", net.post)
    answer = _runner(net, [0.0])
    for _ in range(4):
        before = len(net.asked)
        assert answer().outcome == "failed"
        assert len(net.asked) - before == 2


def test_a_dripping_answer_is_not_waited_for_for_ever(monkeypatch: pytest.MonkeyPatch) -> None:
    # The HTTP client's limit is for each piece; the chat's limit is for the whole answer.
    monkeypatch.setattr(registry, "CLAUDE_LONGEST", 0.05)

    def drips(*args: Any, **sent: Any) -> httpx.Response:
        time.sleep(0.4)
        return said(GOOD)

    net = Net()
    monkeypatch.setattr(net, "post", drips)
    done = think(net, monkeypatch)
    assert done.outcome == "drafted" and net.models == [FLASH]
    assert done.completion is not None and done.completion.cost_inr is not None
    # Asked, so perhaps billed: it is counted.
    assert done.completion.cost_inr > usage_inr("gemini", FLASH, fresh=1000, output=50)


def test_the_caps_hold_when_the_dearer_model_is_the_everyday_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    net = Net(said(GOOD))
    may = registry.Allowed(room=Decimal("1"))
    assert think(net, monkeypatch, may=may, everyday_model=SONNET).outcome == "drafted"
    assert net.models == [HAIKU]
    net = Net(said(GOOD))
    may = registry.Allowed(room=Decimal("50"))
    think(net, monkeypatch, may=may, everyday_model=SONNET)
    assert net.models == [SONNET]


def test_the_cap_reached_between_two_calls(monkeypatch: pytest.MonkeyPatch) -> None:
    # The first call used up what was left (a long thought): no second call, a person answers.
    long = {"input_tokens": 3000, "output_tokens": 4000}
    net = Net(said(BAD, usage=long), said(GOOD))
    done = think(net, monkeypatch, may=registry.Allowed(room=Decimal("0.3")))
    assert (done.outcome, done.reason, net.models) == ("handoff", "blocked_reply", [HAIKU])
    # Enough for the everyday model once more, not for the stronger one.
    net = Net(said(BAD, usage=long), said(GOOD))
    done = think(net, monkeypatch, may=registry.Allowed(room=Decimal("1")))
    assert done.outcome == "drafted" and net.models == [HAIKU, HAIKU]


def test_the_thinking_is_on_the_bill(monkeypatch: pytest.MonkeyPatch) -> None:
    # Claude's thinking is part of its output count; Google's stands beside the answer.
    usage = {"input_tokens": 10, "output_tokens": 1500, "cache_read_input_tokens": 2500}
    usage["cache_creation_input_tokens"] = 40
    details = {**usage, "output_tokens_details": {"thinking_tokens": 1400}}
    done = think(Net(said(GOOD, usage=details)), monkeypatch).completion
    assert done is not None and (done.input_tokens, done.output_tokens) == (2550, 1500)
    assert done.cost_inr == Decimal("0.0781")  # 10 x 10 + 2500 x 1 + 40 x 12.5 + 1500 x 50, /1M


def test_back_to_google_in_admin_keeps_claude_as_the_stand_in_only(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    both: dict[str, Any] = {"everyday_model": FLASH, "hard_model": FLASH}
    net = Net()
    for message in (PLAIN, TWO):
        assert think(net, monkeypatch, message, **both).outcome == "drafted"
    assert net.models == [FLASH, FLASH]
    net = Net(google=BAD)
    assert think(net, monkeypatch, **both).reason == "blocked_reply"
    assert net.models == [FLASH, FLASH]  # the second try is Google's as well


def test_a_share_of_nothing_never_asks_the_stronger_model(monkeypatch: pytest.MonkeyPatch) -> None:
    net = Net(*(said(BAD) for _ in range(4)))
    for message in (PLAIN, TWO):
        think(net, monkeypatch, message, may=registry.Allowed(hard=False))
    assert net.models == [HAIKU] * 4


def test_every_model_admin_offers_has_a_price() -> None:
    for item in admin_settings.reply_models():
        assert usage_inr(item["provider"], item["model"], fresh=1000, output=100) > 0


def test_a_name_from_metas_lead_ads_never_goes_out(monkeypatch: pytest.MonkeyPatch) -> None:
    # ``prepare`` leaves the name out for such a lead; what is sent then says "unknown",
    # also on the second try, and no saved number or address is in it.
    net = Net(said(BAD), said(GOOD))
    monkeypatch.setattr(claude.httpx, "post", net.post)
    model = registry.ProviderModel(
        {}, client=lambda: net, claude_client=lambda: claude.Claude(FAKE_KEY)
    )
    chat = ready(Case(HOMES, "My number is 98765 43210, can I visit on Sunday?", "reply"))
    chat.lead_name = ""
    asyncio.run(service.think(model, chat))
    assert len(net.asked) == 2
    for _, sent in net.asked:
        words = sent["json"]["messages"][0]["content"]
        assert "first name: unknown" in words and "43210" not in str(sent["json"])


# ----- what Admin says, from what really happened ---------------------------------------

BY_CLAUDE = admin_http.Lately(by_claude=True, asked=True)
BY_GOOGLE = admin_http.Lately(by_claude=False, asked=True)  # the runner had both keys
ALONE = admin_http.Lately(by_claude=False, asked=False)


@pytest.mark.parametrize(
    ("lately", "saved", "chosen", "state"),
    [
        ([], False, True, "no_key"),
        ([], True, True, "saved"),
        ([ALONE], False, True, "no_key"),
        # The key is taken away at the server: earlier answers don't keep it "On".
        ([ALONE, BY_CLAUDE, BY_CLAUDE], False, True, "no_key"),
        ([ALONE, ALONE], True, True, "not_open"),
        ([BY_CLAUDE], True, True, "answers"),
        ([BY_CLAUDE], False, True, "answers"),  # the key stands in Infisical
        ([BY_GOOGLE, BY_CLAUDE], True, True, "answers"),  # one miss is no fault
        ([BY_GOOGLE], True, True, "saved"),
        ([BY_GOOGLE] * 5, True, True, "silent"),
        ([BY_GOOGLE] * 3, False, True, "silent"),
        ([BY_GOOGLE] * 5, True, False, "stand_in"),
    ],
)
def test_admin_says_on_only_while_claude_answers(
    lately: list[admin_http.Lately], saved: bool, chosen: bool, state: str
) -> None:
    found = admin_http.claude_state(named=True, saved=saved, chosen=chosen, lately=lately)
    assert found == state and admin_http.CLAUDE_WORDS[state]
    off = admin_http.claude_state(named=False, saved=saved, chosen=chosen, lately=lately)
    assert off == "not_named"
