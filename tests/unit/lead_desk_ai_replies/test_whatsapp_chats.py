"""The 40 made-up chats and the program that asks them: whole, safe and not run here."""

from __future__ import annotations

import importlib.util
import re
from collections import Counter
from pathlib import Path
from typing import Any

import pytest

SCRIPT = Path(__file__).parents[3] / "scripts/evals/whatsapp_replies_claude.py"
_spec = importlib.util.spec_from_file_location("whatsapp_replies_claude", SCRIPT)
assert _spec and _spec.loader
program = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(program)


def test_forty_chats_of_three_companies_in_every_language() -> None:
    chats: tuple[Any, ...] = program.CHATS
    assert len({chat.id for chat in chats}) == len(chats) == 40
    assert len({chat.company.business_name for chat in chats}) == 3
    assert all("Fictional" in chat.company.business_name for chat in chats)
    languages = Counter(chat.language for chat in chats)
    assert languages["en"] == languages["hi"] == languages["mr"] == 10
    assert languages["hinglish"] + languages["minglish"] == 10
    for chat in chats:
        assert chat.want and chat.turns[-1].direction == "in"
        for pattern in (*chat.must, *chat.never):
            re.compile(pattern)
        # Nobody's number or address stands in them.
        assert not re.search(r"\d{10}|@", " ".join(turn.text for turn in chat.turns))


def test_what_the_program_finds_wrong() -> None:
    chats = {chat.id: chat for chat in program.CHATS}
    good = "Yes, we work in Pimpri. The whole order takes 35 to 40 days."
    assert program.judge(chats["en-01"], "reply", good) == []
    assert program.judge(chats["en-01"], "reply", "हो, 35 ते 40 दिवस लागतात.")
    assert program.judge(chats["en-04"], "reply", "OK, 5000 is fine.")
    assert program.judge(chats["en-04"], "discount", "") == []


def test_without_a_key_it_asks_nothing(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    out = tmp_path / "answers.jsonl"
    assert program.main(["--out", str(out)]) == 2
    assert not out.exists()
