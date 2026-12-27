"""Teaching the AI over HTTP on PostgreSQL, with Meta, the model and the website faked: from
nothing taught to Auto, who may teach, what of Founders Brain never leaves it, and the questions
customers asked that come back as cards.

Every name and number is made up."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import select, update

from ac_platform.ask_dipak import founders_brain
from ac_platform.lead_desk import website_check
from ac_platform.lead_desk.ai_replies import asked, rules, training
from ac_platform.lead_desk.models import LeadAiReply, LeadDeskSettings, LeadWhatsAppMessage
from ac_platform.lead_desk.store import DeskError
from ac_platform.tenancy.models import Membership
from tests.database.test_ai_replies_trust_postgresql import live
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)
from tests.database.test_lead_desk_ai_replies_postgresql import WRITE
from tests.unit.lead_desk_ai_replies.businesses import HOMES

Fixture = Any
AI = "/v1/lead-desk/ai-replies"
PATH = f"{AI}/training"
HOURS = {"days": [0, 1, 2, 3, 4, 5], "start": "10:00", "end": "19:00", "pause_leads": False}
SETUP = {
    "answers": {
        "sells": {"state": "typed", "value": {"trade": "property"}},
        "closest": {"state": "typed", "value": {"branch": "builder"}},
        "usual_sale": {
            "state": "typed",
            "value": {"low": 6_500_000, "high": 12_000_000, "count": "once"},
        },
    }
}


async def _set(world: Any, **config: Any) -> None:
    async with world.setup.sessions() as db, db.begin():
        await db.execute(update(LeadDeskSettings).values(config=config))


async def _config(world: Any) -> dict[str, Any]:
    async with world.setup.sessions() as db:
        row = await db.scalar(select(LeadDeskSettings))
        return dict(row.config)


async def _role(world: Any, role: str) -> None:
    async with world.setup.sessions() as db, db.begin():
        await db.execute(
            update(Membership).where(Membership.person_id == world.ids.me).values(role=role)
        )


async def _get(world: Any, path: str = "") -> dict[str, Any]:
    found = await world.http.get(f"{PATH}{path}")
    assert found.status_code == 200, found.text
    assert found.headers["cache-control"] == "private, no-store"
    return dict(found.json())


async def _send(world: Any, method: str, path: str, body: Any, status: int = 200) -> Any:
    found = await world.http.request(method, f"{PATH}{path}", json=body, headers=WRITE)
    assert found.status_code == status, found.text
    return found.json()


def _card(view: dict[str, Any], card_id: str) -> dict[str, Any]:
    return next(one for one in view["cards"] if one["id"] == card_id)


def _yes(view: dict[str, Any], card_id: str) -> dict[str, Any]:
    """A yes to what was found, as it stood on this screen."""
    return {"value": {"keep": True}, "seen": _card(view, card_id)["mark"]}


def test_from_nothing_taught_to_answering_by_itself(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _set(world)
        empty = await _get(world)
        assert empty["trade"] is None and empty["mode"] == "suggest" and empty["canEdit"]
        assert {one["state"] for one in empty["cards"]} == {"open"}
        assert not any(empty["places"].values()) and empty["next"] == "sells"
        assert (await _send(world, "PUT", "/mode", {"mode": "auto"}, 409))["detail"].startswith(
            "Teach the AI first: what you sell, price, hours"
        )
        await _send(world, "PUT", "/cards/hours", {"value": {"keep": True}}, 422)

        # The company set-up and the work hours are known: found, but nothing is told yet.
        await _set(world, company_profile=SETUP, work_hours=HOURS)
        view = await _get(world)
        assert view["trade"] == {
            "id": "property",
            "name": "Property",
            "scene": "property",
            "branch": view["trade"]["branch"],
        }
        assert [one["state"] for one in view["cards"]] == [
            *("open", "found", "found"),  # the name of a trade is no product
            *("open", "found"),
        ]
        assert _card(view, "price")["found"]["words"] == "₹65 lakh to ₹1.2 crore"
        hours = _card(view, "hours")
        assert hours["found"] == {
            "words": "Monday to Saturday, 10:00 am to 7:00 pm",
            "value": {"days": [0, 1, 2, 3, 4, 5], "start": "10:00", "end": "19:00"},
            "fromWords": "From your work hours",
            "ref": None,
        }
        assert not any(view["places"].values())
        assert (
            rules.read(await _config(world)).knowledge() == "Kind of business: Property (Builder)"
        )

        body = {"value": {"offers": ["2 BHK", "3 BHK", "2 bhk"]}, "seen": "old"}
        assert (await _send(world, "PUT", "/cards/sells", body, 409))["detail"] == training.CHANGED
        body["seen"] = _card(view, "sells")["mark"]
        view = await _send(world, "PUT", "/cards/sells", body)
        assert _card(view, "sells")["value"] == {"offers": ["2 BHK", "3 BHK"]}
        assert _card(view, "price")["choices"]["products"] == ["2 BHK", "3 BHK"]
        lines = [
            {"name": "2 BHK", "low": 6_500_000, "high": 8_500_000, "count": "once"},
            {"name": "3 BHK", "low": 9_500_000, "high": None, "count": "once"},
        ]
        price = {"tell": True, "from": False, "lines": lines}
        view = await _send(world, "PUT", "/cards/price", {"value": price})
        assert _card(view, "price")["value"] == price
        assert _card(view, "price")["words"] == "2 BHK: ₹65 lakh to ₹85 lakh; 3 BHK: ₹95 lakh"
        # Nobody says yes to a card they haven't read.
        await _send(world, "PUT", "/cards/hours", {"value": {"keep": True}}, 409)
        view = await _send(world, "PUT", "/cards/hours", _yes(view, "hours"))
        assert _card(view, "hours")["state"] == "done"
        await _send(world, "PUT", "/cards/place", {"value": {"kind": "here"}}, 422)
        place = {"kind": "here", "place": "12 Fictional Road, Pune"}
        view = await _send(world, "PUT", "/cards/place", {"value": place})
        assert _card(view, "place")["words"] == "12 Fictional Road, Pune"
        view = await _send(world, "PUT", "/cards/next", _yes(view, "next"))
        assert _card(view, "next")["words"] == "A site visit" and view["next"] == "facts"
        assert view["gate"] == {"open": False, "missing": ["facts"], "ran": False}

        for question, answer in (
            ("Is it ready to move in?", "Yes"),
            ("Is parking included?", "Yes, included"),
        ):
            view = await _send(world, "PUT", "/facts", {"question": question, "answer": answer})
        await _send(world, "PUT", "/facts", {"question": "Is it far?"}, 422)
        # Another admin answered it since this screen was read: nothing is written over that.
        parking = {"question": "Is parking included?", "seen": None}
        for late in ({"answer": "No"}, {"person": True}):
            said = await _send(world, "PUT", "/facts", {**parking, **late}, 409)
            assert said["detail"] == training.CHANGED
        for seen, answer in ((None, "Yes, included"), ("Yes, included", "Yes, included")):
            await _send(world, "PUT", "/facts", {**parking, "seen": seen, "answer": answer})
        banks = {"question": "Which banks give a loan for it?", "person": True}
        view = await _send(world, "PUT", "/facts", banks)
        assert [(one["state"], one["answer"]) for one in view["facts"]] == [
            ("done", "Yes"),
            ("done", None),
            ("done", "Yes, included"),
            ("open", None),
            ("open", None),
        ]
        assert view["gate"] == {"open": True, "missing": [], "ran": False}
        assert view["places"]["things"] is False and view["mode"] == "suggest"
        view = await _send(world, "PUT", "/mode", {"mode": "auto"})
        assert view["mode"] == "auto"
        known = rules.read(await _config(world)).knowledge()
        for part in ("Open: Monday to Saturday", "Place: 12 Fictional Road", "We sell: 2 BHK"):
            assert part in known
        assert "banks" not in known

        # The old page saves its own fields and leaves what was taught here.
        old = (await world.http.get(f"{AI}/settings")).json()
        fields = ("mode", "quotePrices", "businessName", "about", "offerings", "faqs", "reach")
        body = {key: old[key] for key in fields} | {"notes": "Closed for lunch."}
        put = await world.http.put(f"{AI}/settings", json=body, headers=WRITE)
        assert put.status_code == 200, put.text
        after = rules.read(await _config(world))
        assert after.notes == "Closed for lunch." and after.next_step == "visit"
        assert after.tells == ("hours", "place") and after.asks_person == (banks["question"],)
        assert (await _get(world))["gate"]["open"] is True

        # What was kept for a person goes to one, and no model is asked.
        await world.writes("whatsapp", "Which banks give a loan for it?")
        await world.tick()
        row = (await world.rows())[-1]
        assert (row.outcome, row.reason) == ("handoff", "unsure") and world.model.asked == []

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_gate_leaves_companies_on_auto_alone(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        body = {"mode": "auto", "about": "Flats in Fictional Nagar."}
        put = await world.http.put(f"{AI}/settings", json=body, headers=WRITE)
        assert put.status_code == 200, put.text  # it runs on Auto already
        put = await world.http.put(f"{AI}/settings", json={**body, "mode": "off"}, headers=WRITE)
        assert put.status_code == 200
        # It ran on Auto before, and the screens know that it may go back.
        assert (await _get(world))["gate"]["ran"] is True
        view = await _send(world, "PUT", "/mode", {"mode": "auto"})
        assert view["mode"] == "auto" and view["gate"]["open"] is False

        await world.configure(replace(HOMES, mode="suggest"))
        for send in (
            world.http.put(f"{AI}/settings", json=body, headers=WRITE),
            world.http.put(f"{PATH}/mode", json={"mode": "auto"}, headers=WRITE),
        ):
            refused = await send
            assert refused.status_code == 409
            assert refused.json()["detail"].startswith("Teach the AI first: ")
        assert rules.read(await _config(world)).mode == "suggest"
        assert rules.read(await _config(world)).about == HOMES.about

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_a_sales_manager_reads_and_a_seller_does_not(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        writes = [
            ("PUT", "/cards/next", {"value": {"step": "visit"}}),
            ("PUT", "/facts", {"question": "Is it far?", "answer": "No"}),
            ("POST", "/website", {"address": "fictionalhomes.in"}),
            ("PUT", "/trial", {"good": True}),
            ("PUT", "/mode", {"mode": "off"}),
            ("POST", "/asked/ask_000000000000", {"what": "no"}),
            ("POST", "/card/later", {}),
        ]
        before = await _config(world)
        await _role(world, "manager")
        view = await _get(world)
        assert view["canEdit"] is False
        assert (await _get(world, "/asked"))["count"] == 0
        assert (await _get(world, "/card"))["show"] is False
        lead = (await world.http.get(f"/v1/lead-desk/leads/{world.ids.asha}/ai")).json()
        assert lead["canTeach"] is False
        for method, path, body in writes:
            said = await _send(world, method, path, body, 403)
            assert said["detail"] == training.NOT_YOU
        await _role(world, "member")
        for path in ("", "/asked", f"/asked/lead/{world.ids.asha}"):
            assert (await world.http.get(f"{PATH}{path}")).status_code == 403
        for method, path, body in writes:
            await _send(world, method, path, body, 403)
        assert await _config(world) == before
        await _role(world, "admin")
        lead = (await world.http.get(f"/v1/lead-desk/leads/{world.ids.asha}/ai")).json()
        assert lead["canTeach"] is True
        other = await world.http.put(
            f"{PATH}/trial",
            json={"good": True},
            headers={**WRITE, "Origin": "https://other.example"},
        )
        assert other.status_code == 403
        await _send(world, "PUT", "/trial", {"good": True, "more": 1}, 422)

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_an_owner_only_brain_answer_never_leaves(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        tenant, parking = world.ids.tenant, "a" * 32
        await _set(world, company_profile=SETUP, founders_brain=True)

        async def own(own_id: str, question: str, answer: str, owner_only: bool) -> None:
            async with world.setup.sessions() as db, db.begin():
                await founders_brain.save_own(
                    db, tenant, own_id, question=question, answer=answer, owner_only=owner_only
                )

        await own(parking, "Is parking included?", "Yes, one covered place.", False)
        await own("b" * 32, "Which banks give a loan for it?", "Zebrabank, secretly.", True)

        async def every() -> str:
            paths = ("", "/asked", "/card", f"/asked/lead/{world.ids.asha}")
            return "".join([(await world.http.get(f"{PATH}{one}")).text for one in paths])

        view = await _get(world)
        third = view["facts"][2]
        assert (third["state"], third["answer"]) == ("found", None)
        assert third["found"] == {
            "words": "Yes, one covered place.",
            "fromWords": "From Founders Brain",
            "ref": f"brain:own:{parking}",
        }
        assert view["facts"][1]["state"] == "open" and "Zebrabank" not in await every()
        fact = {
            "question": "Is parking included?",
            "answer": "Yes, one covered place.",
            "source": "found",
            "ref": third["found"]["ref"],
        }
        # Closed after it was shown and before it was saved.
        await own(parking, "Is parking included?", "Yes, one covered place.", True)
        assert "covered place" not in await every()
        said = await _send(world, "PUT", "/facts", fact, 409)
        assert said["detail"] == training.PRIVATE_NOW
        assert rules.read(await _config(world)).faqs == ()
        await own(parking, "Is parking included?", "Yes, one covered place.", False)
        view = await _send(world, "PUT", "/facts", fact)
        assert view["facts"][2]["answer"] == "Yes, one covered place."
        # Switched off, it is no source at all.
        await _set(world, company_profile=SETUP)
        assert (await _get(world))["facts"][2]["state"] == "open"

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_what_customers_asked_comes_back_as_one_card(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        world.model.answer = {"handoff": True, "reason": "unsure"}
        await world.writes("whatsapp", "Hi, I am Asha Fictional, 98765 43210. Do you give EMI?")
        await world.tick()
        await world.writes("messenger", "EMI milega?")
        await world.tick()
        await world.writes("instagram", "Which floor is free?")
        await world.tick()
        assert [row.reason for row in await world.rows()] == ["unsure"] * 3
        world.sync()

        got = await _get(world, "/asked")
        assert got["count"] == 2
        first, second = got["cards"]
        assert (first["question"], first["leads"], first["found"]) == ("EMI milega?", 2, None)
        assert second["question"] == "Which floor is free?"
        text = (await world.http.get(PATH)).text
        assert "98765" not in text and "Asha" not in text
        mine = (await _get(world, f"/asked/lead/{world.ids.asha}?channel=whatsapp"))["card"]
        assert mine["id"] == first["id"]
        assert (await _get(world, f"/asked/lead/{world.ids.asha}?channel=instagram"))[
            "card"
        ] is None
        missing = await world.http.get(f"{PATH}/asked/lead/{uuid4()}?channel=whatsapp")
        assert missing.status_code == 404
        async with world.setup.sessions() as db:
            assert len(await asked.heard(db, world.ids.tenant, world.now)) == 3
            assert await asked.heard(db, uuid4(), world.now) == []

        # A teammate answers one of them by hand: those words stand on the card.
        await world.phone_writes("Yes Asha, up to 12 months for ₹5,000 a month.")
        world.sync()
        found = (await _get(world, "/asked"))["cards"][0]["found"]
        assert found == {"words": "Yes, up to 12 months for ₹5,000 a month.", "by": "Your team"}

        # Home shows the first; "Later" puts Home's strip away for a day, not the question.
        card = await _get(world, "/card")
        assert (card["kind"], card["ask"], card["count"]) == ("asked", "EMI milega?", 2)
        assert (await _send(world, "POST", "/card/later", {}))["show"] is False
        assert (await _get(world, "/asked"))["count"] == 2

        await _send(world, "POST", f"/asked/{first['id']}", {"what": "answer"}, 422)
        done = await _send(
            world,
            "POST",
            f"/asked/{first['id']}",
            {"what": "answer", "question": "Do you give EMI?", "answer": found["words"]},
        )
        # Ravi still waits and Asha has her answer; nothing was sent by this.
        assert [one["name"] for one in done["waiting"]] == ["Ravi Fictional"]
        assert done["warn"] == "price_off" and done["training"]["asked"]["count"] == 1
        assert "Q: Do you give EMI?" in rules.read(await _config(world)).knowledge()
        # A second admin with the same card open: his words are never dropped in silence.
        again = await _send(
            world, "POST", f"/asked/{first['id']}", {"what": "answer", "answer": "No."}, 409
        )
        assert again["detail"] == training.CLOSED
        assert "A: No." not in rules.read(await _config(world)).knowledge()
        await _send(world, "POST", f"/asked/{first['id']}", {"what": "later"})

        # The next one who asks is answered from it.
        world.model.answer = {"reply": "Yes, up to 12 months.", "handoff": False}
        await world.writes("messenger", "EMI milega?")
        await world.tick()
        assert "Do you give EMI?" in "".join(world.model.asked[-1])

        later = await _send(world, "POST", f"/asked/{second['id']}", {"what": "later"})
        assert later["training"]["asked"]["count"] == 0
        async with world.setup.sessions() as db:
            desk = world.desk(db, world.ids.me, "admin")
            desk.now = datetime.now(UTC) + timedelta(hours=25)
            assert (await training.asked_view(desk, await training.stand(desk))).count == 1
        await _send(world, "POST", f"/asked/{second['id']}", {"what": "person"})
        assert rules.read(await _config(world)).asks_person == ("Which floor is free?",)
        assert "Which floor" not in rules.read(await _config(world)).knowledge()

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_an_erased_or_taken_back_message_asks_nothing(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        world.model.answer = {"handoff": True, "reason": "unsure"}
        await world.writes("whatsapp", "Is there a garden?")
        await world.tick()
        world.sync()
        assert (await _get(world, "/asked"))["count"] == 1
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(LeadWhatsAppMessage).values(media={"deleted": "x"}))
        assert (await _get(world, "/asked"))["count"] == 0
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(LeadWhatsAppMessage).values(media=None, erased_at=world.now))
        assert (await _get(world, "/asked"))["count"] == 0
        async with world.setup.sessions() as db, db.begin():
            await db.execute(update(LeadWhatsAppMessage).values(erased_at=None))
            await db.execute(update(LeadAiReply).values(created_at=world.now - timedelta(days=31)))
        assert (await _get(world, "/asked"))["count"] == 0

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_the_companys_website_fills_answers_that_a_tap_saves(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    html = """<script type="application/ld+json">{"@type": "LocalBusiness", "name": "Fictional
        Homes", "address": "12 Fictional Road, Pune", "openingHours": "Mo-Sa 10:00-18:00",
        "sameAs": ["https://www.instagram.com/fictional.new"]}</script>"""
    opened: list[str] = []

    async def page(address: str) -> tuple[str, website_check.Page | None]:
        opened.append(address)
        if not address:
            raise DeskError(422, "Type the website's address, like yourbusiness.com.")
        there = address != "closed.in"
        return address, website_check.Page(html.replace("\n", " "), ()) if there else None

    monkeypatch.setattr(website_check, "open_page", page)

    async def story(world: Any) -> None:
        await _set(world)
        await _send(world, "POST", "/website", {"address": None}, 422)
        view = await _send(world, "POST", "/website", {"address": "fictionalhomes.in"})
        assert view["website"] == {"host": "fictionalhomes.in", "read": True}
        assert _card(view, "hours")["found"]["words"] == "Monday to Saturday, 10:00 am to 6:00 pm"
        assert _card(view, "place")["found"]["fromWords"] == "From your website"
        site = next(one for one in view["things"] if one["id"] == "website")
        assert site["found"]["value"] == "https://fictionalhomes.in" and not site["ready"]
        assert not any(view["places"].values())
        config = await _config(world)
        assert rules.read(config).knowledge() == "" and "things" not in config
        view = await _send(world, "PUT", "/cards/hours", _yes(view, "hours"))
        assert _card(view, "hours")["value"]["end"] == "18:00"
        view = await _send(world, "PUT", "/cards/place", _yes(view, "place"))
        assert view["places"]["hours"] and view["places"]["place"]
        known = rules.read(await _config(world)).knowledge()
        assert "Open: Monday to Saturday, 10:00 am to 6:00 pm" in known
        # The known site again, then one that doesn't open: the flow goes on.
        await _send(world, "POST", "/website", {"address": None})
        assert opened[-1] == "fictionalhomes.in"
        view = await _send(world, "POST", "/website", {"address": "closed.in"})
        assert view["website"] == {"host": "closed.in", "read": False}

    live(postgres_harness, tmp_path, monkeypatch, story)


def test_homes_strip_and_the_trial(
    postgres_harness: Fixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: Any) -> None:
        await _set(world)
        assert await _get(world, "/card") == {
            "show": True,
            "kind": "teach",
            "ask": None,
            "count": 0,
            "id": None,
        }
        for _ in range(2):
            assert (await _send(world, "POST", "/card/later", {}))["show"] is False
            config = await _config(world)
            assert config[training.KEY]["card"].pop("until")
            await _set(world, **config)
        assert (await _get(world, "/card"))["show"] is False  # twice was the last time

        await world.configure(replace(HOMES, quote_prices=True, reach="leads"))
        answers = {
            "What is the price of a 3 BHK?": ("3 BHK flats start at Rs 92 lakh.", True),
            "What is the price of a 2 BHK?": ("It starts at Rs 92 lakh.", False),
            "Is there parking?": ("Yes, covered parking.", True),
        }
        for message, (reply, alone) in answers.items():
            world.model.answer = {"reply": reply, "handoff": False}
            tried = await world.http.post(f"{AI}/try", json={"message": message}, headers=WRITE)
            assert tried.status_code == 200 and tried.json()["alone"] is None
            await world.tick()
            seen = (await world.http.get(f"{AI}/try/{tried.json()['replyId']}")).json()
            assert (seen["status"], seen["alone"]) == ("drafted", alone), message
        view = await _send(world, "PUT", "/trial", {"good": True})
        assert view["places"]["trial"] is True
        view = await _send(world, "PUT", "/trial", {"good": False})
        assert view["places"]["trial"] is False

    live(postgres_harness, tmp_path, monkeypatch, story)
