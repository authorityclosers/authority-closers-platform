"""Real migrated PostgreSQL: a new seller's week made of approved answers, the checks marked by
the owner's own right answers, "This changed", the state of a seller and who let them call.
Made-up people, prices and answers only."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select

from ac_platform.ask_dipak import founders_brain, seller_path
from ac_platform.practice.models import PracticeAttempt, PracticeResponse
from ac_platform.product_updates.models import Notification
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_founders_brain_review_postgresql import (
    BRAIN,
    PATH,
    Here,
    company,
    ok,
    own,
    refused,
    signed_in,
)
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE

RIGHT = "Fictional right"
FLOOR = "Fictional zebra floor"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def answers(here: Here, count: int = 6) -> list[str]:
    """Approved answers about made-up chairs, three for each of the first days."""
    keys = []
    for at in range(count):
        made = await ok(
            own(here.owner, f"What about chair {at}?", f"Fictional chair {at} words", topic="Price")
        )
        keys.append(f"own:{made['id']}")
    return keys


async def manage(here: Here) -> Any:
    return await ok(here.owner.get(f"{PATH}/manage"))


async def question(here: Here, key: str, right: str = RIGHT) -> Any:
    words = (await manage(here))["facts"][key]["words"]
    return await ok(
        here.owner.put(
            f"{PATH}/questions/{key}",
            json={
                "question": f"What is right about {key[-4:]}?",
                "right": right,
                "wrong": ["Fictional wrong", "Fictional other"],
                "words": words,
            },
            headers=WRITE,
        )
    )


def plan(here: Here, seen: str, days: dict[int, list[str]], must: list[str]) -> Any:
    body = {
        "seen": seen,
        "days": [{"title": f"Day {at}", "steps": days.get(at, [])} for at in range(1, 8)],
        "must": must,
    }
    return here.owner.put(f"{PATH}/plan", json=body, headers=WRITE)


async def ready_path(here: Here) -> list[str]:
    """Two days of three answers, a question to each, the first and fourth a must-know."""
    keys = await answers(here)
    for key in keys:
        await question(here, key)
    await ok(plan(here, "", {1: keys[:3], 2: keys[3:]}, [keys[0], keys[3]]))
    return keys


def people(here: Here, what: str, who: UUID | None = None, client: Any = None) -> Any:
    road = f"{PATH}/people/{who or here.who['seller']}/{what}"
    return (client or here.owner).post(road, headers=WRITE)


def call(here: Here, on: bool = True, who: UUID | None = None, client: Any = None) -> Any:
    road = f"{PATH}/people/{who or here.who['seller']}/call"
    return (client or here.owner).put(road, json={"on": on}, headers=WRITE)


async def may(here: Here, who: UUID | None = None) -> bool:
    async with here.sessions() as db:
        return await seller_path.may_call(db, here.tenant, who or here.who["seller"])


async def mine(client: Any) -> Any:
    return (await ok(client.get(PATH)))["mine"]


async def walk(client: Any, *, wrong: tuple[str, ...] = ()) -> Any:
    """Reads and answers all there is, the ``wrong`` ones wrongly."""
    here = await mine(client)
    for day in here["days"]:
        for step in day["steps"]:
            body = {"key": step["key"], "words": step["words"]}
            await ok(client.post(f"{PATH}/read", json=body, headers=WRITE))
        for check in day["checks"]:
            for one in check:
                await pick(client, day["day"], one, one["key"] not in wrong)
    return await mine(client)


async def pick(client: Any, day: int, one: Any, right: bool = True) -> Any:
    choice = next(o["id"] for o in one["options"] if (o["text"] == RIGHT) == right)
    body = {"day": day, "key": one["key"], "choice": choice}
    return await ok(client.post(f"{PATH}/answers", json=body, headers=WRITE))


def test_a_path_is_proposed_arranged_and_walked_and_calling_opens_with_the_owners_yes(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            assert await may(here)
            empty = await manage(here)
            # Nothing is filled in for the founder: a day without answers has none.
            assert [day["steps"] for day in empty["days"]] == [[]] * 7 and empty["short"] == 3
            keys = await answers(here)
            seen = await manage(here)
            assert seen["version"] == "" and seen["days"][2]["steps"] == keys
            assert "save it first" in await refused(people(here, "start"), 409)

            for key in keys[:5]:
                await question(here, key)
            await refused(plan(here, "0" * 32, {1: keys}, []), 409)
            await refused(plan(here, "", {1: keys[:3]}, [keys[4]]), 422)
            await refused(plan(here, "", {1: [keys[0], keys[0]]}, []), 422)
            await refused(plan(here, "", {1: [f"own:{uuid4().hex}"]}, []), 422)
            saved = await ok(plan(here, "", {1: keys[:3], 2: keys[3:]}, [keys[0], keys[3]]))
            assert saved["version"] and saved["must"] == [keys[0], keys[3]]
            # Day 2 has two questions; one from day 1 fills its check.
            assert [day["checks"] for day in saved["days"][:3]] == [[3], [3], []]

            # Sellers and admins that were not picked arrange nothing and start nobody.
            for client in (here.admin, here.seller):
                status = 403 if client is here.admin else 404
                await refused(people(here, "start", client=client), status)
                await refused(call(here, client=client), status)
            await refused(here.seller.get(f"{PATH}/manage"), 404)
            await refused(people(here, "start", here.who["owner"]), 422)

            assert await mine(here.seller) is None
            started = await ok(people(here, "start"))
            (card,) = started["people"]
            assert (card["name"], card["state"], card["day"]) == ("Rohan Made-up", "learning", 1)
            assert card["last"] is None and card["calling"] is None
            assert not await may(here) and await may(here, here.who["admin"])
            # The app's own door for them; nobody else's brain says a word of it.
            door = (await ok(here.seller.get(BRAIN)))["training"]
            assert door == {
                "state": "learning",
                "may_call": False,
                "day": 1,
                "title": "Day 1",
                "changed": 0,
            }
            for client in (here.owner, here.admin):
                assert "training" not in await ok(client.get(BRAIN))

            # Day by day, each line with the approved answer it comes from.
            week = await mine(here.seller)
            assert [
                (d["day"], len(d["steps"]), [len(c) for c in d["checks"]]) for d in week["days"]
            ]
            known = (await manage(here))["facts"]
            for day in week["days"]:
                assert day["minutes"] >= 1
                for step in day["steps"]:
                    assert step["answer"] == known[step["key"]]["answer"]
                for one in (one for check in day["checks"] for one in check):
                    # A question only about an approved answer, and nothing gives it away.
                    assert one["key"] in known and one["result"] is None
            assert RIGHT in json.dumps(week) and '"right": true' not in json.dumps(week)

            # A missed must-know: not Ready, however good the rest is.
            after = await walk(here.seller, wrong=(keys[3],))
            assert after["state"] == "learning" and after["left"]["must"] == 1
            assert (after["left"]["steps"], after["left"]["questions"]) == (0, 0)
            miss = next(
                one
                for day in after["days"]
                for check in day["checks"]
                for one in check
                if one["key"] == keys[3]
            )
            # A wrong answer shows the founder's words.
            assert miss["result"]["right"] is False
            assert miss["result"]["answer"] == "Fictional chair 3 words"
            assert not await may(here)

            told = await pick(here.seller, 2, miss)
            assert told["mine"]["state"] == "ready" and told["mine"]["calling"] is None
            # Ready is for the owner to see; calling opens when the owner says so.
            assert not await may(here)
            (card,) = (await manage(here))["people"]
            assert card["state"] == "ready" and card["ready_at"] and card["missing"] == []
            assert (card["asked"], card["first_try"]) == (5, 4)
            assert card["wrong_first"] == ["What about chair 3?"]
            async with here.sessions() as db:
                titles = await db.scalars(
                    select(Notification.title).where(Notification.person_id == here.who["owner"])
                )
                assert list(titles).count("Rohan Made-up is ready to call") == 1

            (card,) = (await ok(call(here)))["people"]
            assert card["calling"]["by"] == "Asha Made-up" and card["calling"]["early"] is False
            assert card["calling"]["at"] and await may(here)
            assert (await mine(here.seller))["calling"]["early"] is False

    run(exercise())


def test_the_companys_own_days_come_in_its_order_and_are_found_by_their_number(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            words = ("one", "two", "three", "four", "five", "six", "seven")
            made = {}
            # Typed in any order, and each with words of ours that belong to another day.
            for at in (5, 2, 7, 1, 4, 6, 3):
                text = f"Training day {words[at - 1]}: Fictional price {at}"
                entry = await ok(own(here.owner, text, f"Made-up lesson {at}", topic="Training"))
                made[at] = f"own:{entry['id']}"
            seen = await manage(here)
            assert [day["steps"] for day in seen["days"]] == [[made[at]] for at in range(1, 8)]
            assert [day["title"] for day in seen["days"]] == [
                f"Fictional price {at}" for at in range(1, 8)
            ]
            page = await ok(here.seller.get(BRAIN))
            assert [f"own:{one['id']}" for one in page["own"]] == [made[at] for at in range(1, 8)]
            async with here.sessions() as db:
                for asked, at in (("day 5", 5), ("training day 2", 2), ("din 7", 7)):
                    found = await founders_brain.answer_for(db, here.tenant, asked)
                    assert found is not None and found["alone"], asked
                    assert found["text"] == f"Made-up lesson {at}"
                    (first, *_) = await founders_brain.search(db, here.tenant, asked)
                    assert f"own:{first['id']}" == made[at]
                assert await founders_brain.answer_for(db, here.tenant, "training day 9") is None

    run(exercise())


def test_the_owner_lets_a_seller_through_early_and_the_app_remembers(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            await ready_path(here)
            await ok(people(here, "start"))
            (card,) = (await ok(call(here)))["people"]
            assert card["state"] == "early" and card["calling"]["early"] is True
            assert await may(here)
            # Taken back, it is closed again; learned and ready later, it stays "early" there.
            (card,) = (await ok(call(here, False)))["people"]
            assert card["state"] == "learning" and card["calling"] is None and not await may(here)
            await ok(call(here))
            await walk(here.seller)
            (card,) = (await manage(here))["people"]
            assert card["state"] == "ready" and card["calling"]["early"] is True
            # Off the path they work as everybody does; back on it, what they did still counts.
            await ok(people(here, "stop"))
            assert await may(here) and await mine(here.seller) is None
            assert (await manage(here))["people"] == []
            (card,) = (await ok(people(here, "start")))["people"]
            assert card["state"] == "ready" and card["calling"] is None and not await may(here)

            # With the path, or the brain, switched off nobody is held.
            await ok(here.owner.put(f"{PATH}/switch", json={"on": False}, headers=WRITE))
            assert await may(here) and await ok(here.seller.get(PATH)) == {"on": False}
            await ok(here.owner.put(f"{PATH}/switch", json={"on": True}, headers=WRITE))
            assert not await may(here)
            async with here.sessions() as db, db.begin():
                await founders_brain.set_enabled(db, here.tenant, False, None)
            assert await may(here)
            async with here.sessions() as db:
                assert await seller_path.may_call(db, uuid4(), here.who["seller"])

    run(exercise())


def test_a_changed_price_is_one_step_for_everybody_who_learned_it(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            keys = await ready_path(here)
            second = await seed(here.base.setup.engine, tenant_id=here.tenant, role="member")
            third = await seed(here.base.setup.engine, tenant_id=here.tenant, role="member")
            isha = await signed_in(here.base, second, "Isha Made-up")
            omar = await signed_in(here.base, third, "Omar Made-up")
            for who in (None, second.person_id, third.person_id):
                await ok(people(here, "start", who))
            assert (await walk(here.seller))["state"] == "ready"
            assert (await walk(isha))["state"] == "ready"
            # Several on one path, each with their own progress.
            cards = {one["name"]: one for one in (await manage(here))["people"]}
            assert [cards[name]["steps_done"] for name in ("Rohan Made-up", "Omar Made-up")] == [
                6,
                0,
            ]

            # An admin's new price waits for a yes: nobody hears of it.
            road = f"{BRAIN}/own/{keys[0].removeprefix('own:')}"
            new = {"answer": "Fictional chair 0 costs eighty"}
            await ok(here.admin.put(road, json=new, headers=WRITE))
            assert (await mine(here.seller))["changed"] == []
            assert "eighty" not in json.dumps(await mine(here.seller))
            await ok(here.owner.put(road, json=new, headers=WRITE))
            for client in (here.seller, isha):
                week = await mine(client)
                assert [one["answer"] for one in week["changed"]] == [new["answer"]]
                # Nothing done is done again.
                assert week["state"] == "ready" and all(day["done"] for day in week["days"])
                step = week["changed"][0]
                body = {"key": step["key"], "words": step["words"]}
                await ok(client.post(f"{PATH}/read", json=body, headers=WRITE))
                assert (await mine(client))["changed"] == []
            # Whoever hadn't learned the old one just learns the new one.
            week = await mine(omar)
            assert week["changed"] == [] and week["days"][0]["steps"][0]["answer"] == new["answer"]
            old = {"key": keys[0], "words": "0" * 16}
            await refused(omar.post(f"{PATH}/read", json=old, headers=WRITE), 409)

            # Its question rests until the owner looks at it again.
            state = await manage(here)
            assert state["checks"][keys[0]]["rests"] is True
            assert keys[0] not in json.dumps([d["checks"] for d in week["days"]])
            await question(here, keys[0])
            assert (await manage(here))["checks"][keys[0]]["rests"] is False
            assert keys[0] in json.dumps([d["checks"] for d in (await mine(omar))["days"]])
            assert (await mine(isha))["changed"] == []
            for client in (isha, omar):
                await client.aclose()

    run(exercise())


async def bell(here: Here, title: str) -> list[str]:
    """What the owner's bell says under this title."""
    async with here.sessions() as db:
        rows = await db.scalars(
            select(Notification.body).where(
                Notification.person_id == here.who["owner"], Notification.title == title
            )
        )
        return list(rows)


def test_ready_falls_away_while_a_new_must_know_is_missing_and_calls_stay_open(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            keys = await ready_path(here)
            await ok(people(here, "start"))
            assert (await walk(here.seller))["state"] == "ready"
            (card,) = (await ok(call(here)))["people"]
            assert card["state"] == "ready" and card["new"] == [] and not card["calling"]["early"]

            # A plain answer more changes nothing for whoever finished.
            law = "What about the new law?"
            extra = await ok(own(here.owner, law, "Fictional law words", topic="Price"))
            key = f"own:{extra['id']}"
            await question(here, key)
            week = {1: keys[:3], 2: keys[3:], 3: [key]}
            seen = (await manage(here))["version"]
            seen = (await ok(plan(here, seen, week, [keys[0], keys[3]])))["version"]
            assert (await mine(here.seller))["state"] == "ready"

            # Marked as a must-know: not Ready until it is right, and the card says which one.
            (card,) = (await ok(plan(here, seen, week, [keys[0], keys[3], key])))["people"]
            assert card["state"] == "early" and card["missing"] == card["new"] == [law]
            assert await may(here) and card["calling"]["early"] is False
            own_ = await mine(here.seller)
            assert own_["state"] == "early" and own_["new"] == [law] and own_["left"]["must"] == 1
            assert (await ok(here.seller.get(BRAIN)))["training"]["state"] == "early"
            # Closed and opened again meanwhile, it is written down as early.
            (card,) = (await ok(call(here, False)))["people"]
            assert card["state"] == "learning" and card["new"] == [law]
            (card,) = (await ok(call(here)))["people"]
            assert card["calling"]["early"] is True

            after = await walk(here.seller)
            assert after["state"] == "ready" and after["new"] == []
            (card,) = (await manage(here))["people"]
            assert card["state"] == "ready" and card["missing"] == card["new"] == []

    run(exercise())


def test_a_must_know_has_a_question_and_one_that_rests_holds_nobody_up(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            keys = await answers(here)
            for key in keys[:5]:
                await question(here, key)
            week = {1: keys[:3], 2: keys[3:]}
            told = await refused(plan(here, "", week, [keys[0], keys[5]]), 422)
            assert told == ("Write a question for “What about chair 5?” before it is a must-know.")
            assert (await manage(here))["version"] == ""
            await question(here, keys[5])
            await ok(plan(here, "", week, [keys[0], keys[5]]))
            # Its question stays as long as it is a must-know.
            gone = f"{PATH}/questions/{keys[5]}/remove"
            told = await refused(here.owner.post(gone, headers=WRITE), 409)
            assert told == "Sellers must know this one, so it needs its question."
            await ok(here.owner.post(f"{PATH}/questions/{keys[4]}/remove", headers=WRITE))
            await question(here, keys[4])

            # Its answer changes: the question rests, the seller is Ready without it, and the
            # owner hears of it once.
            await ok(people(here, "start"))
            road = f"{BRAIN}/own/{keys[5].removeprefix('own:')}"
            for _ in range(2):
                await ok(here.owner.put(road, json={"answer": "Fictional newer"}, headers=WRITE))
            line = "What about chair 5?\nLook at its question again. Nobody is asked it until then."
            assert await bell(here, "A must-know changed") == [line]
            # One that nobody must know rests without a word.
            other = f"{BRAIN}/own/{keys[4].removeprefix('own:')}"
            await ok(here.owner.put(other, json={"answer": "Fictional newer"}, headers=WRITE))
            assert await bell(here, "A must-know changed") == [line]
            state = await manage(here)
            assert state["must"] == [keys[0], keys[5]] and state["checks"][keys[5]]["rests"]
            after = await walk(here.seller)
            assert after["state"] == "ready" and after["must"] == {"total": 1, "right": 1}
            marked = [s["key"] for day in after["days"] for s in day["steps"] if s["must"]]
            assert marked == [keys[0], keys[5]]
            # The path can still be saved while it rests.
            await ok(plan(here, state["version"], week, [keys[0], keys[5]]))

            # Looked at again, it is asked again, also of whoever was Ready.
            await question(here, keys[5])
            own_ = await mine(here.seller)
            assert own_["state"] == "learning" and own_["new"] == ["What about chair 5?"]
            assert (await walk(here.seller))["state"] == "ready"

    run(exercise())


def test_an_answer_past_its_last_day_can_be_renewed_with_the_training_off(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            today = founders_brain.today()
            words = "Fictional festival fifty"
            made = await ok(
                own(here.owner, "The festival price?", words, last_day=today.isoformat())
            )
            assert "over" not in await ok(here.owner.get(BRAIN))
            with monkeypatch.context() as later:
                later.setattr(founders_brain, "today", lambda: today + timedelta(days=1))
                await ok(here.owner.put(f"{PATH}/switch", json={"on": False}, headers=WRITE))
                seen = await ok(here.owner.get(BRAIN))
                assert [one["answer"] for one in seen["own"]] == [words] and "yes" not in seen
                assert seen["over"] == {f"own:{made['id']}": today.isoformat()}
                assert words not in str(await ok(here.seller.get(BRAIN)))
                # Saved again as it is, the team reads it again.
                await ok(
                    here.owner.put(
                        f"{BRAIN}/own/{made['id']}", json={"answer": words}, headers=WRITE
                    )
                )
                assert "over" not in await ok(here.owner.get(BRAIN))
                assert words in str(await ok(here.seller.get(BRAIN)))

    run(exercise())


def test_only_approved_open_answers_are_ever_on_the_path(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            keys = await ready_path(here)
            closed = await ok(own(here.owner, "What is our floor?", FLOOR, owner_only=True))
            draft = await ok(own(here.admin, "Do we ship?", "Fictional shipping draft"))
            state = await manage(here)
            for one in (closed, draft):
                key = f"own:{one['id']}"
                assert key not in state["facts"] and key not in state["spare"]
                await refused(plan(here, state["version"], {1: [key]}, []), 422)
                body = {
                    "question": "x?",
                    "right": "a",
                    "wrong": ["b", "c"],
                    "words": "0" * 16,
                }
                await refused(
                    here.owner.put(f"{PATH}/questions/{key}", json=body, headers=WRITE), 404
                )
            await ok(people(here, "start"))
            before = await mine(here.seller)
            assert "floor" not in json.dumps(before) and "shipping" not in json.dumps(before)

            # One that becomes the owner's alone, and one that ends, leave without a word.
            road = f"{BRAIN}/own/{keys[1].removeprefix('own:')}"
            await ok(here.owner.put(road, json={"owner_only": True}, headers=WRITE))
            tomorrow = founders_brain.today() + timedelta(days=1)
            road = f"{BRAIN}/own/{keys[4].removeprefix('own:')}"
            await ok(here.owner.put(road, json={"last_day": tomorrow.isoformat()}, headers=WRITE))
            # A last day alone is no change to learn.
            assert keys[4] in json.dumps(await mine(here.seller))
            monkeypatch.setattr(founders_brain, "today", lambda: tomorrow + timedelta(days=1))
            week = await mine(here.seller)
            for key, words in ((keys[1], "chair 1"), (keys[4], "chair 4")):
                assert key not in json.dumps(week) and words not in json.dumps(week)
            await refused(
                here.seller.post(
                    f"{PATH}/read", json={"key": keys[1], "words": "0" * 16}, headers=WRITE
                ),
                404,
            )
            rests = (await manage(here))["rests"]
            assert {key: one["why"] for key, one in rests.items()} == {
                keys[1]: "owner_only",
                keys[4]: "ended",
            }
            # The path may keep them for the day they come back.
            state = await manage(here)
            await ok(plan(here, state["version"], {1: keys[:3], 3: keys[3:]}, [keys[0]]))

    run(exercise())


def test_what_a_seller_did_is_theirs_alone_and_cannot_be_rewritten(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            keys = await ready_path(here)
            # Somebody who is not on the path answers nothing.
            body = {"day": 1, "key": keys[0], "choice": "a"}
            await refused(here.seller.post(f"{PATH}/answers", json=body, headers=WRITE), 404)
            await ok(people(here, "start"))
            one = (await mine(here.seller))["days"][0]["checks"][0][0]
            await refused(
                here.seller.post(f"{PATH}/answers", json={**body, "day": 7}, headers=WRITE), 404
            )
            await refused(
                here.seller.post(f"{PATH}/answers", json={**body, "choice": "d"}, headers=WRITE),
                422,
            )
            await pick(here.seller, 1, one)
            # Right stays right: a later wrong tap, or the same one twice, writes nothing.
            await pick(here.seller, 1, one, False)
            await pick(here.seller, 1, one)
            written = select(PracticeResponse).where(PracticeResponse.tenant_id == here.tenant)
            async with here.sessions() as db:
                (row,) = (await db.scalars(written)).all()
                # Ids and marks only, never a word of an answer.
                assert set(row.feedback) == {"kind", "right", "day", "words"}
                assert "Fictional" not in json.dumps(row.feedback)
                attempt = await db.get(PracticeAttempt, row.attempt_id)
                assert attempt is not None and attempt.person_id == here.who["seller"]
            with pytest.raises(RuntimeError, match="immutable"):
                async with here.sessions() as db, db.begin():
                    row = (await db.scalars(written)).one()
                    row.feedback = {"right": True}
            # An owner sees the marks; an admin reads them too; another seller is told nothing.
            assert (await ok(here.admin.get(f"{PATH}/manage")))["people"][0]["asked"] == 1
            assert (await ok(here.admin.get(PATH)))["mine"] is None

            # Another company with the same thing switched on sees none of it.
            state = await seed(here.base.setup.engine, role="owner")
            other = await signed_in(here.base, state, "Zoya Made-up")
            async with here.sessions() as db, db.begin():
                await founders_brain.set_enabled(db, state.tenant_id, True, None)
            await ok(other.put(f"{PATH}/switch", json={"on": True}, headers=WRITE))
            theirs = await ok(other.get(f"{PATH}/manage"))
            assert theirs["facts"] == {} and theirs["people"] == [] and theirs["checks"] == {}
            # Their seller is nobody of the other company's team.
            assert "of your team" in await refused(people(here, "start", client=other), 422)
            await refused(call(here, client=other), 404)
            assert not await may(here)
            await other.aclose()

    run(exercise())
