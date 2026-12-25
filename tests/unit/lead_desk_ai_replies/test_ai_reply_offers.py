"""What the AI puts forward beside its words: only what is ready on the shelf, by id."""

import asyncio
import json
from typing import Any
from uuid import UUID

import pytest

from ac_platform.lead_desk.ai_replies import intent, offers, prompt, rules, service
from ac_platform.lead_desk.models import LeadAiReply, LeadWhatsAppMedia
from ac_platform.lead_desk.whatsapp import things
from tests.unit.lead_desk_ai_replies.businesses import HOMES, Case
from tests.unit.lead_desk_ai_replies.test_ai_reply_think import ScriptedModel, _now, ready

FILE = UUID(int=7)
# It asks for nothing, so a question of ours may follow.
TOLD = "We are a family of four."


def shelf(*kept: dict[str, Any]) -> things.Shelf:
    media = LeadWhatsAppMedia(id=FILE, kind="document", filename="a.pdf", size_bytes=1)
    default = (
        {"id": "brochure", "media_id": str(FILE)},
        {"id": "website", "url": "https://homes.example"},
        {"id": "pay", "text": "Pay at the office."},
    )
    return things.build({things.KEY: list(kept or default)}, {FILE: media}, {})


def asked(message: str = "Do you have a brochure?", **more: Any) -> service.Prepared:
    one = ready(Case(HOMES, message, "reply"))
    one.shelf = shelf()
    for name, value in more.items():
        setattr(one, name, value)
    return one


def think(answer: dict[str, Any], one: service.Prepared) -> tuple[service.Outcome, ScriptedModel]:
    model = ScriptedModel({"handoff": False, "reason": "ok", **answer})
    return asyncio.run(service.think(model, one)), model


def test_the_model_reads_names_and_ids_and_never_what_is_in_them() -> None:
    system, user = prompt.build(
        HOMES, channel="whatsapp", lead_name="Asha", turns=[], shelf=shelf(), by_person=True
    )
    assert '- brochure: "Brochure"' in system and '- website: "Website"' in system
    assert '"send"' in system and '"buttons"' in system
    for never in ("homes.example", "a.pdf", "Pay at the office", "How to pay", "- pay"):
        assert never not in system + user


def test_with_nothing_ready_the_model_is_told_nothing_new() -> None:
    before = prompt.build(HOMES, channel="whatsapp", lead_name="Asha", turns=[])
    empty = prompt.build(
        HOMES, channel="whatsapp", lead_name="Asha", turns=[], shelf=things.build({}, {}, {})
    )
    assert before == empty
    assert '"buttons"' not in before[0] and '{"reply": "<your reply>", "handoff"' in before[0]


def test_the_draft_the_thing_and_the_buttons_come_in_one_answer() -> None:
    result, model = think(
        {
            "reply": "Yes, here is our brochure.",
            "send": "brochure",
            "buttons": ["website", "call", "brochure", "nope", "pay", "website"],
        },
        asked(),
    )
    assert result.outcome == "drafted" and len(model.asked) == 1
    assert result.offer == offers.Offer("brochure", ("website", "call"))
    row = service.audit(asked(), result, mode="suggest", now=_now())
    assert row.sample == json.dumps({"thing": "brochure", "buttons": ["website", "call"]})
    assert offers.load(row.sample) == result.offer


@pytest.mark.parametrize("send", ["price_list", "pay", "https://homes.example/a.pdf"])
def test_a_draft_that_promises_what_is_not_ready_is_not_used(send: str) -> None:
    result, _ = think({"reply": "Here it is.", "send": send}, asked())
    assert (result.outcome, result.reason) == ("handoff", "blocked_reply")


@pytest.mark.parametrize("send", ["", " none ", "None", "null", "empty", None, 5, ["website"]])
def test_no_thing_is_said_in_many_ways_and_the_draft_stays(send: Any) -> None:
    result, _ = think({"reply": "Yes, every day.", "send": send}, asked())
    assert (result.outcome, result.draft) == ("drafted", "Yes, every day.")
    assert result.offer == offers.Offer()


@pytest.mark.parametrize("odd", [{"id": "website"}, ["website"], None, 7])
def test_a_button_that_is_no_id_is_left_out(odd: Any) -> None:
    result, _ = think({"reply": "Yes, every day.", "buttons": [odd, "website"]}, asked())
    assert result.outcome == "drafted" and result.offer == offers.Offer(None, ("website",))


def test_a_page_that_shows_words_only_gets_its_draft_whatever_the_model_adds() -> None:
    answer = {"reply": "Yes, every day.", "send": "website", "buttons": ["call"]}
    result, _ = think(answer, asked(shelf=None))
    assert (result.outcome, result.draft) == ("drafted", "Yes, every day.")
    assert result.offer == offers.Offer()


def test_an_answer_that_goes_by_itself_carries_what_they_asked_for_and_no_buttons() -> None:
    result, model = think(
        {"reply": "Yes, we have one.", "send": "brochure", "buttons": ["website"]},
        asked(auto=True),
    )
    assert result.outcome == "drafted" and result.offer == offers.Offer("brochure")
    assert "- brochure" in model.asked[0][0] and '"buttons"' not in model.asked[0][0]
    row = service.audit(asked(auto=True), result, mode="auto", now=_now())
    assert offers.load(row.sample) == offers.Offer("brochure")


def test_an_older_answer_without_the_new_parts_reads_as_before() -> None:
    result, _ = think({"reply": "Yes, every day."}, asked())
    assert result.outcome == "drafted" and result.offer == offers.Offer()
    assert service.audit(asked(), result, mode="suggest", now=_now()).sample is None


def test_a_tap_that_asks_for_a_thing_needs_no_model() -> None:
    result, model = think({"reply": "x"}, asked("Brochure", tapped="brochure"))
    assert model.asked == [] and result.completion is None
    assert (result.outcome, result.draft) == ("drafted", "Here is the brochure.")
    assert result.offer == offers.Offer("brochure")
    # A stop is a stop, whatever it was typed on.
    stop, _ = think({"reply": "x"}, asked("STOP", tapped="brochure"))
    assert stop.outcome == "opted_out"
    # Put away since: the message is read like any other.
    gone, model = think({"reply": "Yes."}, asked("Brochure please", tapped="price_list"))
    assert len(model.asked) == 1 and gone.outcome == "drafted"


def test_a_row_of_try_it_keeps_its_own_sample() -> None:
    row = LeadAiReply(mode="try", sample="Is it open on Sunday?")
    result = service.Outcome("drafted", draft="Yes.", offer=offers.Offer("brochure"))
    service.apply(row, asked(), result, now=_now())
    assert row.sample == "Is it open on Sunday?"
    row = LeadAiReply(mode="suggest", sample="{}")
    service.apply(row, asked(), result, now=_now())
    assert offers.load(row.sample) == offers.Offer("brochure")


def test_what_was_put_away_since_takes_the_words_with_it() -> None:
    offer = offers.Offer("brochure", ("website", "call"))
    now = offers.shown(offer, shelf(), "ब्रोशर पाठवा")
    assert now is not None and now.thing is not None and now.thing.id == "brochure"
    assert [(one.thing, one.title) for one in now.buttons] == [
        ("website", "Website"),
        (None, "मला कॉल करा"),
    ]
    off = shelf({"id": "brochure", "media_id": str(FILE), "off": True})
    assert offers.shown(offer, off, "Hi") is None
    fewer = offers.shown(offers.Offer(None, ("website", "call")), off, "Hi")
    assert fewer is not None and [one.title for one in fewer.buttons] == ["Call me"]
    assert offers.shown(offer, None, "Hi") is None


def test_the_call_button_is_heard_as_a_wish_for_a_call() -> None:
    for words in offers.CALL_WORDS.values():
        assert things.letters(words) <= things.NAME_LIMIT
        assert intent.wants_call(words), words
        assert not rules.opt_out(words) and not rules.not_interested(words)


@pytest.mark.parametrize("kept", [None, "", "{", "[]", '"x"', '{"thing": 3, "buttons": "x"}'])
def test_unreadable_ids_are_none(kept: str | None) -> None:
    assert offers.load(kept) == offers.Offer()


@pytest.mark.parametrize(
    "reply",
    [
        "It reads Marathi calls. Shall we start the trial?",
        "Would you like to know more? 😊",
        "Kya hum trial shuru karein?",
        "Aap demo dekhna chahenge?",
        "ट्रायल सुरू करूया का?",
    ],
)
def test_a_yes_or_no_question_gets_a_yes_to_tap(reply: str) -> None:
    result, _ = think({"reply": reply, "buttons": ["website", "call", "brochure"]}, asked(TOLD))
    assert result.offer == offers.Offer(None, ("yes", "website", "call"))
    kept = offers.load(service.audit(asked(), result, mode="suggest", now=_now()).sample)
    for said, word in (("Hi", "Yes"), ("ट्रायल आहे का?", "हो"), ("ट्रायल है क्या?", "हाँ")):
        seen = offers.shown(kept, shelf(), said)
        assert seen is not None and [one.title for one in seen.buttons][0] == word
        assert seen.buttons[0].thing is None


@pytest.mark.parametrize(
    "reply",
    [
        "Morning or evening?",
        "Which day suits you?",
        "Kya time suit karega?",
        "Subah ya shaam?",
        "Are you free on a weekday/weekend?",
        "Could you tell us your city?",
        "Do you have any other questions?",
        "कोणत्या वेळी कॉल करू का?",
        "Shall we start? Tell us.",
        "Yes, every day.",
    ],
)
def test_any_other_ending_gets_none(reply: str) -> None:
    result, _ = think({"reply": reply, "buttons": ["website"]}, asked(TOLD))
    assert result.offer == offers.Offer(None, ("website",))


def test_a_yes_goes_only_where_buttons_go() -> None:
    reply = {"reply": "Shall we start the trial?"}
    for one in (asked(TOLD, shelf=None), asked(TOLD, shelf=things.build({}, {}, {}))):
        assert think(reply, one)[0].offer == offers.Offer()
    assert think(reply, asked(TOLD, auto=True))[0].offer is None


def test_the_yes_that_comes_back_is_an_answer_to_read() -> None:
    for words in offers.YES_WORDS.values():
        assert things.letters(words) <= things.NAME_LIMIT
        assert intent.acknowledges(words) is None and not rules.opt_out(words)
        assert rules.for_a_person(words) is None and not rules.not_interested(words)
