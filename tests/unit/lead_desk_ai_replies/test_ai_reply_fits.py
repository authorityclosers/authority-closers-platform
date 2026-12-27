"""An answer that fits what they asked: it gives first, sends only what is ready, promises
nothing nobody was told of, never asks twice, and stays in their own way of writing."""

import asyncio
import json
from dataclasses import replace
from typing import Any
from uuid import UUID

import pytest

from ac_platform.lead_desk.ai_replies import fits, holding, intent, offers, prompt, service, wants
from ac_platform.lead_desk.ai_replies.rules import Settings
from ac_platform.lead_desk.models import LeadWhatsAppMedia
from ac_platform.lead_desk.whatsapp import things
from tests.unit.lead_desk_ai_replies.businesses import Case
from tests.unit.lead_desk_ai_replies.test_ai_reply_think import ScriptedModel, ready

SCHOOL = Settings(
    mode="auto",
    business_name="Fictional Talk School",
    about="We teach sales teams to talk to buyers. Classes in Fictional Peth, Pune, and online.",
    offerings=(
        "12 week sales training, live twice a week. Role play in every class. "
        "Feedback on your own calls. Fee Rs 40,000."
    ),
    faqs=(("Which languages?", "Marathi, Hindi and English."),),
)
FILE, CLIP = UUID(int=7), UUID(int=8)


def shelf(*ids: str) -> things.Shelf:
    all_ = {
        "brochure": {"id": "brochure", "media_id": str(FILE)},
        "video": {"id": "video", "media_id": str(CLIP)},
        "website": {"id": "website", "url": "https://talk.example/"},
        "price_list": {"id": "price_list", "media_id": str(FILE)},
    }
    media = {
        FILE: LeadWhatsAppMedia(id=FILE, kind="document", filename="a.pdf", size_bytes=1),
        CLIP: LeadWhatsAppMedia(id=CLIP, kind="video", filename="a.mp4", size_bytes=1),
    }
    return things.build({things.KEY: [all_[one] for one in ids]}, media, {})


def chat(*said: str, business: Settings = SCHOOL, auto: bool = True, **more: Any) -> Any:
    """A chat that begins with the lead; "> " in front: ours."""
    one = ready(Case(business, said[-1], "reply"))
    one.auto = auto
    one.shelf = shelf()
    one.turns = [
        prompt.Turn("out", words[2:]) if words.startswith("> ") else prompt.Turn("in", words)
        for words in said
    ]
    for name, value in more.items():
        setattr(one, name, value)
    return one


def think(one: Any, reply: str, **answer: Any) -> tuple[service.Outcome, ScriptedModel]:
    model = ScriptedModel({"reply": reply, "handoff": False, "reason": "ok", **answer})
    return asyncio.run(service.think(model, one)), model


# ----- what they ask for ------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("said", "kinds"),
    [
        ("First send me details", {"details"}),
        ("Tell me more about your training", {"details"}),
        ("Sales training baddal mahiti pahije", {"details"}),
        ("Mala kahi tari details pathva aadhi", {"details"}),
        ("Video kiva photo asel tar pathval ka?", {"video", "picture"}),
        ("Pehle details bhejo", {"details"}),
        ("Koi video hai kya?", {"video"}),
        ("मला माहिती पाठवा", {"details"}),
        ("व्हिडिओ आहे का?", {"video"}),
        ("पहले डिटेल्स भेजिए", {"details"}),
        ("ब्रोशर भेज दो", {"brochure"}),
        ("Photo nako, video pathva", {"video"}),
        ("Where is your office? Send the address", {"place"}),
        ("Office kuthe aahe?", {"place"}),
        # Who sends what is unclear: they want it from us.
        ("Pdf send karto", {"brochure"}),
        ("Means give me the pdf", {"brochure"}),
        ("Pdf pathavto", {"brochure"}),
        ("फाईल पाठवा", {"brochure"}),
        ("Brochure ajun aala nahi", {"brochure"}),
        ("Details nahi mile", {"details"}),
    ],
)
def test_what_they_ask_to_be_given(said: str, kinds: set[str]) -> None:
    assert wants.kinds(said) == kinds


@pytest.mark.parametrize(
    "said",
    [
        "Thanks for the details",
        "Roof cha photo pathavla aahe",
        "I have sent the photos",
        "Mi tumhala file pathavto",
        "Light bill cha pdf pathavto",
        "Roof cha photo pathavto",
        "I am sending you my file",
        "Details to maine bhej di thi",
        "Loan sathi konte documents lagtil?",
        "What details do you need from me?",
        "Should I send the documents here?",
        "Do you make videos for shops?",
        "Website banvun milel ka?",
        "Maza business Instagram var aahe",
        "Tumchi website baghitli, chhan aahe",
        "मैंने फोटो भेज दिया",
        "I saw the video on your page yesterday, nice work",
        "Can we do a video call?",
        "I run a small shop in Pune",
        "ok",
        "",
    ],
)
def test_what_they_give_or_only_mention_is_no_wish(said: str) -> None:
    assert wants.kinds(said) == frozenset()


@pytest.mark.parametrize("said", [".", "?", "So?", "so..", "test", "Mag?", "phir?", "मग?", "तो?"])
def test_a_nudge_is_heard(said: str) -> None:
    assert wants.nudges(said)


@pytest.mark.parametrize("said", ["ok", "hello", "price?", "mag kadhi class aahe?", "yes", None])
def test_words_that_say_something_are_no_nudge(said: str | None) -> None:
    assert not wants.nudges(said)


# ----- promises, in every tongue -----------------------------------------------------------------

PROMISES = {
    "en": [
        "Our team will send you the details soon.",
        "Someone from our team will get back to you shortly.",
        "A teammate will help you with this.",
        "Expect a call from our team.",
        "We will have a look at it.",
        "Let me get the details for you.",
        "The brochure will be shared with you soon.",
        "You will receive the details shortly.",
    ],
    "minglish": [
        "Aamchi team tumhala mahiti pathvel.",
        "Team tumhala lavkarach details pathavel.",
        "Tumhala lavkarach sagli mahiti milel.",
        "Aamhi brochure pathavu.",
        "Aamche sahkari tumhala call kartil.",
        "Mi tumhala mahiti pathvun deto.",
        "Mi vicharun sangto.",
        "Aamhi ti baghu.",
        "Aamhi baghun gheu.",
        "Konitari lavkarach tumchyashi bolel.",
        "Tumhala lavkarach call yeil.",
        "Team kadun mahiti milel.",
        "Team tumchyashi sampark karel.",
    ],
    "hinglish": [
        "Hamari team aapko details bhej degi.",
        "Hum aapko jaldi brochure bhejenge.",
        "Hamari team aapse baat karegi.",
        "Aapko call aa jayega.",
        "Main pooch kar batata hoon.",
        "Hum dekh lenge.",
        "Details thodi der mein bhejta hoon.",
        "Team aapko sab samjha degi.",
        "Hum aapko brochure bhijwa dete hain.",
        "Aapko jaldi hi details mil jayengi.",
        "Team aapse contact karegi.",
    ],
    "mr": [
        "आमची टीम तुम्हाला माहिती पाठवेल.",
        "माहिती पाठवून देतो.",
        "मी विचारून सांगतो.",
        "आम्ही ते बघू.",
        "आमचे प्रतिनिधी तुमच्याशी बोलतील.",
        "आमच्या टीमकडून माहिती मिळेल.",
        "आम्ही लवकरच तुमच्याशी संपर्क करू.",
        "तुम्हाला लवकरच सर्व माहिती मिळेल.",
        "आमचे सहकारी तुम्हाला फोन करतील.",
    ],
    "hi": [
        "हमारी टीम आपको ब्रोशर भेज देगी।",
        "हमारी टीम आपसे बात करेगी।",
        "आपको कॉल आ जाएगा।",
        "थोड़ी देर में जानकारी भेजता हूँ।",
        "मैं पूछकर बताता हूँ।",
        "हम देख लेंगे।",
        "हम जल्द ही आपसे संपर्क करेंगे।",
        "आपको जल्द ही जानकारी मिल जाएगी।",
        "हमारी टीम आपको बताएगी।",
    ],
}
ALL_PROMISES = [(how, words) for how, every in PROMISES.items() for words in every]


@pytest.mark.parametrize(("how", "words"), ALL_PROMISES)
def test_a_promise_is_heard_in_every_tongue(how: str, words: str) -> None:
    assert intent.promises(words)


@pytest.mark.parametrize(
    "words",
    [
        "The training is 12 weeks, live twice a week.",
        "You will get role play in every class.",
        "Program 12 athavdyancha aahe, class live astat.",
        "Tumhi call cha recording pathavu shakta.",
        "Tumhi sangitle tar team tumhala call karel.",
        "Udya call karu ka?",
        "Website var sagli mahiti milel.",
        "Hum aapki calls check karte hain.",
        "Aamhi tumche calls check karto.",
        "Chala, udya baghu ya.",
        "Tumhi demo madhe baghal.",
        "Brochure mein saari details mil jayegi.",
        "Certificate milel course nantar.",
        "Har class ki recording mil jayegi.",
        "Team tumchya calls check karte ani feedback dete.",
        "Tumhi kadhihi yeun baghu shakta.",
        "Shall we call you tomorrow?",
        "Isme live role play aur call review hota hai.",
        "यात लाइव्ह रोल प्ले शिकवतात.",
        "तुम्ही फोटो पाठवू शकता.",
        "सेशन ज़ूम पर लाइव होते हैं।",
    ],
)
def test_facts_questions_and_what_they_can_do_promise_nothing(words: str) -> None:
    assert not intent.promises(words)


FACT = {
    "en": ("Send me details first", "It is a 12 week training with live classes."),
    "minglish": ("Aadhi details pathva", "12 week cha program aahe, live classes astat."),
    "hinglish": ("Pehle details bhejo", "12 week ka program hai, live classes hoti hain."),
    "mr": ("आधी माहिती पाठवा", "12 आठवड्यांचा कोर्स आहे, लाइव्ह क्लास असतात."),
    "hi": ("पहले जानकारी भेजिए", "12 हफ्ते का कोर्स है, लाइव क्लास होती हैं।"),
}


@pytest.mark.parametrize(("how", "words"), ALL_PROMISES)
def test_who_asks_for_details_gets_facts_and_no_promise(how: str, words: str) -> None:
    said, fact = FACT[how]
    for auto in (True, False):
        out, _ = think(chat(said, auto=auto), f"{fact} {words}")
        assert (out.outcome, out.draft) == ("drafted", fact)


@pytest.mark.parametrize(("how", "words"), ALL_PROMISES)
def test_only_a_promise_becomes_the_companys_own_facts(how: str, words: str) -> None:
    out, _ = think(chat(FACT[how][0]), words)
    assert out.outcome == "drafted" and out.draft is not None and out.completion is not None
    assert "12 week sales training" in out.draft and words not in out.draft
    assert not intent.promises(out.draft) and "?" not in out.draft
    assert "40,000" not in out.draft  # a price is never given unasked
    assert out.draft.startswith(holding.in_short(how))  # type: ignore[arg-type]


def test_a_person_is_promised_once_in_a_chat() -> None:
    first, _ = think(
        chat("Do you train teams of 90 people?"),
        "We train sales teams. A person will write the exact answer here.",
    )
    assert first.draft is not None and intent.promises(first.draft)
    again, _ = think(
        chat(
            "Do you train teams of 90 people?",
            "> We train sales teams. A person will write the exact answer here.",
            "We are in Pune, is there a class there?",
        ),
        "Yes, in Fictional Peth, Pune. A person will write the rest here.",
    )
    assert again.draft == "Yes, in Fictional Peth, Pune."


# ----- the thing itself --------------------------------------------------------------------------


def test_the_thing_they_ask_for_goes_with_the_facts() -> None:
    one = chat("Video asel tar pathva", shelf=shelf("video", "brochure"))
    out, model = think(one, "Ho, ha bagha video. 12 week cha program aahe.", send="video")
    assert out.offer == offers.Offer("video")
    assert out.draft == "Ho, ha bagha video. 12 week cha program aahe."
    assert "- video" in model.asked[0][0] and '"buttons"' not in model.asked[0][0]


def test_the_very_thing_goes_along_when_the_model_forgets_it() -> None:
    out, _ = think(chat("Send me the brochure", shelf=shelf("brochure")), "It is 12 weeks, live.")
    assert out.offer == offers.Offer("brochure") and out.draft == "It is 12 weeks, live."
    out, _ = think(
        chat("Send me the brochure", shelf=shelf("brochure")),
        "I don't have a brochure right now. It is 12 weeks, live.",
    )
    assert out.offer == offers.Offer("brochure") and out.draft == "It is 12 weeks, live."


def test_a_thing_nobody_asked_for_stays_here() -> None:
    out, _ = think(
        chat("Is it online?", shelf=shelf("brochure")),
        "Yes, online and in Pune. Here is our brochure.",
        send="brochure",
    )
    assert out.offer is None and out.draft == "Yes, online and in Pune."


def test_what_is_not_there_is_never_announced() -> None:
    for words in ("Here is our video.", "Video pathavto.", "Ye raha video.", "हा व्हिडिओ बघा."):
        out, _ = think(chat("Video pathva"), f"{words} 12 week cha program aahe, live astat.")
        assert out.draft == "12 week cha program aahe, live astat." and not out.offer
    # "Here you are" before the facts themselves announces nothing else.
    out, _ = think(chat("माहिती द्या"), "हे घ्या: 12 आठवड्यांचा कोर्स, लाइव्ह क्लास असतात.")
    assert out.draft == "हे घ्या: 12 आठवड्यांचा कोर्स, लाइव्ह क्लास असतात."


def test_what_is_missing_is_said_honestly_with_facts_and_the_website() -> None:
    out, _ = think(
        chat("Video kiva photo asel tar pathva", shelf=shelf("website")), "Team video pathvel."
    )
    assert out.offer == offers.Offer("website") and out.draft is not None
    assert out.draft.startswith("Sadhya mazyakade photo kinva video nahi.")
    assert "12 week sales training" in out.draft


def test_a_price_list_goes_only_where_prices_may_be_given() -> None:
    said = "Send me the price list and details"
    # The details can be answered: they go, a person writes the price, and no list goes along.
    off, model = think(
        chat(said, shelf=shelf("price_list")),
        "It is 12 weeks, live. A person will write the exact price here.",
    )
    assert off.outcome == "drafted" and not off.offer and "price_list" not in model.asked[0][0]
    assert off.draft is not None and intent.promises(off.draft)
    alone, model = think(chat("Send me the price list", shelf=shelf("price_list")), "x")
    assert (alone.outcome, alone.reason, model.asked) == ("handoff", "price", [])
    off, model = think(chat("Send details", shelf=shelf("price_list")), "It is 12 weeks, live.")
    assert not off.offer and "price_list" not in model.asked[0][0]
    open_ = replace(SCHOOL, quote_prices=True)
    on, _ = think(
        chat(said, business=open_, shelf=shelf("price_list")),
        "Here is our price list. It is 12 weeks, live.",
        send="price_list",
    )
    assert (on.outcome, on.offer) == ("drafted", offers.Offer("price_list"))
    # An amount in the words themselves still waits for a person.
    said_it, _ = think(
        chat(said, business=open_, shelf=shelf("price_list")), "It is Rs 40,000.", send="price_list"
    )
    assert (said_it.outcome, said_it.reason) == ("handoff", "price")


def test_the_same_thing_goes_once_unless_they_name_it() -> None:
    one = chat("Tell me more", shelf=shelf("brochure"))
    one.turns = [
        prompt.Turn("in", "Hi, brochure?"),
        prompt.Turn("out", "Here is the brochure.", sent="Brochure"),
        prompt.Turn("in", "Tell me more"),
    ]
    out, model = think(one, "Role play in every class.", send="brochure")
    assert out.offer is None and '(with it went: "Brochure")' in model.asked[0][1]
    one.turns[-1] = prompt.Turn("in", "Send the brochure again")
    one.last_in_text = "Send the brochure again"
    again, _ = think(one, "Here it is again.", send="brochure")
    assert again.offer == offers.Offer("brochure")


def own(*names: str, first: int = 1) -> things.Shelf:
    """Papers a company added under its own names."""
    kept = [
        {"id": f"own_{n:012x}", "kind": "file", "name": name, "media_id": str(FILE)}
        for n, name in enumerate(names, first)
    ]
    media = {FILE: LeadWhatsAppMedia(id=FILE, kind="document", filename="a.pdf", size_bytes=1)}
    return things.build({things.KEY: kept}, media, {})


def test_the_companys_own_paper_goes_when_they_ask_for_a_file() -> None:
    papers = own("Company history", "Sales training plan", "Rate card")
    for said in ("Pdf send karto", "Share the document", "Brochure pathva", "Details pathva"):
        one = chat("Sales training baddal vicharaycha hota", "> 12 week.", said, shelf=papers)
        out, model = think(one, "12 week cha program aahe, live classes astat.")
        # The one nearest to what they talk about; never the one with prices.
        assert out.offer == offers.Offer("own_000000000002"), said
        assert "Rate card" not in model.asked[0][0]
        assert "They want it from you" in model.asked[0][1]
    out, _ = think(chat("Company history pathva", shelf=papers), "Ho, he ghya.")
    assert out.offer == offers.Offer("own_000000000001")


def test_who_wants_a_file_is_never_told_to_send_one() -> None:
    out, _ = think(
        chat("Pdf send karto", shelf=own("Sales training plan")),
        "Ho, tumchi pdf pathva. Aamhi ti baghu.",
    )
    assert out.outcome == "drafted" and out.offer == offers.Offer("own_000000000001")
    assert out.draft == "He ghya: Sales training plan."


def test_what_we_asked_them_to_send_is_theirs() -> None:
    asked = fits.read(
        [prompt.Turn("out", "Please send us your pdf."), prompt.Turn("in", "ok pdf pathavto")]
    )
    assert not asked.wants


def test_send_it_alone_is_what_was_spoken_of() -> None:
    turns = [
        prompt.Turn("in", "क्लास ऑनलाइन आहे का?"),
        prompt.Turn("out", "हो. ब्रोशर पाठवू का?"),
        prompt.Turn("in", "हो पाठवा"),
    ]
    asked = fits.read(turns)
    assert asked.wants == {"brochure"} and asked.open == ()
    assert fits.read([prompt.Turn("in", "Video?"), prompt.Turn("in", "pathva")]).wants
    assert fits.read([prompt.Turn("in", "pathva na")]).wants == {"details"}


def test_two_messages_in_a_row_are_heard_together() -> None:
    one = chat("Means give me the pdf", "And where is your office?", shelf=shelf("brochure"))
    out, model = think(one, "Here is our brochure. We are in Fictional Peth, Pune.")
    assert out.offer == offers.Offer("brochure")
    assert out.draft == "Here is our brochure. We are in Fictional Peth, Pune."
    assert "a brochure or another file, the address" in model.asked[0][1]


def test_a_dot_does_not_bring_the_same_paper_again() -> None:
    one = chat("x", shelf=shelf("brochure"))
    one.turns = [
        prompt.Turn("in", "Brochure pathva"),
        prompt.Turn("out", "Team tumhala brochure pathvel."),
        prompt.Turn("out", "He ghya.", person=True, sent="Brochure"),
        prompt.Turn("in", "."),
    ]
    one.last_in_text = "."
    out, _ = think(one, "12 week cha program aahe, live classes astat.", send="brochure")
    assert out.outcome == "drafted" and out.offer is None


def test_who_wants_details_never_gets_the_paper_alone() -> None:
    out, _ = think(chat("Details pathva", shelf=shelf("brochure")), "Team details pathvel.")
    assert out.offer == offers.Offer("brochure") and out.draft is not None
    assert "12 week sales training" in out.draft


@pytest.mark.parametrize(
    ("name", "filename", "words"),
    [
        ("Rate card", "a.pdf", ""),
        ("Tariff", "a.pdf", ""),
        ("Course plan", "Fees_2026.pdf", ""),
        ("Course plan", "a.pdf", "Only Rs 40,000 this month"),
        ("दरपत्रक", "a.pdf", ""),
    ],
)
def test_a_price_does_not_slip_out_with_a_file(name: str, filename: str, words: str) -> None:
    kept = [
        {
            "id": "own_000000000001",
            "kind": "file",
            "name": name,
            "words": words,
            "media_id": str(FILE),
        }
    ]
    media = {FILE: LeadWhatsAppMedia(id=FILE, kind="document", filename=filename, size_bytes=1)}
    paper = things.build({things.KEY: kept}, media, {})
    out, model = think(
        chat("Details pathva", shelf=paper),
        "12 week cha program aahe, live classes astat.",
        send="own_000000000001",
    )
    assert not out.offer and "own_000000000001" not in model.asked[0][0]
    # Where prices may be given it goes to who asks the price, not to who asks for details.
    open_ = replace(SCHOOL, quote_prices=True)
    out, _ = think(
        chat("Details pathva", business=open_, shelf=paper),
        "12 week cha program aahe, live classes astat.",
        send="own_000000000001",
    )
    assert out.outcome == "drafted" and not out.offer


# ----- no loops ----------------------------------------------------------------------------------


def test_a_wish_is_never_answered_with_a_question_or_an_invitation() -> None:
    for more in ("What do you sell?", "You can book a free call with us.", "Tumhi kay vikta?"):
        for auto in (True, False):
            out, _ = think(chat("Send me details", auto=auto), f"It is 12 weeks, live. {more}")
            assert out.draft == "It is 12 weeks, live."


def test_a_question_that_stands_is_not_asked_again_in_other_words() -> None:
    out, _ = think(
        chat("Hi, sales training?", "> Yes, 12 weeks. What do you sell?", "Is it online?"),
        "Yes, online and in Pune. Which business are you in?",
    )
    assert out.draft == "Yes, online and in Pune."
    # Another question may follow, and one they answered is behind us.
    out, _ = think(
        chat("Hi, sales training?", "> Yes, 12 weeks. What do you sell?", "Is it online?"),
        "Yes, online and in Pune. How many people are in your team? Where are you?",
    )
    assert out.draft == "Yes, online and in Pune. How many people are in your team?"


def test_the_same_next_step_is_not_pushed_twice_in_a_row() -> None:
    ours = "> It is 12 weeks. Would you like to book a free demo?"
    out, model = think(
        chat("Hi, sales training?", ours, "Is it online?"),
        "Yes, online and in Pune. Shall we fix a call?",
    )
    assert out.draft == "Yes, online and in Pune."
    assert "leave it" in model.asked[0][1]
    out, _ = think(
        chat("Is there a trial?", "> Yes, on Saturday. Would you like to join it?", "so?"),
        "It is free, on Zoom. Would you like to join the trial?",
    )
    assert out.draft == "It is free, on Zoom."
    # They say yes to it: then it goes on.
    out, _ = think(chat("Hi, sales training?", ours, "Yes demo"), "Great. Which day suits you?")
    assert out.draft == "Great. Which day suits you?"


# ----- the three messages of one evening, in other words ------------------------------------------

FIRST = "Sales training baddal mahiti havi hoti"
SECOND = "Thodi details pathva aadhi, video asel tar to pan"


def test_first_details_then_a_dot() -> None:
    one, _ = think(
        chat(FIRST),
        "Ho nakki. 12 week cha program aahe, live classes aani role play. Tumhi kay vikta?",
    )
    assert one.draft == "Ho nakki. 12 week cha program aahe, live classes aani role play."
    two, model = think(
        chat(FIRST, f"> {one.draft} Tumhi kay vikta?", SECOND, shelf=shelf("website")),
        "Aamchi team tumhala video ani details pathvel. Tumhi kay vikta?",
    )
    assert two.outcome == "drafted" and two.offer == offers.Offer("website")
    assert two.draft is not None and "video nahi" in two.draft and "?" not in two.draft
    assert "Role play in every class." in two.draft and not intent.promises(two.draft)
    assert "They ask you to give them: details, a video." in model.asked[0][1]
    assert "never say it again" in model.asked[0][1]
    # A dot behind a promise of ours: what they asked for then is given now.
    three, model = think(
        chat(FIRST, "> Kay vikta?", SECOND, "> Aamchi team tumhala details pathvel.", "."),
        "Team lavkarach details pathvel.",
    )
    assert three.draft is not None and "12 week sales training" in three.draft
    assert "only waits for you" in model.asked[0][1]


@pytest.mark.parametrize("auto", [True, False])
def test_a_dot_in_an_empty_chat_gets_a_friendly_word_and_no_model(auto: bool) -> None:
    out, model = think(chat(".", auto=auto), "x")
    assert (out.outcome, out.draft) == ("drafted", "Yes, I'm here. What would you like to know?")
    assert model.asked == []
    out, _ = think(chat("मग?", auto=auto), "x")
    assert out.draft == "हो, बोला. काय माहिती हवी?"


# ----- the fallback has its own limits ------------------------------------------------------------


@pytest.mark.parametrize(
    "said",
    [
        "Do you have parking near the school?",  # a fact only a person knows
        "Details of the evening batch for my brother who works in a bank",
    ],
)
def test_what_the_facts_do_not_answer_still_goes_to_a_person(said: str) -> None:
    out, _ = think(chat(said), "", handoff=True, reason="unsure")
    assert (out.outcome, out.reason) == ("handoff", "unsure")


def test_a_question_about_the_price_is_never_passed_over() -> None:
    out, _ = think(
        chat("What is the price? And is it online? Please send details"), "", handoff=True
    )
    assert out.outcome == "handoff"
    told, _ = think(
        chat("What is the price? And is it online? Please send details"),
        "It is 12 weeks, also online. A person will write the exact price here.",
    )
    assert told.draft is not None and intent.promises(told.draft)  # and a person is told


def test_a_link_of_the_company_may_be_written_in_any_way() -> None:
    site = replace(SCHOOL, about="See www.talk.example/start for the plan.")
    for link in ("https://talk.example/start", "www.talk.example/start/", "https://talk.example"):
        out, _ = think(chat("Is it online?", business=site), f"Yes. See {link}")
        assert (out.outcome == "drafted") is ("start" in link)
    out, _ = think(
        chat("Is it online?", shelf=shelf("website")), "Yes. See https://talk.example too."
    )
    assert out.outcome == "drafted"


def test_the_rest_is_answered_when_the_price_is_a_persons() -> None:
    said = "Fees kitni hai? Aur class online hai kya?"
    out, _ = think(chat(said), "Haan, online bhi hai. Fees ek person aapko yahin likhega.")
    assert out.outcome == "drafted" and out.draft is not None and intent.promises(out.draft)
    # Without a word about the price a person has to answer.
    out, _ = think(chat(said), "Haan, class online bhi hoti hai.")
    assert (out.outcome, out.reason) == ("handoff", "price")


def test_what_they_ask_beside_a_file_is_not_passed_over_in_silence() -> None:
    one = chat("Send me the pdf", "Do you have parking at the hall?", shelf=shelf("brochure"))
    done, _ = think(
        one,
        "Here is our brochure. For the parking, a person will write to you here.",
        send="brochure",
    )
    assert done.outcome == "drafted" and done.offer == offers.Offer("brochure")
    assert "parking" in (done.draft or "") and intent.promises(done.draft)  # so a person is told
    # The wish itself is still given, never promised.
    done, _ = think(one, "The hall has parking. Our team will send the pdf.", send="brochure")
    assert done.draft == "The hall has parking."


def test_an_honest_no_stays_when_its_other_half_goes() -> None:
    one = chat("Video asel tar pathva, details dya", shelf=shelf("website"))
    done, _ = think(
        one, "Video sadhya nahi aahe, pan details sangto. 12 week cha course, role play sobat."
    )
    assert done.draft == "Video sadhya nahi aahe. 12 week cha course, role play sobat."
    # Not where the very thing goes along.
    one.shelf = shelf("video")
    done, _ = think(
        one, "Video sadhya nahi aahe, pan details sangto. 12 week cha course, role play sobat."
    )
    assert done.offer == offers.Offer("video") and "nahi aahe" not in (done.draft or "")


def test_a_wrong_name_for_the_file_does_not_stop_an_answer_that_goes_by_itself() -> None:
    said, reply = "Course ka brochure bhejo", "Brochure yeh raha. 12 hafte ka course hai."
    done, _ = think(chat(said, shelf=shelf("brochure")), reply, send="company_pdf")
    assert (done.outcome, done.offer, done.draft) == (
        "drafted",
        offers.Offer("brochure"),
        reply,
    )
    # Nothing that fits is ready: it is not announced either.
    done, _ = think(chat(said, shelf=shelf("video")), reply, send="company_pdf")
    assert done.offer != offers.Offer("company_pdf") and "yeh raha" not in (done.draft or "")
    # A person reads a draft: there it is refused, as before.
    done, _ = think(chat(said, shelf=shelf("brochure"), auto=False), reply, send="company_pdf")
    assert (done.outcome, done.reason) == ("handoff", "blocked_reply")


def test_our_own_question_is_never_left_to_a_person() -> None:
    out, _ = think(
        chat("Hi, training?", "> 12 weeks. Aapka budget kitna hai?", "Online hai kya?"),
        "Haan, online bhi hai. Budget wale sawal ka jawab ek person yahin likhega.",
    )
    assert out.draft == "Haan, online bhi hai."


@pytest.mark.parametrize(
    "said",
    ["Mi phone uchalat nahi divasa, message kara", "Budget 5 lakh final", "Kal 5 baje call kar do"],
)
def test_what_they_say_of_themselves_calls_nobody(said: str) -> None:
    out, model = think(chat(said), "Ho, chalel.")
    assert out.outcome == "drafted" and model.asked


@pytest.mark.parametrize(
    ("said", "why"),
    [
        ("Phone uchalat nahi koni", "complaint"),
        ("कोणी फोन उचलत नाही", "complaint"),
        ("फार वाईट सर्व्हिस आहे", "complaint"),
        ("3 kW ka 1.5 lakh kar do final", "discount"),
        ("Team madhun konashi tari bolu dya", "human"),
        ("Stop bot, human", "human"),
    ],
)
def test_what_a_person_must_hear_never_reaches_a_model(said: str, why: str) -> None:
    out, model = think(chat(said), "x")
    assert (out.outcome, out.reason, model.asked) == ("handoff", why, [])


# ----- their tongue ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("said", "how"),
    [
        ("Sales training baddal mahiti pathva", "minglish"),
        ("Photo asel tar dakhva", "minglish"),
        ("Pehle details bhejo", "hinglish"),
        ("Koi video hai kya", "hinglish"),
        ("Pdf send karto", "minglish"),
        ("माहिती पाठवा", "mr"),
        ("घरासाठी सोलर हवं", "mr"),
        ("पहले जानकारी भेजिए", "hi"),
        ("Do you have a video?", "en"),
        ("Price?", "en"),
    ],
)
def test_the_tongue_of_short_messages(said: str, how: str) -> None:
    assert holding.tongue(said) == how


def test_a_message_that_tells_no_tongue_leaves_it_to_the_others() -> None:
    assert holding.telling([".", "Price?", "Mahiti pathva", "Send it"]) == "Mahiti pathva"
    assert holding.telling([".", None, ""]) is None


def test_who_writes_is_said_as_people_say_it() -> None:
    said = {how: holding.i_am(words[0], "Fictional Talk School") for how, words in FACT.items()}
    assert said == {
        "en": "This is the AI assistant of Fictional Talk School.",
        "minglish": "Mi Fictional Talk School cha AI assistant aahe.",
        "hinglish": "Main Fictional Talk School ka AI assistant hoon.",
        "mr": "मी Fictional Talk School चा AI असिस्टंट आहे.",
        "hi": "मैं Fictional Talk School का AI असिस्टेंट हूँ।",
    }


def test_sentences_put_together_again_are_the_same_text() -> None:
    text = "See https://a.example/x?b=1 now. Rs. 500 at 10.30 am.\n- one\n- two\n1. First."
    parts = intent.sentences(text)
    assert "".join(parts) == text and len(parts) >= 5
    assert any("https://a.example/x?b=1" in part for part in parts)


def test_what_the_fit_check_reads_is_plain_data() -> None:
    asked = fits.read([prompt.Turn("in", "Send details")])
    assert asked.gives and json.dumps(sorted(asked.wants)) == '["details"]'


def test_a_person_is_told_when_the_answer_says_a_person_will_write() -> None:
    said = "That is not in my details, so a person from the business will write the answer here."
    out, _ = think(chat("Do you take out the old kitchen?"), said, reason="unsure")
    assert (out.outcome, out.reason) == ("handoff", "unsure")
