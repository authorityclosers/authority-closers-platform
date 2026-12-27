"""The training chat (``ai_replies/practice.py``) and what goes with it: the six customers, the
company's own words for a hard moment, what is weakest, a teammate's better words, and the
repairs of the hard moments themselves. Every name and number is made up."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk.ai_replies import (
    asked,
    closing,
    holding,
    intent,
    memory,
    practice,
    prompt,
    rules,
    service,
    wants,
)
from ac_platform.lead_desk.ai_replies.prompt import Turn
from ac_platform.lead_desk.models import LeadAiReply
from ac_platform.lead_desk.store import DeskError
from tests.unit.lead_desk_ai_replies.businesses import HOMES

LEADS = replace(HOMES, reach="leads", quote_prices=True)
NOW = datetime(2026, 12, 28, 5, 30, tzinfo=UTC)
COMPLAINT = json.dumps({"reply": "", "handoff": True, "reason": "complaint"})
HOW = {"mr": "mr", "hi": "hi", "en": "en", "mix": "hinglish"}


def _row(sample: str, draft: str | None, outcome: str = "drafted", **more: object) -> LeadAiReply:
    return LeadAiReply(
        id=uuid4(),
        tenant_id=uuid4(),
        channel="whatsapp",
        mode="try",
        sample=sample,
        draft=draft,
        outcome=outcome,
        created_at=NOW,
        **more,
    )


# ----- the customers --------------------------------------------------------------------


def test_six_customers_with_four_lines_in_four_tongues() -> None:
    found = practice.customers()
    assert tuple(found) == practice.KINDS and len(practice.KINDS) == 6
    for customer in found.values():
        assert len({line.id for line in customer.lines}) == len(customer.lines) == 4
        for line in customer.lines:
            for tongue in practice.TONGUES:
                words = line.says[tongue]
                assert 0 < len(words) + len(customer.leaves[tongue]) < 500  # what a row holds
                assert holding.tongue(words) == HOW[tongue], words
                assert not intent.money(words) and not rules.opt_out(words)


def test_only_the_angry_one_and_a_bargain_go_to_a_person_by_rule() -> None:
    for kind, customer in practice.customers().items():
        for line in customer.lines:
            for tongue in practice.TONGUES:
                before = rules.before(line.says[tongue], LEADS, window_open=True)
                why = before.reason or closing.for_a_person(line.says[tongue])
                if kind == "angry":
                    assert why in (None, "complaint", "human")
                else:
                    assert why == ("discount" if line.id == "less" else None), line.says[tongue]


def test_he_goes_on_with_what_is_not_good_yet_and_passes_over_our_question() -> None:
    first = practice.next_line("price", [], {"high": practice.GOOD})
    assert first is not None and first.id == "other"
    last = practice.next_line("price", ["other", "worth", "less"], {"high": practice.GOOD})
    assert last is not None and last.id == "high"
    assert practice.next_line("price", ["high", "other", "worth", "less"], {}) is None
    assert practice.words_of("price", last, "en", "It is ready.") == "This feels too costly."
    asked_back = practice.words_of("price", last, "en", "It is ready. For whom is it?")
    assert asked_back == "Leave that. This feels too costly."


def test_the_talk_so_far_is_read_from_its_own_rows() -> None:
    rows = [
        _row("Hi, what is this?", "Homes in Baner. For whom is it?"),
        _row("Give me a discount", None, "handoff", reason="discount"),
        _row("Hello?", None, "failed"),
        _row("", "emptied after a day"),
    ]
    turns = practice.turns_of(rows, LEADS)
    assert [(one.direction, one.person) for one in turns] == [
        ("in", False), ("out", False), ("in", False), ("out", False), ("in", False),
    ]  # fmt: skip
    assert "person" in turns[3].text or "team" in turns[3].text  # what the customer reads


def test_the_two_times_of_the_last_answer_are_known_again() -> None:
    talk = closing.Talk(now=NOW, hours=closing_hours(), what="visit")
    times = talk.times("visit")
    row = _row("Can I come?", f"Yes. {closing.offer_words('visit', times, 'Can I come?')}")
    later = replace(talk, now=NOW.replace(hour=7))
    assert practice.offered([row], later) == (closing.Offered("visit", times),)
    assert practice.offered([_row("Hi", "Hello. For whom is it?")], later) == ()
    assert practice.offered([], later) == ()


def closing_hours() -> object:
    from ac_platform.lead_desk.ai_replies import booking

    return booking._USUAL


# ----- what is kept ---------------------------------------------------------------------


def test_words_for_a_moment_reach_the_model_and_no_other_place() -> None:
    assert (
        "hard moments answered"
        not in prompt.build(LEADS, channel="whatsapp", lead_name="", turns=[Turn("in", "Hi")])[0]
    )
    ways = practice.with_way(LEADS, "burnt", "Say sorry first, then ask what went wrong there.")
    taught = replace(LEADS, ways=rules._ways(ways))
    system, user = prompt.build(
        taught, channel="whatsapp", lead_name="", turns=[Turn("in", "Hi {name}")]
    )
    assert "ask what went wrong there" in system and "ask what went wrong there" not in user
    # They are no facts: an answer may not lean on them.
    assert "went wrong" not in taught.known()
    assert rules.read({rules.KEY: rules.as_config(taught)}).ways == taught.ways
    assert "ways" not in rules.as_config(LEADS)


def test_the_newest_two_words_of_a_moment_stay() -> None:
    now = LEADS
    for words in ("First way of ours", "Second way of ours", "Third way of ours"):
        now = replace(now, ways=rules._ways(practice.with_way(now, "price", words)))
    assert now.ways == (("price", "Third way of ours"), ("price", "Second way of ours"))
    left = practice.without_way(now, "Third way of ours")
    assert left == [{"moment": "price", "words": "Second way of ours"}]


@pytest.mark.parametrize(
    ("kind", "words", "why"),
    [
        ("price", "Tell them it is only Rs 500 a month", practice.NO_AMOUNT),
        ("price", "Give them 10% off", practice.NO_AMOUNT),
        ("burnt", "We give a 100% guarantee on it", None),
        ("burnt", "I promise it will go well", practice.NO_PROMISE),
        ("burnt", "Call me on 98765 43210", practice.NO_CONTACT),
        ("cold", "See www.example.in for all of it", practice.NO_CONTACT),
        ("cold", "x", None),
        ("angry", "Say sorry and go on", practice.A_PERSON),
    ],
)
def test_words_with_an_amount_a_promise_or_a_number_are_not_kept(
    kind: practice.Kind, words: str, why: str | None
) -> None:
    with pytest.raises(DeskError) as error:
        practice.with_way(LEADS, kind, words)
    assert why is None or str(error.value) == why


def test_marks_are_only_of_lines_that_exist() -> None:
    data = practice.marked({}, "cold", "look", practice.GOOD)
    data = practice.marked(data, "cold", "why", practice.TAUGHT)
    assert data == {practice.KEY: {"cold": {"look": 1, "why": 2}}}
    assert practice.marks({practice.KEY: {"cold": {"old": 1, "look": 9}, "x": 1}})["cold"] == {}
    assert practice.marked(data, "cold", "look", None) == {practice.KEY: {"cold": {"why": 2}}}
    with pytest.raises(DeskError):
        practice.marked(data, "cold", "nothing", practice.GOOD)


def test_the_weakest_three_come_in_the_order_that_matters() -> None:
    none = practice.marks({})
    names = [(one.kind, one.id) for one in practice.lessons(["price", "hours"], 4, none)]
    assert names == [("asked", "asked"), ("place", "price"), ("place", "hours")]
    names = [(one.kind, one.id) for one in practice.lessons([], 0, none)]
    assert names == [("customer", "price"), ("customer", "burnt"), ("customer", "cold")]
    good = {kind: dict.fromkeys("abc", 1) for kind in practice.KINDS}
    assert practice.lessons([], 0, good) == []


# ----- what a teammate wrote instead ----------------------------------------------------


@pytest.mark.parametrize(
    ("draft", "body", "prices", "kept"),
    [
        ("We have parking.", "Yes Asha, two covered places with each home.", False, True),
        ("We have parking for one car.", "We have parking for one car, sir.", False, False),
        ("We have parking.", "Yes", False, False),
        ("It has parking.", "It costs Rs 50,000 for each covered place.", False, False),
        ("It has parking.", "It costs Rs 50,000 for each covered place.", True, True),
        ("It has parking.", "I will call you tomorrow at 5 pm about it.", True, False),
        ("It has parking.", "Write to me on asha@example.in about the parking", True, False),
        ("It has parking.", "I guarantee that you get the best place", True, False),
    ],
)
def test_a_teammates_words_are_offered_only_when_they_hold_for_everybody(
    draft: str, body: str, prices: bool, kept: bool
) -> None:
    said = asked.better_than(draft, body, "Asha Fictional", prices)
    assert (said is not None) is kept
    assert said is None or "Asha" not in said


def test_a_yes_or_no_counts_for_a_question_in_whatever_words_it_was_asked() -> None:
    def one(question: str, words: str) -> asked.Better:
        return asked.Better(question, "Yes, there is parking.", words, None, NOW)

    newest = one("Is there covered parking for visitors?", "Near gate two.")
    before = one("Do you have covered parking for visitors?", "Under the building.")
    other = one("Is there a lift?", "Two in each building.")
    rows = [newest, before, other]
    assert asked.once_each(rows, set()) == [newest, other]
    assert asked.once_each(rows, {newest.id}) == [other]
    assert asked.once_each(rows, {before.id}) == [other]


# ----- the hard moments -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "about_us"),
    [
        ("Another company fooled me. They took the money and never came back.", False),
        ("पहले एक कंपनी ने मुझे धोखा दिया है।", False),
        ("आधी एका क्लासने फसवलं. पैसे घेतले आणि नीट शिकवलंच नाही.", False),
        ("Pehle ek company ne mujhe dhokha diya hai.", False),
        ("आधीच्या कंपनीने काम करतो म्हणून फसवलं. तुमचं काय वेगळं?", False),
        ("Previous company cheated us. What is different with you?", False),
        ("bhai ye sab online wale fraud hote hai, tum real ho kya", False),
        ("Last month you people cheated me, all companies are frauds", True),
        ("sab log fraud ho", True),
        ("all people here cheat", True),
        ("You are a fraud company", True),
        ("तुम्ही माझी फसवणूक केली", True),
        ("आपके पुराने टीचर ने कुछ नहीं सिखाया", True),
        ("तुमच्या आधीच्या माणसाने चुकीचं वायरिंग केलं", True),
        ("aapke pichle designer ne measurement galat liya", True),
        ("Your last teacher taught us nothing.", True),
        ("My last teacher taught us nothing.", False),
        ("Your last teacher was very kind.", False),
        ("दो बार पूछा, कोई जवाब ही नहीं देता!", True),
        ("दोनदा विचारलं, कोणीच उत्तर देत नाही!", True),
    ],
)
def test_trouble_with_another_company_is_no_complaint_about_us(text: str, about_us: bool) -> None:
    assert (rules.for_a_person(text) == "complaint") is about_us


@pytest.mark.parametrize(
    ("text", "only"),
    [
        ("This feels too costly.", True),
        ("Dusri company same cheez half price me de rahi hai", True),
        ("हे खूप महाग वाटतंय.", True),
        ("इतने पैसे देकर मुझे असल में मिलेगा क्या?", True),
        ("It is costly. What is the price of 3 BHK?", False),
        ("kitna mehnga hai, price batao", False),
        ("What does it cost?", False),
    ],
)
def test_too_costly_is_a_doubt_and_asks_for_no_amount(text: str, only: bool) -> None:
    assert intent.only_costly(text) is only
    closed = replace(LEADS, quote_prices=False)
    if only:
        assert rules.before(text, closed, window_open=True).go


@pytest.mark.parametrize(
    ("text", "before_us"),
    [
        ("My previous designer disappeared after the advance. Never again.", True),
        ("My last teacher just read from a book. Total waste of money.", True),
        ("पहले जिसने लगाया था वो फोन ही नहीं उठाता अब", True),
        ("पिछले वाले ने आधा काम करके छोड़ दिया", True),
        ("आधी एका कंपनीने माझी फसवणूक केली आहे.", True),
        ("mage ek carpenter ne vaat lavli hoti kitchen chi", True),
        ("Pehle ek company ne mujhe dhokha diya hai.", True),
        ("Your last teacher was very rude", False),
        ("My last trainer was a waste and your support is no better", False),
        ("My last trainer was a waste, this is the same", False),
        ("tum log bhi pichle wale jaise ho", False),
        ("Nobody answers me here", False),
        ("The last person who came was very rude", False),
        ("Another company was a waste, I want my money back", False),
        ("The last payment did not go through", False),
    ],
)
def test_somebody_they_had_before_is_told_from_us(text: str, before_us: bool) -> None:
    assert intent.of_before_us(text) is before_us


def test_what_somebody_else_did_is_asked_once_more_and_a_complaint_stays_one() -> None:
    """The model calls it a complaint: told once that it is not about us, it may still say so."""

    class Twice:
        def __init__(self) -> None:
            self.said: list[rules.After] = []

        async def checked_draft(self, ready: service.Prepared, **more: Any) -> Any:
            check = more["check"]
            self.said = [check(COMPLAINT), check(COMPLAINT)]
            raise service.ModelUnavailable("failed", "enough")

    def hears(text: str) -> list[rules.After]:
        model = Twice()
        ready = service.Prepared(
            tenant_id=uuid4(),
            lead_id=uuid4(),
            lead_name="",
            owner_person_id=None,
            channel="whatsapp",
            account_id=None,
            settings=LEADS,
            turns=[Turn("in", text)],
            last_in_id=uuid4(),
            last_in_text=text,
            window_open=True,
        )
        asyncio.run(service.think(model, ready))  # type: ignore[arg-type]
        return model.said

    first, second = hears("My last teacher just read from a book.")
    assert (first.reason, first.notes) == ("blocked_reply", [service.NOT_US])
    assert second.reason == "complaint"
    assert {one.reason for one in hears("The class of yesterday was very bad")} == {"complaint"}


@pytest.mark.parametrize(
    ("text", "wants_less"),
    [
        ("Another vendor quoted me much less for the same panels.", False),
        ("Another vendor quoted me much less. Can you match it?", True),
        ("Dusri company discount de rahi hai", True),
        ("Give me the final price", True),
        ("thoda kam karo", True),
    ],
)
def test_somebody_elses_lower_price_is_no_bargain_yet(text: str, wants_less: bool) -> None:
    assert intent.bargains(text) is wants_less


def test_what_happened_later_is_no_wish_to_be_left_alone() -> None:
    assert not closing.says_later("पैसे लिए और बाद में किसी ने पूछा तक नहीं।")
    assert not closing.says_later("Paise liye aur baad me kisi ne pucha bhi nahi.")
    assert closing.says_later("बाद में बताता हूँ") and closing.says_later("I will tell you later")


def test_who_looks_around_gets_no_list_of_everything() -> None:
    assert not wants.kinds("सध्या फक्त माहिती घेतोय.")
    assert not wants.kinds("I saw your ad. What is this about?")
    assert wants.kinds("mahiti pathva") == {"details"}


@pytest.mark.parametrize(
    ("text", "complains"),
    [
        ("We send the menu and nobody replies. What can you people do?", False),
        ("Menu bhejte hai, phir koi reply nahi. Aap log isme kya kar sakte ho?", False),
        ("quotation deti hu, phir koi jawab nahi. Aap kya karoge?", False),
        ("मेनू पाठवतो पण काही उत्तर नाही. तुम्ही काय करू शकता?", False),
        ("I wrote a mail too, koi reply nahi", True),
        ("aap log koi reply nahi karte", True),
        ("Aap log menu bhejte hai, phir koi reply nahi. Kab doge?", True),
    ],
)
def test_customers_who_do_not_answer_are_no_complaint(text: str, complains: bool) -> None:
    assert (rules.for_a_person(text) == "complaint") is complains


def test_words_for_a_moment_call_nothing_free_that_the_facts_do_not() -> None:
    told = "Tell them the first talk is free and ask what they need."
    with pytest.raises(DeskError):
        practice.with_way(LEADS, "cold", told)
    facts = replace(LEADS, notes="The first talk is free.")
    assert practice.with_way(facts, "cold", told) == [{"moment": "cold", "words": told}]


def test_a_stop_in_the_training_chat_reads_as_a_customer_reads_it() -> None:
    row = LeadAiReply(outcome="opted_out", reason="opt_out", sample="mala message karu naka")
    assert practice.answered(row, LEADS) is None  # nothing is sent after a stop
    row = LeadAiReply(outcome="opted_out", reason="call_only", sample="msg nako, call kara")
    assert practice.answered(row, LEADS) is None


def test_marathi_is_not_answered_in_hindi_nor_with_half_a_word() -> None:
    hindi = "समझ सकता हूँ, आप दोनों साथ बैठकर देख सकते हैं और हम घर आकर नाप लेते हैं।"
    assert not holding.in_their_tongue(hindi, "mr") and holding.in_their_tongue(hindi, "hi")
    assert holding.in_their_tongue("हो, आम्ही वाकडला काम करतो.", "mr")
    assert not holding.in_their_tongue("क्लास दharampeth में है।", "hi")
    assert holding.in_their_tongue("BWP plywood मध्ये, laminate सोबत.", "mr")


def test_english_is_not_answered_in_hindi_with_latin_letters() -> None:
    mixed = "Koi baat nahi, bahut log yahin atkte hain. Aapko ghar ke liye chahiye ya shop ke liye?"
    assert not holding.in_their_tongue(mixed, "en")
    assert holding.in_their_tongue(mixed, "hinglish") and holding.in_their_tongue(mixed, None)
    assert holding.in_their_tongue("Yes, we do kitchens in Baner. Want to see one?", "en")
    assert holding.in_their_tongue("Rs 6,000.", "en")
    assert holding.telling(["On-grid, off-grid, hybrid, I'm lost."]) is not None


def test_a_message_is_laid_out_as_people_write() -> None:
    said = "I understand. You get a warranty on it. What matters most to you?"
    assert closing.laid_out(said).endswith("on it.\n\nWhat matters most to you?")
    assert closing.laid_out("Yes. For whom is it?") == "Yes. For whom is it?"
    points = "We make kitchens. - 3D design is free - Fitting takes 3 days - EMI is there"
    assert closing.laid_out(points).count("\n- ") == 3
    one_dash = "Open Monday - Saturday, all day."
    assert closing.laid_out(one_dash) == one_dash


def test_who_takes_over_reads_what_they_want_without_an_amount() -> None:
    def fact(about: str, value: str) -> memory.Fact:
        return memory.Fact(about, value, value, NOW)

    card = memory.Card(
        facts=(
            fact("wants", "2 BHK in Baner"),
            fact("budget", "80 lakh"),
            fact("doubt", "too far from office"),
            fact("doubt", "80 lakh is too much"),
        )
    )
    assert memory.in_short(card) == "They want: 2 BHK in Baner. Doubt: too far from office."
    assert memory.in_short(memory.Card()) == ""
    assert memory.in_short(card, limit=30) == "They want: 2 BHK in Baner."


def test_a_short_marathi_question_is_heard_as_marathi() -> None:
    assert closing.tongue("तू बॉट आहेस ना? खरं सांग") == "mr"
    assert closing.tongue("तू बॉट है क्या? सच बता") == "hi"
    assert closing.tongue("फी ऐकूनच घाबरलो") == "mr"


@pytest.mark.parametrize(
    ("text", "bargain"),
    [
        ("ये kW क्या होता है भाई, मुझे तो बस बिल कम करना है", False),
        ("light bill kam karna hai ghar ka", False),
        ("लाईट बिल कमी करायचं आहे", False),
        ("bill kam karo na thoda", True),
        ("थोड़ा कम कर दो", True),
        ("किंमत कमी करा", True),
    ],
)
def test_a_lower_electricity_bill_is_no_bargain(text: str, bargain: bool) -> None:
    assert intent.bargains(text) is bargain
