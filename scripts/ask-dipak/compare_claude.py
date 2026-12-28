"""Ask the 60 made-up questions of claude_questions.json and write down what came back.

    PYTHONPATH=packages/python python scripts/ask-dipak/compare_claude.py
        prints what a run would cost. Asks nothing, needs no key.
    ... compare_claude.py --run --out answers.jsonl
        asks. The key comes from the environment (ANTHROPIC_API_KEY, or GEMINI_API_KEY for
        --with gemini:MODEL) and is never printed or written.

The questions go through the same planning (language and lessons), rules and checks as in the
app, one after the other, and the run stops by itself at --stop-usd. Nothing is read from or
written to a database, and no question holds call data. A person reads the answers:
put two runs side by side with --read, which mixes them so that nobody knows which model wrote
which.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import sys
import time
from dataclasses import replace
from decimal import Decimal
from pathlib import Path
from typing import Any

from ac_platform.ask_dipak import blocks, chat, library
from ac_platform.ask_dipak.chat_language import detect
from ac_platform.conversation_intelligence.admin_pricing import snapshot_on
from ac_platform.provider_hub import mentor, mentor_claude
from ac_platform.provider_hub.adapters import BASES, Connection, Failure, HttpAdapter, Request
from ac_platform.provider_hub.plans import Grant, cost

QUESTIONS = Path(__file__).with_name("claude_questions.json")
KEYS = {"anthropic": "ANTHROPIC_API_KEY", "gemini": "GEMINI_API_KEY"}
CARD = re.compile(r"```sx-([\w-]+)")
LEAK = re.compile(
    r"\bsx-|\bfence\b|approved_lessons|private_thread|\{\"|</?br|\b[A-Z]{2}\d{2}\b|\bNEW-\d{3}\b"
)
#: A careful guess for the estimate: Indian scripts take about one token a character.
CHARACTERS_PER_TOKEN = Decimal("1.6")
ANSWER_TOKENS = 900


def questions() -> list[dict[str, Any]]:
    rows = json.loads(QUESTIONS.read_text(encoding="utf-8"))["questions"]
    return [dict(row) for row in rows]


def planned(ask: str) -> tuple[str, dict[str, Any]]:
    """What the app hands to the model: the question with its language, and the lessons. The two
    everyday objections it answers from the lesson itself are asked here all the same."""
    served = library.bundled()
    plan = chat.plan(ask, served, [], ai_first=True)
    ids = plan.get("retrieved") or [plan.get("lesson_id") or "PB03"]
    return (
        f"Reply in {plan['language']}. {ask}",
        {code: served.lessons[code] for code in ids if code in served.lessons},
    )


def request_for(kind: str, model: str, ask: str) -> tuple[Request, dict[str, Any]]:
    question, lessons = planned(ask)
    request = mentor.request_for(question, lessons)
    if kind == "anthropic":
        if model == mentor_claude.HAIKU and mentor_claude.hard(ask):
            model = mentor_claude.SONNET
        request = mentor_claude.request_for(
            question, lessons, system=request.system, version=library.bundled().version, model=model
        )
    return replace(request, model=model), lessons


def rates(kind: str, model: str) -> Grant:
    price = snapshot_on(kind, model)
    if price is None or price.input_usd_per_million_tokens is None:
        raise SystemExit(f"No price is known for {model}: it is not asked.")
    return Grant(
        "0" * 64,
        4_000_000_000,
        10_000_000,
        mentor_claude.MAX_TOKENS,
        Decimal(100),
        price.input_usd_per_million_tokens,
        price.output_usd_per_million_tokens,
        price.cached_input_usd_per_million_tokens,
        price.cache_write_usd_per_million_tokens,
        price.long_context_threshold_tokens,
    )


def estimate(kind: str, model: str, ask: str) -> Decimal:
    """Everything read fresh, nothing from the cache: the dearest it can be expected to be."""
    request, _ = request_for(kind, model, ask)
    grant = rates(kind, request.model)
    size = len(request.system) + len(request.knowledge) + len(request.messages[0]["content"])
    fresh = max(grant.input_rate or Decimal(0), grant.cache_write_rate or Decimal(0))
    return (
        Decimal(size) / CHARACTERS_PER_TOKEN * fresh
        + ANSWER_TOKENS * (grant.output_rate or Decimal(0))
    ) / Decimal(1_000_000)


def checks(row: dict[str, Any], answer: str) -> dict[str, Any]:
    """What a program can see; whether the advice is good is for a person to say."""
    words = blocks.plain(answer)
    native = len(re.findall(r"[\u0900-\u097f]", words))
    latin = len(re.findall(r"[A-Za-z]", words))
    wanted = row["language"]
    script = native > latin if wanted in {"hi", "mr"} else native <= latin * 0.02
    outside = blocks.FENCE.sub("", answer)
    return {
        # The right letters all through, and the right one of the two languages that share them.
        "language_ok": script and detect(words) == wanted,
        "card": (CARD.findall(answer) or [None])[0],
        "card_as_hoped": (CARD.findall(answer) or [None])[0] == row["card"],
        # Something of the machine that a seller should never read.
        "leaks": bool(LEAK.search(outside)),
        "words": len(outside.split()),
    }


def run(kind: str, model: str, out: Path, stop: Decimal) -> int:
    key = os.environ.get(KEYS[kind], "")
    if not key:
        print(f"{KEYS[kind]} is not set: nothing was asked.")
        return 2
    adapter = HttpAdapter(Connection("compare", kind, BASES[kind], key))
    spent = Decimal(0)
    with out.open("x", encoding="utf-8") as file:
        for row in questions():
            if spent + estimate(kind, model, row["ask"]) > stop:
                print(f"Stopped at {row['id']}: the limit of {stop} dollars is near.")
                break
            request, lessons = request_for(kind, model, row["ask"])
            started = time.monotonic()
            entry: dict[str, Any] = {"id": row["id"], "model": request.model}
            try:
                answer = adapter.chat(request)
                known = cost(answer.usage, rates(kind, request.model))
                price = estimate(kind, model, row["ask"]) if known is None else known
                spent += price
                if kind == "anthropic":
                    mentor_claude.check_finish(answer.finish, answer.text)
                text = blocks.settle(answer.text, lessons=lessons, said=row["ask"], clean=str)
                entry |= {
                    "answer": text,
                    "raw": answer.text,
                    "lessons": list(lessons),
                    "usd": str(price),
                    "cached": answer.usage.cached_tokens,
                    **checks(row, text),
                }
            except Failure as error:
                # A code of ours, never the provider's own words. Counted at the estimate.
                spent += estimate(kind, model, row["ask"])
                entry["failed"] = error.code
            entry["seconds"] = round(time.monotonic() - started, 1)
            file.write(json.dumps(entry, ensure_ascii=False) + "\n")
            file.flush()
    print(f"Done: about {spent:.4f} dollars. Answers: {out}")
    return 0


def read(first: Path, second: Path, seed: int) -> int:
    """Both answers under each question, in a mixed order, then who wrote which at the end."""
    asked = {row["id"]: row for row in questions()}
    runs = [
        {
            entry["id"]: entry
            for entry in map(json.loads, path.read_text(encoding="utf-8").splitlines())
        }
        for path in (first, second)
    ]
    mix, solution = random.Random(seed), []  # noqa: S311 - an order for reading, no secret
    for code, row in asked.items():
        if not all(code in one for one in runs):
            continue
        order = [0, 1]
        mix.shuffle(order)
        print(f"\n## {code}\n{row['ask']}\nWanted: {row['want']}")
        for letter, index in zip("AB", order, strict=True):
            entry = runs[index][code]
            print(f"\n[{letter}]\n{entry.get('answer') or 'no answer: ' + entry['failed']}")
        solution.append(f"{code}: A = {'first' if order[0] == 0 else 'second'} file")
    print("\n## Who wrote which\n" + "\n".join(solution))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--with", dest="who", default=f"anthropic:{mentor_claude.HAIKU}")
    parser.add_argument("--run", action="store_true")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--stop-usd", type=Decimal, default=Decimal(2))
    parser.add_argument("--read", nargs=2, type=Path, metavar="FILE")
    parser.add_argument("--seed", type=int, default=1)
    options = parser.parse_args(argv)
    if options.read:
        return read(options.read[0], options.read[1], options.seed)
    kind, _, model = options.who.partition(":")
    if kind not in KEYS or not model:
        parser.error("--with takes anthropic:MODEL or gemini:MODEL")
    if options.run:
        if options.out is None:
            parser.error("--run needs --out")
        return run(kind, model, options.out, options.stop_usd)
    total = sum((estimate(kind, model, row["ask"]) for row in questions()), Decimal(0))
    print(f"{len(questions())} questions with {model}: at most about {total:.2f} dollars.")
    print("Nothing was asked. Add --run --out FILE to ask.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
