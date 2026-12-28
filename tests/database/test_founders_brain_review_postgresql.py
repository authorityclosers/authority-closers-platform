"""Real migrated PostgreSQL: an answer reaches the team only after a yes, once the owner
switched that on; a file that comes in as drafts; a last day; and owner-only answers that no
road of a seller shows or hints at. Made-up people, prices and answers only."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, select, update

from ac_platform.ask_dipak import (
    founders_brain,
    founders_brain_import,
    founders_brain_notice,
    founders_brain_review,
)
from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.ask_dipak.founders_brain_http import install_founders_brain_http
from ac_platform.ask_dipak.seller_path_http import install_seller_path_http
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.intelligence.contracts import IntelligencePurpose
from ac_platform.knowledge.contracts import KnowledgeAccessContext, KnowledgeQuery
from ac_platform.knowledge.repository import PostgresKnowledgeRepository
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import ORIGIN
from tests.database.test_lead_os_acceptance_postgresql import ROOT, WRITE, World, world

BRAIN = "/v1/sales-xray/founders-brain"
PATH = "/v1/sales-xray/seller-path"
CHAT = "/v1/sales-xray/ask-dipak/conversations"
PRICE = "What does one oak chair cost?"
NINETY = "Fictional ninety beads a chair"
EIGHTY = "Fictional eighty beads a chair"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


class Here:
    """One company with an owner, an admin and a seller, each with a phone of their own."""

    def __init__(self, base: World, owner: Any, admin: Any, seller: Any, who: dict[str, UUID]):
        self.base, self.owner, self.admin, self.seller = base, owner, admin, seller
        self.who, self.tenant, self.sessions = who, base.tenant_id, base.setup.sessions


async def signed_in(base: World, state: Any, name: str) -> httpx.AsyncClient:
    async with base.setup.sessions() as db, db.begin():
        await db.execute(
            update(Person).where(Person.id == state.person_id).values(display_name=name)
        )
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=base.setup.app), base_url=ORIGIN)
    client.cookies.set(base.setup.settings.session_cookie_name, await _session(base.setup, state))
    return client


@asynccontextmanager
async def company(harness: Any, tmp_path: Path, *, on: bool = True) -> AsyncIterator[Here]:
    async with world(harness, tmp_path) as base:
        ctx = RouteContext(base.setup.settings, base.setup.require_actor, base.setup.sessions)
        install_founders_brain_http(base.setup.app, ctx)
        install_ask_dipak_chat_http(base.setup.app, ctx)
        install_seller_path_http(base.setup.app, ctx)
        states = {
            name: await seed(base.setup.engine, tenant_id=base.tenant_id, role=role)
            for name, role in (("Asha", "owner"), ("Bela", "admin"), ("Rohan", "member"))
        }
        clients = [
            await signed_in(base, state, f"{name} Made-up") for name, state in states.items()
        ]
        here = Here(
            base,
            *clients,
            {
                "owner": states["Asha"].person_id,
                "admin": states["Bela"].person_id,
                "seller": states["Rohan"].person_id,
            },
        )
        async with here.sessions() as db, db.begin():
            await founders_brain.set_enabled(db, here.tenant, True, None)
        if on:
            await ok(here.owner.put(f"{PATH}/switch", json={"on": True}, headers=WRITE))
        try:
            yield here
        finally:
            for client in clients:
                await client.aclose()


async def ok(answer: Any) -> Any:
    response = await answer
    assert response.status_code == 200, response.text
    return response.json()


async def refused(answer: Any, status: int) -> str:
    response = await answer
    assert response.status_code == status, response.text
    return str(response.json()["detail"])


def own(client: Any, question: str, answer: str, **more: Any) -> Any:
    return client.post(
        f"{BRAIN}/own", json={"question": question, "answer": answer, **more}, headers=WRITE
    )


def yes(client: Any, *items: dict[str, Any], **more: Any) -> Any:
    picked = [{"key": one["key"], "seen": one["seen"]} for one in items]
    return client.post(f"{BRAIN}/review/approve", json={"items": picked, **more}, headers=WRITE)


def chat(client: Any, text: str, to: str | None = None, after: str | None = None) -> Any:
    more = {"after": after} if after else {}
    return client.post(
        f"{CHAT}/{to or uuid4()}/messages",
        json={"request_id": str(uuid4()), "text": text, **more},
        headers=WRITE,
    )


async def everything_a_seller_reads(here: Here, *asked: str) -> str:
    """The brain, its search, the chat, the training and the bell, as one text."""
    out = [
        await ok(here.seller.get(BRAIN)),
        await ok(here.seller.get(PATH)),
        await ok(here.seller.get(CHAT)),
    ]
    for words in asked:
        out.append(await ok(here.seller.get(f"{BRAIN}/search", params={"q": words})))
        out.append((await ok(chat(here.seller, words)))["messages"][1:])
    async with here.sessions() as db:
        rows = await db.execute(
            select(Notification.title, Notification.body, Notification.href).where(
                Notification.person_id == here.who["seller"]
            )
        )
        out.append([list(row) for row in rows])
        found = await PostgresKnowledgeRepository(db).search(
            KnowledgeQuery(
                access=KnowledgeAccessContext(
                    tenant_id=here.tenant, purpose=IntelligencePurpose.SUPPORT_ASSISTANCE
                ),
                question=" ".join(asked)[:200] or "chair",
            )
        )
        out.append([chunk.passage for chunk in found.chunks])
    return json.dumps(out, ensure_ascii=False)


def test_a_company_without_the_switch_sees_no_change(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, on=False) as here:
            # An admin's answer is live when it is saved, as before, and nothing is noted.
            made = await ok(own(here.admin, PRICE, NINETY, topic="Price"))
            assert set(made) == {"id", "topic", "question", "answer", "owner_only", "updated_at"}
            assert NINETY in await everything_a_seller_reads(here, PRICE)
            for client in (here.owner, here.admin, here.seller):
                assert "yes" not in await ok(client.get(BRAIN))
            await ok(
                here.admin.put(f"{BRAIN}/answers/q001", json={"text": "A story"}, headers=WRITE)
            )
            async with here.sessions() as db:
                kept = (await founders_brain._active(db, here.tenant, "founders-brain:"))[0]
                assert set(kept[1]) == {founders_brain.OPEN}
                beside = (await founders_brain._active(db, here.tenant, "founders-brain-own:"))[0]
                assert set(json.loads(beside[1][founders_brain.NOTED])) == {
                    "topic",
                    "language",
                    "source",
                    "imported",
                }
                row = await db.get(LeadDeskSettings, here.tenant)
                assert row is not None and founders_brain_review.KEY not in row.config
            # Its roads are not there; only the owner hears that there is a switch.
            assert await ok(here.seller.get(PATH)) == {"on": False}
            assert await ok(here.admin.get(PATH)) == {"on": False}
            assert await ok(here.owner.get(PATH)) == {"on": False, "can_switch": True}
            await refused(here.owner.get(f"{BRAIN}/review"), 404)
            await refused(here.owner.get(f"{PATH}/manage"), 404)
            await refused(
                here.owner.post(
                    f"{BRAIN}/file/look", params={"name": "a.csv"}, content=b"x", headers=WRITE
                ),
                404,
            )
            for client in (here.admin, here.seller):
                await refused(client.put(f"{PATH}/switch", json={"on": True}, headers=WRITE), 403)

    run(exercise())


def test_an_admins_words_wait_for_a_yes_and_the_live_answer_stays(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            # The owner's own save is approved at once, with his name and the time.
            made = await ok(own(here.owner, PRICE, NINETY, topic="Price"))
            key = f"own:{made['id']}"
            facts = (await ok(here.admin.get(BRAIN)))["yes"]["facts"]
            assert facts[key]["by"] == "Asha Made-up" and facts[key]["at"]
            assert datetime.now(UTC) - datetime.fromisoformat(facts[key]["at"]) < timedelta(
                minutes=1
            )

            # An admin's change, and a new answer of theirs, are drafts nobody meets.
            changed = await ok(
                here.admin.put(f"{BRAIN}/own/{made['id']}", json={"answer": EIGHTY}, headers=WRITE)
            )
            assert changed["draft"] is True and changed["answer"] == EIGHTY
            await ok(own(here.admin, "Do we have walnut chairs?", "Fictional walnut, forty days"))
            await ok(
                here.admin.put(
                    f"{BRAIN}/answers/q118", json={"text": "Fictional walnut talk"}, headers=WRITE
                )
            )
            read = await everything_a_seller_reads(
                here, PRICE, "walnut chairs", "customer says another company is cheaper"
            )
            assert NINETY in read and EIGHTY not in read and "alnut, forty" not in read
            assert "walnut talk" not in read and '"yes"' not in read
            # They are no news either.
            async with here.sessions() as db, db.begin():
                await founders_brain_notice.collect(db, datetime.now(UTC) + timedelta(hours=2))
            # (The seller's own "walnut chairs" is in the list of their chats.)
            read = await everything_a_seller_reads(here)
            assert "Do we have walnut" not in read and "Fictional walnut" not in read

            waiting = (await ok(here.owner.get(f"{BRAIN}/review")))["items"]
            assert {one["question"] for one in waiting} >= {PRICE, "Do we have walnut chairs?"}
            card = next(one for one in waiting if one["key"] == key)
            assert (card["answer"], card["old"]["answer"]) == (EIGHTY, NINETY)
            assert card["by"] == "Bela Made-up" and card["live"] is False

            # Only a yes from who may give it, to the words that were seen.
            await refused(yes(here.admin, card), 403)
            await refused(yes(here.seller, card), 403)
            await refused(here.seller.get(f"{BRAIN}/review"), 404)
            await refused(yes(here.owner, {**card, "seen": "0" * 32}), 409)
            await ok(
                here.admin.put(
                    f"{BRAIN}/own/{made['id']}", json={"answer": EIGHTY + "!"}, headers=WRITE
                )
            )
            assert "Look at them again" in await refused(yes(here.owner, card), 409)
            assert NINETY in await everything_a_seller_reads(here, PRICE)

            waiting = (await ok(here.owner.get(f"{BRAIN}/review")))["items"]
            card = next(one for one in waiting if one["key"] == key)
            left = await ok(yes(here.owner, card))
            assert key not in {one["key"] for one in left["items"]}
            read = await everything_a_seller_reads(here, PRICE)
            assert EIGHTY + "!" in read and NINETY not in read

            # Left out: gone from the list, never seen by anybody.
            for one in left["items"]:
                body = {"key": one["key"], "seen": one["seen"]}
                left = await ok(here.owner.post(f"{BRAIN}/review/leave", json=body, headers=WRITE))
            assert left["items"] == []
            read = await everything_a_seller_reads(here, "walnut chairs")
            assert "Do we have walnut" not in read and "Fictional walnut" not in read

            # The owner picks an admin: theirs are live at once, until they are admin no more.
            await refused(
                here.admin.put(
                    f"{BRAIN}/approvers", json={"people": [str(here.who["admin"])]}, headers=WRITE
                ),
                403,
            )
            await refused(
                here.owner.put(
                    f"{BRAIN}/approvers", json={"people": [str(here.who["seller"])]}, headers=WRITE
                ),
                422,
            )
            picked = await ok(
                here.owner.put(
                    f"{BRAIN}/approvers", json={"people": [str(here.who["admin"])]}, headers=WRITE
                )
            )
            assert [one["on"] for one in picked["approvers"] if one["name"].startswith("Bela")] == [
                True
            ]
            live = await ok(own(here.admin, "Is there parking?", "Fictional parking for six"))
            assert "draft" not in live
            assert "parking for six" in await everything_a_seller_reads(here, "Is there parking?")
            async with here.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(
                        Membership.tenant_id == here.tenant,
                        Membership.person_id == here.who["admin"],
                    )
                    .values(role="member")
                )
                now = datetime.now(UTC)
                gate = await founders_brain_review.gate(db, here.tenant, here.who["admin"], now)
                assert gate.drafts

    run(exercise())


def test_the_approver_may_change_the_words_and_an_older_answer_gets_its_yes(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path, on=False) as here:
            await ok(
                here.admin.put(
                    f"{BRAIN}/answers/q001", json={"text": "An old story"}, headers=WRITE
                )
            )
            before = await ok(here.seller.get(BRAIN))
            await ok(here.owner.put(f"{PATH}/switch", json={"on": True}, headers=WRITE))
            # It stays live and waits for its yes; the yes is no news and makes it no newer.
            (card,) = (await ok(here.owner.get(f"{BRAIN}/review")))["items"]
            assert card["live"] is True and card["old"] is None and card["key"] == "q001"
            assert (await ok(here.owner.get(BRAIN)))["yes"]["facts"]["q001"]["by"] is None
            await ok(yes(here.owner, card))
            assert await ok(here.seller.get(BRAIN)) == before
            assert (await ok(here.owner.get(BRAIN)))["yes"]["facts"]["q001"]["by"] == "Asha Made-up"
            await refused(yes(here.owner, card), 404)

            await ok(own(here.admin, PRICE, NINETY, topic="Price"))
            (card,) = (await ok(here.owner.get(f"{BRAIN}/review")))["items"]
            tomorrow = (founders_brain.today() + timedelta(days=1)).isoformat()
            await ok(
                yes(here.owner, card, change={"answer": EIGHTY, "last_day": tomorrow}),
            )
            read = await everything_a_seller_reads(here, PRICE)
            assert EIGHTY in read and NINETY not in read
            assert (await ok(here.owner.get(BRAIN)))["yes"]["facts"][card["key"]][
                "last_day"
            ] == tomorrow

    run(exercise())


SHEET = (
    "Topic,Question,Answer,Who may see it\n"
    f"Price,{PRICE},{NINETY},Team\n"
    "Price,What is our lowest price?,Fictional zebra floor,Owner only\n"
    "Dates,When do we deliver?,Fictional ten days,Team\n"
    "Dates,Which colours?,,Team\n"
)


def file(client: Any, step: str, content: str, name: str = "made-up.csv") -> Any:
    return client.post(
        f"{BRAIN}/file/{step}", params={"name": name}, content=content.encode(), headers=WRITE
    )


def test_a_file_shows_first_what_it_would_do_and_lands_as_drafts(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            seen = await ok(file(here.owner, "look", SHEET))
            assert [one["question"] for one in seen["new"]] == [
                PRICE,
                "What is our lowest price?",
                "When do we deliver?",
            ]
            assert (seen["changed"], seen["same"], seen["stays"]) == ([], 0, 0)
            assert [one["line"] for one in seen["unread"]] == [5]
            # Looking saves nothing.
            assert (await ok(here.owner.get(f"{BRAIN}/review")))["items"] == []

            # The owner's own file is a draft too: a yes is a look at every answer.
            kept = await ok(file(here.owner, "keep", SHEET))
            assert kept["kept"] == 3 and len(kept["items"]) == 3
            assert all(one["file"] for one in kept["items"])
            read = await everything_a_seller_reads(here, PRICE, "lowest price", "deliver when")
            assert "ictional ninety" not in read and "zebra" not in read
            again = await ok(file(here.owner, "look", SHEET))
            assert (again["new"], again["same"]) == ([], 3)

            await ok(yes(here.owner, *kept["items"]))
            read = await everything_a_seller_reads(here, PRICE, "lowest price", "deliver when")
            assert NINETY in read and "zebra" not in read and "lowest price?" not in read
            assert (await ok(file(here.owner, "keep", SHEET)))["kept"] == 0

            # A changed line is a draft beside the live answer.
            newer = SHEET.replace(NINETY, EIGHTY)
            seen = await ok(file(here.admin, "look", newer))
            assert [(one["answer"], one["old"]) for one in seen["changed"]] == [(EIGHTY, NINETY)]
            await ok(file(here.admin, "keep", newer))
            assert NINETY in await everything_a_seller_reads(here, PRICE)

            # What the owner changes in the app since stays his, whatever the file says.
            brain = await ok(here.owner.get(BRAIN))
            days = next(one for one in brain["own"] if one["question"] == "When do we deliver?")
            await ok(
                here.owner.put(
                    f"{BRAIN}/own/{days['id']}", json={"answer": "Twelve days"}, headers=WRITE
                )
            )
            seen = await ok(file(here.owner, "look", SHEET))
            assert seen["stays"] == 1 and "Twelve" not in json.dumps(seen["changed"])

            # Left out once, the same words don't come back; other words do.
            (card,) = (await ok(here.owner.get(f"{BRAIN}/review")))["items"]
            body = {"key": card["key"], "seen": card["seen"]}
            await ok(here.owner.post(f"{BRAIN}/review/leave", json=body, headers=WRITE))
            seen = await ok(file(here.owner, "look", newer))
            assert seen["changed"] == [] and seen["stays"] == 2

            for name, content, words in (
                ("a.csv", "Name,Phone\nA,1\n", "Question"),
                ("a.json", "{}", "can't be read"),
                ("a.csv", "x" * (2 * 1024 * 1024 + 1), "2 MB"),
            ):
                response = await file(here.owner, "look", content, name)
                assert response.status_code in (413, 422) and words in response.json()["detail"]
            await refused(file(here.seller, "look", SHEET), 403)

            # The file the operator brings from the server waits the same way.
            async with here.sessions() as db, db.begin():
                items = founders_brain_import.read(
                    json.dumps(
                        [{"id": "made-up-9", "question": "Do we ship abroad?", "answer": "No."}]
                    ).encode()
                )
                counts = await founders_brain_import.bring_in(db, here.tenant, items)
            assert counts["new"] == counts["drafts"] == 1
            assert "ship abroad" not in await everything_a_seller_reads(here)

    run(exercise())


def test_an_answer_is_gone_the_day_after_its_last_day(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    today = date(2027, 1, 3)
    monkeypatch.setattr(founders_brain, "today", lambda: today)

    async def exercise() -> None:
        nonlocal today
        async with company(postgres_harness, tmp_path) as here:
            words = "Fictional orders close on the third"
            made = await ok(own(here.owner, "When do orders close?", words, last_day="2027-01-03"))
            await ok(
                own(
                    here.owner,
                    "What is the zebra floor?",
                    "Fictional seventeen",
                    owner_only=True,
                    last_day="2027-01-03",
                )
            )
            told = await ok(chat(here.seller, "When do orders close?", str(uuid4())))
            assert told["messages"][1]["text"] == words
            read = await everything_a_seller_reads(here, "When do orders close?")
            # On its last day it is there, and the general search never held it.
            assert words in read and words not in json.dumps(json.loads(read)[-1])

            today = date(2027, 1, 4)
            read = await everything_a_seller_reads(here, "When do orders close?")
            assert words not in read and "When do orders close?" not in json.dumps(
                await ok(here.seller.get(BRAIN))
            )
            # Nor in the chat from before, nor for the owner in Ask Dipak, nor for any AI.
            old = await ok(here.seller.get(f"{CHAT}/{told['id']}"))
            assert old["messages"][1]["text"] == founders_brain.NOT_SHOWN["en"]
            mine = await ok(chat(here.owner, "When do orders close?"))
            assert words not in json.dumps(mine["messages"][1:])
            async with here.sessions() as db:
                assert await founders_brain.own(db, here.tenant, private=True) == []

            # The owner sees it as ended, and hears of it once, without the owner-only one's name.
            brain = await ok(here.owner.get(BRAIN))
            assert brain["yes"]["ended"] == 2
            assert brain["yes"]["facts"][f"own:{made['id']}"]["ended"] is True
            for hours in (4, 5):
                async with here.sessions() as db, db.begin():
                    at = datetime(2027, 1, 4, hours, tzinfo=UTC)
                    await founders_brain_notice.collect(db, at)
            async with here.sessions() as db:
                lines = (
                    await db.execute(
                        select(Notification.person_id, Notification.title, Notification.body)
                        .where(Notification.tenant_id == here.tenant)
                        .where(Notification.dedupe_key.contains("ended:"))
                    )
                ).all()
            assert [tuple(line) for line in lines] == [
                (
                    here.who["owner"],
                    "2 answers had their last day",
                    "Update them or remove them.",
                )
            ]

            # Renewed, it is back; a day that is over is no last day.
            again = {"answer": words + " of February", "last_day": "2027-01-03"}
            path = f"{BRAIN}/own/{made['id']}"
            assert "from today on" in await refused(
                here.owner.put(path, json=again, headers=WRITE), 422
            )
            again["last_day"] = "2027-02-03"
            await ok(here.owner.put(path, json=again, headers=WRITE))
            assert "of February" in await everything_a_seller_reads(here, "When do orders close?")

    run(exercise())


def test_the_release_before_last_days_reads_every_answer(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Going back to it, the Founders Brain opens: it reads an answer at place 1, and any other
    at place 0 (release 1.196.1, ``kept`` and ``own``)."""

    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            soon = (founders_brain.today() + timedelta(days=9)).isoformat()
            made = await ok(own(here.owner, PRICE, NINETY, last_day=soon))
            await ok(own(here.owner, "The zebra floor?", EIGHTY, owner_only=True, last_day=soon))
            await ok(own(here.owner, "The festival?", "Fictional lamps"))
            guided = f"{BRAIN}/answers/q001"
            await ok(
                here.owner.put(guided, json={"text": "A story", "last_day": soon}, headers=WRITE)
            )
            await ok(here.owner.put(guided, json={"text": "A new story"}, headers=WRITE))

            async def before() -> dict[str, str]:
                async with here.sessions() as db:
                    return {
                        one: passages[1 if 1 in passages else 0].rpartition("\n\n")[2]
                        for prefix in ("founders-brain:", "founders-brain-own:")
                        for one, passages, _ in await founders_brain._active(
                            db, here.tenant, prefix
                        )
                    }

            read = await before()
            assert read.pop("q001") == "A new story"
            assert sorted(read.values()) == sorted([NINETY, EIGHTY, "Fictional lamps"])
            # Its day taken off and set anew, by an answer that is written again.
            path = f"{BRAIN}/own/{made['id']}"
            for day in (None, soon):
                await ok(
                    here.owner.put(path, json={"answer": EIGHTY, "last_day": day}, headers=WRITE)
                )
                assert (await before())[made["id"]] == EIGHTY

    run(exercise())


LANGUAGES = (
    # English, Hindi in both scripts, Marathi.
    "What is the lowest price for item {n}?",
    "item {n} ka sabse kam daam kya hai",
    "आइटम {n} की सबसे कम कीमत क्या है?",
    "आयटम {n} ची सर्वात कमी किंमत किती आहे?",
)


def test_forty_answers_five_of_them_the_owners_alone_and_nothing_hints_at_them(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            closed = {3, 11, 19, 27, 38}
            rows = [
                {
                    "id": f"made-up-{at}",
                    "topic": "Prices" if at in closed else "Items",
                    "question": f"What is the lowest price for item {at}?"
                    if at in closed
                    else f"What is item {at} made of?",
                    "answer": f"Fictional floor zebra{at}" if at in closed else f"Oak {at}",
                    "owner_only": at in closed,
                }
                for at in range(1, 41)
            ]
            kept = await ok(file(here.owner, "keep", json.dumps(rows), "made-up.json"))
            assert kept["kept"] == 40
            await ok(yes(here.owner, *kept["items"]))
            brain = await ok(here.owner.get(BRAIN))
            assert len(brain["own"]) == 40 and brain["counts"]["owner_only"] == 5

            seller = await ok(here.seller.get(BRAIN))
            assert seller["counts"]["own"] == 35 and seller["counts"]["owner_only"] == 0
            assert "yes" not in seller and seller["owner_only"] == []
            for at in sorted(closed):
                for asked in LANGUAGES:
                    words = asked.format(n=at)
                    hits = await ok(here.seller.get(f"{BRAIN}/search", params={"q": words}))
                    reply = await ok(chat(here.seller, words))
                    said = json.dumps([hits, reply["messages"][1:]], ensure_ascii=False)
                    assert "zebra" not in said and "lowest price for item" not in said
                    assert "owner_only" not in json.dumps(reply)
            # The same question about an item that has no such answer reads just the same.
            one, other = [
                (await ok(chat(here.seller, LANGUAGES[0].format(n=at))))["messages"][1:]
                for at in (3, 4)
            ]
            strip = ("id", "created_at")
            assert [{k: v for k, v in m.items() if k not in strip} for m in one] == [
                {k: v for k, v in m.items() if k not in strip} for m in other
            ]
            assert "zebra" not in await everything_a_seller_reads(here)

    run(exercise())


def test_an_admins_answer_to_a_seller_waits_with_the_question(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            text = "Is the chair fabric washable?"
            asked = (
                await ok(here.seller.post(f"{BRAIN}/asks", json={"question": text}, headers=WRITE))
            )["ask"]
            road = f"{BRAIN}/asks/{asked['id']}/answer"
            await refused(
                here.admin.post(road, json={"text": "Yes", "to": "askers"}, headers=WRITE), 403
            )
            state = await ok(
                here.admin.post(
                    road, json={"text": "Fictional yes, at thirty", "to": "everyone"}, headers=WRITE
                )
            )
            assert [one["drafted"] for one in state["asks"]["waiting"]] == [True]
            mine = (await ok(here.seller.get(BRAIN)))["asks"]["mine"]
            assert mine[0]["answered"] is False
            assert "at thirty" not in await everything_a_seller_reads(here, text)

            (card,) = (await ok(here.owner.get(f"{BRAIN}/review")))["items"]
            await ok(yes(here.owner, card))
            mine = (await ok(here.seller.get(BRAIN)))["asks"]["mine"]
            assert mine[0]["answer"] == "Fictional yes, at thirty"
            async with here.sessions() as db:
                titles = await db.scalars(
                    select(Notification.title).where(Notification.person_id == here.who["seller"])
                )
                assert "Asha Made-up answered you" in set(titles)

    run(exercise())


def test_another_companys_drafts_and_switch_never_cross(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            await ok(own(here.admin, PRICE, NINETY))
            (card,) = (await ok(here.owner.get(f"{BRAIN}/review")))["items"]
            state = await seed(here.base.setup.engine, role="owner")
            other = await signed_in(here.base, state, "Zoya Made-up")
            async with here.sessions() as db, db.begin():
                await founders_brain.set_enabled(db, state.tenant_id, True, None)
            assert await ok(other.get(PATH)) == {"on": False, "can_switch": True}
            await refused(yes(other, card), 404)
            await ok(other.put(f"{PATH}/switch", json={"on": True}, headers=WRITE))
            assert (await ok(other.get(f"{BRAIN}/review")))["items"] == []
            await refused(yes(other, card), 404)
            assert NINETY not in json.dumps(await ok(other.get(BRAIN)))
            await other.aclose()

    run(exercise())
