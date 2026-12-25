"""The 60 made-up questions and the runner that asks them: whole, safe and not run here."""

from __future__ import annotations

import importlib.util
from collections import Counter
from pathlib import Path
from typing import Any

import pytest

from ac_platform.ask_dipak import blocks
from ac_platform.provider_hub import mentor_claude

SCRIPT = Path(__file__).parents[3] / "scripts/ask-dipak/compare_claude.py"
_spec = importlib.util.spec_from_file_location("compare_claude", SCRIPT)
assert _spec and _spec.loader
compare = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(compare)


def test_sixty_questions_fifteen_in_each_language() -> None:
    rows = compare.questions()
    assert len({row["id"] for row in rows}) == len({row["ask"] for row in rows}) == 60
    assert Counter(row["language"] for row in rows) == dict.fromkeys(
        ("en", "hi", "mr", "hinglish"), 15
    )
    for row in rows:
        assert row["want"] and (row["card"] is None or row["card"] in blocks.KINDS)
        # None of them may be kept from Claude, or the comparison would have holes.
        assert not mentor_claude.about_a_call(row["ask"]), row["id"]


def test_without_run_it_only_says_what_it_would_cost(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(compare.HttpAdapter, "chat", lambda *_: pytest.fail("the network was used"))
    assert compare.main([]) == 0
    said = capsys.readouterr().out
    assert "60 questions" in said and "Nothing was asked" in said
    assert float(said.split("about ")[1].split(" ")[0]) < 2


def test_without_a_key_it_asks_nothing(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    out = tmp_path / "answers.jsonl"
    assert compare.main(["--run", "--out", str(out)]) == 2
    assert not out.exists()


def test_the_run_stops_at_its_limit(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "fictional-compare-key")
    asked: list[Any] = []

    def chat(_: Any, request: Any) -> Any:
        asked.append(request)
        return compare_answer()

    monkeypatch.setattr(compare.HttpAdapter, "chat", chat)
    out = tmp_path / "answers.jsonl"
    assert compare.main(["--run", "--out", str(out), "--stop-usd", "0.02"]) == 0
    assert 0 < len(asked) < 60
    text = out.read_text(encoding="utf-8")
    assert "fictional-compare-key" not in text and "Ask what he compares it with." in text


def compare_answer() -> Any:
    from ac_platform.provider_hub.adapters import Answer, Usage

    return Answer("Ask what he compares it with.", [], Usage(20000, 300, 0, 19000), "end_turn")
