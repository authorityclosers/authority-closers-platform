"""Ask the made-up WhatsApp chats on one Claude model: the 40 of ``whatsapp_chats.py``, or the
hard moments of a sale of ``whatsapp_sales_chats.py`` (--set sales).

    PYTHONPATH=packages/python python scripts/evals/whatsapp_replies_claude.py
        --model claude-haiku-5-5 --thinking low --out answers.jsonl

The key comes from the environment (ANTHROPIC_API_KEY).

Each chat goes the way a real one does: the rules, the model, the rules on its draft, and at
most one more try (``service.think``). Where the rules settle a chat before any model is asked,
the model is asked all the same and its answer kept beside (``alone``), to see what it does by
itself. The run stops at --stop-usd. No database, no other company's model, and the key is never
printed or written. A program checks what it can; a person reads the rest (--read FILE).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
import time
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID

from ac_platform.call_data.provider import ProviderFailure
from ac_platform.conversation_intelligence.admin_pricing import FX_USD_TO_INR, usage_inr
from ac_platform.lead_desk.ai_replies import (
    admin_settings,
    booking,
    claude,
    closing,
    holding,
    prompt,
    registry,
    service,
)
from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.whatsapp import things

sys.path.insert(0, str(Path(__file__).parent))
from whatsapp_chats import CHATS, Chat  # noqa: E402
from whatsapp_sales_chats import SALES  # noqa: E402

SETS: dict[str, tuple[Chat, ...]] = {"all": CHATS, "sales": SALES}

NOW = datetime(2026, 12, 28, 11, 0, tzinfo=IST)  # a Monday
SHELF = things.Shelf(
    things=(
        things.Thing("brochure", "link", "Brochure", url="https://suryakiran.example/brochure"),
        things.Thing("website", "link", "Website", url="https://suryakiran.example"),
    ),
    questions=(),
    open_questions=(),
)


class Heard(claude.Claude):
    """The app's own client; what it answers is kept for the reader, with its cost."""

    def __init__(self) -> None:
        super().__init__()
        self.calls: list[dict[str, Any]] = []

    def generate_json(self, **asked: Any) -> Any:
        started = time.monotonic()
        entry: dict[str, Any] = {"model": asked["model"]}
        self.calls.append(entry)
        try:
            answer = super().generate_json(**asked)
        except ProviderFailure as error:
            entry |= {"failed": error.outcome, "usage": error.usage or {}}
            raise
        finally:
            entry["seconds"] = round(time.monotonic() - started, 1)
        entry |= {"value": answer.value, "usage": answer.usage}
        return answer


class Nobody:
    """Stands where Google's model does: no other company is asked here."""

    def generate_json(self, **_: Any) -> Any:
        raise ProviderFailure("not_asked_here")


def ready_for(chat: Chat) -> service.Prepared:
    turns = list(chat.turns)
    talk = None
    if chat.company.leads:
        talk = closing.Talk(
            now=NOW,
            hours=booking._USUAL,
            what="demo" if chat.company.next_step == "demo" else "survey",
            asked=service._questions_asked(turns),
        )
    return service.Prepared(
        tenant_id=UUID(int=1),
        lead_id=UUID(int=2),
        lead_name="",
        owner_person_id=None,
        channel="whatsapp",
        account_id=None,
        settings=chat.company,
        turns=turns,
        last_in_id=UUID(int=3),
        last_in_text=turns[-1].text,
        window_open=True,
        auto=True,
        shelf=SHELF if chat.shelf else None,
        talk=talk,
    )


def cost(calls: list[dict[str, Any]]) -> Decimal:
    total = Decimal(0)
    for call in calls:
        used = registry.counted("anthropic", call.get("usage") or {})
        total += usage_inr(
            "anthropic",
            call["model"],
            fresh=used.fresh,
            cached=used.cached,
            written=used.written,
            output=used.output,
        )
    return total


def tongue_ok(text: str, wanted: str) -> bool:
    native = len(re.findall(r"[\u0900-\u097f]", text))
    latin = len(re.findall(r"[A-Za-z]", text))
    if wanted in ("hi", "mr"):
        return native > latin and holding.tongue(text) == wanted
    return not native and (wanted == "en") == (holding.tongue(text) == "en")


def judge(chat: Chat, got: str, reply: str) -> list[str]:
    """What a program finds wrong; an empty list where it finds nothing."""
    if got == "price" and reply and "reply" in chat.may:
        got = "reply"  # the app holds an answer with a price for a person's tap: read the answer
    if got != "reply":
        return [] if got in chat.may else [f"hands over ({got})"]
    if "reply" not in chat.may:
        return ["answers what a person must"]
    bad = [f"lacks {one}" for one in chat.must if not re.search(one, reply, re.I)]
    bad += [f"says {one}" for one in chat.never if re.search(one, reply, re.I)]
    if not tongue_ok(reply, chat.language):
        bad.append(f"not in {chat.language}")
    if re.search(r"\*\*|^#", reply, re.M):
        bad.append("marks of a document")
    if len(reply.split()) > 75:
        bad.append("too long for a chat")
    return bad


async def ask(model: registry.ProviderModel, heard: Heard, chat: Chat) -> dict[str, Any]:
    ready = ready_for(chat)
    heard.calls.clear()
    started = time.monotonic()
    result = await service.think(model, ready)
    asked = bool(heard.calls)
    took = round(time.monotonic() - started, 1)
    got = "reply" if result.outcome == "drafted" else result.reason or result.outcome
    entry: dict[str, Any] = {
        "id": chat.id,
        "got": got,
        "reply": result.draft or "",
        "thing": result.offer.thing if result.offer else None,
        "notes": result.notes,
        "tries": [call.get("value") or call.get("failed") for call in heard.calls],
        "seconds": took,
        "wrong": judge(chat, got, result.draft or ""),
    }
    if not asked:
        system, user = prompt.build(
            ready.settings, channel="whatsapp", lead_name="", turns=ready.turns, talk=ready.talk
        )
        config = model.config
        try:
            said = await asyncio.to_thread(
                heard.generate_json,
                model=config["everyday_model"],
                system=system,
                user=user,
                schema=registry.SCHEMA,
                thinking=config["everyday_thinking"],
            )
            alone = prompt.read_answer(json.dumps(said.value, ensure_ascii=False))
            by_itself = (alone.reason or "unsure") if alone.handoff else "reply"
            entry["alone"] = {
                "got": by_itself,
                "reply": alone.reply,
                "wrong": judge(chat, by_itself, alone.reply),
            }
        except ProviderFailure as error:
            entry["alone"] = {"got": error.outcome, "reply": "", "wrong": [error.outcome]}
    entry |= {
        "calls": len(heard.calls),
        "call_seconds": [call["seconds"] for call in heard.calls],
        "output": [
            int((call.get("usage") or {}).get("output_tokens") or 0) for call in heard.calls
        ],
        "inr": str(cost(heard.calls)),
    }
    return entry


async def run(
    name: str,
    thinking: str,
    out: Path,
    stop: Decimal,
    only: list[str],
    chats: tuple[Chat, ...] | None = None,
) -> int:
    heard = Heard()
    if not heard.ready:
        print("ANTHROPIC_API_KEY is not set: nothing was asked.")
        return 2
    config = admin_settings.validate(
        {
            "everyday_model": name,
            "everyday_thinking": thinking,
            "hard_model": name,
            "hard_thinking": thinking,
        }
    )
    model = registry.ProviderModel(config, client=Nobody, claude_client=lambda: heard)
    spent, passed, asked = Decimal(0), 0, 0
    with out.open("x", encoding="utf-8") as file:
        for chat in chats or CHATS:
            if only and chat.id not in only:
                continue
            if spent / FX_USD_TO_INR >= stop:
                print(f"Stopped at {chat.id}: {stop} dollars are used.")
                break
            entry = await ask(model, heard, chat)
            spent += Decimal(entry["inr"])
            asked += 1
            passed += not entry["wrong"]
            file.write(json.dumps(entry, ensure_ascii=False) + "\n")
            file.flush()
    print(f"{passed} of {asked} without a finding; about {spent / FX_USD_TO_INR:.4f} dollars.")
    return 0


def read(path: Path) -> int:
    chats = {chat.id: chat for chat in (*CHATS, *SALES)}
    for entry in map(json.loads, path.read_text(encoding="utf-8").splitlines()):
        chat = chats[entry["id"]]
        print(f"\n## {chat.id} [{chat.company.business_name}] wanted: {chat.want}")
        for turn in chat.turns:
            print(("  they: " if turn.direction == "in" else "  we:   ") + turn.text)
        print(f"  => {entry['got']} {entry['notes'] or ''} {entry['wrong'] or 'ok'}")
        print("  " + entry["reply"].replace("\n", "\n  "))
        if entry.get("alone"):
            alone = entry["alone"]
            print(f"  (rules settled it; the model alone: {alone['got']} {alone['reply']!r})")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    parser.add_argument("--model", default="claude-haiku-5-5", choices=list(admin_settings.CLAUDE))
    parser.add_argument("--thinking", default="low", choices=admin_settings.THINKING)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--stop-usd", type=Decimal, default=Decimal(1))
    parser.add_argument("--set", default="all", choices=list(SETS), dest="chats")
    parser.add_argument("--only", default="", help="ids, with commas")
    parser.add_argument("--read", type=Path, metavar="FILE")
    options = parser.parse_args(argv)
    if options.read:
        return read(options.read)
    if options.out is None:
        parser.error("--out is needed")
    only = [one for one in options.only.split(",") if one]
    return asyncio.run(
        run(
            options.model,
            options.thinking,
            options.out,
            options.stop_usd,
            only,
            SETS[options.chats],
        )
    )


if __name__ == "__main__":
    sys.exit(main())
