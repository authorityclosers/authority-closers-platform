"""Founders Brain for the AI that answers customers: the founder's own answers, in his words.

Three things have to be true before one of his answers reaches a customer's chat:

- the company has the brain on (Admin), and its owner switched this use of it on (``on``);
- the answer is open to the whole team. Owner-only ones are never read here: ``kept`` and
  ``own`` are asked without ``private``, for the owner too;
- it is told to customers (``told``). The company's own questions and the ones about the
  company, the product and the delivery are, until the owner takes one out. The rest of the
  interview teaches the team how to sell: those stay with the team until he adds one.

Prices and discounts keep their own rules (``rules``): a sentence of his that names an amount,
a share or a way down is left out here, whoever switched what on. At most ``MOST`` answers go
along, only ones that fit the question at hand (``founders_brain_match``).
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Final
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import founders_brain
from ac_platform.ask_dipak.founders_brain_match import fit
from ac_platform.lead_desk.ai_replies import intent, knows, prompt, rules
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.store import DeskError, LeadDesk

MOST: Final[int] = 3
LONG: Final[int] = 420
MOST_CHOICES: Final[int] = 400
# The interview's questions that a customer may hear the answer to, as a customer asks them.
CUSTOMERS_ASK: Final[dict[str, tuple[str, ...]]] = {
    "q002": ("When did you start the company?", "How old is your company?"),
    "q004": ("Why did you start this business?",),
    "q014": ("What difference do you make for customers?", "Why should I choose you?"),
    "q022": ("What does your company do?", "What do you do?"),
    "q023": ("Who is this for?", "What kind of customers do you help?"),
    "q046": ("What are your products?", "Which services do you have?"),
    "q047": ("Which one sells the most?", "Which is the most popular?"),
    "q048": ("How does it work?", "What is this product?"),
    "q050": ("How do I use it?", "How is it used?"),
    "q053": ("What do I get?", "What is included?"),
    "q054": ("What is not included?", "What do I have to arrange myself?"),
    "q055": ("What is the difference between the plans?",),
    "q056": ("Which plan is right for me?", "Which product should I take?"),
    "q057": ("What do I have to do to get a good result?",),
    "q058": ("How long until I see a result?", "When will I see results?"),
    "q059": ("What can delay the result?",),
    "q099": ("What is included in the price?",),
    "q101": ("Is tax included?", "Is GST included?"),
    "q136": ("Can I pay in parts?", "Is EMI available?"),
    "q139": ("Can I get a refund?",),
    "q140": ("What if I cancel?",),
    "q141": ("Is there a warranty?", "Can I return it?"),
    "q142": ("When will I get it?", "How long does delivery take?"),
    "q146": ("How can I pay?", "Which payment methods do you take?"),
}
_FOR_THE_TEAM: Final = re.compile(
    r"(?<!\w)(?:commission|incentive|salary|salar\w+|margin|target|lowest|minimum price|approval|"
    r"discount\w*|bargain\w*|negotiat\w*|competitor\w*|objection\w*|script|cold call\w*|"
    r"internal|don't tell|do not tell|never tell|between us|team only|mat batana|sangu naka)"
    r"(?!\w)|डिस्काउंट|कमिशन|पगार|मत बताना|सांगू नका|सांगू नये",
    re.IGNORECASE,
)
_PRICE: Final = re.compile(
    r"(?<!\w)(?:prices?|priced|costs?|rates?|fees?|charges?|emi|kimat|keemat)(?!\w)"
    r"|कीमत|किंमत|दाम|शुल्क|फीस|फी(?!\S)|दर(?!\S)",
    re.IGNORECASE,
)
# A price or a way down without a word for it: "it is half price", "starts 499 onwards", "first
# month free". Whoever names one in an answer keeps it with the team.
_DEAL: Final = re.compile(
    r"(?<!\w)(?:half (?:the )?(?:price|rate|cost|fees?)|aadh[aei] (?:price|rate|daam|kimat|keemat)|"
    r"(?:one|1) free|(?:day|week|month|year|class|session|visit)s? free|"
    r"free (?:\w+ )?(?:day|week|month|year|class|session)s?|"
    r"(?:match|beat)\w* (?:\w+ ){0,2}(?:price|rate|quote)s?|cash ?back|coupon\w*|voucher\w*|"
    r"offer price|special (?:price|rate|offer)|(?:diwali|festival|festive) offers?)(?!\w)",
    re.IGNORECASE,
)
_BARE: Final = re.compile(
    r"(?<![\w.,:/-])(?P<n>\d[\d,]*)(?:"
    r"\s?(?:/-|\+)"
    r"|(?=\s*(?:$|[.,;!?\u0964](?!\d)))"
    r"|\s+(?:onwards?|for|only|per|each|all|se|pasun|hai|ahe|aahe|lagt[aei]|lagega|lagtat|lagtil|"
    r"plus|inclusive)(?!\w)"
    r"|\s+(?:से|है|आहे|लागत|लगत|पासून))",
    re.IGNORECASE,
)
_SHARE: Final = re.compile(r"\d\s?(?:%|per ?cent|टक्के|प्रतिशत)", re.IGNORECASE)


@dataclass(frozen=True, slots=True)
class Said:
    """One answer of the founder that goes along with a question."""

    id: str
    question: str
    words: str


@dataclass(frozen=True, slots=True)
class Answer:
    """One open answer, with whether customers may hear it."""

    id: str  # the interview's question, or ``own:<id>``
    question: str
    asks: tuple[str, ...]  # the same as customers ask it
    words: str  # what may be told of it; empty: only amounts and discounts stand there
    told: bool


def on(config: Mapping[str, Any]) -> bool:
    return knows.uses(config, "brain") and config.get(founders_brain.FLAG) is True


def _choices(config: Mapping[str, Any], name: str) -> set[str]:
    raw = knows.stored(config).get(name)
    return {str(one) for one in raw} if isinstance(raw, list) else set()


def _a_price(said: str) -> bool:
    """A number that counts nothing and is no year reads as a price."""
    found = (int(match["n"].replace(",", "")) for match in _BARE.finditer(said))
    return any(number >= 100 and not 1900 <= number <= 2100 for number in found)


def tellable(words: str) -> str:
    """The founder's words without a sentence that names an amount, a share, a discount or
    somebody's number, as many whole sentences as fit."""
    out: list[str] = []
    for sentence in intent.sentences(words):
        said = rules.one_line(sentence)
        if not said or intent.money(said) or _SHARE.search(said) or intent.bargains(said):
            continue
        if any(map(str.isdigit, said)) and _PRICE.search(said):
            continue
        if intent.softens(said, "") or _FOR_THE_TEAM.search(said):
            continue
        if _DEAL.search(said) or _a_price(said) or prompt.cover(said) != said:
            continue
        if len(" ".join((*out, said))) > LONG:
            break
        out.append(said)
    return " ".join(out)


def _usually(answer_id: str, question: str, words: str) -> bool:
    """Whether an answer is told until the owner says otherwise."""
    if answer_id.startswith("own:"):
        return not _FOR_THE_TEAM.search(f"{question}\n{words}")
    return answer_id in CUSTOMERS_ASK


async def answers(db: AsyncSession, tenant_id: UUID, config: Mapping[str, Any]) -> list[Answer]:
    """Every answer that is open to the team, the newest first."""
    yes, no = _choices(config, "told"), _choices(config, "untold")
    found: list[tuple[datetime, Answer]] = []

    def add(answer_id: str, question: str, asks: tuple[str, ...], words: str, at: datetime) -> None:
        may = tellable(words)
        usual = _usually(answer_id, question, words)
        told = bool(may) and answer_id not in no and (usual or answer_id in yes)
        found.append((at, Answer(answer_id, question, asks, may, told)))

    for qid, kept in (await founders_brain.kept(db, tenant_id, private=False)).items():
        question = founders_brain.BY_ID.get(qid)
        if question is not None:
            add(qid, question.text, CUSTOMERS_ASK.get(qid, ()), kept.text, kept.at)
    for one in await founders_brain.own(db, tenant_id, private=False):
        add(f"own:{one.id}", one.question, (one.question,), one.answer, one.at)
    return [one for _, one in sorted(found, key=lambda item: item[0], reverse=True)]


def choose(asked: Iterable[str], known: Sequence[Answer]) -> tuple[Said, ...]:
    """The founder's answers to what they ask now, the closest first; nothing when none fits."""
    parts = [
        part.strip()
        for text in asked
        for part in (text, *re.split(r"(?<=[?!\u0964\n])", text))
        if part.strip()
    ]
    ranked: list[tuple[tuple[bool, float], int, Answer]] = []
    for place, answer in enumerate(known):
        if not answer.told or not answer.words:
            continue
        ways = [(way, True) for way in answer.asks] + [(answer.question, False)]
        fits = [
            found
            for part in parts
            for way, own in ways
            if (found := fit(part, way, answer.words, own=own)) is not None
        ]
        if fits:
            best = max((one.alone, one.score) for one in fits)
            ranked.append((best, -place, answer))
    ranked.sort(key=lambda item: (item[0], item[1]), reverse=True)
    if any(best[0] for best, _, _ in ranked):
        ranked = [one for one in ranked if one[0][0]]  # the same question: no near ones beside it
    return tuple(
        Said(one.id, (one.asks or (one.question,))[0], one.words) for _, _, one in ranked[:MOST]
    )


HEAD: Final[str] = (
    "The founder's own answers to this. They are business facts too. Say it his way: the same "
    "point and the same plain tone, as short as they write, in their language. Never call them "
    "his answers:"
)


def lines(said: Sequence[Said]) -> list[str]:
    if not said:
        return []

    def words(text: str) -> str:
        return json.dumps(prompt.cover(text), ensure_ascii=False)

    return [HEAD, *(f"- {words(one.question)}: {words(one.words)}" for one in said)]


# ----- the owner's choice ----------------------------------------------------------------

GONE: Final[str] = "This answer isn't open to your team any more."
ONLY_PRICES: Final[str] = "This answer is only about prices. Those stay in your price list."


async def tell(desk: LeadDesk, row: LeadDeskSettings, answer_id: str, told: bool) -> None:
    """The owner takes one of his answers out, or adds one."""
    config = dict(row.config or {})
    known = {one.id: one for one in await answers(desk.db, desk.tenant_id, config)}
    if (one := known.get(answer_id)) is None:
        raise DeskError(404, GONE)
    if told and not one.words:
        raise DeskError(409, ONLY_PRICES)
    mine, other = ("told", "untold") if told else ("untold", "told")
    kept = [each for each in known if each in _choices(config, mine) and each != answer_id]
    left = [each for each in known if each in _choices(config, other) and each != answer_id]
    knows.write(row, {mine: [*kept, answer_id][-MOST_CHOICES:], other: left[-MOST_CHOICES:]})
    await desk.db.flush()
