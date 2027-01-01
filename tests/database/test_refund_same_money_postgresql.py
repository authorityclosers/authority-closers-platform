"""One refund, written by hand and told by Razorpay, counts once whatever way it was split and
whichever comes first, on PostgreSQL. The three cases a reviewer found, and refunds by hand,
told, told again and given back in cash in random orders and splits, each step beside a plain
sum of the money that really went back. Made-up people and amounts."""

from __future__ import annotations

import asyncio
import random
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

from tests.database import test_company_razorpay_postgresql as rp
from tests.database.test_commission_postgresql import pays, says_same
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, WRITE, World, world
from tests.database.test_money_given_back_postgresql import given, stands
from tests.database.test_money_links_merged_postgresql import earned, razorpay  # noqa: F401
from tests.database.test_offer_orders_merged_postgresql import HALF, WHOLE, opened
from tests.database.test_whatsapp_budget_postgresql import postgres_harness  # noqa: F401

SALES = 12  # of each kind, each with two to four refunds in up to three parts


async def bought(
    here: World, hook: rp.Hook, pays_by: rp.Razorpay, number: int, *, cash: bool = False
) -> tuple[str, list[str]]:
    """A sale of 9,950, paid in two halves: by link, and by link again or in cash."""
    here.as_seller()
    lead = await here.add(f"Fictional Asha {number}", f"+9198118{number:05d}")
    first = pays_by.pay(await rp.offered(here, lead, 50, HALF))
    await hook.says(first)
    if cash:
        await pays(here, lead, HALF)
        await says_same(here, lead, False)
        here.as_admin()
        return lead, [rp.payment_of(first)]
    rest = pays_by.pay((await rp.link(here, lead, HALF))["link_id"])
    await hook.says(rest)
    here.as_admin()
    return lead, [rp.payment_of(first), rp.payment_of(rest)]


async def questions(here: World, lead: str) -> list[dict[str, Any]]:
    return list((await here.detail(lead))["sales"].get("same_refunds") or [])


async def says(here: World, lead: str, refund_id: str, same: bool, status: int = 200) -> Any:
    return await rp.ask(here, "POST", f"/leads/{lead}/refunds/{refund_id}", status, same=same)


def id_of(message: dict[str, Any]) -> str:
    return str(message["payload"]["refund"]["entity"]["id"])


@pytest.mark.parametrize("refund_first", [False, True])
def test_manual_refund_keeps_the_second_orders_rate(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
    refund_first: bool,
) -> None:
    """Two offers with two instalments each. First pays 10%, repeat pays 5%."""

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            lead, _ = await bought(here, hook, razorpay, 81)
            if refund_first:
                await given(here, lead, 382)
            here.as_seller()
            second = razorpay.pay(await rp.offered(here, lead, 50, HALF))
            await hook.says(second)
            if not refund_first:
                await given(here, lead, 382)
            first = (WHOLE - (382 if refund_first else 0)) / 10
            repeat = HALF - (0 if refund_first else 382)
            assert await earned(here) == pytest.approx(first + repeat / 20)
            here.as_seller()
            rest = razorpay.pay((await rp.link(here, lead, HALF))["link_id"])
            await hook.says(rest)
            assert await earned(here) == pytest.approx(first + (repeat + HALF) / 20)
            # A second, distinct refund can only reduce commission, at the repeat rate.
            message = razorpay.refund(rp.payment_of(rest), 100_000)
            await hook.says(message)
            for question in await questions(here, lead):
                await says(here, lead, question["refund_id"], False)
            assert await earned(here) == pytest.approx(first + (repeat + HALF - 1000) / 20)

    run(exercise())


def test_by_hand_then_told_in_two(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            for number, (hand, told) in enumerate(
                (
                    (6000, ((0, 4975), (1, 1025))),
                    (6000, ((0, 1025), (1, 4975))),
                    (3000, ((0, 1500), (0, 1500))),
                    (3000, ((0, 1500), (1, 1500))),
                    (3000, ((1, 1000), (0, 1200), (1, 800))),
                )
            ):
                was = await earned(here)
                lead, both = await bought(here, hook, razorpay, number)
                await given(here, lead, hand)
                once = ("won", WHOLE - hand, 0, was + (WHOLE - hand) / 10)
                assert await stands(here, lead) == once
                for at, (which, amount) in enumerate(told, 1):
                    message = razorpay.refund(both[which], amount * 100)
                    for _ in range(2):
                        await hook.says(message)
                        assert await stands(here, lead) == once
                    # A part of it may be other money: asked, until the parts make it whole.
                    asks = await questions(here, lead)
                    assert bool(asks) == (at < len(told))
                    assert all(one["written"] == hand for one in asks)
                # All of it is spoken for: what Razorpay tells next counts at once.
                went = [sum(amount for which, amount in told if which == at) for at in (0, 1)]
                if HALF in went:  # nothing is left of that one: a message beyond it is none
                    await hook.says(razorpay.refund(both[went.index(HALF)], 10_000))
                    assert await stands(here, lead) == once
                await hook.says(razorpay.refund(both[went.index(min(went))], 10_000))
                assert await earned(here) == was + (WHOLE - hand - 100) / 10

    run(exercise())


def test_told_in_two_then_by_hand(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            lead, both = await bought(here, hook, razorpay, 11)
            ids = []
            for amount in (1000, 500):
                message = razorpay.refund(both[0], amount * 100)
                ids.append(id_of(message))
                await hook.says(message)
            once = ("won", 8450, 0, 845)
            assert await stands(here, lead) == once
            asked = await given(here, lead, 1500, 409)
            assert [one["refund_id"] for one in asked["came_back"]] == ids
            assert "₹1,000 and ₹500 already came back through Razorpay" in asked["detail"]
            assert await stands(here, lead) == once
            # Of 1,700 the two were a part: only the rest is written, and told later as well.
            await given(here, lead, 200, another=ids)
            assert await stands(here, lead) == ("won", 8250, 0, 825)
            await hook.says(razorpay.refund(both[1], 20_000))
            assert await stands(here, lead) == ("won", 8250, 0, 825)
            assert await questions(here, lead) == []

    run(exercise())


def test_by_hand_and_a_smaller_one_of_razorpay(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            for number, how in enumerate(("another", "same", "told")):
                was = await earned(here)
                lead, both = await bought(here, hook, razorpay, 20 + number)
                await given(here, lead, 333)
                await given(here, lead, 1435)
                unsure = ("won", WHOLE - 1768, 0, was + (WHOLE - 1768) / 10)
                message = razorpay.refund(both[1], 74_200)
                await hook.says(message)
                # The smaller sum counts until somebody says it.
                assert await stands(here, lead) == unsure
                (one,) = await questions(here, lead)
                assert (one["refund_id"], one["amount"], one["written"]) == (
                    id_of(message),
                    742,
                    1768,
                )
                here.as_seller()
                assert len(await questions(here, lead)) == 1
                if how == "told":  # the two are told as well: then it can only be a third
                    here.as_admin()
                    for amount in (33_300, 143_500):
                        await hook.says(razorpay.refund(both[0], amount))
                else:
                    await says(here, lead, id_of(message), how == "same")
                    await says(here, lead, id_of(message), how == "same", 409)
                assert await questions(here, lead) == []
                await hook.says(message)
                gone = 1768 + (742 if how != "same" else 0)
                assert await earned(here) == was + (WHOLE - gone) / 10
                stage, sale, left, _ = await stands(here, lead)
                assert stage == "won" and sale is not None and sale - left == WHOLE - gone

    run(exercise())


def test_by_hand_and_told_at_the_same_moment(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            for number in range(8):
                was = await earned(here)
                lead, both = await bought(here, hook, razorpay, 40 + number)
                told = razorpay.refund(both[number % 2], 100_000)
                written, _ = await asyncio.gather(
                    here.client.post(
                        f"{BASE}/leads/{lead}/refund",
                        json={"command_id": str(uuid4()), "amount": 1000},
                        headers=WRITE,
                    ),
                    hook.says(told),
                )
                # Whichever was first: it counts once, or the person is asked.
                assert written.status_code == 200 or "came_back" in written.json(), written.text
                assert await earned(here) == was + (WHOLE - 1000) / 10
                assert (await stands(here, lead))[0] == "won"
                assert await questions(here, lead) == []

    run(exercise())


@dataclass(slots=True)
class Real:
    """Money that really went back: written by hand, told by Razorpay, or both."""

    hand: int  # rupees; 0: nobody writes it down
    told: list[tuple[str, int]] = field(default_factory=list)  # which payment, rupees
    heard: list[str] = field(default_factory=list)
    before: set[str] = field(default_factory=set)  # told before it was written down
    written: bool = False
    said: int = 0  # rupees that are known of it by now
    wrote: int = 0  # rupees written by hand, without what was told of it before


def a_part(rng: random.Random, room: dict[str, int], most: int) -> tuple[str, int] | None:
    fits = [one for one, left in room.items() if left >= 40]
    if not fits or most < 1:
        return None
    pay = rng.choice(fits)
    amount = min(most, room[pay])
    room[pay] -= amount
    return pay, amount


def some_refunds(rng: random.Random, payments: list[str], cash: bool) -> list[Real]:
    """Two to four of them, all odd amounts, so that no two make up a third by chance."""
    room = dict.fromkeys(payments, HALF - 100)
    in_cash = HALF - 100 if cash else 0
    left = sum(room.values()) + in_cash
    found: list[Real] = []
    for _ in range(rng.randint(2, 4)):
        amount = rng.randint(137, 2741)
        kind = rng.choice(("both", "both", "told", "cash"))
        if amount > left - 200:
            break
        if kind == "cash":
            left -= amount
            found.append(Real(amount))
            continue
        parts = rng.randint(1, 3)
        rest, told = amount, []
        for at in range(parts):
            most = rest if at == parts - 1 else rng.randint(1, max(1, rest * 2 // 3))
            if part := a_part(rng, room, most):
                told.append(part)
                rest -= part[1]
        amount = sum(part for _, part in told)
        if amount:
            left -= amount
            found.append(Real(amount if kind == "both" else 0, told))
    return found


def by_chance(refunds: list[Real]) -> bool:
    """Whether amounts of different refunds make up each other: nobody could tell them apart."""

    def sums(amounts: list[int]) -> Iterator[int]:
        for some in range(1, 2 ** len(amounts)):
            yield sum(one for at, one in enumerate(amounts) if some >> at & 1)

    whose = [(at, part) for at, one in enumerate(refunds) for _, part in one.told]
    rests: set[tuple[int, int]] = set()
    for at, one in enumerate(refunds):
        if one.hand:
            parts = [part for _, part in one.told]
            rests |= {(at, one.hand - less) for less in (0, *(sums(parts) if parts else ()))}
    for some in range(1, 2 ** len(whose)):
        chosen = [one for at, one in enumerate(whose) if some >> at & 1]
        total = sum(part for _, part in chosen)
        for at, rest in rests:
            if rest and total == rest and any(other != at for other, _ in chosen):
                return True
    hands = [one.hand for one in refunds if one.hand]
    return any(total == part for total in sums(hands) for _, part in whose if total not in hands)


@dataclass(slots=True)
class Story:
    """One sale and what happens to its money, told as it goes for a failure to show."""

    here: World
    lead: str
    was: float  # what the seller had earned before it
    refunds: list[Real]
    told: list[str] = field(default_factory=list)

    async def kept(self, least: int, most: int) -> None:
        """The sale without what is still to pay, and the commission: the money that stays."""
        stage, sale, left, has = await stands(self.here, self.lead)
        assert stage == "won" and sale is not None, self.told
        assert least <= sale - left <= most, (self.told, sale, left)
        assert least <= round((has - self.was) * 10, 2) <= most, (self.told, has - self.was)

    async def answered(self) -> None:
        """Every question on the lead, truly."""
        for _ in range(20):
            asks = await questions(self.here, self.lead)
            if not asks:
                return
            name = asks[0]["refund_id"]
            whose = next(one for one in self.refunds if name in one.heard)
            same = whose.written and name not in whose.before
            self.told.append(f"{asks[0]['amount']} is {'the same' if same else 'another'}")
            await says(self.here, self.lead, name, same)
        raise AssertionError(self.told)

    async def by_hand(self, one: Real) -> None:
        """A person writes all of it, is asked, and writes what is beyond."""
        self.told.append(f"by hand {one.hand}, {one.said} of it told")
        if more := one.hand - one.said:
            await self._write(one, more)
            one.wrote = more
        one.written, one.said = True, one.hand

    async def _write(self, one: Real, more: int) -> None:
        body: dict[str, Any] = {}
        ids: list[str] = []
        for amount in (one.hand, more, more):
            done = await self.here.client.post(
                f"{BASE}/leads/{self.lead}/refund",
                json={"command_id": str(uuid4()), "amount": amount, "another_than": ids, **body},
                headers=WRITE,
            )
            said = done.json()
            if done.status_code == 200:
                assert amount == more, self.told
                return
            assert done.status_code == 409, (self.told, said)
            if found := said.get("came_back"):
                ids += [each["refund_id"] for each in found]
                assert one.before <= set(ids), self.told
            else:
                assert "rest_open" in said, (self.told, said)
                body["rest"] = "still_due"
        raise AssertionError(self.told)


@pytest.mark.parametrize("answers", ["at once", "at the end"])
@pytest.mark.parametrize("cash", [False, True])
def test_random_orders_and_splits_beside_a_plain_sum(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    razorpay: rp.Razorpay,  # noqa: F811
    cash: bool,
    answers: str,
) -> None:
    rng = random.Random(f"{cash}:{answers}")  # noqa: S311

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            hook = await opened(here, tmp_path, razorpay)
            for number in range(SALES):
                was = await earned(here)
                lead, payments = await bought(here, hook, razorpay, 100 + number, cash=cash)
                refunds = some_refunds(rng, payments, cash)
                while len(refunds) < 2 or by_chance(refunds):
                    refunds = some_refunds(rng, payments, cash)
                story = Story(here, lead, was, refunds)
                story.told.append(f"{number}: {[(one.hand, one.told) for one in refunds]}")
                steps: list[tuple[Real, tuple[str, int] | None]] = [
                    (one, part) for one in refunds for part in one.told
                ] + [(one, None) for one in refunds if one.hand]
                rng.shuffle(steps)
                old: list[dict[str, Any]] = []
                for one, part in steps:
                    if part is None:
                        await story.by_hand(one)
                    else:
                        story.told.append(f"told {part}")
                        message = razorpay.refund(part[0], part[1] * 100)
                        old.append(message)
                        one.heard.append(id_of(message))
                        if not one.written:
                            one.said += part[1]
                            one.before.add(id_of(message))
                        await hook.says(message)
                    if rng.random() < 0.4 and old:
                        await hook.says(rng.choice(old))  # an old message once more
                    stays = WHOLE - sum(each.said for each in refunds)
                    if answers == "at once":
                        await story.answered()
                        await story.kept(stays, stays)
                    else:  # never more than really went back, never less than either was told
                        written = sum(each.wrote for each in refunds)
                        came = sum(int(one["payload"]["refund"]["entity"]["amount"]) for one in old)
                        await story.kept(stays, WHOLE - max(written, came // 100))
                await story.answered()
                await story.kept(stays, stays)

    run(exercise())
