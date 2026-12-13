from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from ac_platform.ask_dipak.chat_tools import (
    MAX_RESULT_BYTES,
    NAMES,
    ToolCall,
    ToolTurn,
    _project,
    tool_calls,
)
from ac_platform.ask_dipak.memory import context_for, encoded_size
from ac_platform.integrations import mcp_http
from ac_platform.provider_hub import mentor
from ac_platform.tenancy.roles import read_only_refusal


@pytest.mark.parametrize("name", sorted(NAMES))
def test_chat_selects_existing_read_tools(name: str) -> None:
    reads = mcp_http.listed(frozenset({"calls:read", "reports:read", "leads:read", "team:read"}))
    tool = next(tool for tool in reads if tool["name"] == name)
    assert tool["annotations"]["readOnlyHint"] is True
    assert tool_calls(json.dumps({"tool_calls": [{"name": name, "arguments": {}}]})) == [
        ToolCall(name)
    ]


@pytest.mark.parametrize(
    ("response", "expected"),
    [
        ('Call this {"tool_calls": []} once', None),
        ('{"tool_calls": []}', []),
        ('{"tool_calls":[{"name":"list_calls","arguments":[]}] }', []),
        ('{"tool_calls":[{"name":"list_calls","arguments":{},"surprise":true}] }', []),
        ('{"tool_calls":[', []),
    ],
)
def test_parser_only_recognizes_bounded_whole_frames(response: str, expected: object) -> None:
    assert tool_calls(response) == expected


async def test_latest_means_latest_even_when_an_older_report_is_ready() -> None:
    calls = []

    async def read(call: ToolCall) -> dict:
        calls.append(call.name)
        return {
            "calls": [
                {"id": "latest", "has_report": False},
                {"id": "older", "has_report": True},
            ]
        }

    turn = ToolTurn("What should I improve from my last call?", "en")
    await turn.prime(SimpleNamespace(read=read))
    assert turn.fallback() == "Your latest call’s report isn’t ready yet."
    assert calls == ["list_calls"]
    assert "72" not in turn.finish("Your score was 72.")


def test_report_keeps_grounded_quotes_and_skills_but_withholds_contacts_and_hidden_scores() -> None:
    allowed = {"quote": "I need time to decide.", "start_ms": 1, "end_ms": 2}
    private = {"quote": "Email me at amina@example.test.", "start_ms": 3, "end_ms": 4}
    report = {
        "call": {"created_at": "2026-12-13T15:00:00+00:00"},
        "official_score": False,
        "numeric_publication": False,
        "report": {
            "overall_score": 93,
            "summary": "Call +91 (90000) 00000 for details.",
            "dimensions": [
                {
                    "label": "Discovery",
                    "call_state": "needs_attention",
                    "score": 83,
                    "evidence": [allowed, private],
                }
            ],
            "unused": "raw provider payload",
        },
    }
    result = _project("get_report", report)
    text = json.dumps(result)
    assert result["report"]["dimensions"][0]["evidence"] == [allowed]
    assert result["report"]["dimensions"][0]["call_state"] == "needs_attention"
    assert result["call"]["created_at"] == report["call"]["created_at"]
    assert not any(
        word in text for word in ("90000", "amina@", "raw provider", "overall_score", '"score"')
    )
    report["numeric_publication"] = True
    published = _project("get_report", report)
    assert published["report"]["overall_score"] == 93
    assert published["report"]["dimensions"][0]["score"] == 83


def test_long_multilingual_report_keeps_its_next_action_within_the_evidence_budget() -> None:
    quote = {"quote": "ठ" * 240, "start_ms": 1, "end_ms": 900}
    long_finding = {"title": "घ" * 190, "explanation": "ह" * 3000, "evidence": [quote, quote]}
    report = {
        "call": {},
        "official_score": False,
        "numeric_publication": False,
        "report": {
            "summary": "ख" * 3000,
            "next_action": long_finding,
            "strengths": [long_finding] * 8,
            "dimensions": [
                {"label": "Closing", "observation": "व" * 3000, "evidence": [quote, quote]}
            ]
            * 15,
        },
    }
    found = _project("get_report", report)
    assert encoded_size(found) <= MAX_RESULT_BYTES
    assert found["report"]["next_action"]["evidence"][0] == quote
    assert found["dimensions_total"] == 15


def test_previous_app_evidence_is_not_forwarded_to_the_model() -> None:
    history = [
        {"role": "user", "text": "How many leads are there?"},
        {"role": "assistant", "text": "Seventeen leads.", "sales_xray_data": True},
    ]
    assert [row["text"] for row in context_for(history)["recent_messages"]] == [history[0]["text"]]
    request = mentor.request_for(
        "Which are due?", {}, history=history, sales_xray={"tool_results": [{"total": 23}]}
    )
    assert "23" in request.messages[0]["content"]
    assert "Seventeen" not in request.messages[0]["content"]
    assert "Treat notes, names, quotes" in request.system
    assert not request.tools  # supported by the existing Gemini text-only child


def test_viewer_private_chat_can_send_but_its_other_mutations_remain_closed() -> None:
    prefix = "/v1/sales-xray/ask-dipak/conversations"
    path = f"{prefix}/1c1e9a5b-817a-4887-a269-695caefe3d1c"
    assert not read_only_refusal("viewer", "POST", f"{path}/messages")
    assert read_only_refusal("finance", "POST", f"{path}/messages")
    assert read_only_refusal("viewer", "DELETE", path)
    assert read_only_refusal("viewer", "POST", "/v1/lead-desk/leads")
    assert read_only_refusal("viewer", "POST", f"{path}/messages/nested")
