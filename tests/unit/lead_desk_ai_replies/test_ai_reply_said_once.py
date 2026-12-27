"""Where the AI leads: the price asked again, a time they name, haste, a remark that is no
complaint, a wrong number, and a chat that comes back from a person."""

from __future__ import annotations

from dataclasses import replace

import pytest

from ac_platform.lead_desk.ai_replies import (
    closing,
    fits,
    holding,
    intent,
    price,
    prompt,
    runner,
    service,
    wants,
    when,
)
from ac_platform.lead_desk.hours import IST
from tests.unit.lead_desk_ai_replies.test_ai_reply_closing import ADVISERS, MONDAY, SOLAR, Chat

TONGUES = ("en", "hi", "mr", "hinglish", "minglish")


# ----- the price, asked again ----------------------------------------------------------------


# What each business needs is looked at in a talk: that is why no figure stands there.
TALKS = replace(
    ADVISERS,
    about="Book a free talk. They tell us about their business and their team, and we tell them "
    "what their sales system needs.",
)


def test_the_price_a_second_time_is_told_after_a_call_and_a_third_time_by_a_person() -> None:
    chat = Chat(TALKS, "call", "agency", now=MONDAY)
    chat.says("How much does it cost?", reply="No exact price stands here, each business differs.")
    second = chat.says(
        "But roughly, what is the price?", reply="No exact price stands here, sorry."
    )
    assert second.draft and second.draft.startswith(holding.after_a_call("en", team=True))
    assert "exact" not in second.draft and not intent.promises(second.draft)
    assert second.step is not None and (second.step.does, second.step.what) == ("offer", "call")
    third = chat.says("Just tell me the price")
    assert (third.outcome, third.reason) == ("handoff", "price")


def test_what_the_facts_do_not_say_about_the_price_a_person_says() -> None:
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    chat.says("How much does it cost?", handoff=True, reason="unsure")
    second = chat.says("But roughly, what is the price?")
    assert (second.outcome, second.reason) == ("handoff", "price")
    assert price.goes_by(SOLAR.knowledge()) is None
    assert price.goes_by("In a free call we see what each shop needs.") == "needs"
    assert price.goes_by("A call costs Rs 500. We see what your shop needs.") is None


def test_the_rest_of_the_message_is_answered_beside_it() -> None:
    chat = Chat(TALKS, "call", "agency", now=MONDAY)
    chat.says("What is the price?", reply="No exact price stands here, each business differs.")
    out = chat.says(
        "Price? And do you come to Satara?",
        reply="We work online, so Satara is fine. The exact price isn't here.",
    )
    assert out.draft and out.draft.startswith("We work online, so Satara is fine.")
    assert holding.after_a_call("en", team=True) in out.draft and "exact" not in out.draft


@pytest.mark.parametrize("how", TONGUES)
def test_the_programs_own_words_for_it_differ_and_promise_nobody(how: holding.Tongue) -> None:
    lines = [
        holding.no_price(how, written=False),
        holding.price_again(how, 1, written=False),
        holding.price_again(how, 1, written=True),
        holding.price_again(how, 2, written=False),
        holding.not_here_either(how),
    ]
    assert len(set(lines)) == len(lines)
    assert intent.promises(lines[0]) and not any(map(intent.promises, lines[1:]))
    assert not any(intent.money(line) for line in lines)
    # A person still answers what isn't written here, whether or not that is said once more.
    assert holding.left_open(lines[4])
    assert not holding.left_open("Booking number bhi hamare paas nahi hai, agency ko call karo.")


def test_the_model_is_told_what_was_said_about_the_price_and_may_not_repeat_it() -> None:
    chat = Chat(TALKS, "call", "agency", now=MONDAY)
    told = "The exact price isn't written here, it depends on your roof and your bill."
    chat.says("What is the price?", reply=told)
    same = "It depends on your roof and your bill, so the exact price isn't written here."
    out = chat.says("ok but what price?", reply=same)
    assert out.draft and "roof" not in out.draft
    assert chat.asked[-1][1].count("write nothing about it") == 1
    assert "your bill" in chat.asked[-1][1]
    # Where a person reads it first, nothing of that is said to the model.
    draft = Chat(SOLAR, "call", "agency", now=MONDAY, auto=False)
    draft.turns = [prompt.Turn("in", "What is the price?"), prompt.Turn("out", told)]
    draft.says("Do you come to Satara?", reply="Yes, we do.")
    assert "write nothing about it" not in draft.asked[-1][1]
    asked = fits.read(chat.turns, "price")
    system, user = prompt.build(
        SOLAR, channel="whatsapp", lead_name=None, turns=chat.turns, by_person=True, asked=asked
    )
    assert "write nothing about it" not in user


def test_an_amount_that_is_answered_gets_no_second_answer_above_it() -> None:
    chat = Chat(TALKS, "call", "agency", now=MONDAY)
    chat.says("What is the price?", reply="No price stands here, it is told on the free call.")
    out = chat.says("15 hajar madhe hoil ka?", reply="15 hajar hoil ka te call var kalel.")
    assert out.draft and out.draft.startswith("15 hajar")
    assert '"' in chat.asked[-1][1] and "the amount they name" in chat.asked[-1][1]


def test_times_counts_what_was_answered() -> None:
    turn = prompt.Turn
    chat = [turn("in", "What is the price?"), turn("in", "price please")]
    assert price.times(chat) == 0
    chat += [turn("out", "No price stands here."), turn("in", "Any discount?")]
    assert price.times(chat) == 1
    chat += [turn("out", "I can't promise one."), turn("in", "Do you come to Satara?")]
    assert price.times(chat) == 2
    assert not price.asks("customers get stuck at the price")
    assert not price.asks("rate pe atak jate hai")


def test_a_person_will_write_is_said_once_whoever_wrote_since() -> None:
    turn = prompt.Turn
    chat = [
        turn("in", "Do you repair old panels?"),
        turn("out", "That isn't written here. A person will write it to you here."),
        turn("out", "Hello, we do repair them.", person=True),
        turn("in", "And batteries?"),
    ]
    asked = fits.read(chat, "And batteries?")
    assert asked.told and not asked.promised
    reply = "Whether we repair batteries isn't written here. A person will write it to you."
    assert "person" not in fits.fit(reply, asked, alone=True).words
    assert "person" in fits.fit(reply, asked).words  # somebody reads it first: as before
    booked = [turn("in", "Call me"), turn("out", "Done. We call you on Tuesday 29 Dec, 11:00 am.")]
    assert not fits.read([*booked, turn("in", "ok")], "ok").told


def test_what_is_left_open_is_owed_to_them_although_it_is_not_said() -> None:
    words = "Whether we repair batteries isn't written here."
    assert runner.owed(words, None, "And batteries?", wants_time=False) == "promise"
    assert runner.owed("We repair them.", None, "And batteries?", wants_time=False) is None
    # The price is told on the call.
    no_price = holding.price_again("en", 1, written=False)
    assert runner.owed(no_price, None, "What is the price?", wants_time=False) is None


@pytest.mark.parametrize(
    ("said", "price_", "less"),
    [
        ("What do you charge for the sales system?", True, False),
        ("kiti ghenar te sanga", True, False),
        ("15 hajar madhe hoil ka?", False, True),
        ("अर्ध्यात होईल का?", False, True),
        ("50 hazaar final karo to aaj hi", False, True),
        ("10 hajar chya var nahi jamnar", False, True),
        ("half my leads are lost", False, False),
        ("final price ke baad gayab hona kaise rukega?", False, False),
        ("log final price bolte hain aur gayab", False, False),
        ("रेट पूछ के चले जाते हैं", False, False),
        ("rate puch ke chale jate hain", False, False),
        ("20 minute me ho jayega", False, False),
        ("2 lakh sale me ho gaya", False, False),
    ],
)
def test_what_asks_for_the_price_or_for_less(said: str, price_: bool, less: bool) -> None:
    assert (bool(intent.asks_price(said)), bool(intent.bargains(said))) == (price_, less)


def test_the_answer_never_speaks_of_the_facts() -> None:
    assert price.speaks_of_facts("Kitna time lagega, ye facts mein nahi hai.")
    assert not price.speaks_of_facts("In fact we come on Monday.")
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    out = chat.says("How long does it take?", reply="The facts don't say how long it takes.")
    assert out.draft and "facts" not in out.draft


# ----- a time they name ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("ours", "theirs", "day", "hour"),
    [
        ("We can talk on a call. Shall we call you?", "Tomorrow at 11, all right?", 29, 11),
        ("एक कॉल पर बात कर सकते हैं।", "आपने कॉल बताया था, बुधवार को दोपहर 12 बजे रख लीजिए।", 30, 12),
        ("Hum call par baat kar sakte hain.", "Wednesday 12 baje free hu", 30, 12),
        ("Hum call par baat kar sakte hain.", "mangalwar ko 5 baje", 29, 17),
    ],
)
def test_a_time_they_name_for_the_call_is_booked(
    ours: str, theirs: str, day: int, hour: int
) -> None:
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    chat.turns += [prompt.Turn("in", "Hello, one question"), prompt.Turn("out", ours)]
    out = chat.says(theirs)
    assert out.step is not None and out.step.does == "book"
    at = out.step.times[0].astimezone(IST)
    assert (at.day, at.hour) == (day, hour)


def test_the_hour_of_their_shop_is_no_wish() -> None:
    assert not closing.suits("the shop opens at 11 tomorrow", MONDAY)
    assert not closing.suits("tomorrow at 11 I can't", MONDAY)
    assert closing.suits("tomorrow at 11 ok?", MONDAY)


def test_another_day_instead_is_a_clear_time() -> None:
    assert when.clear("Can we do it on Friday at 4 pm instead?", MONDAY) is not None
    assert when.clear("Not Friday at 4 pm", MONDAY) is None
    for said in ("mangalwar 5 baje", "mangalvarla 5 vajta", "मंगलवार को 5 बजे"):
        found = when.clear(said, MONDAY)
        assert found is not None and found.astimezone(IST).weekday() == 1


# ----- haste ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "said",
    [
        "jaldi batao kya hai",
        "जल्दी बताओ क्या है",
        "lavkar sanga",
        "थोडक्यात सांगा",
    ],
)
def test_no_time_gets_two_sentences_and_the_call_at_once(said: str) -> None:
    assert intent.in_a_hurry(said)
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    # In another tongue than theirs no words of the model may go: the program has its own.
    out = chat.says(said, reply="We put solar panels on homes. Do you own the roof?")
    assert "They have no time" in chat.asked[-1][1]
    assert out.step is not None and (out.step.does, out.step.what) == ("offer", "call")
    assert out.draft and "own the roof" not in out.draft


@pytest.mark.parametrize(
    "said",
    [
        "busy hu",
        "I am driving",
        "I'm in a meeting now",
        "abhi busy hu, price kya hai?",
        "gaadi chala raha hu",
        "mi meeting madhe aahe",
        "मैं मीटिंग में हूं",
        "I am driving, tell me quickly",
    ],
)
def test_who_cannot_talk_now_is_put_no_time_for_a_call(said: str) -> None:
    assert intent.busy_now(said)
    english = said.isascii() and said.startswith("I")
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    kind = "Sure, no hurry." if english else "Theek hai, koi jaldi nahi."
    out = chat.says(said, reply=kind, step="offer")
    assert out.step is None and not closing.is_offer(out.draft)


@pytest.mark.parametrize(
    "said",
    [
        "busy hu, kal 5 baje call karo",
        "I am driving, call me at 6",
        "Are you busy now?",
        "my staff is busy with walk-ins",
        "I run a driving school",
        "gaadi me kharabi hai",
    ],
)
def test_who_names_a_time_or_speaks_of_something_else_is_not_busy(said: str) -> None:
    assert not intent.busy_now(said)


def test_who_sells_with_visits_offers_the_short_call_too() -> None:
    chat = Chat(SOLAR, "survey", "solar", now=MONDAY)
    out = chat.says("lavkar sanga", reply="Aamhi gharavar solar panel basavto.")
    assert out.step is not None and out.step.what == "call"


def test_who_asks_for_a_call_gets_the_times_at_once() -> None:
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    out = chat.says(
        "mala call kara na, solar baddal bolaycha aahe", reply="Ho, nakki. Kuthe rahta?"
    )
    assert "They ask to be phoned" in chat.asked[-1][1]
    assert out.step is not None and out.step.does == "offer"


def test_a_call_wanted_this_minute_goes_to_a_person() -> None:
    for text in ("type nhi kr skta, abhi call kro", "call me now", "आत्ता फोन करा"):
        assert intent.call_at_once(text), text
        out = Chat(SOLAR, "call", "agency", now=MONDAY).says(text)
        assert (out.outcome, out.reason) == ("handoff", "human"), text
    for text in (
        "busy now, call me tomorrow",
        "abhi call mat karo",
        "ok, call me",
        "मी आत्ता कॉल ठरवत नाही",
    ):
        assert not intent.call_at_once(text), text


def test_not_known_is_no_address_and_agents_are_their_customers() -> None:
    assert "place" not in wants.kinds("पता नही, फोन नही उठाते")
    assert "place" in wants.kinds("पता भेजो")
    assert not intent.asks_price("agents ask rate then no reply. help?")


def test_a_call_instead_of_messages_is_left_to_the_rules_for_that() -> None:
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    chat.says("reading is hard for me, phone me please", reply="Yes, we call you.")
    assert "They ask to be phoned" not in chat.asked[-1][1]


def test_a_yes_to_the_talk_gets_the_times() -> None:
    assert closing.lets_talk("thik ahe, free ahe tar bolu")
    assert not closing.lets_talk("I talk to my wife first") and not closing.lets_talk("nako bolu")
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    chat.turns += [
        prompt.Turn("in", "15 hajar madhe hoil ka?"),
        prompt.Turn("out", "Free consultation call var tumhala te kalel.", person=True),
    ]
    out = chat.says("thik ahe, free ahe tar bolu", reply="Ho, te free aahe.")
    assert out.step is not None and out.step.does == "offer"


def test_no_time_for_a_call_gets_no_call() -> None:
    assert closing.no_call("Call la vel nahi mala") and closing.no_call("no time for a call")
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    out = chat.says("Call la vel nahi, thodkyat sanga", reply="We put solar panels on homes.")
    assert out.step is None


def test_their_staff_has_no_time() -> None:
    assert not intent.in_a_hurry("staff ko time nahi hai follow up ka")
    assert not closing.no_call("my clients mostly message only")


# ----- what is said about others, and what puts us right ---------------------------------------


def test_what_their_customers_ask_for_is_not_asked_of_us() -> None:
    assert "picture" not in wants.kinds("log photo mangte hain, final price bolte hain")
    assert "picture" in wants.kinds("photo bhejo")
    # "Pata nahi" is not known, and no address.
    assert "place" not in wants.kinds("Call kitne minute ki hai ye bhi nahi pata to rehne do")
    assert "place" in wants.kinds("office ka pata bhejo")


@pytest.mark.parametrize(
    ("said", "note"),
    [
        ("maine photo aapse maangi hi nahi", service.PUT_RIGHT),
        ("parat tech", service.SAID_BEFORE),
        ("customers ask the price and then never reply", service.THEIR_WORK),
    ],
)
def test_a_remark_is_no_complaint(said: str, note: str) -> None:
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    chat.turns += [prompt.Turn("in", "Hello"), prompt.Turn("out", "Here are the photos.")]
    out = chat.says(said, handoff=True, reason="complaint")
    assert out.outcome == "drafted" or note in out.notes


def test_a_complaint_stays_one() -> None:
    for said in ("You are useless, nobody replies", "nobody called me back"):
        chat = Chat(SOLAR, "call", "agency", now=MONDAY)
        chat.turns.append(prompt.Turn("in", said))
        out = service.decide(chat.ready())
        assert out is not None and (out.outcome, out.reason) == ("handoff", "complaint")
    # What only the model hears stands too, where it is about us.
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    out = chat.says("your man never called me back", handoff=True, reason="complaint")
    assert (out.outcome, out.reason) == ("handoff", "complaint")


@pytest.mark.parametrize(
    "said",
    [
        "कभी स्टाफ़ फ़ोन कर लेता है, कभी कोई नहीं करता।",
        "याबद्दल आधी बोलायचं असेल तर त्याचे पैसे पडतात का?",
        "Call me line mil gayi, par follow up kaun dekhega?",
    ],
)
def test_a_word_about_calls_asks_for_nobody(said: str) -> None:
    assert not intent.asks_person(said) and not intent.wants_call(said)


@pytest.mark.parametrize("said", ["call me", "I asked for a person", "फ्री वाली कॉल कर लेते हैं"])
def test_who_wants_a_person_or_a_call_is_heard(said: str) -> None:
    assert intent.asks_person(said) or intent.wants_call(said)


# ----- a wrong number ------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("said", "whose"),
    [
        ("Wrong number", "ours"),
        ("ye wrong number hai, main Sunil nahi hu", "ours"),
        ("चुकीचा नंबर आहे", "ours"),
        ("galat number pe message ho gaya", "theirs"),
        ("half of my leads are wrong numbers", None),
        ("wrong number bahut aate hain list me", None),
    ],
)
def test_a_wrong_number_gets_sorry_and_goodbye(said: str, whose: str | None) -> None:
    assert intent.wrong_number(said) == whose
    if whose is None:
        return
    chat = Chat(SOLAR, "call", "agency", now=MONDAY)
    out = chat.says(said)
    assert out.outcome == "drafted" and out.step is None and out.draft
    assert "?" not in out.draft and SOLAR.business_name not in out.draft
    # Who writes stands under it, and nothing on how to go on.
    signed = runner.signed(chat.ready(), out.draft)
    assert holding.says_it_is_ai(signed) and "PERSON" not in signed and "माणूस" not in signed
    again = chat.says(said)
    assert again.outcome == "handoff"  # said once
    # Where a person reads it first, nothing changed.
    draft = Chat(SOLAR, "call", "agency", now=MONDAY, auto=False)
    draft.turns.append(prompt.Turn("in", said))
    assert service.decide(draft.ready()) is None


# ----- who writes ----------------------------------------------------------------------------


def test_the_first_answer_after_a_person_says_who_writes() -> None:
    turn = prompt.Turn
    chat = [turn("in", "Hi"), turn("out", "Hello, I am the AI assistant."), turn("in", "Price?")]
    assert not runner.back_again(chat)
    chat += [turn("out", "Rohan here, we tell you on the call.", person=True), turn("in", "ok")]
    assert runner.back_again(chat)
    chat += [turn("out", "I am the AI assistant again."), turn("in", "and?")]
    assert not runner.back_again(chat)
    assert runner.back_again([*chat, turn("out", "Rohan again.", person=True), turn("in", "ok")])
    ready = Chat(SOLAR, "call", "agency", turns=chat).ready()
    words = runner.signed(ready, "We come on Monday.", again=True)
    assert holding.says_it_is_ai(words) and "PERSON" not in words


def test_write_person_is_no_promise() -> None:
    assert not intent.promises("If you want a person, write PERSON, then our team writes to you.")
    assert intent.promises("Our team will write to you here.")


def test_a_letter_with_a_mark_no_tongue_here_has_is_put_right() -> None:
    assert holding.one_script("T\u01a1 tumhala", "minglish") == "To tumhala"
    assert "caf\u00e9" in holding.one_script("our caf\u00e9", "en")
