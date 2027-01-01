"""The shelf "Things to send": what is ready, what WhatsApp gets, and what is refused."""

import asyncio
import json
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest

from ac_platform.lead_desk.company_profile.trades import trades
from ac_platform.lead_desk.models import LeadWhatsAppMedia
from ac_platform.lead_desk.store import DeskError
from ac_platform.lead_desk.whatsapp import cloud, thing_starters, things
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import TOKEN, cfg

FILE = UUID(int=7)


def _media(kind: str = "document", name: str = "prices.pdf") -> LeadWhatsAppMedia:
    return LeadWhatsAppMedia(id=FILE, kind=kind, filename=name, label=name, size_bytes=10)


def _config(*kept: dict[str, Any], trade: str = "property", **more: Any) -> dict[str, Any]:
    sells = {"state": "typed", "value": {"trade": trade}}
    return {
        "company_profile": {"answers": {"sells": sells}},
        things.KEY: list(kept),
        **more,
    }


def _shelf(*kept: dict[str, Any], known: dict[str, str] | None = None, **more: Any) -> things.Shelf:
    return things.build(_config(*kept, **more), {FILE: _media()}, known or {})


PRICES = {"id": "price_list", "media_id": str(FILE)}
SITE = {"id": "website", "url": "https://homes.example"}
PIN = {"id": "place", "place": {"lat": 18.5, "lng": 73.8, "address": "12 Fictional Road"}}


def _options(*titles: str) -> tuple[things.Option, ...]:
    return tuple(things.Option(title=title) for title in titles)


def _refused(status: int, call: Any) -> str:
    with pytest.raises(DeskError) as caught:
        call()
    assert caught.value.status == status, str(caught.value)
    return str(caught.value)


# ----- the starter set ------------------------------------------------------------------


@pytest.mark.parametrize("trade", [*(one.id for one in trades().every), "other", "unheard_of"])
def test_every_trade_starts_with_names_that_fit_a_button(trade: str) -> None:
    names = [thing_starters.name(slot, trade) for slot in thing_starters.SLOTS]
    assert all(0 < things.letters(name) <= things.NAME_LIMIT for name in names), names
    assert len({name.casefold() for name in names}) == len(names), names
    assert not any(things.says_stop(name) for name in names)
    questions = thing_starters.questions(trade)
    assert len(questions) == len(set(questions)) == 5
    assert all(question.endswith("?") for question in questions)
    words = [thing_starters.words(slot, thing_starters.name(slot, trade)) for slot in things.KINDS]
    assert all(things.letters(one) <= things.WORDS_LIMIT for one in words)


def test_every_trade_has_a_set_of_its_own() -> None:
    assert set(thing_starters._NAMES) == set(thing_starters._QUESTIONS)
    assert {one.id for one in trades().every} <= set(thing_starters._NAMES)


def test_nothing_empty_is_ready_and_what_the_company_told_us_is() -> None:
    empty = _shelf()
    assert empty.ready == empty.offered == ()
    assert {one.state for one in empty.things} == {"missing"}
    assert [one.id for one in empty.things] == list(thing_starters.SLOTS)
    told = _shelf(known={"hours": "We are open:\nEvery day", "website": "https://homes.example"})
    assert [one.id for one in told.ready] == ["hours", "website"]
    site = told.get("website")
    assert site is not None and site.known == "website"
    typed = _shelf(
        {"id": "website", "url": "https://new.example"}, known={"website": "https://x.y"}
    )
    mine = typed.get("website")
    assert mine is not None and (mine.url, mine.known) == ("https://new.example", None)


def test_a_file_put_away_takes_its_thing_off_the_list() -> None:
    gone = things.build(_config(PRICES), {}, {})
    prices = gone.get("price_list")
    assert prices is not None and prices.state == "missing"
    said = _refused(409, lambda: things.compose(gone, things.Ask(thing="price_list"), None))
    assert said == things.GONE


def test_unknown_or_broken_settings_leave_the_starter_set() -> None:
    for raw in (None, "x", [1, {"id": "nope"}, {"id": "own_123"}, {"id": "own_0123456789ab"}]):
        now = things.build({things.KEY: raw}, {}, {})
        assert [one.id for one in now.things] == list(thing_starters.SLOTS)


def test_answered_questions_are_the_ones_the_ai_knows() -> None:
    now = _shelf(
        ai_replies={
            "faqs": [
                {"question": "Is parking included?", "answer": "Yes, one place."},
                {"question": "Which floor?", "answer": "The third."},
            ]
        }
    )
    assert [(one.name, one.text) for one in now.questions] == [
        ("Is parking included?", "Yes, one place."),
        ("Which floor?", "The third."),
    ]
    assert "Is parking included?" not in now.open_questions and len(now.open_questions) == 4
    asked = things.Ask(thing=now.questions[0].id)
    assert things.compose(now, asked, None).body == "Yes, one place."


# ----- what the customer gets -----------------------------------------------------------


def test_a_page_that_saves_its_whole_list_keeps_what_the_shelf_did_meanwhile() -> None:
    loan, visit, lift = (
        ("Home loan?", "Yes."),
        ("Sunday visits?", "Yes, 10 to 7."),
        ("Lift?", "Two."),
    )
    # Added meanwhile, changed meanwhile, put away meanwhile: it stays so.
    assert things.merged((loan, visit), (loan,), (loan,)) == (loan, visit)
    other = ("Home loan?", "Yes, from two banks.")
    assert things.merged((other,), (loan,), (loan,)) == (other,)
    assert things.merged((visit,), (loan, visit), (loan, visit)) == (visit,)
    assert things.merged((("Loans?", "Yes."),), (loan,), (loan,)) == (("Loans?", "Yes."),)
    # What this person did on the page counts: changed, added, removed, renamed, in their order.
    mine = ("home loan? ", "No.")
    assert things.merged((other, visit), (loan, visit), (visit, mine)) == (visit, mine)
    assert things.merged((loan, visit), (loan, visit), (lift, visit)) == (lift, visit)
    assert things.merged((visit,), (), (("sunday visits?", "No."),)) == (("sunday visits?", "No."),)
    full = tuple((f"Question {n}?", "Yes.") for n in range(40))
    with pytest.raises(DeskError, match="40 questions"):
        things.merged((loan,), (), full)


def test_a_file_goes_with_its_words_or_the_sellers() -> None:
    now = _shelf(PRICES)
    built = things.compose(now, things.Ask(thing="price_list"), None)
    assert (built.kind, built.body) == ("document", "Here is the price list.")
    assert built.media is not None and built.media.id == FILE
    assert things.compose(now, things.Ask(thing="price_list"), "For you").body == "For you"
    assert things.compose(now, things.Ask(thing="price_list"), "").body is None


def test_a_link_always_goes_with_the_words() -> None:
    built = things.compose(_shelf(SITE), things.Ask(thing="website"), "Have a look")
    assert (built.kind, built.body, built.link) == (
        "text",
        "Have a look\nhttps://homes.example",
        True,
    )


def test_a_place_is_a_pin_alone_and_a_link_under_words() -> None:
    now = _shelf(PIN, ai_replies={"business_name": "Fictional Homes"})
    pin = things.compose(now, things.Ask(thing="place"), None)
    assert pin.kind == "location" and pin.body is None
    assert pin.place == {
        "latitude": 18.5,
        "longitude": 73.8,
        "name": "Fictional Homes",
        "address": "12 Fictional Road",
    }
    said = things.compose(now, things.Ask(thing="place"), "We are here:")
    assert said.kind == "text" and said.place is None
    assert said.body == (
        "We are here:\n12 Fictional Road\n"
        "https://www.google.com/maps/search/?api=1&query=18.5%2C73.8"
    )
    asked = things.Ask(thing="place", options=_options("Coming", "Not today"))
    assert things.compose(now, asked, None).kind == "interactive"


@pytest.mark.parametrize(
    "said",
    [
        "We are at 12 Fictional Road.",
        "Our office is at 12, Fictional Rd. Come and see us!",
        "Aamcha office 12 Fictional Road la aahe.",
    ],
)
def test_an_address_in_the_words_goes_once_with_its_link(said: str) -> None:
    now = _shelf(PIN, ai_replies={"business_name": "Fictional Homes"})
    link = "https://www.google.com/maps/search/?api=1&query=18.5%2C73.8"
    assert things.compose(now, things.Ask(thing="place"), said).body == f"{said}\n{link}"
    both = f"{said}\n{link}"
    assert things.compose(now, things.Ask(thing="place"), both).body == both


@pytest.mark.parametrize("said", ["We are here:", "We are at 14 Fictional Road", "12 flats left"])
def test_another_address_or_none_keeps_the_saved_one(said: str) -> None:
    body = things.compose(_shelf(PIN), things.Ask(thing="place"), said).body
    assert body is not None and body.startswith(f"{said}\n12 Fictional Road\nhttps://")


def test_a_change_since_they_looked_is_said_and_not_sent() -> None:
    before = _shelf(PRICES).get("price_list")
    assert before is not None
    now = _shelf({**PRICES, "words": "New prices"})
    asked = things.Ask(thing="price_list", mark=before.mark)
    assert _refused(409, lambda: things.compose(now, asked, None)) == things.CHANGED
    assert things.compose(_shelf(PRICES), asked, None).media is not None


def test_three_answers_are_buttons_more_are_a_list() -> None:
    now = _shelf(PRICES, SITE)
    three = things.options(now, (things.Option(thing="price_list"), *_options("Call me", "Later")))
    assert three == {
        "open": None,
        "items": [
            {"id": "thing:price_list", "title": "Price list"},
            {"id": "say:2", "title": "Call me"},
            {"id": "say:3", "title": "Later"},
        ],
    }
    four = things.options(now, _options("1", "2", "3", "A line of 24 letters, ok"))
    assert four is not None and four["open"] == things.OPEN_WORDS
    lined = things.options(now, (things.Option(title="Morning", line="9 to 12"),))
    assert lined is not None and lined["items"] == [
        {"id": "say:1", "title": "Morning", "line": "9 to 12"}
    ]


@pytest.mark.parametrize(
    ("asked", "status", "words"),
    [
        (_options("A button of 21 letter"), 422, "20 letters"),
        (_options(*"abcdefghijk"), 422, "10 answers"),
        (_options("a", "b", "c", "x" * 25), 422, "24 letters"),
        (_options("Yes", "yes"), 422, "the same"),
        (_options("Yes", " "), 422, "Write something"),
        (_options("STOP"), 422, "stop your messages"),
        (_options("बंद करो"), 422, "stop your messages"),
        ((things.Option(title="a", line="x" * 73),), 422, "72 letters"),
        ((things.Option(thing="brochure"),), 409, "isn't on your list"),
        ((things.Option(thing="pay"),), 409, "isn't on your list"),
        ((things.Option(thing="nope"),), 409, "isn't on your list"),
        (_options("😀" * 11), 422, "20 letters"),
    ],
)
def test_whatsapps_own_limits_are_said_before_sending(
    asked: tuple[things.Option, ...], status: int, words: str
) -> None:
    now = _shelf(PRICES, {"id": "pay", "text": "Pay at the office."})
    assert words in _refused(status, lambda: things.options(now, asked))


def test_long_words_and_lists_under_a_file_are_refused() -> None:
    now = _shelf(PRICES)
    prices = things.Ask(thing="price_list")
    assert "1,024 letters" in _refused(422, lambda: things.compose(now, prices, "क" * 1025))
    listed = things.Ask(thing="price_list", options=_options("a", "b", "c", "d"))
    assert "not with a list" in _refused(422, lambda: things.compose(now, listed, None))
    alone = things.Ask(options=_options("Yes", "No"))
    assert "Write a line" in _refused(422, lambda: things.compose(now, alone, ""))
    assert things.compose(now, alone, "Shall I call you?").kind == "interactive"


def test_how_to_pay_goes_only_when_a_person_picks_it() -> None:
    now = _shelf({"id": "pay", "text": "Pay at the office."}, SITE)
    assert [one.id for one in now.offered] == ["website"]
    assert things.compose(now, things.Ask(thing="pay"), None).body == "Pay at the office."


def test_a_message_goes_once_more_as_its_row_kept_it() -> None:
    now = _shelf(PRICES, PIN)
    for asked in (
        things.Ask(thing="price_list", options=_options("Yes", "No")),
        things.Ask(thing="place"),
    ):
        built = things.compose(now, asked, None)
        kept = json.loads(json.dumps(built.kept()))
        back = things.again(kept, built.kind, built.body)
        assert back is not None
        assert (back.options, back.place, back.body) == (built.options, built.place, built.body)
    assert things.again({"command": "x"}, "text", "Hello") is None


# ----- what a manager types -------------------------------------------------------------


@pytest.mark.parametrize(
    ("typed", "thing", "kept"),
    [
        ("homes.example", "website", "https://homes.example"),
        ("Look: https://homes.example/a?b=1", "website", "https://homes.example/a?b=1"),
        ("See https://homes.example/a, thanks", "website", "https://homes.example/a"),
        ("https://homes.example/a.", "website", "https://homes.example/a"),
        ("@fictional.homes", "instagram", "https://www.instagram.com/fictional.homes"),
        ("fictional_homes", "instagram", "https://www.instagram.com/fictional_homes"),
        ("instagram.com/x", "instagram", "https://instagram.com/x"),
    ],
)
def test_a_link_is_taken_as_people_paste_it(typed: str, thing: str, kept: str) -> None:
    assert things.link(typed, thing) == kept


@pytest.mark.parametrize(
    "typed",
    [
        "",
        "not a link",
        "javascript:alert(1)",
        "https://user@homes.example",
        "https://[x",
        "ftp://a.b",
    ],
)
def test_what_is_no_web_address_is_refused(typed: str) -> None:
    assert _refused(422, lambda: things.link(typed)).startswith("That isn't a web address")


@pytest.mark.parametrize(
    ("pasted", "kept"),
    [
        (
            "https://www.google.com/maps/place/Homes/@18.1,73.1,17z/data=!3m1!3d18.52!4d73.85",
            {"lat": 18.52, "lng": 73.85},
        ),
        ("https://maps.google.com/?q=18.52,73.85", {"lat": 18.52, "lng": 73.85}),
        ("https://www.google.com/maps/@18.52,73.85,15z", {"lat": 18.52, "lng": 73.85}),
        ("https://maps.app.goo.gl/abc", {}),
        ("https://maps.google.com/?q=99.52,73.85", {}),
    ],
)
def test_a_pin_is_read_from_the_link_when_it_holds_one(pasted: str, kept: dict[str, Any]) -> None:
    assert things.place(pasted) == {"link": pasted, **kept}


def test_an_address_alone_or_as_a_phone_shares_it() -> None:
    assert things.place("12 Fictional Road, Pune") == {"address": "12 Fictional Road, Pune"}
    shared = "Fictional Homes\n12 Fictional Road\nhttps://maps.app.goo.gl/abc"
    assert things.place(shared) == {
        "address": "Fictional Homes 12 Fictional Road",
        "link": "https://maps.app.goo.gl/abc",
    }
    now = _shelf({"id": "place", "place": {"address": "१२ काल्पनिक रोड"}})
    body = things.compose(now, things.Ask(thing="place"), None).body
    assert body is not None and body.startswith("१२ काल्पनिक रोड\nhttps://www.google.com/maps/")
    _refused(422, lambda: things.place("  "))


def test_the_work_hours_as_a_customer_reads_them() -> None:
    config = {
        "work_hours": {
            "days": [0, 1, 2, 3, 4, 5],
            "start": "09:30",
            "end": "19:00",
            "breaks": [{"start": "13:00", "end": "14:00"}],
            "days_off": ["2026-12-30", "2027-03-01"],
        }
    }
    assert things.hours_words(config, date(2026, 12, 25)) == (
        "We are open:\nMonday to Saturday, 9:30 am to 7:00 pm\n"
        "Closed 1:00 pm to 2:00 pm\nClosed on 30 December"
    )
    assert things.hours_words({}, datetime.now(UTC).date()) == ""
    assert things._days([0, 2, 4]) == "Monday, Wednesday and Friday"
    assert things._days([5, 6]) == "Saturday and Sunday" and things._days([3]) == "Thursday"


# ----- what Meta gets -------------------------------------------------------------------


def _sent(call: Any) -> dict[str, Any]:
    seen: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"messages": [{"id": "wamid.OUT9"}]})

    async def go() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            assert await call(cloud.Cloud(cfg(), client)) == "wamid.OUT9"

    asyncio.run(go())
    return seen[0]


def test_buttons_go_under_a_file_as_meta_takes_them() -> None:
    chosen = {"open": None, "items": [{"id": "thing:place", "title": "Site location"}]}
    body = _sent(
        lambda api: api.send_interactive(
            "10001",
            TOKEN,
            to="919876543210",
            body="Here is the price list.",
            options=chosen,
            header={"kind": "document", "id": "77", "filename": "prices.pdf"},
            context="wamid.IN1",
        )
    )
    assert body["type"] == "interactive" and body["context"] == {"message_id": "wamid.IN1"}
    assert body["interactive"] == {
        "type": "button",
        "header": {"type": "document", "document": {"id": "77", "filename": "prices.pdf"}},
        "body": {"text": "Here is the price list."},
        "action": {
            "buttons": [{"type": "reply", "reply": {"id": "thing:place", "title": "Site location"}}]
        },
    }


def test_a_list_and_a_pin_go_as_meta_takes_them() -> None:
    chosen = {
        "open": "Pick a time",
        "items": [
            {"id": "say:1", "title": "Morning", "line": "9 to 12"},
            {"id": "say:2", "title": "x"},
        ],
    }
    body = _sent(
        lambda api: api.send_interactive(
            "1", TOKEN, to="919876543210", body="When?", options=chosen
        )
    )
    assert body["interactive"] == {
        "type": "list",
        "body": {"text": "When?"},
        "action": {
            "button": "Pick a time",
            "sections": [
                {
                    "rows": [
                        {"id": "say:1", "title": "Morning", "description": "9 to 12"},
                        {"id": "say:2", "title": "x"},
                    ]
                }
            ],
        },
    }
    pin = {"latitude": 18.5, "longitude": 73.8, "name": "Fictional Homes"}
    body = _sent(lambda api: api.send_location("1", TOKEN, to="919876543210", place=pin))
    assert body["type"] == "location" and body["location"] == pin


def test_a_tap_names_the_thing_and_never_reads_as_a_stop() -> None:
    assert things.tapped("thing:price_list") == "price_list"
    assert things.tapped("say:1") is None and things.tapped(None) is None
    for slot in things.KINDS:
        assert not things.says_stop(f"{things.THING}{slot}".replace("_", " "))
    assert not things.says_stop(f"thing:own_{uuid4().hex[:12]}".replace("_", " "))
