"""What a company sells and the set-up that comes from it, over HTTP on PostgreSQL."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.company_profile.http import install_company_profile_http
from ac_platform.lead_desk.http import install_lead_desk_http
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey.http import install_journey_http
from ac_platform.lead_desk.models import LeadDeskSettings, LeadJourneyVersion
from ac_platform.tenancy.models import Membership, Organisation
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup

ROOT = Path(__file__).resolve().parents[2]
WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
DESK = "/v1/lead-desk"
BASE = f"{DESK}/company-profile"
FLAT = {"low": 6_500_000, "high": 8_500_000, "count": "once"}


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


@dataclass
class Company:
    setup: Any
    client: httpx.AsyncClient
    tokens: dict[str, str]

    @property
    def tenant_id(self) -> UUID:
        return UUID(str(self.setup.state.tenant_id))

    def be(self, role: str) -> None:
        self.client.cookies.set(self.setup.settings.session_cookie_name, self.tokens[role])

    async def get(self, path: str = "", status: int = 200) -> dict[str, Any]:
        found = await self.client.get(f"{BASE}{path}")
        assert found.status_code == status, found.text
        body: dict[str, Any] = found.json()
        return body

    async def send(
        self, method: str, path: str, body: dict[str, Any], status: int = 200
    ) -> dict[str, Any]:
        done = await self.client.request(method, f"{BASE}{path}", json=body, headers=WRITE)
        assert done.status_code == status, done.text
        found: dict[str, Any] = done.json()
        return found

    async def raw(self, method: str, path: str, body: dict[str, Any], status: int) -> None:
        """Letters no form sends, written out as JSON can carry them."""
        done = await self.client.request(
            method, f"{BASE}{path}", content=json.dumps(body).encode("ascii"), headers=WRITE
        )
        assert done.status_code == status, done.text

    async def answer(
        self, question: str, body: dict[str, Any], status: int = 200
    ) -> dict[str, Any]:
        return await self.send("PUT", f"/answers/{question}", body, status)

    async def row(self) -> tuple[int, dict[str, Any]]:
        async with self.setup.sessions() as db:
            row = await db.get(LeadDeskSettings, self.tenant_id)
            return (row.revision, dict(row.config)) if row else (0, {})

    async def lists(self) -> int:
        async with self.setup.sessions() as db:
            return int(
                await db.scalar(
                    select(func.count()).where(LeadJourneyVersion.tenant_id == self.tenant_id)
                )
                or 0
            )

    async def stages(self) -> journeys.Journey:
        async with self.setup.sessions() as db:
            return await journeys.read(db, self.tenant_id)

    async def add_lead(self) -> None:
        added = await self.client.post(
            f"{DESK}/leads",
            json={"command_id": str(uuid4()), "name": "Fictional Asha", "phone": "98760 84001"},
            headers=WRITE,
        )
        assert added.status_code == 201, added.text


@asynccontextmanager
async def company(harness: Any, tmp_path: Path) -> AsyncIterator[Company]:
    """A company as it is right after it is made: the recommended stages, no leads."""
    setup = await _setup(harness, tmp_path)
    try:
        async with setup.sessions() as db, db.begin():
            db.add(
                Organisation(
                    tenant_id=setup.state.tenant_id,
                    created_by_person_id=setup.state.person_id,
                    creation_command_id=uuid4(),
                    domain_verification_token=uuid4().hex + uuid4().hex,
                )
            )
            await db.execute(
                update(Membership)
                .where(Membership.person_id == setup.state.person_id)
                .values(role="owner")
            )
            assert await journeys.start_organisation(
                db, setup.state.tenant_id, setup.state.person_id, datetime.now(UTC)
            )
        settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
        context = RouteContext(settings, setup.require_actor, setup.sessions)
        install_lead_desk_http(setup.app, context)
        install_journey_http(setup.app, context)
        install_company_profile_http(setup.app, context)
        tokens = {"owner": setup.token}
        for role in ("admin", "manager", "member"):
            person = await seed(setup.engine, tenant_id=setup.state.tenant_id, role=role)
            tokens[role] = await _session(setup, person)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
        ) as client:
            here = Company(setup, client, tokens)
            here.be("owner")
            yield here
    finally:
        await setup.engine.dispose()


def test_a_new_company_is_set_up_in_four_answers(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            shown = await here.get()
            assert (shown["next"], shown["path"], shown["trade"]) == ("sells", None, None)
            assert shown["steps"] == ["sells", "usual_sale"]
            assert shown["company"] and shown["sale"]["ask"] == "What is one usual sale worth?"
            assert await here.get("/card") == {
                "show": True,
                "kind": "start",
                "ask": "What do you sell?",
                "next": "sells",
            }

            told = await here.answer("sells", {"trade": "property"})
            assert told["next"] == "closest"
            assert told["steps"] == ["sells", "closest", "usual_sale", "path"]
            told = await here.answer("closest", {"branch": "builder", "source": "talk"})
            assert told["answers"]["closest"] == {"state": "confirmed", "branch": "builder"}
            assert told["sale"]["ask"] == "What does one flat sell for?"
            revision, _ = await here.row()

            # One sale's worth: Home counts a range by its lower end.
            told = await here.answer("usual_sale", FLAT)
            assert told["sale"]["home_uses"] == 6_500_000 and told["sale"]["from_answer"]
            raised, config = await here.row()
            assert raised == revision + 1 and config["revenue"]["typical_deal"] == 6_500_000
            home = await here.client.get(f"{DESK}/revenue/targets")
            assert home.status_code == 200, home.text
            assert home.json()["typical_deal"] == 6_500_000

            # Another manager's phone goes on at the same question.
            here.be("manager")
            told = await here.get()
            assert told["next"] == "path" and told["path"]["choices"] == ["use"]
            assert told["path"]["good_call"] == "site_visit_booked"
            told = await here.answer(
                "path", {"labels": {"site_visit_booked": "Visit fixed"}, "removed": ["negotiation"]}
            )
            assert [item["key"] for item in told["path"]["removed"]] == ["negotiation"]
            assert await here.lists() == 1  # nothing changed yet
            assert (await here.row())[0] == raised  # nor the team settings form's revision

            here.be("owner")
            assert (await here.get("/card"))["kind"] == "go_on"
            used = await here.send("POST", "/use", {"expected_version": told["path"]["version"]})
            assert used["next"] == "ready" and used["path"]["state"] == "used"
            again = await here.send("POST", "/use", {"expected_version": 1})
            assert again["next"] == "ready" and await here.lists() == 2
            journey = await here.stages()
            assert journey.industry == "real_estate"
            labels = {stage.key: stage.label for stage in journey.stages}
            assert labels["site_visit_booked"] == "Visit fixed" and "negotiation" not in labels
            assert not any(stage.archived for stage in journey.stages)
            assert not (await here.get("/card"))["show"]

            # A lead goes through the new stages, and a seller gets the trade's words.
            await here.add_lead()
            here.be("member")
            assert await here.get("/words") == {
                "trade": "property",
                "ask": "What budget did they say?",
                "said": "budget",
                "good_call": {"key": "site_visit_booked", "label": "Visit fixed"},
            }

    run(exercise())


def test_sellers_read_the_words_and_nothing_else(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            here.be("member")
            await here.get("", 403)
            await here.get("/trades", 403)
            await here.answer("sells", {"trade": "gym"}, 403)
            await here.send("POST", "/use", {"expected_version": 1}, 403)
            await here.send("POST", "/keep", {}, 403)
            await here.send("POST", "/heard", {"words": "flats"}, 403)
            await here.send("POST", "/card/later", {}, 403)
            assert await here.get("/words") == {
                "trade": None,
                "ask": None,
                "said": None,
                "good_call": None,
            }
            for role in ("member", "manager"):
                here.be(role)
                assert not (await here.get("/card"))["show"]
            here.be("admin")
            assert (await here.get("/card"))["show"]
            assert (await here.row())[1].get("company_profile") is None
            assert (await here.get("/trades"))["first"][0] == "property"
            stranger = await here.client.put(
                f"{BASE}/answers/sells",
                json={"trade": "gym"},
                headers={**WRITE, "Origin": "https://elsewhere.example"},
            )
            assert stranger.status_code == 403

    run(exercise())


def test_leaving_everything_changes_nothing(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            told = await here.answer("sells", {"later": True})
            assert told["answers"]["sells"] == {"state": "later", "trade": None, "words": None}
            told = await here.answer("usual_sale", {"later": True})
            assert (told["next"], told["path"]) == ("ready", None)
            assert told["sale"]["home_uses"] is None
            _, config = await here.row()
            assert set(config) == {"company_profile"} and await here.lists() == 1
            assert not (await here.get("/card"))["show"]  # back in a week

    run(exercise())


def test_the_card_is_back_at_once_after_later_and_then_an_answer(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            await here.send("POST", "/card/later", {})
            assert not (await here.get("/card"))["show"]
            await here.answer("sells", {"trade": "property"})
            card = await here.get("/card")
            assert (card["show"], card["kind"], card["next"]) == (True, "go_on", "closest")
            # A week again for the next "Later"; the same answer once more ends it as well.
            await here.send("POST", "/card/later", {})
            assert not (await here.get("/card"))["show"]
            await here.answer("sells", {"trade": "property"})
            assert (await here.get("/card"))["show"]
            # Leaving one more question open is no answer.
            await here.send("POST", "/card/later", {})
            await here.answer("closest", {"later": True})
            assert not (await here.get("/card"))["show"]

    run(exercise())


def test_another_trade_drops_what_is_no_longer_true(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            await here.answer("sells", {"trade": "property"})
            await here.answer("closest", {"branch": "builder"})
            await here.answer("usual_sale", FLAT)
            # What a flat sells for is not what a broker earns on it.
            told = await here.answer("closest", {"branch": "broker"})
            assert told["answers"]["usual_sale"] is None and told["next"] == "usual_sale"
            assert told["sale"] == {
                "ask": "What do you earn on one sale?",
                "money": "earning",
                "counts": ["once"],
                "unit": "lakh",
                "home_uses": None,
                "from_answer": False,
            }
            # A monthly amount is kept and fills nothing.
            await here.answer("sells", {"trade": "agency"})
            await here.answer("closest", {"branch": "marketing"})
            told = await here.answer("usual_sale", {"low": 25_000, "count": "month"})
            assert told["answers"]["usual_sale"]["count"] == "month"
            assert told["sale"]["home_uses"] is None
            # "Later" never wipes an answer.
            told = await here.answer("usual_sale", {"later": True})
            assert told["answers"]["usual_sale"]["low"] == 25_000

            for question, body, status in (
                ("sells", {"trade": "no such trade"}, 422),
                ("sells", {"trade": "gym", "words": "Fictional pumps"}, 422),
                ("closest", {"branch": "builder"}, 422),
                ("usual_sale", {"low": 0}, 422),
                ("usual_sale", {"low": 5, "high": 4}, 422),
                ("usual_sale", {"low": 5, "count": "year"}, 422),
                ("usual_sale", {"low": 5, "trade": "gym"}, 422),
                ("good_call", {"key": "lost"}, 422),
                ("path", {"removed": ["new"]}, 422),
                ("path", {"labels": {"no_such_stage": "Fictional"}}, 422),
                ("path", {"labels": {"contacted": "Lost"}}, 422),
                ("mood", {"later": True}, 422),
            ):
                await here.answer(question, body, status)
            told = await here.answer("sells", {"trade": "other", "words": "Fictional pumps"})
            assert told["answers"]["sells"]["words"] == "Fictional pumps"
            assert told["next"] == "usual_sale"

    run(exercise())


def test_own_stages_stay_unless_the_company_says_so(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            picked = await here.client.post(
                f"{DESK}/journey/template",
                json={"expectedVersion": 1, "template": "inside_sales_demos"},
                headers=WRITE,
            )
            assert picked.status_code == 200, picked.text
            told = await here.answer("sells", {"trade": "gym"})
            path = told["path"]
            assert (path["choices"], path["why"]) == (["keep", "use"], "own_stages")
            assert path["mine"] and not any(stage["can_remove"] for stage in path["mine"])
            await here.send("POST", "/use", {"expected_version": 2}, 409)
            await here.send("POST", "/use", {"expected_version": 1, "replace_mine": True}, 409)
            used = await here.send("POST", "/use", {"expected_version": 2, "replace_mine": True})
            assert used["path"]["state"] == "used"
            journey = await here.stages()
            assert journey.industry == "gym" and any(stage.archived for stage in journey.stages)

    run(exercise())


def test_a_company_with_leads_keeps_its_stages(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            await here.add_lead()
            before = await here.stages()
            told = await here.answer("sells", {"trade": "gym"})
            assert (told["path"]["choices"], told["path"]["why"]) == (["keep"], "has_leads")
            await here.send("POST", "/use", {"expected_version": 1, "replace_mine": True}, 409)
            await here.answer("usual_sale", {"later": True})
            kept = await here.send("POST", "/keep", {})
            assert (kept["next"], kept["path"]["state"]) == ("ready", "kept")
            assert (await here.stages()).stages == before.stages and await here.lists() == 1
            # The same business again asks nothing again, nor does another good call; another
            # business does.
            assert (await here.answer("good_call", {"key": "won"}))["next"] == "ready"
            assert (await here.answer("sells", {"trade": "gym"}))["next"] == "ready"
            assert (await here.answer("sells", {"trade": "shop"}))["next"] == "usual_sale"
            told = await here.answer("usual_sale", {"later": True})
            assert told["next"] == "path" and told["path"]["state"] == "open"
            assert not (await here.get("/card"))["show"]

    run(exercise())


def test_what_was_said_is_proposed_and_not_kept(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            said = "we build flats, 65 to 85 lakh"
            heard = await here.send("POST", "/heard", {"words": said})
            assert [(item["question"], item["from"]) for item in heard["proposals"]] == [
                ("sells", "flats"),
                ("closest", "build"),
                ("usual_sale", "65 to 85 lakh"),
            ]
            assert heard["unsure"] == [] and (await here.row())[1] == {}
            for item in heard["proposals"]:
                told = await here.answer(item["question"], {**item["body"], "source": "talk"})
            assert told["next"] == "path" and told["sale"]["home_uses"] == 6_500_000
            _, config = await here.row()
            assert said not in str(config)
            await here.send("POST", "/heard", {"words": "x" * 1001}, 422)

    run(exercise())


def labels(told: dict[str, Any]) -> list[str]:
    return [stage["label"] for stage in told["path"]["stages"]]


def test_an_answer_goes_only_with_the_question_it_was_given_to(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Two phones: the first still shows the trade the second one has changed."""

    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            await here.answer("sells", {"trade": "property"})
            first = await here.answer("closest", {"branch": "builder", "trade": "property"})
            asked, seen = first["sale"]["ask"], labels(first)
            here.be("admin")
            await here.answer("sells", {"trade": "insurance"})
            await here.answer("closest", {"branch": "business"})
            here.be("owner")
            # A flat's price is no policy's; "Business" insurance is no business loan.
            await here.answer("usual_sale", {**FLAT, "asked": asked}, 409)
            await here.answer("closest", {"branch": "business", "trade": "loans"}, 409)
            await here.answer("path", {"removed": [], "stages": seen}, 409)
            await here.answer("good_call", {"key": "won", "stages": seen}, 409)
            refused = await here.send("POST", "/use", {"expected_version": 1, "stages": seen}, 409)
            assert "changed" in refused["detail"]
            assert await here.lists() == 1
            told = await here.get()
            assert told["answers"]["usual_sale"] is None
            assert told["answers"]["closest"]["branch"] == "business"
            # Read again, everything goes through.
            await here.answer(
                "usual_sale", {"low": 9_000, "count": "year", "asked": told["sale"]["ask"]}
            )
            used = await here.send("POST", "/use", {"expected_version": 1, "stages": labels(told)})
            assert used["next"] == "ready"
            assert (await here.stages()).industry == "insurance"

    run(exercise())


def test_two_phones_at_the_same_moment(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            # The very first answer makes the settings row: both come through.
            await asyncio.gather(
                here.answer("sells", {"trade": "gym"}), here.answer("sells", {"trade": "gym"})
            )
            await asyncio.gather(
                here.answer("usual_sale", {"low": 900, "count": "month"}),
                here.answer("path", {"removed": ["trial_done"]}),
            )
            told = await here.get()
            assert told["answers"]["usual_sale"]["low"] == 900
            assert [stage["key"] for stage in told["path"]["removed"]] == ["trial_done"]
            both = await asyncio.gather(
                *(here.send("POST", "/use", {"expected_version": 1}) for _ in range(2))
            )
            assert {told["next"] for told in both} == {"ready"} and await here.lists() == 2

    run(exercise())


def test_strange_words_and_amounts(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            for words in ("हस्तनिर्मित मेणबत्त्या", "கைவினை மெழுகுவர்த்தி", "شمع", "🕯️ <b>x</b> '; --"):
                told = await here.answer("sells", {"trade": "other", "words": words})
                assert told["answers"]["sells"]["words"] == words
            # What no one can see is no word.
            for words in ("a\x00b", "\u200b"):
                await here.raw("PUT", "/answers/sells", {"trade": "other", "words": words}, 422)
            for label in ("a\x00b", "\u200b", "   "):
                await here.raw("PUT", "/answers/path", {"labels": {"follow_up": label}}, 422)
            for body, status in (
                ({"low": 999_999_999_999}, 200),
                ({"low": 1, "high": 1_000_000_000_000}, 200),
                ({"low": 1_000_000_000_001}, 422),
                ({"low": 0}, 422),
                ({"low": -5}, 422),
                ({"low": 10_000_000, "high": 500_000}, 422),
                ({"low": "65 lakh"}, 422),
                ({"low": "65"}, 422),
                ({"low": 6.5}, 422),
                ({"low": True}, 422),
                ({"low": None}, 422),
                ({}, 422),
            ):
                await here.answer("usual_sale", body, status)
            told = await here.get()
            assert told["answers"]["usual_sale"]["high"] == 1_000_000_000_000

    run(exercise())


def test_who_only_looks_and_who_is_elsewhere(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            for role in ("viewer", "finance"):
                person = await seed(here.setup.engine, tenant_id=here.tenant_id, role=role)
                here.tokens[role] = await _session(here.setup, person)
                here.be(role)
                await here.get("", 403)
                await here.answer("sells", {"trade": "gym"}, 403)
                await here.send("POST", "/use", {"expected_version": 1}, 403)
                assert not (await here.get("/card"))["show"]
            here.be("owner")
            # Another tab moved this session to another company: nothing is saved here.
            other = {**WRITE, "x-lead-desk-sender": f"{uuid4()}:{uuid4()}"}
            for method, path, body in (
                ("PUT", "/answers/sells", {"trade": "gym"}),
                ("POST", "/use", {"expected_version": 1}),
                ("POST", "/card/later", {}),
            ):
                gone = await here.client.request(method, f"{BASE}{path}", json=body, headers=other)
                assert gone.status_code == 425, gone.text
            assert (await here.row())[1] == {}

    run(exercise())


def test_another_trade_after_leads_came_moves_no_lead(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as here:
            await here.answer("sells", {"trade": "property"})
            await here.answer("closest", {"branch": "builder"})
            await here.answer("usual_sale", {"later": True})
            await here.send("POST", "/use", {"expected_version": 1})
            await here.add_lead()
            before = await here.stages()
            told = await here.answer("sells", {"trade": "gym"})
            assert told["path"]["choices"] == ["keep"]
            assert [s["label"] for s in told["path"]["mine"]] == [
                s.label for s in before.live if not s.hidden
            ]
            await here.send(
                "POST",
                "/use",
                {"expected_version": told["path"]["version"], "replace_mine": True},
                409,
            )
            # The words follow the trade, the good call stays a step they have.
            await here.answer("usual_sale", {"later": True})
            kept = await here.send("POST", "/keep", {})
            assert kept["next"] == "ready"
            good = (await here.get("/words"))["good_call"]
            assert good and good["key"] in {stage.key for stage in before.live}
            assert await here.stages() == before

    run(exercise())
