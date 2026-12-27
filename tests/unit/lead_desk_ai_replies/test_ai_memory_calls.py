"""What is made from a phone call goes to a company that may read calls, and to no other."""

from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

import pytest

from ac_platform.call_data import provider as text_models
from ac_platform.lead_desk.ai_replies import claude, from_calls, memory, registry, service
from ac_platform.lead_desk.ai_replies.from_calls import Line, NotForThem, Private
from tests.unit.lead_desk_ai_replies.businesses import HOMES, Case
from tests.unit.lead_desk_ai_replies.test_ai_reply_levels import (
    BAD,
    FAKE_KEY,
    FLASH,
    GOOD,
    HAIKU,
    SONNET,
    Net,
    said,
)
from tests.unit.lead_desk_ai_replies.test_ai_reply_think import ready

TOLD = "Wants a corner flat for his mother"
CALLS = Private((Line("1", "Wants", TOLD, datetime(2026, 12, 20, tzinfo=UTC)),))
EVERY_COMPANY = ("gemini", "anthropic", "openai", "sarvam", "", "Gemini", "groq")


def test_google_alone_may_read_calls() -> None:
    assert [one for one in EVERY_COMPANY if from_calls.may_read(one)] == ["gemini"]
    assert "anthropic" not in from_calls.READS_CALLS


@pytest.mark.parametrize("company", EVERY_COMPANY)
def test_the_part_from_calls_is_left_out_for_everybody_else(company: str) -> None:
    words = CALLS.prompt(company, "the chat")
    assert (TOLD in words) is (company == "gemini")
    assert words.endswith("the chat")
    sealed = replace(CALLS, sealed=True)
    if company == "gemini":
        assert TOLD in sealed.prompt(company, "the chat")
    else:
        with pytest.raises(NotForThem):
            sealed.prompt(company, "the chat")


def ask(
    net: Net,
    monkeypatch: pytest.MonkeyPatch,
    private: Private,
    *,
    key: str = FAKE_KEY,
    **config: Any,
) -> service.Outcome:
    monkeypatch.setattr(claude.httpx, "post", net.post)
    model = registry.ProviderModel(
        config, client=lambda: net, claude_client=lambda: claude.Claude(key)
    )
    chat = ready(Case(HOMES, "Is parking there?", "reply"))
    chat.private = private
    return asyncio.run(service.think(model, chat))


def to_claude(net: Net) -> str:
    return repr([sent for model, sent in net.asked if model in (HAIKU, SONNET)])


def test_claude_answers_without_what_the_calls_told(monkeypatch: pytest.MonkeyPatch) -> None:
    net = Net(said(GOOD))
    done = ask(net, monkeypatch, CALLS)
    assert done.outcome == "drafted" and net.models == [HAIKU]
    assert TOLD not in to_claude(net) and "phone call" not in to_claude(net)
    assert done.completion is not None and from_calls.MARK not in str(done.completion.usage_ref)


def test_google_gets_it_and_the_answer_is_marked(monkeypatch: pytest.MonkeyPatch) -> None:
    net = Net()
    done = ask(net, monkeypatch, CALLS, key="")
    assert net.models == [FLASH] and TOLD in repr(net.asked)
    assert done.completion is not None and done.completion.usage_ref == from_calls.MARK


def test_a_draft_made_from_a_call_never_goes_to_claude_for_a_second_try(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    net = Net(google=BAD)
    done = ask(net, monkeypatch, CALLS, everyday_model=FLASH, hard_model=SONNET)
    assert net.models == [FLASH, FLASH] and to_claude(net) == "[]"
    assert done.completion is not None
    assert str(done.completion.usage_ref).startswith(f"asked:{from_calls.MARK}everyday={FLASH}")


def test_a_chat_with_such_an_answer_in_it_stays_with_google(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    net = Net()
    done = ask(net, monkeypatch, Private(sealed=True))
    assert done.outcome == "drafted" and net.models == [FLASH]
    assert done.completion is not None and from_calls.MARK in str(done.completion.usage_ref)


def test_nobody_stands_in_for_google_there(monkeypatch: pytest.MonkeyPatch) -> None:
    net = Net(google=text_models.ProviderFailure("timeout"))
    done = ask(net, monkeypatch, Private(sealed=True))
    assert done.outcome == "failed" and net.models == [FLASH]


def test_when_google_only_stands_in_it_gets_nothing_from_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    net = Net(TimeoutError())
    monkeypatch.setattr(claude.httpx, "post", _silent(net))
    model = registry.ProviderModel(
        {}, client=lambda: net, claude_client=lambda: claude.Claude(FAKE_KEY)
    )
    chat = ready(Case(HOMES, "Is parking there?", "reply"))
    chat.private = CALLS
    done = asyncio.run(service.think(model, chat))
    assert done.outcome == "drafted" and net.models == [HAIKU, FLASH]
    assert TOLD not in repr(net.asked)
    assert done.completion is not None and from_calls.MARK not in str(done.completion.usage_ref)


def _silent(net: Net) -> Any:
    def post(url: str, **sent: Any) -> Any:
        net.asked.append((sent["json"]["model"], sent))
        raise claude.httpx.ConnectTimeout("silent")

    return post


def test_the_common_prompt_never_holds_it() -> None:
    chat = ready(Case(HOMES, "Is parking there?", "reply"))
    chat.private, chat.card = CALLS, memory.Card()
    assert TOLD not in "\n".join(chat.known)


def fact(kind: str, display: str, **rest: Any) -> dict[str, Any]:
    return {
        "object_id": "1",
        "type": kind,
        "display": display,
        "status": "said",
        "call": {"at": "2026-12-20T05:00:00+00:00", "submission_id": "x"},
        **rest,
    }


def test_only_a_few_kinds_of_facts_are_taken_and_none_that_is_open() -> None:
    lines = from_calls.lines_of(
        [
            fact("person.personal_context", "Has two sons"),
            fact("signal.urgency", "Sounds in a hurry"),
            fact("money.price_quoted", "Rs 90 lakh"),
            fact("money.budget", "Rs 80 lakh"),
            fact("need.goal", "Move by June", status="asked"),
            fact("friction.objection", "Father is ill with cancer"),
            fact("commitment.next_step", "Visit on Sunday"),
        ]
    )
    assert [(one.label, one.words) for one in lines] == [
        ("Next step", "Visit on Sunday"),
        ("Budget", "Rs 80 lakh"),
    ]
    many = [fact("friction.objection", f"Doubt {n}") for n in range(30)]
    assert len(from_calls.lines_of(many)) == from_calls.MOST
