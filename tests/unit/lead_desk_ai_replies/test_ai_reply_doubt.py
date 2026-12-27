"""Where the AI leads: a stop only the model reads is read twice and closes nothing, their own
rates and films are not taken for ours, and no answer is longer than people read."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from decimal import Decimal
from typing import Any

import pytest

from ac_platform.lead_desk.ai_replies import closing, holding, intent, price, prompt, service, stops
from ac_platform.lead_desk.ai_replies import wants as asked_for
from tests.unit.lead_desk_ai_replies.test_ai_reply_closing import ADVISERS, MONDAY, SOLAR, Chat
from tests.unit.lead_desk_ai_replies.test_ai_reply_said_once import TALKS

ORDINARY = "Dabba kal se band karna, hum gaon ja rahe hai"


class TwoReadings:
    """Asked at most twice, as ``registry.ProviderModel.checked_draft`` does it."""

    def __init__(self, *answers: dict[str, Any]) -> None:
        self.answers = [{"handoff": False, "reason": "ok", "reply": "", **one} for one in answers]
        self.notes: list[list[str]] = []

    async def checked_draft(self, ready: Any, *, system: str, user: str, check: Any) -> Any:
        for answer in self.answers:
            said = service.Completion(json.dumps(answer), "fake", "small", 1, 1, Decimal("0.01"))
            checked = check(said.text)
            self.notes.append(list(checked.notes))
            if checked.reason != "blocked_reply":
                break
        return said, checked


def _think(ready: service.Prepared, *answers: dict[str, Any]) -> service.Outcome:
    return asyncio.run(service.think(TwoReadings(*answers), ready))  # type: ignore[arg-type]


def _ready(said: str, **more: Any) -> service.Prepared:
    chat = Chat(replace(ADVISERS, **more), "call", "agency", now=MONDAY)
    chat.turns = [
        prompt.Turn("in", "Hello"),
        prompt.Turn("out", "Hello, how can we help you?"),
        prompt.Turn("in", said),
    ]
    return chat.ready()


STOP = {"handoff": True, "reason": "stop"}


def test_a_stop_the_model_reads_twice_rests_what_is_automatic() -> None:
    out = _think(_ready("Bas ho gaya ab, itna sab nahi"), STOP, STOP)
    assert (out.outcome, out.reason, out.draft) == ("handoff", "may_stop", None) and out.rests
    only = {"handoff": True, "reason": "call_only"}
    out = _think(_ready("Bas ho gaya ab, itna sab nahi, phone thik"), only, only)
    assert (out.outcome, out.reason, out.rests) == ("handoff", "call_only", True)


def test_without_a_second_reading_a_person_reads_it() -> None:
    out = _think(_ready("Bas ho gaya ab, itna sab nahi"), STOP)
    assert (out.outcome, out.reason, out.rests) == ("handoff", "may_stop", True)


def test_two_readings_that_differ_are_a_kind_answer_and_one_question_once() -> None:
    kind = {"reply": "Theek hai, gaon ja ke aaiye. Aap kya bechte hain?"}
    ready = _ready(ORDINARY)
    out = _think(ready, STOP, kind)
    asks = holding.keep_writing("hinglish")
    assert out.outcome == "drafted" and out.draft and out.draft.endswith(asks)
    assert out.draft.count("?") == 1 and out.step is None
    # Once in a chat.
    ready = _ready(ORDINARY)
    ready.turns[1:1] = [prompt.Turn("out", f"Theek hai.\n\n{asks}"), prompt.Turn("in", "haan ji")]
    again = _think(ready, STOP, kind)
    assert again.outcome == "drafted" and asks not in (again.draft or "")


@pytest.mark.parametrize(("said", "ends"), [("nahi", True), ("no", True), ("haan ji", False)])
def test_a_plain_no_to_that_question_is_a_stop(said: str, ends: bool) -> None:
    ready = _ready(said)
    ready.turns[1] = prompt.Turn("out", f"Theek hai.\n\n{holding.keep_writing('hinglish')}")
    out = service.decide(ready)
    assert (out is not None and out.outcome == "opted_out") is ends


def test_where_a_person_reads_it_first_one_reading_ends_no_chat() -> None:
    ready = _ready("Bas ho gaya ab, itna sab nahi")
    ready.auto = False
    out = _think(ready, STOP, {"reply": "Theek hai."})
    assert (out.outcome, out.reason, out.rests) == ("handoff", "may_stop", True)


@pytest.mark.parametrize(
    "said",
    [
        "tumcha msg open hot nahi, parat pathva na",
        "offers pathvan thambvu naka ha, aai roz baghte",
        "it does not open, send it again please",
        "majhya patients la msg nako astat, tumchi system kashi chalte?",
        "amchya kamgarana site var msg pathvu naka asa sangitlay, mala kalva",
    ],
)
def test_who_wants_more_of_it_never_stops_us(said: str) -> None:
    assert stops.goes_on(intent.clauses(said)) and not intent.stop(said)
    out = _think(_ready(said), STOP, STOP)
    assert out.outcome != "opted_out"


@pytest.mark.parametrize(
    "said",
    [
        "आपके मैसेज आना बंद हो गए हैं, क्या हुआ?",
        "message yene band zalay, kay zala",
        "your messages stopped, what did happen",
    ],
)
def test_messages_that_stopped_coming_are_no_stop(said: str) -> None:
    assert not intent.stop(said) and not intent.call_only(said)


@pytest.mark.parametrize(
    "said",
    [
        "Enough with the photos. Every day. Quit it.",
        "phone sarkha vajto, thambva he sagla",
        "ye camp wale forward mujhe nahi chahiye ji",
        "ab kuch nahi chahiye, na message na offer",
        "how often must I tell you?? no more messages from your shop",
        "kiti vela sangu, msg karu naka!!",
        "kitni baar bolu, message mat karo",
        "mereko offer wala kuch nai mangta",
        "मेरे को ये रिमाइंडर कुछ नई मंगता",
    ],
)
def test_a_plain_stop_without_the_word_message(said: str) -> None:
    assert intent.stop(said)


@pytest.mark.parametrize(
    "said",
    [
        "ye number kisi ko forward mat karna",
        "abhi kuch nahi chahiye, baad me batata hu",
        "how do I stop it?",
        "machine thambva, garam zali",
        "mera gas wala sms band hai, chalu kaise hoga?",
        "how many times do you call, and can you tell me the timing?",
        "kiti vela call karta tumhi, sanga na",
    ],
)
def test_and_what_only_looks_like_one(said: str) -> None:
    assert not intent.stop(said)


def test_a_wish_to_be_phoned_says_nothing_against_messages() -> None:
    assert not stops.against(intent.clauses("plz call me abt the bathroom tiles, urgent hai"))
    for said in ("just call me", "chat nahi, phone karo", "no more texts, call me"):
        assert stops.against(intent.clauses(said)), said


def test_we_wont_write_to_their_tenants_is_no_stop_of_theirs() -> None:
    said = "mere kirayedar bolte hai unko msg mat karo, aap sirf mujhe bhejna"
    fine = {"reply": "Theek hai, hum unko message nahi karenge. Aapko likhenge."}
    out = _think(_ready(said), fine, fine)
    assert out.outcome != "opted_out"


def test_the_question_alone_counts_as_asked() -> None:
    for how in ("en", "hi", "mr", "hinglish", "minglish"):
        asks = holding.keep_writing(how)
        assert holding.asked_to_keep_writing(asks[: asks.index("?") + 1]), how
        assert not holding.asked_to_keep_writing(asks[asks.index("?") + 1 :]), how


# ----- theirs, not ours ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "said",
    [
        "Architects ask for the catalogue and then vanish",
        "hotelwale rate mangte hain phir gayab",
        "Builders bolte hain video bhej do, aur phir koi jawab nahi",
        "Societies compare my quotation with others",
        "Engineers want a free demo from us every time",
        "गाडीवाले रेट विचारतात आणि जातात",
        "सोसायटीवाले आमचं कोटेशन घेतात आणि दुसऱ्याला दाखवतात, यावर काय करणार?",
    ],
)
def test_what_others_want_of_them_is_not_wanted_of_us(said: str) -> None:
    assert not price.asks(said) and not asked_for.kinds(said)


@pytest.mark.parametrize(
    ("said", "costs", "kinds"),
    [
        ("fees kitni lete hain", True, set()),
        ("builders video mangte hain. aapka price kya hai?", True, set()),
        ("customers puchte hain, aapka catalogue bhejo", False, {"brochure"}),
        ("what will be my price for 5 people", True, set()),
        ("video bhej do", False, {"video"}),
    ],
)
def test_what_they_want_of_us_still_is(said: str, costs: bool, kinds: set[str]) -> None:
    assert price.asks(said) is costs and asked_for.kinds(said) == kinds


def test_our_price_is_no_answer_to_their_own_quotation() -> None:
    said = "Societies take our quotation and show it to a cheaper contractor. What to do?"
    ours = "The exact price isn't written here. Ask them which part the other one left out."
    out = _think(_ready(said), {"reply": ours}, {"reply": ours})
    assert out.draft and "exact price" not in out.draft and "left out" in out.draft
    trial = "Our free trial runs 15 days. Ring each bride the day after her trial."
    brides = "Brides take a trial with us and never book. What to do?"
    out = _think(_ready(brides), {"reply": trial}, {"reply": trial})
    assert out.draft and "15 days" not in out.draft and "each bride" in out.draft


def test_a_question_that_waits_behind_a_second_message_is_named() -> None:
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    chat.turns = [prompt.Turn("in", "Do you come to Satara?")]
    chat.says("I have 6 men", reply="Yes, we do.")
    assert "answer it first" in chat.asked[-1][1]


# ----- length --------------------------------------------------------------------------------

LONG = (
    "We advise small companies on sales. "
    + "We meet you once a week and look at how your calls went in that week. " * 3
    + "Each person on your team gets one thing to try. We also write that down for you. "
    + "Who makes the calls today?"
)


def test_no_answer_is_longer_than_people_read() -> None:
    assert len(LONG) > service.LONGEST
    out = _think(_ready("What would you do for my shop"), {"reply": LONG})
    assert out.draft and len(out.draft) <= service.LONGEST
    assert out.draft.startswith("We advise") and out.draft.endswith("today?")
    # Who asks for details gets them.
    assert len(_think(_ready("Send me the details"), {"reply": LONG[:-27]}).draft or "") > 300
    # The offer stays whole.
    out = _think(_ready("Ok, what next"), {"reply": LONG, "step": "offer"})
    assert out.draft and len(out.draft) <= service.LONGEST and closing.is_offer(out.draft)


def test_a_line_for_them_to_say_goes_before_it_gets_too_long() -> None:
    line = (
        'Try this at the end of the visit: "' + "So when shall we fix the day, sir, " * 6 + 'ok?" '
    )
    reply = "It often gets lost after the visit. " + line + "It costs you nothing at all to ask."
    out = _think(_ready("Ok, what next"), {"reply": reply, "step": "offer"})
    assert out.draft and len(out.draft) <= service.LONGEST and closing.is_offer(out.draft)
    assert "fix the day" not in out.draft and out.draft.startswith("It often")


def test_a_line_to_say_that_asks_is_the_one_question() -> None:
    reply = 'Try this line: "Which part worries you most, sir?" Who calls them today?'
    out = _think(_ready("They go quiet after the quote. What should I say"), {"reply": reply})
    assert out.draft and out.draft.count("?") == 1 and "worries" in out.draft


@pytest.mark.parametrize(
    "said",
    [
        "ग्राहक ड्रॉइंग आणि रेट घेऊन सुताराकडे जातो. हे थांबवण्यासाठी तुम्ही काय करणार?",
        "लोक आमचं डिझाईन आणि रेट घेऊन सुताराला दाखवतात. तुमचं वेगळं काय?",
        "customer design aur rate leke carpenter ke paas jata hai, iska kya karoge?",
        "clients drawing aani rate gheun dusrikade jatat, tumhi kay karal?",
    ],
)
def test_a_list_with_and_stays_with_those_who_carry_it(said: str) -> None:
    assert not intent.asks_price(said)


@pytest.mark.parametrize(
    "said",
    [
        "customers bahut hai aur aapka rate kitna hai?",
        "ग्राहक खूप आहेत आणि तुमची फी किती?",
        "customer aate nahi aur fees kitni hai?",
    ],
)
def test_and_our_price_behind_an_and_is_still_asked(said: str) -> None:
    assert intent.asks_price(said)


@pytest.mark.parametrize(
    "said",
    [
        "catalogue pathavnyacha nahi, pathavlyavar customer gappa hotat",
        "brochure bhejne ki baat nahi hai, log dekh ke chup ho jate hain",
        "कॅटलॉग पाठवण्याचा प्रश्न नाही, नंतर कोणी बोलत नाही",
    ],
)
def test_it_is_not_about_sending(said: str) -> None:
    assert not asked_for.kinds(said)


# ----- a no to calls ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "said",
    [
        "Mala call nako, message var sagla pathva. Batch kadhi aahe?",
        "please don't call, message only. When does the batch start?",
        "call mat karo, yahi batao. Batch kab hai?",
        "फोन करू नका, इथेच सांगा. बॅच कधी आहे?",
    ],
)
def test_after_a_no_to_calls_none_is_offered_until_they_ask_for_one(said: str) -> None:
    chat = Chat(ADVISERS, "call", "agency", now=MONDAY)
    first = chat.says(said, reply="Every week a new batch starts.", step="offer")
    assert first.outcome == "drafted" and first.step is None
    assert prompt.NO_CALLS in chat.asked[-1][1]
    later = chat.says("ok, and what is taught?", reply="How to sell on the phone.", step="offer")
    assert later.step is None and not closing.is_offer(later.draft)
    assert prompt.NO_CALLS in chat.asked[-1][1]
    wish = chat.says("Fine, let's talk", reply="Good.", step="offer")
    assert wish.step is not None and wish.step.what == "call"
    assert prompt.NO_CALLS not in chat.asked[-1][1]


@pytest.mark.parametrize(
    ("said", "fits_it", "ours"),
    [
        ("no calls please. We are ten, is that ok?", "Ten is fine.", "Shall we call you tomorrow?"),
        ("no calls please. We are ten, is that ok?", "Ten is fine.", "Would a short call help?"),
        (
            "call mat karo, hum das log hai, chalega?",
            "Haan ji, chalega.",
            "Kya hum aapko kal call karein?",
        ),
        (
            "call nako, aamhi daha lok aahot, chalel ka?",
            "Ho, chalel.",
            "Tumhala udya phone karu ka?",
        ),
        ("कॉल मत करना, हम दस लोग हैं, चलेगा?", "हाँ जी, चलेगा।", "क्या हम आपको कॉल करें?"),
    ],
)
def test_our_own_question_for_a_call_goes_too(said: str, fits_it: str, ours: str) -> None:
    chat = Chat(ADVISERS, "call", "agency", now=MONDAY)
    out = chat.says(said, reply=f"{fits_it} {ours}")
    assert out.draft and out.draft.startswith(fits_it) and ours not in out.draft
    assert not closing.offers_a_call("Who calls your customers today?")
    assert not closing.offers_a_call("Kaun call karta hai aapke yahan?")


def test_a_visit_is_still_offered_to_who_wants_no_call() -> None:
    chat = Chat(ADVISERS, "visit", "agency", now=MONDAY)
    out = chat.says(
        "no calls please. We are ten people, is that ok?", reply="Ten is fine.", step="offer"
    )
    assert out.step is not None and out.step.what == "visit"


def test_the_price_is_not_told_after_a_call_to_who_wants_none() -> None:
    chat = Chat(TALKS, "call", "agency", now=MONDAY)
    chat.says("No calls please. What does it cost?", reply="No exact price stands here.")
    second = chat.says("But roughly, what is the price?")
    assert (second.outcome, second.reason) == ("handoff", "price")
