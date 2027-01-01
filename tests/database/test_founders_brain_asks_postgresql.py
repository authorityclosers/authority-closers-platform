"""Team asks and the long talk on PostgreSQL (owner's order, 25 Dec 2026): who may ask, answer
and read, another company, two at the same moment, the limits, and where an answer meant for
one person may never turn up. Made-up people, questions and answers only."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.ask_dipak import founders_brain, founders_brain_asks, founders_brain_notice
from ac_platform.ask_dipak.chat_http import install_ask_dipak_chat_http
from ac_platform.ask_dipak.founders_brain_http import install_founders_brain_http
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.knowledge.models import (
    KnowledgeChunk,
    KnowledgeChunkACL,
    KnowledgeSource,
    KnowledgeSourceVersion,
)
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import ORIGIN
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, World, world

BRAIN = "/v1/sales-xray/founders-brain"
CHAT = "/v1/sales-xray/ask-dipak/conversations"
FABRIC = "Is the chair fabric washable?"
DISCOUNT = "How much discount can I give on ten chairs?"
ELEVEN = "Fictional zebra eleven percent, and not more"


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def begin(here: World, *, on: bool = True) -> None:
    ctx = RouteContext(here.setup.settings, here.setup.require_actor, here.setup.sessions)
    install_founders_brain_http(here.setup.app, ctx)
    install_ask_dipak_chat_http(here.setup.app, ctx)
    async with here.setup.sessions() as db, db.begin():
        await founders_brain.set_enabled(db, here.tenant_id, on, None)
        for person, name in (
            (here.seller.person_id, "Rohan Made-up"),
            (here.setup.state.person_id, "Kavya Made-up"),
        ):
            await db.execute(update(Person).where(Person.id == person).values(display_name=name))


async def another(here: World, name: str, tenant: UUID | None = None) -> httpx.AsyncClient:
    """One more seller, here or in a company of their own, with a phone of their own."""
    state = await seed(here.setup.engine, tenant_id=tenant, role="member")
    async with here.setup.sessions() as db, db.begin():
        await db.execute(
            update(Person).where(Person.id == state.person_id).values(display_name=name)
        )
        if tenant is None:
            await founders_brain.set_enabled(db, state.tenant_id, True, None)
            row = await db.get(LeadDeskSettings, state.tenant_id)
            assert row is not None
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=here.setup.app), base_url=ORIGIN)
    client.cookies.set(here.setup.settings.session_cookie_name, await _session(here.setup, state))
    return client


async def ok(answer: Any) -> Any:
    response = await answer
    assert response.status_code == 200, response.text
    return response.json()


async def refused(answer: Any, status: int) -> str:
    response = await answer
    assert response.status_code == status, response.text
    return str(response.json()["detail"])


def put(client: httpx.AsyncClient, text: str, **more: Any) -> Any:
    return client.post(f"{BRAIN}/asks", json={"question": text, **more}, headers=WRITE)


def reply(here: World, ask: str, text: str, to: str = "everyone", **more: Any) -> Any:
    return here.client.post(
        f"{BRAIN}/asks/{ask}/answer", json={"text": text, "to": to, **more}, headers=WRITE
    )


async def bell(here: World, person: UUID | None = None) -> list[Notification]:
    async with here.setup.sessions() as db:
        found = select(Notification).where(
            Notification.tenant_id == here.tenant_id,
            Notification.dedupe_key.startswith(founders_brain_notice.DEDUPE),
        )
        if person:
            found = found.where(Notification.person_id == person)
        return list(await db.scalars(found.order_by(Notification.created_at)))


def test_a_question_travels_to_the_founder_and_its_answer_back(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await begin(here, on=False)
            here.as_seller()
            await refused(put(here.client, FABRIC), 404)
            await begin_on(here)
            isha = await another(here, "Isha Made-up", here.tenant_id)
            stranger = await another(here, "Dev Elsewhere")

            mine = (await ok(put(here.client, FABRIC)))["ask"]
            assert mine["question"] == FABRIC and mine["answered"] is False
            # The same again on one day is the same ask, counted once.
            assert (await ok(put(here.client, FABRIC)))["ask"]["id"] == mine["id"]
            # In other words, by somebody else: one question for the founder.
            hers = (await ok(put(isha, "chair ka fabric washable hai kya?")))["ask"]
            assert hers["id"] == mine["id"]
            assert hers["question"] == "chair ka fabric washable hai kya?"
            # Another company's question is its own.
            theirs = (await ok(put(stranger, FABRIC)))["ask"]
            assert theirs["id"] != mine["id"]

            # A seller reads their own words, never who else asked or how many.
            seen = await ok(here.client.get(BRAIN))
            assert seen["asks"] == {"mine": [mine]}
            assert "Isha" not in str(seen["asks"]) and "people" not in str(seen["asks"])
            for path in (f"{mine['id']}/answer", f"{mine['id']}/away"):
                await refused(
                    here.client.post(
                        f"{BRAIN}/asks/{path}",
                        json={"text": "Yes", "to": "everyone"},
                        headers=WRITE,
                    ),
                    403,
                )
            await refused(stranger.post(f"{BRAIN}/asks/{mine['id']}/back", headers=WRITE), 404)

            here.as_admin()
            await refused(put(here.client, FABRIC), 403)
            asks = (await ok(here.client.get(BRAIN)))["asks"]
            assert len(asks["waiting"]) == 1 and asks["answered"] == []
            one = asks["waiting"][0]
            assert one["people"] == 2 and one["times"] == 2 and one["only_them"] is False
            assert set(one["who"]) == {"Rohan Made-up", "Isha Made-up"}
            assert one["also"] == ["chair ka fabric washable hai kya?"]
            await refused(reply(here, theirs["id"], "Yes"), 404)

            # Without an answer nothing is told but that somebody asked: once a day.
            founder = here.setup.state.person_id
            lines = await bell(here, founder)
            assert [line.title for line in lines] == ["Your team asked you something"]
            assert lines[0].href == "/ask-dipak?view=brain&ask=asks"
            here.as_seller()
            await ok(put(here.client, "Who fits the chairs at the office?"))
            assert len(await bell(here, founder)) == 1

            here.as_admin()
            state = await ok(reply(here, mine["id"], "Yes. Cold water only.", topic="Product"))
            assert [entry["answer"] for entry in state["own"]] == ["Yes. Cold water only."]
            done = state["asks"]["answered"][0]
            assert done["answer"] == "Yes. Cold water only." and done["by"] == "Kavya Made-up"
            assert len(state["asks"]["waiting"]) == 1
            # Answered once. A change says so.
            await refused(reply(here, mine["id"], "No."), 409)
            await refused(here.client.post(f"{BRAIN}/asks/{mine['id']}/away", headers=WRITE), 409)

            told = await bell(here, here.seller.person_id)
            assert [(line.title, line.body) for line in told] == [
                ("Kavya Made-up answered you", FABRIC)
            ]
            assert all("Cold water" not in line.body for line in await bell(here))
            here.as_seller()
            got = (await ok(here.client.get(BRAIN)))["asks"]["mine"]
            answered = next(row for row in got if row["id"] == mine["id"])
            assert answered["answer"] == "Yes. Cold water only." and not answered["only_you"]
            assert answered["by"] == "Kavya Made-up"
            assert (await ok(stranger.get(BRAIN)))["asks"]["mine"][0]["answered"] is False

            # Now the brain knows it: asked again, the answer comes back at once.
            known = await ok(put(here.client, "Is chair fabric washable?"))
            assert known["known"]["answer"] == "Yes. Cold water only."
            other = (await ok(put(here.client, "Is chair fabric washable?", anyway=True)))["ask"]
            assert other["id"] != mine["id"]
            assert await ok(here.client.post(f"{BRAIN}/asks/{other['id']}/back", headers=WRITE))
            await refused(here.client.post(f"{BRAIN}/asks/{mine['id']}/back", headers=WRITE), 409)

            # Changed: told again. Made the owner's alone since: gone for whoever asked.
            here.as_admin()
            await ok(reply(here, mine["id"], "Yes. Wash it cold.", change=True))
            assert len(await bell(here, here.seller.person_id)) == 2
            await ok(reply(here, mine["id"], "Yes. Wash it cold.", change=True))
            assert len(await bell(here, here.seller.person_id)) == 2
            own = (await ok(here.client.get(BRAIN)))["own"][0]["id"]
            await ok(
                here.client.put(f"{BRAIN}/own/{own}", json={"owner_only": True}, headers=WRITE)
            )
            here.as_seller()
            gone = (await ok(here.client.get(BRAIN)))["asks"]["mine"]
            # Nothing says that there was one.
            assert mine["id"] not in [one["id"] for one in gone]
            await isha.aclose()
            await stranger.aclose()

    run(exercise())


async def begin_on(here: World) -> None:
    async with here.setup.sessions() as db, db.begin():
        await founders_brain.set_enabled(db, here.tenant_id, True, None)


def test_an_answer_for_one_person_turns_up_nowhere_else(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await begin(here)
            isha = await another(here, "Isha Made-up", here.tenant_id)
            here.as_seller()

            # From under a reply in the seller's own chat.
            thread = str(uuid4())
            chat = await ok(
                here.client.post(
                    f"{CHAT}/{thread}/messages",
                    json={"request_id": str(uuid4()), "text": DISCOUNT},
                    headers=WRITE,
                )
            )
            under = chat["messages"][-1]
            assert under["ask_founder"] is True
            await refused(put(isha, DISCOUNT, chat=thread, message=under["id"]), 404)
            await refused(put(here.client, DISCOUNT, chat=thread, message=str(uuid4())), 404)
            sent = (await ok(put(here.client, DISCOUNT, chat=thread, message=under["id"])))["ask"]
            waiting = (await ok(here.client.get(f"{CHAT}/{thread}")))["messages"]
            assert waiting[-1]["founder_asked"] == sent and "ask_founder" not in waiting[-1]
            # The chat goes on as if nothing stood there.
            assert [m["id"] for m in waiting] == [m["id"] for m in chat["messages"]]

            here.as_admin()
            one = (await ok(here.client.get(BRAIN)))["asks"]["waiting"][0]
            assert one["only_them"] is True and one["who"] == ["Rohan Made-up"]
            state = await ok(reply(here, sent["id"], ELEVEN, "askers"))
            assert state["own"] == [] and state["answered"] == 0
            assert state["asks"]["answered"][0]["only_them"] is True

            here.as_seller()
            told = (await ok(here.client.get(f"{CHAT}/{thread}")))["messages"][-1]
            assert told["founder_asked"]["answer"] == ELEVEN
            assert told["founder_asked"]["only_you"] is True
            mine = (await ok(here.client.get(BRAIN)))["asks"]["mine"]
            assert [row["answer"] for row in mine] == [ELEVEN]
            assert (await ok(put(here.client, DISCOUNT)))["ask"]["answer"] == ELEVEN
            # Not kept in the chat itself, so it goes to no AI with the earlier messages.
            from ac_platform.ask_dipak.models import AskDipakConversation

            async with here.setup.sessions() as db:
                row = await db.get(AskDipakConversation, UUID(thread))
                assert row is not None and ELEVEN not in str(row.messages)

            # A teammate with the same question finds nothing, and asks a question of her own.
            hers = await ok(put(isha, DISCOUNT))
            assert hers["ask"]["id"] != sent["id"] and hers["ask"]["answer"] is None
            for words in ("zebra", "discount", DISCOUNT):
                found = await ok(isha.get(f"{BRAIN}/search", params={"q": words}))
                assert found == {"hits": []}
            asked = await ok(
                isha.post(
                    f"{CHAT}/{uuid4()}/messages",
                    json={"request_id": str(uuid4()), "text": DISCOUNT},
                    headers=WRITE,
                )
            )
            assert ELEVEN not in str(asked)
            assert ELEVEN not in str(await ok(isha.get(BRAIN)))
            assert all(ELEVEN not in line.body for line in await bell(here))

            # In the store every word of it stands behind the entry nobody holds.
            async with here.setup.sessions() as db:
                passages = await db.scalars(
                    select(KnowledgeChunk)
                    .join(
                        KnowledgeSourceVersion,
                        KnowledgeSourceVersion.id == KnowledgeChunk.source_version_id,
                    )
                    .join(KnowledgeSource, KnowledgeSource.id == KnowledgeSourceVersion.source_id)
                    .where(
                        KnowledgeSource.tenant_id == here.tenant_id,
                        KnowledgeSource.source_kind == founders_brain_asks.ASK_KIND,
                    )
                )
                chunks = list(passages)
                closed = set(await db.scalars(select(KnowledgeChunkACL.chunk_id)))
                assert chunks and {chunk.id for chunk in chunks} <= closed
                titles = await db.scalars(
                    select(KnowledgeSource.title).where(
                        KnowledgeSource.source_kind == founders_brain_asks.ASK_KIND
                    )
                )
                assert set(titles) == {"A question from the team"}
            # An owner's or a member's switch of role changes what they may do at once.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Membership)
                    .where(
                        Membership.tenant_id == here.tenant_id,
                        Membership.person_id == here.setup.state.person_id,
                    )
                    .values(role="member")
                )
            here.as_admin()
            await refused(reply(here, hers["ask"]["id"], "Ten"), 403)
            assert ELEVEN not in str(await ok(here.client.get(BRAIN)))
            await isha.aclose()

    run(exercise())


def test_two_at_the_same_moment_and_the_limits(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await begin(here)
            team = [await another(here, f"Asha{at} Made-up", here.tenant_id) for at in range(5)]
            asked = await asyncio.gather(*(put(client, FABRIC) for client in team))
            ids = {(await ok(_done(response)))["ask"]["id"] for response in asked}
            assert len(ids) == 1
            here.as_admin()
            waiting = (await ok(here.client.get(BRAIN)))["asks"]["waiting"]
            assert [(row["people"], row["times"]) for row in waiting] == [(5, 5)]
            assert len(await bell(here, here.setup.state.person_id)) == 1

            # Two admins, or a double tap: one answer stands and is told once.
            both = await asyncio.gather(
                reply(here, *ids, "Yes, in cold water."), reply(here, *ids, "No.")
            )
            assert sorted(response.status_code for response in both) == [200, 409]
            state = await ok(here.client.get(BRAIN))
            assert len(state["own"]) == 1
            assert len([line for line in await bell(here) if "answered you" in line.title]) == 5

            # About pay or leave: never put together with somebody else's.
            await ok(put(team[0], "When is my incentive paid?"))
            await ok(put(team[1], "When is my incentive paid?"))
            pay = (await ok(here.client.get(BRAIN)))["asks"]["waiting"]
            assert [row["people"] for row in pay] == [1, 1]
            assert all(row["only_them"] for row in pay)

            # Ten a day, and a very long one is refused.
            words = ("alpha", "bravo", "carton", "delta", "folio", "granite", "igloo", "jacket")
            for at, word in enumerate((*words, "harbour", "lantern")):
                response = await put(team[2], f"Where is the {word} catalogue kept?")
                # The fabric one was today's first.
                assert response.status_code == (200 if at < 9 else 429), response.text
            await refused(put(team[3], "x" * 301), 422)
            await refused(put(team[3], "   "), 422)
            here.as_admin()
            before = (await ok(here.client.get(BRAIN)))["asks"]["waiting"]
            left = await ok(here.client.post(f"{BRAIN}/asks/{before[0]['id']}/away", headers=WRITE))
            assert len(left["asks"]["waiting"]) == len(before) - 1
            for client in team:
                await client.aclose()

    run(exercise())


async def _done(response: httpx.Response) -> httpx.Response:
    return response


def test_the_pushes_wait_for_the_day_and_say_no_question(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await begin(here)
            for sign_in in (here.as_seller, here.as_admin):
                sign_in()
                await ok(
                    here.client.post(
                        f"{BASE}/devices",
                        json={"token": "fictional-phone-" + uuid4().hex},
                        headers=WRITE,
                    )
                )

            async def passed(now: datetime) -> list[UUID]:
                async with here.setup.sessions() as db, db.begin():
                    alerts = await founders_brain_notice.collect(db, now)
                return [alert.person_id for alert in alerts if alert.tenant_id == here.tenant_id]

            here.as_seller()
            mine = (await ok(put(here.client, FABRIC)))["ask"]
            async with here.setup.sessions() as db:
                row = await db.get(LeadDeskSettings, here.tenant_id)
                assert row is not None and "fabric" not in str(row.config).lower()
            day = datetime.now(UTC).replace(hour=6, minute=30)  # noon in India
            night = day.replace(hour=20)
            assert await passed(night) == []
            assert await passed(day) == [here.setup.state.person_id]
            assert await passed(day + timedelta(minutes=1)) == []

            here.as_admin()
            await ok(reply(here, mine["id"], "Yes, cold water."))
            assert await passed(night) == []
            now = datetime.now(UTC)
            async with here.setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, here.tenant_id, with_for_update=True)
                assert row is not None
                state = {**row.config[founders_brain_notice.KEY], "recent": []}
                alerts = await founders_brain_notice._call(db, here.tenant_id, state, now)
                row.config = {**row.config, founders_brain_notice.KEY: state}
            assert [alert.person_id for alert in alerts] == [here.seller.person_id]
            here.as_seller()
            words = await ok(here.client.get(f"{BASE}/alert"))
            assert words["title"] == "Kavya Made-up answered you"
            assert words["body"] == "Your answer is here."
            assert words["url"] == "/ask-dipak?view=brain"

    run(exercise())


def test_a_long_talk_is_kept_once_and_never_over_an_answer(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await begin(here)
            here.as_admin()
            for question, text, closed in (
                ("q001", "Fictional first words.", False),
                ("q118", "Fictional closed words.", True),
            ):
                await ok(
                    here.client.put(
                        f"{BRAIN}/answers/{question}",
                        json={"text": text, "owner_only": closed},
                        headers=WRITE,
                    )
                )
            talk = {
                "talk": str(uuid4()),
                "pieces": [
                    {"question_id": "q001", "text": "And then a second chair."},
                    {"question_id": "q002", "text": "In 2019."},
                    {"question_id": "q118", "text": "Open words about it."},
                    {"question_id": "q002", "text": "In a garage."},
                    {
                        "question": "Do we take old chairs back?",
                        "topic": "Product",
                        "text": "Yes, for new orders.",
                    },
                    {
                        "question": "What do we earn on one?",
                        "topic": "Price",
                        "text": ELEVEN,
                        "owner_only": True,
                    },
                ],
            }

            def keep(body: Any) -> Any:
                return here.client.post(f"{BRAIN}/talk", json=body, headers=WRITE)

            here.as_seller()
            await refused(keep(talk), 403)
            here.as_admin()
            both = await asyncio.gather(keep(talk), keep(talk))
            assert 200 in {response.status_code for response in both}
            state = await ok(keep(talk))
            given = {row["id"]: row["answer"] for row in state["questions"] if row["answer"]}
            assert given == {
                "q001": "Fictional first words.\n\nAnd then a second chair.",
                "q002": "In 2019.\n\nIn a garage.",
                "q118": "Fictional closed words.",
            }
            assert state["owner_only"] == ["q118"]
            own = {row["question"]: (row["answer"], row["owner_only"]) for row in state["own"]}
            assert own == {
                founders_brain.BY_ID["q118"].text: ("Open words about it.", False),
                "Do we take old chairs back?": ("Yes, for new orders.", False),
                "What do we earn on one?": (ELEVEN, True),
            }
            assert [(row["kind"], row["added"]) for row in state["landed"]] == [
                ("asked", True),
                ("asked", True),
                ("own", False),
                ("own", False),
                ("own", False),
            ]
            async with here.setup.sessions() as db:
                versions = await db.scalar(
                    select(func.count())
                    .select_from(KnowledgeSourceVersion)
                    .where(KnowledgeSourceVersion.tenant_id == here.tenant_id)
                )
                assert versions == 7
                row = await db.get(LeadDeskSettings, here.tenant_id)
                assert row is not None
                noted = row.config[founders_brain_notice.KEY]["pending"]["questions"]
                assert len(noted) == 4 and "Fictional" not in str(row.config)

            # All or nothing, and the limits.
            half = [{"question_id": "q003", "text": "B"}, {"text": "Without a question"}]
            bad = {"talk": str(uuid4()), "pieces": half}
            await refused(keep(bad), 422)
            assert (await ok(here.client.get(BRAIN)))["answered"] == 3
            unknown = {"talk": str(uuid4()), "pieces": [{"question_id": "q999", "text": "B"}]}
            await refused(keep(unknown), 404)
            many = [{"question_id": "q003", "text": f"B{at}"} for at in range(41)]
            assert (await keep({"talk": str(uuid4()), "pieces": many})).status_code == 422
            here.as_seller()
            assert ELEVEN not in str(await ok(here.client.get(BRAIN)))

    run(exercise())


def test_a_talk_sent_again_after_a_lost_line_doubles_and_loses_nothing(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await begin(here)
            here.as_admin()
            mark = str(uuid4())
            pieces = [
                {"key": at, "question": f"Fictional question {at}?", "text": f"Words {at}."}
                for at in range(1, 5)
            ]

            def keep(some: list[dict[str, Any]], talk: str = mark) -> Any:
                return here.client.post(
                    f"{BRAIN}/talk", json={"talk": talk, "pieces": some}, headers=WRITE
                )

            async def own() -> list[tuple[str, str]]:
                rows = (await ok(here.client.get(BRAIN)))["own"]
                return sorted((row["question"], row["answer"]) for row in rows)

            await ok(keep(pieces))
            # The answer to that never came; he drops the first and says one thing more.
            more = {"key": 9, "question": "Fictional question 9?", "text": "Words 9."}
            await ok(keep([*pieces[1:], more]))
            assert await own() == [
                (f"Fictional question {at}?", f"Words {at}.") for at in (1, 2, 3, 4, 9)
            ]
            # Two under one number would write one over the other.
            await refused(keep([pieces[0], {**pieces[1], "key": 1}], str(uuid4())), 422)

            # Odd input: nothing but a blank, and one letter too many.
            for text in ("\x00", " \n ", "x" * 4001):
                assert (
                    await keep([{"question": "Q?", "text": text}], str(uuid4()))
                ).status_code == 422
            assert len(await own()) == 5

    run(exercise())


def test_the_day_turns_at_midnight_in_india_also_at_a_month_end(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await begin(here)
            seller, tenant = here.seller.person_id, here.tenant_id
            late = datetime(2027, 1, 31, 18, 29, tzinfo=UTC)  # 23:59 in India
            async with here.setup.sessions() as db, db.begin():
                first = await founders_brain_asks.ask(db, tenant, seller, FABRIC, late)
                await founders_brain_notice.asked(db, tenant, late)
                await founders_brain_notice.asked(db, tenant, late)
            for minutes, times in ((0, 1), (1, 2), (60, 2)):
                async with here.setup.sessions() as db, db.begin():
                    now = late + timedelta(minutes=minutes)
                    again = await founders_brain_asks.ask(db, tenant, seller, FABRIC, now)
                    await founders_brain_notice.asked(db, tenant, now)
                    assert again.ask and first.ask and again.ask.id == first.ask.id
                    assert again.ask.times == times
            assert len(await bell(here, here.setup.state.person_id)) == 2

    run(exercise())


def test_with_the_brain_off_nothing_of_it_is_there(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await begin(here, on=False)
            here.as_seller()
            assert await ok(here.client.get(BRAIN)) == {"enabled": False}
            await refused(put(here.client, FABRIC), 404)
            chat = await ok(
                here.client.post(
                    f"{CHAT}/{uuid4()}/messages",
                    json={"request_id": str(uuid4()), "text": FABRIC},
                    headers=WRITE,
                )
            )
            assert "ask_founder" not in str(chat) and "founder_asked" not in str(chat)
            here.as_admin()
            for path, body in (
                ("talk", {"talk": str(uuid4()), "pieces": [{"question": "Q?", "text": "A"}]}),
                (f"asks/{uuid4().hex}/answer", {"text": "A", "to": "everyone"}),
                (f"asks/{uuid4().hex}/away", None),
                (f"asks/{uuid4().hex}/back", None),
            ):
                await refused(here.client.post(f"{BRAIN}/{path}", json=body, headers=WRITE), 404)
            assert await bell(here) == []

    run(exercise())
