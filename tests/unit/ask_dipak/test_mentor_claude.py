"""Ask Dipak on Claude: which questions stay away from it, which model answers, what it is
sent and what it costs. No network, no key, and every question here is made up."""

from __future__ import annotations

import json
from dataclasses import replace
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import httpx
import pytest

from ac_platform.ask_dipak import library
from ac_platform.lead_desk.ai_replies import companies
from ac_platform.provider_hub import features, mentor, mentor_claude
from ac_platform.provider_hub.adapters import (
    BASES,
    Connection,
    Failure,
    HttpAdapter,
    Request,
    Usage,
)
from ac_platform.provider_hub.plans import Grant, cost

LESSONS = {"PB03": library.bundled().lessons["PB03"]}
KEY = "fictional-ask-dipak-key"


@pytest.fixture(autouse=True)
def _named(monkeypatch: pytest.MonkeyPatch) -> None:
    """As it will be once the privacy page and the iPhone app name Anthropic for Ask Dipak."""
    monkeypatch.setattr(companies, "ASK_DIPAK_ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))


def test_claude_stays_away_until_the_pages_name_it(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.undo()
    assert not companies.ask_dipak_named("anthropic")
    assert companies.ask_dipak_named("gemini")


@pytest.mark.parametrize(
    "question",
    [
        "How was my last call?",
        "What did I do wrong in yesterday's call?",
        "Review this call for me",
        "Read the transcript and tell me what to fix",
        "Why is my score low?",
        "Explain my report",
        "Listen to my call and coach me",
        "Meri pichhli call kaisi thi?",
        "Majhya call madhe kay chukla?",
        "Kalchya call baddal sanga",
        "Call ki recording sun ke batao",
        "मेरी पिछली कॉल में क्या गलत हुआ?",
        "माझ्या शेवटच्या कॉलमध्ये काय चुकले?",
        "मेरी रिपोर्ट समझाओ",
        "रेकॉर्डिंग ऐकून सांग",
        "Rep: hello sir\nBuyer: tell me\nRep: it is 5000\nBuyer: too high",
        "00:12 hello 00:19 yes tell me 00:31 the price is high",
        "word " * 300,
        "How did I do on my call today?",
        "What did I do wrong on the call with Rahul?",
        "I just finished a call with a builder. Where did I lose him?",
        "My talk ratio was 70%. How do I fix it?",
        "Why did I get 45 out of 100?",
        "Why did I score 45?",
        "The first call with Rahul went badly. Why?",
        "Tell me my mistakes from my calls",
        "What should I improve from my calls this week?",
        "Summarise the call I had this morning",
        "Aaj ke call me maine kya galat kiya?",
        "Mera kal ka call kaisa tha?",
        "Maine call pe kya galat bola?",
        "Majha kalcha call kasa hota?",
        "Aajchya call madhe kay chukla?",
        "आज के कॉल में मैंने क्या गलत किया?",
        "मेरा स्कोर कम क्यों है?",
        "माझा कालचा कॉल कसा होता?",
        "माझा स्कोअर कमी का आहे?",
        "Rep: hello sir Buyer: tell me Rep: it is 5000 Buyer: too high",
        "Speaker 1: hello Speaker 2: yes Speaker 1: price is 5000",
    ],
)
def test_a_question_that_may_hold_call_data_never_goes_to_claude(question: str) -> None:
    assert mentor_claude.about_a_call(question)
    assert mentor_claude.about_a_call("Ok, and then?", [{"role": "user", "text": question}])


@pytest.mark.parametrize(
    "question",
    [
        "He says the price is too high. What do I say?",
        "How do I start a first call with a new lead?",
        "When should I call back a lead who went quiet?",
        "Can we meet at 11:30? How do I ask that politely?",
        "Write a message to a lead who missed our meeting",
        "Woh bolta hai sochke batata hoon, kya bolu?",
        "Pehli call mein kya poochna chahiye?",
        "Grahak mhanto mahag aahe, kay bolu?",
        "ग्राहक कहता है दाम ज़्यादा है, क्या बोलूँ?",
        "ग्राहक म्हणतो विचार करून सांगतो, काय बोलू?",
        # What our own cards and starters send.
        "How do I win trust in the first two minutes of a call?",
        "Practise this with me. Play a fictional buyer, one turn at a time.",
        "Write a short message with this offer: full price ₹45,000, 10% off, so ₹40,500.",
        "I got 1 of 2 right. Teach me this one: What comes first?",
        "Should I call or send a WhatsApp?",
        "Agla call kab karu?",
        "पहली कॉल में क्या पूछूँ?",
    ],
)
def test_an_ordinary_sales_question_may_go(question: str) -> None:
    assert not mentor_claude.about_a_call(question)


def test_only_what_the_seller_said_marks_a_chat_as_being_about_a_call() -> None:
    dipak = [{"role": "assistant", "text": "Listen to your last call once a week."}]
    assert not mentor_claude.about_a_call("Ok, how do I start?", dipak)


@pytest.mark.parametrize(
    ("question", "why"),
    [
        ("Make me a 30-day plan for new leads", "plan"),
        ("Give me a negotiation strategy for a big order", "plan"),
        ("मुझे महीने की योजना बनाकर दो", "plan"),
        ("very " * 80, "long"),
        ("He says it is too costly. What do I say?", None),
        ("Woh bolta hai sochke batata hoon, kya bolu?", None),
    ],
)
def test_a_fixed_rule_picks_the_stronger_model(question: str, why: str | None) -> None:
    assert mentor_claude.hard(question) == why


def asked(model: str) -> Request:
    base = mentor.request_for("How do I handle price?", LESSONS)
    return mentor_claude.request_for(
        "How do I handle price?",
        LESSONS,
        system=base.system,
        version=library.bundled().version,
        model=model,
        history=[{"role": "user", "text": "SYNTHETIC_EARLIER"}],
    )


def connection(kind: str) -> Connection:
    return Connection(kind, kind, BASES[kind], KEY)


def sent(kind: str, request: Request, payload: dict[str, Any]) -> tuple[dict[str, Any], Any]:
    seen: list[dict[str, Any]] = []

    def handle(raw: httpx.Request) -> httpx.Response:
        seen.append(json.loads(raw.content))
        return httpx.Response(200, json=payload)

    answer = HttpAdapter(
        connection(kind), transport=httpx.MockTransport(handle), resolve=lambda _: "93.184.216.34"
    ).chat(request)
    return seen[0], answer


CLAUDE = {
    "content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": "Ask one thing."}],
    "stop_reason": "end_turn",
    "usage": {
        "input_tokens": 100,
        "cache_read_input_tokens": 20000,
        "cache_creation_input_tokens": 0,
        "output_tokens": 200,
    },
}


def test_haiku_gets_the_kept_part_first_and_the_changing_part_last() -> None:
    request = replace(asked(mentor_claude.HAIKU), model=mentor_claude.HAIKU)
    body, answer = sent("anthropic", request, CLAUDE)
    rules, knowledge = body["system"]
    assert rules["cache_control"] == knowledge["cache_control"] == {"type": "ephemeral"}
    assert rules["text"] == mentor.request_for("Another question", {}).system + mentor_claude.RULES
    assert "How do I handle price?" not in knowledge["text"]
    assert "SYNTHETIC_EARLIER" not in knowledge["text"]
    assert len(json.loads(knowledge["text"].split("\n", 1)[1])) == 150
    assert body["thinking"] == {"type": "adaptive"}
    assert body["output_config"] == {"effort": "medium"}
    assert body["max_tokens"] == 4096 and "temperature" not in body
    said, _, language = body["messages"][0]["content"].rpartition("\n\n")
    last = json.loads(said)
    assert language.startswith("Write the whole answer in ")
    assert last["question"] == "How do I handle price?" and list(last["approved_lessons"]) == [
        "PB03"
    ]
    assert answer.text == "Ask one thing."
    assert (answer.usage.input_tokens, answer.usage.cached_tokens) == (20100, 20000)
    assert "lock" not in last["approved_lessons"]["PB03"]


def test_the_kept_part_is_the_same_for_everybody() -> None:
    first, second = asked(mentor_claude.HAIKU), asked(mentor_claude.HAIKU)
    assert first.knowledge == second.knowledge and first.system == second.system


def test_sonnet_thinks_more_and_carries_no_short_answers() -> None:
    request = replace(asked(mentor_claude.SONNET), model=mentor_claude.SONNET)
    body, _ = sent("anthropic", request, CLAUDE)
    assert body["output_config"] == {"effort": "medium"} and len(body["system"]) == 1


def test_the_other_providers_read_the_same_words_and_the_old_request_is_unchanged() -> None:
    gemini = {"candidates": [{"content": {"parts": [{"text": "ok"}]}}], "usageMetadata": {}}
    question = [{"role": "user", "content": "q"}]
    body, _ = sent("gemini", Request("m", question, "R", knowledge="K"), gemini)
    assert "R\n\nK" in json.dumps(body, ensure_ascii=False).replace("\\n", "\n")
    body, _ = sent("anthropic", Request("m", question, "R"), CLAUDE)
    assert body["system"] == "R" and "thinking" not in body and "output_config" not in body


def test_what_one_answer_costs_with_the_kept_part_read_and_written() -> None:
    haiku = Grant(
        "a" * 64,
        2_000_000_000,
        10000,
        100,
        Decimal(1),
        Decimal("0.10"),
        Decimal("0.50"),
        Decimal("0.01"),
        Decimal("0.125"),
        100_000,
    )
    # 100 fresh, 20,000 kept, 200 out: 0.00001 + 0.0002 + 0.0001 dollars.
    assert cost(Usage(20100, 200, 20000, 0), haiku) == Decimal("0.00031")
    # The first of the five minutes writes them: 0.00001 + 0.0025 + 0.0001.
    assert cost(Usage(20100, 200, 0, 20000), haiku) == Decimal("0.00261")
    assert cost(Usage(20100, 200, 0, 20000), replace(haiku, cache_write_rate=None)) == Decimal(
        "0.00261"
    )
    assert cost(Usage(100_001, 200), haiku) is None
    assert cost(Usage(100, 200, 60, 60), haiku) is None


@pytest.mark.parametrize("finish", ["refusal", "schema_enforcement_failed", "tool_use"])
def test_an_answer_claude_declined_is_not_shown(finish: str) -> None:
    with pytest.raises(Failure, match="feature_response_invalid"):
        mentor_claude.check_finish(finish, "x" * 200)


def test_an_answer_cut_before_it_began_is_not_shown() -> None:
    mentor_claude.check_finish("end_turn", "Yes.")
    mentor_claude.check_finish("max_tokens", "x" * 80)
    with pytest.raises(Failure):
        mentor_claude.check_finish("max_tokens", "Yes")


def test_the_first_test_budget_is_a_hundred_dollars_in_all() -> None:
    assert sum(mentor_claude.TOTAL_USD.values()) == Decimal(100)


def chosen(
    monkeypatch: pytest.MonkeyPatch,
    question: str,
    *,
    company: str | None = "anthropic",
    spent: str = "0",
    present: bool = True,
) -> Any:
    settings = SimpleNamespace(
        operations_tenant_id=uuid4(), environment="staging", ask_dipak_gemini_enabled=present
    )
    monkeypatch.setattr(features, "latest", lambda *_: object())
    monkeypatch.setattr(features, "from_settings", lambda _: "claude")
    monkeypatch.setattr(mentor, "runtime_for", lambda _: "present")
    monkeypatch.setattr(mentor_claude, "provider_of", lambda *_: company)
    monkeypatch.setattr(mentor_claude, "spent_usd", lambda *_: Decimal(spent))
    return mentor.choose(settings, None, question=question)


def test_the_provider_of_today_answers_until_an_admin_picks_claude(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert chosen(monkeypatch, "Too costly?", company=None) == "present"
    assert chosen(monkeypatch, "Too costly?", company="openai") == "present"
    assert chosen(monkeypatch, "Too costly?") == "claude"


def test_call_questions_and_a_used_up_budget_go_back_by_themselves(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert chosen(monkeypatch, "How was my last call?") == "present"
    assert chosen(monkeypatch, "Too costly?", spent="9.49") == "claude"
    assert chosen(monkeypatch, "Too costly?", spent="9.50") == "present"
    assert chosen(monkeypatch, "How was my last call?", present=False) is None


def test_claude_waits_for_the_privacy_page(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(companies, "ASK_DIPAK_ON_THE_PRIVACY_PAGE", ("gemini",))
    assert chosen(monkeypatch, "Too costly?") == "present"
