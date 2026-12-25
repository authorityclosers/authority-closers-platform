"""Claude for AI replies: who answers, at what level, at what cost, and what never happens.

Made-up chats and a made-up key; nothing here reaches a real company.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from datetime import date
from decimal import Decimal
from typing import Any

import httpx
import pytest

from ac_platform.call_data import provider as text_models
from ac_platform.call_data import settings as calls_menu
from ac_platform.conversation_intelligence.admin_pricing import snapshot_on, usage_inr
from ac_platform.lead_desk.ai_replies import (
    admin_http,
    admin_settings,
    claude,
    companies,
    levels,
    prompt,
    registry,
    service,
)
from tests.unit.lead_desk_ai_replies.businesses import HOMES, Case
from tests.unit.lead_desk_ai_replies.test_ai_reply_think import ready

HAIKU, SONNET, FLASH = "claude-haiku-5-5", "claude-sonnet-5-6", "gemini-3.8-flash"
FAKE_KEY = "fictional-claude-key"
GOOD = {"reply": "Yes, every day 10am to 7pm.", "handoff": False, "reason": "ok"}
BAD = {"reply": "It costs Rs 11 lakh.", "handoff": False, "reason": "ok"}
PLAIN = "Can I come for a site visit on Sunday?"
TWO = "What time do you open? And where is the office?"


def said(
    value: Any, *, stop: str = "end_turn", usage: dict[str, int] | None = None
) -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "content": [
                {"type": "thinking", "thinking": "", "signature": "x"},
                {"type": "text", "text": json.dumps(value)},
            ],
            "stop_reason": stop,
            "usage": usage
            or {
                "input_tokens": 100,
                "cache_read_input_tokens": 2000,
                "cache_creation_input_tokens": 0,
                "output_tokens": 300,
            },
        },
    )


class Net:
    """Both companies: Claude's HTTP answers in order, and Google's client."""

    def __init__(self, *claude_says: Any, google: Any = None) -> None:
        self.claude_says = list(claude_says)
        self.google = google if google is not None else GOOD
        self.asked: list[tuple[str, dict[str, Any]]] = []

    def post(self, url: str, **sent: Any) -> httpx.Response:
        assert url == "https://api.anthropic.com/v1/messages"
        self.asked.append((sent["json"]["model"], sent))
        answer = self.claude_says.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    def generate_json(self, **sent: Any) -> text_models.Answer:
        self.asked.append((sent["model"], sent))
        if isinstance(self.google, Exception):
            raise self.google
        return text_models.Answer(
            self.google, {"promptTokenCount": 1000, "candidatesTokenCount": 50}
        )

    @property
    def models(self) -> list[str]:
        return [model for model, _ in self.asked]


@pytest.fixture
def named(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))


def think(
    net: Net,
    monkeypatch: pytest.MonkeyPatch,
    message: str = PLAIN,
    *,
    key: str = FAKE_KEY,
    may: registry.Allowed | None = None,
    turns: int = 1,
    **config: Any,
) -> service.Outcome:
    monkeypatch.setattr(claude.httpx, "post", net.post)
    model = registry.ProviderModel(
        config, client=lambda: net, claude_client=lambda: claude.Claude(key), may=may
    )
    chat = ready(Case(HOMES, message, "reply"))
    if turns > 1:
        earlier = [prompt.Turn("out" if i % 2 else "in", "Thank you.") for i in range(turns - 1)]
        chat = replace(chat, turns=[*earlier, prompt.Turn("in", message)])
    return asyncio.run(service.think(model, chat))


# ----- 1. Claude beside Google --------------------------------------------------------


@pytest.mark.usefixtures("named")
def test_with_a_key_haiku_writes_the_everyday_reply(monkeypatch: pytest.MonkeyPatch) -> None:
    net = Net(said(GOOD))
    done = think(net, monkeypatch)
    assert (done.outcome, done.draft) == ("drafted", GOOD["reply"])
    assert net.models == [HAIKU]
    sent = net.asked[0][1]
    body = sent["json"]
    assert sent["headers"] == {"x-api-key": FAKE_KEY, "anthropic-version": "2023-06-01"}
    assert body["thinking"] == {"type": "adaptive"}
    assert body["output_config"]["effort"] == "low"
    form = body["output_config"]["format"]
    assert form["type"] == "json_schema" and form["schema"]["additionalProperties"] is False
    # What these models refuse with a 400 is never sent.
    assert not {"temperature", "top_p", "top_k", "fallbacks"} & set(body)
    assert done.completion is not None and done.completion.provider == "anthropic"
    assert FAKE_KEY not in repr(claude.Claude(FAKE_KEY))


def test_without_a_key_google_answers_alone_and_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))
    for google, outcome in ((GOOD, "drafted"), (BAD, "handoff")):
        net = Net(google=google)
        done = think(net, monkeypatch, TWO, key="")
        assert done.outcome == outcome and net.models == [FLASH]
        assert done.completion is not None and done.completion.usage_ref is None


def test_claude_is_for_chats_only() -> None:
    assert all(item.provider == "gemini" for item in calls_menu.MODELS.values())
    assert {item["model"] for item in admin_settings.reply_models()} == {
        HAIKU,
        SONNET,
        *calls_menu.MODELS,
    }


def test_admin_says_where_the_key_goes() -> None:
    words = admin_http.CLAUDE_WORDS["no_key"]
    assert words.startswith("Add the Claude key: Providers & costs")
    assert "Test connection, Save key" in words


# ----- 2. Two levels ------------------------------------------------------------------


def test_the_levels_are_admins_and_checked() -> None:
    config = admin_settings.validate({"model": FLASH})
    assert (config["everyday_model"], config["hard_model"]) == (HAIKU, SONNET)
    assert (config["everyday_thinking"], config["hard_thinking"]) == ("low", "medium")
    assert config["hard_share"] == 5
    for bad, code in (
        ({"everyday_model": "made-up"}, "everyday_model"),
        ({"hard_model": 5}, "hard_model"),
        ({"everyday_thinking": "off"}, "everyday_thinking"),
        ({"hard_thinking": "most"}, "hard_thinking"),
        ({"hard_share": 101}, "hard_share"),
        ({"hard_share": True}, "hard_share"),
    ):
        with pytest.raises(admin_settings.SettingsError) as error:
            admin_settings.validate(bad)
        assert error.value.code == code


@pytest.mark.parametrize(
    ("message", "why"),
    [
        (TWO, "two_questions"),
        ("Loan milega kya aur site kahan hai", "two_questions"),
        ("पार्किंग आहे का आणि ऑफिस कुठे आहे, कधी येऊ?", "two_questions"),
        ("I don't understand, I asked twice", "tone"),
        ("Hello?? anybody there", "tone"),
        ("PLEASE TELL ME ABOUT PARKING", "tone"),
        ("समझ नहीं आया", "tone"),
        ("I want the flat with parking lekin mujhe loan bhi chahiye", "languages"),
        ("मला ready possession flat पाहिजे", "languages"),
        (PLAIN, None),
        ("Parking milegi kya?", None),
        ("तुमचे क्लिनिक शनिवारी उघडे असते का?", None),
        ("2 BHK chahiye", None),
        ("OK", None),
    ],
)
def test_a_fixed_rule_says_what_is_hard(message: str, why: str | None) -> None:
    assert levels.hard([prompt.Turn("in", message)], message) == why


def test_a_long_talk_or_another_draft_is_hard() -> None:
    talk = [prompt.Turn("in", "Thank you.")] * levels.LONG_TALK
    assert levels.hard(talk, "Is there a garden?") == "long_talk"
    assert levels.hard(talk[1:], "Is there a garden?") is None
    assert levels.hard([], "Is there a garden?", again=True) == "another"


@pytest.mark.usefixtures("named")
def test_a_hard_chat_goes_to_sonnet_within_its_share(monkeypatch: pytest.MonkeyPatch) -> None:
    net = Net(said(GOOD))
    done = think(net, monkeypatch, TWO)
    assert net.models == [SONNET] and done.outcome == "drafted"
    assert net.asked[0][1]["json"]["output_config"]["effort"] == "medium"
    assert done.completion is not None
    assert done.completion.usage_ref == f"asked:hard={SONNET}"
    # The share is used up: the everyday model answers, also after a refused draft.
    net = Net(said(BAD), said(GOOD))
    assert think(net, monkeypatch, TWO, may=registry.Allowed(hard=False)).outcome == "drafted"
    assert net.models == [HAIKU, HAIKU]


@pytest.mark.usefixtures("named")
def test_what_a_person_must_answer_reaches_no_model(monkeypatch: pytest.MonkeyPatch) -> None:
    net = Net()
    for message in ("I want to talk to a person", "This is a fraud, I will complain"):
        assert think(net, monkeypatch, message).outcome == "handoff"
    assert net.asked == []


# ----- 3. A draft is checked before it counts -----------------------------------------


@pytest.mark.usefixtures("named")
def test_a_refused_draft_is_written_once_more_with_the_reason(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    net = Net(said(BAD), said(GOOD))
    done = think(net, monkeypatch)
    assert (done.outcome, done.draft) == ("drafted", GOOD["reply"])
    assert net.models == [HAIKU, SONNET]
    first, second = (sent["json"] for _, sent in net.asked)
    words = second["messages"][0]["content"]
    assert "names an amount you didn't write down" in words and "Rs 11 lakh" in words
    # The part a maker can cache is the same both times.
    assert words.startswith(first["messages"][0]["content"])
    assert second["system"] == first["system"]


@pytest.mark.usefixtures("named")
def test_refused_twice_is_a_persons_and_never_a_third_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    net = Net(said(BAD), said(BAD), said(GOOD))
    done = think(net, monkeypatch)
    assert (done.outcome, done.reason) == ("handoff", "blocked_reply")
    assert len(net.asked) == 2
    # No answer to the second try is the same: a person, and nobody else is asked.
    net = Net(said(BAD), httpx.ReadTimeout("slow"))
    done = think(net, monkeypatch)
    assert (done.outcome, done.reason, len(net.asked)) == ("handoff", "blocked_reply", 2)


@pytest.mark.usefixtures("named")
def test_the_models_own_hand_off_is_not_asked_again(monkeypatch: pytest.MonkeyPatch) -> None:
    net = Net(said({"reply": "", "handoff": True, "reason": "unsure"}))
    done = think(net, monkeypatch)
    assert (done.outcome, done.reason, net.models) == ("handoff", "unsure", [HAIKU])
    # Claude won't write this one: a person does.
    net = Net(said({}, stop="refusal"))
    assert think(net, monkeypatch).reason == "unsure" and net.models == [HAIKU]


# ----- 4. The cost is the bill's ------------------------------------------------------


def test_every_kind_of_token_has_its_own_price() -> None:
    million = 1_000_000
    small = 100_000  # a longer prompt costs Haiku's higher price
    assert usage_inr("anthropic", HAIKU, fresh=small) == Decimal("1")
    assert usage_inr("anthropic", HAIKU, cached=small) == Decimal("0.1")
    assert usage_inr("anthropic", HAIKU, written=small) == Decimal("1.25")
    assert usage_inr("anthropic", HAIKU, output=million) == Decimal("50")
    assert usage_inr("anthropic", HAIKU, fresh=2 * small) == Decimal("10")
    assert usage_inr("anthropic", SONNET, fresh=million) == Decimal("200")
    assert usage_inr("anthropic", SONNET, cached=million) == Decimal("10")
    assert usage_inr("anthropic", SONNET, written=million) == Decimal("250")
    assert usage_inr("anthropic", SONNET, output=million) == Decimal("1000")
    with pytest.raises(ValueError, match="rate_unavailable"):
        usage_inr("anthropic", "made-up", fresh=1)


def test_googles_new_year_price_stays_and_its_cache_follows_it() -> None:
    old, new = date(2026, 12, 31), date(2027, 1, 1)
    million = 1_000_000
    for day, fresh, cached, output in ((old, "75", "7.5", "375"), (new, "150", "15", "750")):
        assert usage_inr("gemini", FLASH, fresh=million, at=day) == Decimal(fresh)
        assert usage_inr("gemini", FLASH, cached=million, at=day) == Decimal(cached)
        assert usage_inr("gemini", FLASH, output=million, at=day) == Decimal(output)
    assert snapshot_on("anthropic", HAIKU, old) == snapshot_on("anthropic", HAIKU, new)


def test_each_makers_own_counters_are_read_right() -> None:
    # Claude counts its cache beside the input; Google counts it inside, and thinking apart.
    assert registry.counted(
        "anthropic",
        {
            "input_tokens": 5,
            "cache_read_input_tokens": 70,
            "cache_creation_input_tokens": 9,
            "output_tokens": 40,
        },
    ) == registry.Tokens(5, 70, 9, 40)
    assert registry.counted(
        "gemini",
        {
            "promptTokenCount": 100,
            "cachedContentTokenCount": 60,
            "candidatesTokenCount": 10,
            "thoughtsTokenCount": 25,
        },
    ) == registry.Tokens(40, 60, 0, 35)


@pytest.mark.usefixtures("named")
def test_both_calls_are_on_the_bill(monkeypatch: pytest.MonkeyPatch) -> None:
    done = think(Net(said(BAD), said(GOOD)), monkeypatch).completion
    assert done is not None and (done.input_tokens, done.output_tokens) == (4200, 600)
    assert done.cost_inr == usage_inr(
        "anthropic", HAIKU, fresh=100, cached=2000, output=300
    ) + usage_inr("anthropic", SONNET, fresh=100, cached=2000, output=300)
    assert done.usage_ref == f"asked:everyday={HAIKU};hard={SONNET}"
    assert len(done.usage_ref) <= 64


@pytest.mark.usefixtures("named")
def test_the_caps_hold_with_the_dearer_model(monkeypatch: pytest.MonkeyPatch) -> None:
    # Little room left: not the stronger model, and after a refusal no second call.
    net = Net(said(BAD))
    done = think(net, monkeypatch, TWO, may=registry.Allowed(room=Decimal("0.05")))
    assert net.models == [HAIKU] and (done.outcome, done.reason) == ("handoff", "blocked_reply")
    net = Net(said(BAD), said(GOOD))
    assert think(net, monkeypatch, TWO, may=registry.Allowed(room=Decimal("1"))).draft
    assert net.models == [HAIKU, HAIKU]
    net = Net(said(GOOD))
    think(net, monkeypatch, TWO, may=registry.Allowed(room=Decimal("50")))
    assert net.models == [SONNET]


def test_the_fixed_part_of_the_prompt_comes_first_and_stays_the_same() -> None:
    def parts(name: str, words: str) -> tuple[str, str]:
        turns = [prompt.Turn("in", words)]
        return prompt.build(HOMES, channel="whatsapp", lead_name=name, turns=turns)

    first, second = parts("Asha", PLAIN), parts("Vikram", "क्या 3 BHK रेडी टू मूव है?")
    assert first[0] == second[0]
    assert "Site office open 10am-7pm" in first[0]
    assert "Devanagari" in second[1] and "Vikram" in second[1]


# ----- 5. The other company, once -----------------------------------------------------


@pytest.mark.usefixtures("named")
@pytest.mark.parametrize(
    "trouble",
    [
        httpx.ReadTimeout("slow"),
        httpx.ConnectError("down"),
        httpx.Response(529, json={}),
        httpx.Response(401, json={}),
        said(GOOD, stop="max_tokens"),
        said(GOOD, stop="schema_enforcement_failed"),
        httpx.Response(200, text="not json"),
    ],
    ids=["slow", "down", "busy", "key", "cut_off", "form", "unreadable"],
)
def test_google_steps_in_once_when_claude_does_not_answer(
    trouble: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    net = Net(trouble)
    done = think(net, monkeypatch)
    assert (done.outcome, done.draft) == ("drafted", GOOD["reply"])
    assert net.models == [HAIKU, FLASH]
    assert done.completion is not None and done.completion.provider == "gemini"
    alone = usage_inr("gemini", FLASH, fresh=1000, output=50)
    paid = isinstance(trouble, httpx.ReadTimeout) or (
        isinstance(trouble, httpx.Response) and b"stop_reason" in trouble.content
    )
    assert done.completion.cost_inr is not None
    assert (done.completion.cost_inr > alone) == paid


@pytest.mark.usefixtures("named")
def test_two_silent_companies_are_one_plain_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    net = Net(httpx.ReadTimeout("slow"), google=text_models.ProviderFailure("timeout"))
    done = think(net, monkeypatch)
    assert (done.outcome, done.reason, len(net.asked)) == ("failed", "failed", 2)
    assert not done.draft
    assert done.completion is not None and done.completion.cost_inr  # still on the bill
    # Google's draft was refused: that was the second call, so a person answers.
    net = Net(httpx.ReadTimeout("slow"), google=BAD)
    assert think(net, monkeypatch).reason == "blocked_reply" and len(net.asked) == 2


@pytest.mark.usefixtures("named")
def test_claude_steps_in_when_google_is_the_everyday_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    net = Net(said(GOOD), google=text_models.ProviderFailure("transport_error"))
    done = think(net, monkeypatch, everyday_model=FLASH)
    assert done.outcome == "drafted" and net.models == [FLASH, HAIKU]


# ----- 6. Nobody the privacy page doesn't name ----------------------------------------


def test_a_key_alone_sends_nothing_to_a_company_the_page_does_not_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini",))
    net = Net(said(GOOD))
    assert think(net, monkeypatch, TWO).outcome == "drafted" and net.models == [FLASH]
    # And the last door, whatever asked for it.
    model = registry.ProviderModel(
        {}, client=lambda: net, claude_client=lambda: claude.Claude(FAKE_KEY)
    )
    monkeypatch.setattr(claude.httpx, "post", net.post)
    with pytest.raises(text_models.ProviderFailure, match="company_not_on_privacy_page"):
        asyncio.run(model._call(registry.Bill(), "anthropic", HAIKU, "s", "u"))
    assert net.models == [FLASH]
