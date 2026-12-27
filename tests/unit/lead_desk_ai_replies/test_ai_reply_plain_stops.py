"""Three strengths of a stop. A message that is nothing but a plain command ends the messages for
everybody. The same said inside a longer one holds all that is automatic until their yes or a
teammate's tap, and words that may mean it until somebody has read them: a person may answer both.
Every line is made up; no model is asked."""

from __future__ import annotations

from datetime import datetime
from typing import Any

import pytest

from ac_platform.lead_desk.ai_replies import intent, plain_stops, rules, service, when
from ac_platform.lead_desk.hours import IST
from tests.unit.lead_desk_ai_replies.businesses import HOMES
from tests.unit.lead_desk_ai_replies.test_ai_reply_doubt import STOP, _ready, _think

PLAIN = (
    "STOP",
    "stop.",
    "Stop please",
    "stop 🙏",
    "Please stop, thank you",
    "unsubscribe",
    "UNSUBSCRIBE ME",
    "Hi, please don't message me",
    "Do not message me again",
    "stop messaging me",
    "stop sending me messages",
    "remove me from your list",
    "mujhe message mat karo",
    "message band karo",
    "band karo messages please",
    "mala message karu naka",
    "मला मेसेज करू नका",
    "मुझे मैसेज मत करो",
    "मेसेज बंद करा",
    "STOP STOP STOP",
    "Stop. Stop!",
    "S T O P",
    "s.t.o.p.",
    "st0p",
    "\U0001f6d1",
    "\U0001f6d1\U0001f6d1 ",
)
FIRM = (
    # By when, not for how long.
    "Get me off this list today",
    "remove my number from your database today",
    "take me off your list now",
    "take me off your broadcast list immediately",
    "take me off the list aaj",
    "aaj hi take my number off your list",
    "abhi take me off this list",
    "take me off this list aata",
    "आज take me off your list",
    "stop all communication today",
    "blocking you",
    "I will block you",
    "ab message aaya to block kar dunga",
    "tumhala block karin",
    "आपको ब्लॉक कर रहा हूं",
    "तुम्हाला ब्लॉक करीन",
    "get me off this list",
    "mera number hata do",
    "maze nav yaditun kadhun taka",
    "माझे नाव यादीतून काढून टाका",
    "मुझे इस लिस्ट से हटा दो",
    "stop or I will complain to TRAI",
    "TRAI me complaint karunga",
    "ट्रायकडे तक्रार करीन",
    "DND",
    "डीएनडी",
    "my number is on DND",
    "report spam",
    "phir message kiya to report kar dunga",
    "don't call or message me",
    "na call karo na message",
    "DND please",
    "band karo",
    "ok stop",
    "no messages",
    "leave me alone",
    "Not interested, don't message again",
    "Not interested, stop",
    "I already bought from someone else, please stop messaging me",
    "wrong number hai bhai message mat karo",
    "remove my number",
    "मुझे परेशान मत करो",
    "msg nako, call kara",
    "please stop sending the old catalogue, send me the new one",
    "mere customers ko message mat karo, wo mere hain",
    "Can you remove my number?",
)
DOUBTFUL = (
    "bas karo",
    "bas karo ab, inbox bhar diya car ke photo se",
    "Aur photo mat bhejo, ye final hai",
    "Koi offer nahi?",
    "Stop the work on Saturday, we have guests",
    "How do I stop my own ads?",
)
# Lines a buyer may well write, in the words of a stop and meant as none.
ORDINARY = (
    # For today only.
    "don't call or message me today",
    "no calls no messages today please",
    "lose this number",
    "I was blocking the date",
    "take me off the 5 pm list and put me on 6 pm",
    "DND area",
    "block my slot",
    "please block 2 seats for me",
    "I will block the flat with token",
    "can you block this number 402 for me",
    "block this unit for me",
    "I have blocked this Sunday for the visit",
    "I blocked your number by mistake, now unblocked",
    "block you 2 flats? yes",
    "Block B me flat hai kya",
    "my number is DND, please message on WhatsApp",
    "I am on DND till 5, then call",
    "phone is on DND, sorry missed your call",
    "I am in DND mode, will reply later",
    "report you made is good",
    "I will report you the status tomorrow",
    "I reported your number to my manager, he will call you",
    "report your number of flats please",
    "your report is spam folder me gaya",
    "your mail is marked as spam, please resend",
    "it went to spam, check",
    "mark this as spam? no it is genuine",
    "get me out of the list of 2BHK, add 3BHK",
    "take me off the waiting list, I got a flat",
    "take my name off the list for Saturday visit, Sunday I come",
    "strike my name off the list and add my wife's name",
    "don't add me to any group, message me directly",
    "do not add me to your group but send details here",
    "don't call or message my wife, message me",
    "do not call or message on this number, use my other number 98xxxxxx",
    "don't call or text after 9 pm",
    "no calls no messages on Sunday please, Monday is fine",
    "na call aaya na message, kab tak wait karu",
    "no call no message from your side, please reply",
    "I got no call no message from your team",
    "na phone aaya na message",
    "mera number list me daal do",
    "mera number hata do purana wala, naya add karo",
    "mera naam list se nikal do, bhai ka naam daalo",
    "maza number kadha ani navin ghala",
    "report kar dunga kal site ka",
    "block kar do flat mere liye",
    "flat block kar diya hai",
    "me number block karto flat sathi",
    "ha number block kar dunga token deke",
    "report karto tumhala udya",
    "complaint kar dunga builder ki, aap help karo",
    "stop or go? tell me",
    "stop it or I will be late",
    "not interested in 1bhk, remove it and show 2bhk",
    "wrong number remove it, correct is 98",
    "TRAI ka report bhejo",
    "end all contact with old broker, now I deal with you",
    "I will block your calendar for Monday",
    "I am DND registered but you can message me",
    "dnd on hai isliye call nahi laga",
    "stop all communication with my old number",
    "you can exclude me from the broadcast of plots, only flats",
    "get my number off your list of landlords, I am a buyer",
    "tumcha number block zala hota, ata chalu ahe",
    "my number is under DND so send on whatsapp only",
)
# These an older word list held already, so they stay held.
STILL_HELD = (
    "my number is on do not disturb at night, call in day",
    "remove me from list B and add in list A",
    "we are in do not disturb zone",
)
HEARD = (
    "I will block you",
    "blocking you now",
    "get me off this list",
    "don't call or message me",
    "stop or I will complain to TRAI",
    "na call karo na message",
    "reporting this as spam",
    "remove my number from your list",
    "mera number list se hata do",
    "maza number kadhun taka",
    "main block kar dunga",
    "aata report karto spam mhanun",
    "lose my number",
    "DND",
    "not interested please remove",
    "I have reported you",
    "आता ब्लॉक करतो",
    "मेरा नंबर हटा दो",
    "TRAI me complaint kar dunga",
    "take me off your broadcast",
)
MAY_BE = (*FIRM, *DOUBTFUL)
NEITHER = (
    "What is the price?",
    "Bus stop ke paas hai kya?",
    "haan ji",
    "I am in a meeting, message me later",
    "mala message kara",
    "block kar do 2 flats, token kal dunga",
    "I will block the unit today",
    "main aapko block nahi karunga, message karo",
    "customers say they will block you",
    "I blocked your number by mistake, sorry",
    "main boss ko report karunga",
    "Do you scrub DND numbers?",
    "mera purana number hata do",
)


@pytest.mark.parametrize("text", PLAIN)
def test_a_plain_command_ends_the_messages(text: str) -> None:
    assert rules.opt_out(text) and not rules.may_stop(text)
    # The AI has no word in it, whatever a person or a model reads.
    for read in (True, False):
        decided = rules.before(text, HOMES, window_open=True, read=read)
        assert decided == rules.Before(False, "opt_out", stop=True)


def test_what_was_a_stop_before_is_firm_and_the_rest_a_doubt() -> None:
    for text in (*FIRM, *DOUBTFUL, *PLAIN, *NEITHER):
        assert rules.firm_stop(text) is (text in FIRM), text
        # Whatever the older word list hears is held in one of the two strong ways.
        if plain_stops.spoke_of_it(intent.clauses(text), asked="?" in text):
            assert rules.opt_out(text) or rules.firm_stop(text), text
    for text in ("full stop", "bus stop", "non stop", "\U0001f6d1 sale today", "sto p"):
        assert not rules.opt_out(text) and not rules.firm_stop(text), text


@pytest.mark.parametrize("text", MAY_BE)
def test_other_words_close_nothing(text: str) -> None:
    assert not rules.opt_out(text)
    assert not rules.before(text, HOMES, window_open=True).stop
    assert not rules.before(text, HOMES, window_open=True, read=True).stop


@pytest.mark.parametrize("text", ORDINARY)
def test_a_line_that_asks_for_something_is_no_firm_stop(text: str) -> None:
    assert not rules.opt_out(text) and not rules.firm_stop(text)


@pytest.mark.parametrize(
    "text",
    [
        *HEARD,
        *STILL_HELD,
        "mera number dnd pe hai, call karo mat",
        "don't call or message me after today",
        "don't call or message me again, please remove my number",
        "take me off your list and please don't call again",
        "I told you on Monday don't call or message me",
        "send one more message and I will report you",
        "stop it or I will get you blocked",
        "my number is on DND, don't call",
    ],
)
def test_a_stop_stays_one_whatever_stands_beside_it(text: str) -> None:
    assert rules.opt_out(text) or rules.firm_stop(text)


@pytest.mark.parametrize("text", NEITHER)
def test_ordinary_words_are_neither(text: str) -> None:
    assert not rules.opt_out(text) and not rules.may_stop(text)


def test_a_tap_on_a_button_that_says_stop_counts_as_ever() -> None:
    for words in ("STOP", "Stop promotions", "band karo", "Not interested, don't message again"):
        assert intent.tapped_stop(words), words
    for words in ("Yes, tell me more", "Book a visit", "", None):
        assert not intent.tapped_stop(words), words


def test_no_yes_is_read_out_of_words_that_may_be_a_stop() -> None:
    for words in ("ok, band karo", "yes stop", "haan, message mat karo"):
        assert not intent.says_yes(words, after="stop"), words
        assert not intent.says_yes(words, after="not_interested"), words


# ----- the reading where the AI leads ----------------------------------------------------------

DOUBTFUL = "Not interested, don't message again"
FINE = {"reply": "We make kitchens for homes."}


def _doubtful(said: str = DOUBTFUL, **more: Any) -> service.Prepared:
    ready = _ready(said, **more)
    assert rules.may_stop(said) and not rules.opt_out(said)
    return ready


def test_no_reading_of_a_model_ends_a_chat() -> None:
    for said in ("Aur photo mat bhejo, ye final hai", "ads band karo", "stop my ads for two days"):
        out = _think(_doubtful(said), STOP, STOP)
        assert (out.outcome, out.reason, out.draft) == ("handoff", "may_stop", None), said
        assert out.rests, said


def test_words_that_speak_too_plainly_are_left_to_a_person() -> None:
    # No reading of a model has a word in it: nothing of ours goes out, and nothing closes.
    for said in (DOUBTFUL, "ok stop", "Please stop sending the old catalogue, send me the new one"):
        for answers in ((FINE, FINE), (STOP, STOP), (STOP, FINE)):
            out = _think(_doubtful(said), *answers)
            assert (out.outcome, out.reason, out.draft) == ("handoff", "may_stop", None), said


def test_our_word_list_against_the_model_has_it_read_once_more() -> None:
    said = "Remove my old number and add this one"
    out = _think(_doubtful(said), FINE, FINE)
    assert out.outcome == "drafted" and out.draft and "kitchens" in out.draft
    # The second time it is a stop, or there was no second time: silence, and a person reads it.
    for answers in ((FINE, STOP), (FINE,), (STOP, FINE), (STOP,)):
        out = _think(_doubtful(said), *answers)
        assert (out.outcome, out.reason, out.draft) == ("handoff", "may_stop", None), answers


def test_where_no_model_leads_a_person_reads_it() -> None:
    ready = _doubtful()
    ready.talk = None
    out = _think(ready, FINE, FINE)
    assert (out.outcome, out.reason, out.draft) == ("handoff", "may_stop", None)


def test_after_a_person_answered_the_same_words_hold_nobody_back() -> None:
    ready = _doubtful("Please stop sending the old catalogue, send me the new one")
    ready.eased = True
    assert _think(ready, FINE).outcome == "drafted"


@pytest.mark.parametrize(
    ("asked", "kind"),
    [
        ("Abhi main office mein hoon", "Theek hai, abhi disturb nahi karenge."),
        ("I am busy now", "No problem, we won't disturb you now."),
        ("Do you call at night?", "We will not disturb you at night. Is it for a home or a shop?"),
        (
            "Will you spam me if I share my number?",
            "No, we won't message you every day. Which size do you need?",
        ),
        ("Send only the price", "Sure, we will not send you anything else."),
        ("मैं अभी व्यस्त हूँ", "ठीक है, अभी आपको परेशान नहीं करेंगे।"),
    ],
)
def test_our_own_kind_words_are_never_their_stop(asked: str, kind: str) -> None:
    for auto in (True, False):
        ready = _ready(asked)
        ready.auto = auto
        out = _think(ready, {"reply": kind}, {"reply": kind})
        assert out.outcome != "opted_out" and not out.rests, (asked, out)
        if intent.stop(asked) or "anything else" in kind:
            continue
        assert out.outcome == "drafted" and kind in (out.draft or ""), (asked, out)


# ----- night and length ------------------------------------------------------------------------

NOW = datetime(2026, 11, 16, 14, 0, tzinfo=IST)


@pytest.mark.parametrize(
    ("said", "hour"),
    [
        ("kal raat 2 baje call karo", 2),
        ("rat 3 vajta call kara", 3),
        ("rat ko 3 baje call karo", 3),
        ("kal savere 4 baje phone karna", 4),
        ("kal subha 4 baje phone karna", 4),
        ("उद्या सवेरे 4 बजे फोन करना", 4),
        ("There is a rat in the shop, call me tomorrow at 4", 16),
        ("call me tomorrow night at 3", 3),
        ("उद्या पहाटे ४ वाजता फोन करा", 4),
        ("udya pahate 5 vajta call kara", 5),
        ("kal raat 8 baje call karo", 20),
        ("kal raat 12 baje call karo", 0),
        ("kal dopahar 2 baje call karo", 14),
        ("call me tomorrow at 2", 14),
        ("kal subah 11 baje call karo", 11),
        ("kal shaam 6 baje call karo", 18),
    ],
)
def test_two_at_night_is_not_two_in_the_afternoon(said: str, hour: int) -> None:
    at = when.clear(said, NOW)
    assert at is not None and at.astimezone(IST).hour == hour
    told = when.asked(said, NOW)
    assert told is not None and told.at.astimezone(IST).hour == hour


@pytest.mark.parametrize(
    "said",
    [
        "kal raat 2 baje call karo",
        "उद्या पहाटे ४ वाजता फोन करा",
        "rat 3 vajta call kara",
        "kal savere 4 baje phone karna",
    ],
)
def test_outside_the_hours_nothing_is_booked_and_two_times_are_offered(said: str) -> None:
    out = _think(_ready(said), {"reply": "Theek hai.", "step": "offer"})
    assert out.step is not None and out.step.does == "offer" and len(out.step.times) == 2
    for at in out.step.times:
        assert 9 <= at.astimezone(IST).hour < 20


LONG = (
    "We look at how your calls went in the week and tell each person on your team one thing to "
    "try, and we write that down for all of you, and we come back to it in the week after, and we "
    "tell you who needs help with what, and we sit with those people, and we do all of this for "
    "every shop you have, also for the small ones outside the town, for as long as you wish"
)


def test_one_long_sentence_is_asked_for_shorter_and_cut_where_a_part_ends() -> None:
    assert len(LONG) > service.LONGEST
    short = {"reply": "We look at your calls every week. Each person gets one thing to try."}
    out = _think(_ready("What would you do for my shop"), {"reply": f"{LONG}."}, short)
    assert out.draft and "Each person gets" in out.draft
    for step in ("none", "offer"):
        long = {"reply": f"{LONG}.", "step": step}
        out = _think(_ready("What would you do for my shop"), long, long)
        assert out.draft and len(out.draft) <= service.LONGEST, step
        assert out.draft.startswith("We look at how your calls went")
    out = _think(_ready("Send me the details"), {"reply": f"{LONG}."})
    assert out.draft and len(out.draft) > service.LONGEST


def test_a_condition_is_never_cut_off() -> None:
    said = "It is free for the first week, and we do all of it with you, " + "day by day, " * 9
    long = f"{said}{'and week by week, ' * 9}but only if you have 5 people."
    assert "only if" in service._ended_early(long, 90)
    # Nobody gets it without the condition, nor a whole screen of it: a person shortens it.
    ready = _ready("What would you do for my shop", notes="The first week is free.")
    out = _think(ready, {"reply": long}, {"reply": long})
    assert out.outcome == "handoff" and "only if" in (out.draft or "only if")
