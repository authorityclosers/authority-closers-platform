"""Which ready message is true of this person now (research of 25 Dec 2026).

After 24 hours the chat offers one message. Most of them say something that happened:
"sorry we missed your call", "a reminder of your meeting". Each of those is offered only
while that is so, from what is stored:

- ``MISSED``: they called in the last three days and nobody has spoken to them since;
- ``TRIED``: our newest call to them in the last three days wasn't picked up;
- ``CALL_BACK``: they asked for a call and haven't had one;
- ``ASKED``: they asked for a file or details, and none went to them since;
- ``MEETING``: a meeting with them is booked;
- ``VISITED``: they came by in the last two weeks;
- ``NEW``: they came in by themselves a short while ago and nobody has been in touch yet;
- ``ENQUIRED``: they came to us, by a message, a form or a call; not from an uploaded list;
- ``BY_HAND``: an offer, a wish, a payment: nothing stored says that it is time.

Everything else, which claims nothing, may go, unless their last word was a plain no.
A seller can still pick any message by hand; this only says what is put before them.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Final
from zoneinfo import ZoneInfo

from sqlalchemy import or_, select

from ac_platform.lead_desk.ai_replies import intent
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadMeeting,
    LeadTask,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.store import (
    LeadDesk,
    call_answered,
    call_out,
    missed_call,
    outcome_known,
    reached,
)

MISSED: Final = "missed_call"
TRIED: Final = "tried_calling"
CALL_BACK: Final = "call_back"
ASKED: Final = "asked"
MEETING: Final = "meeting"
VISITED: Final = "visited"
NEW: Final = "new"
ENQUIRED: Final = "enquired"
BY_HAND: Final = "by_hand"

CALLS_WITHIN: Final = timedelta(days=3)
ASKED_WITHIN: Final = timedelta(days=14)
SOON: Final = timedelta(hours=36)
IST: Final = ZoneInfo("Asia/Kolkata")

# The ready-made messages (``wa-templates/starters.ts``) by their names.
_OURS: Final[dict[str, str]] = {
    "welcome": NEW,
    "follow_up": ENQUIRED,
    "missed_call": MISSED,
    "tried_calling": TRIED,
    "call_back": CALL_BACK,
    "details": ASKED,
    "meeting_confirmed": MEETING,
    "meeting_reminder": MEETING,
    "feedback": VISITED,
    "payment_reminder": BY_HAND,
    "offer": BY_HAND,
    "festival_greeting": BY_HAND,
    "something_new": BY_HAND,
    "hello_world": BY_HAND,  # WhatsApp's own test message
}
# What a message made elsewhere claims, by its own words.
_CLAIMS: Final[tuple[tuple[re.Pattern[str], str], ...]] = tuple(
    (re.compile(words, re.IGNORECASE), needs)
    for words, needs in (
        (
            r"missed (?:a |your |the )?call|couldn'?t (?:take|answer|pick)|कॉल हम उठा नहीं"
            r"|कॉल (?:आम्ही )?घेऊ शकलो नाही",
            MISSED,
        ),
        (
            r"tried (?:to )?(?:call|reach|contact)|(?:couldn'?t|unable to|could not) (?:reach|"
            r"connect)|बात नहीं हो पाई|बोलणे झाले नाही",
            TRIED,
        ),
        (r"asked\b.{0,40}\bfor a call|requested a call|कॉल के लिए कहा|कॉल मागितला", CALL_BACK),
        (
            r"(?:what|details|brochure|price list|documents?) you (?:had )?(?:asked|requested)"
            r"|जानकारी माँगी|मागितलेली माहिती",
            ASKED,
        ),
        (
            r"(?:meeting|visit|appointment|demo|booking)\b.{0,60}\b(?:is|has been) "
            r"(?:booked|confirmed|scheduled|fixed|on|at)\b"
            r"|remind\w*\b.{0,40}\b(?:meeting|visit|appointment|demo)"
            r"|मुलाकात|भेट \S+ ?(?:ला|साठी)",
            MEETING,
        ),
        (
            r"thank(?:s| you) for (?:your visit|visiting|coming)|आने के लिए धन्यवाद"
            r"|भेट दिल्याबद्दल धन्यवाद",
            VISITED,
        ),
        (
            r"thank(?:s| you) for (?:contacting|reaching|your (?:enquiry|inquiry|interest))"
            r"|(?:got|received|have) your (?:enquiry|inquiry)|संपर्क करने के लिए धन्यवाद"
            r"|चौकशी केल्याबद्दल धन्यवाद",
            NEW,
        ),
        (
            r"\b(?:payment|emi|invoice|fees?)\b.{0,60}\b(?:due|pending|overdue)\b"
            r"|\bhappy (?:new year|diwali|holi|eid|christmas|dussehra|ganesh)"
            r"|\bwish(?:es|ing)? you\b|शुभकामना|शुभेच्छा"
            r"|\b(?:offer|discount|\d+ ?% off)\b.{0,60}\b(?:till|until|valid|ends|only)\b"
            r"|\byour (?:order|parcel)\b",
            BY_HAND,
        ),
        (
            r"\byou (?:had |have )?(?:asked|enquired|inquired|contacted|messaged)\b"
            r"|के बारे में पूछा था|बद्दल विचारले होते",
            ENQUIRED,
        ),
    )
)
# Which of the two about a meeting fits: a reminder shortly before, else that it is booked.
_REMINDS: Final = re.compile(r"remind|याद दिला|आठवण", re.IGNORECASE)

_SENT_AS_FILE: Final[str] = (
    r"brochures?|catalogu?e?s?|price ?list|pdfs?|photos?|pics?|pictures?|images?|videos?"
    r"|floor ?plans?|layouts?"
)
_FILE: Final = re.compile(rf"\b(?:{_SENT_AS_FILE})\b|ब्रोशर|फोटो|फ़ोटो|व्हिडिओ|वीडियो", re.IGNORECASE)
# What a written answer gives them as well as a file does.
_WORDS: Final = re.compile(
    r"\b(?:location|address|details|mahiti|jaa?nkari|quotations?|quote)\b"
    r"|पत्ता|पता(?![\u0900-\u097f])|लोकेशन|माहिती|जानकारी|कोटेशन",
    re.IGNORECASE,
)
# "Send it", "भेजो", "पाठवा": asked for, whatever else the sentence says.
_SEND: Final = re.compile(
    r"\b(?:send|share|give|need|want|bhej\w*|chahiye|dijiye|dedo|de do|patha?v\w*|dya"
    r"|hava|havi|have aahet|pahije|do you have|can i (?:get|have|see))\b"
    r"|भेज|चाहिए|दीजिए|दे दो|पाठव|द्या|हवा|हवी|हवे|पाहिजे",
    re.IGNORECASE,
)
_MAYBE: Final = re.compile(r"\b(?:please|pls|plz|get|milega|milel)\b|मिलेगा|मिळेल", re.IGNORECASE)
# They have it, praise it, or it is theirs.
_HAD: Final = re.compile(
    r"\b(?:got|received|recd|saw|seen|checked|liked?|nice|good|great|super|thanks?|thank you"
    r"|sent|attached|my|our|mila|mile|mili|milal[aeiy]|dekh[aeil]\w*|pahil[aeiy]\w*)\b"
    r"|मिला|मिले|मिली|मिळाल|देख|पाहिल|बघितल|धन्यवाद|अच्छ|छान",
    re.IGNORECASE,
)
# "I'll send you the details": they are the one who sends, or who calls.
_THEMSELVES: Final[str] = r"\b(?:i|we)(?:['’]?(?:ll|ve|m|re))?(?: (?!you\b|u\b)\S+){0,2}? "
_THEY_SEND: Final = re.compile(
    _THEMSELVES + r"(?:send|sending|sent|share|sharing|shared|give|giving|gave)\b"
    r"|\b(?:bhejunga|bhejungi|bhejta|bhejti|bhejte|bhej raha|bhej rahi|pathavto|pathavte"
    r"|pathvto|pathvte)\b|भेजूंगा|भेजूंगी|भेजूँगा|भेजूँगी|भेजता|भेजती|भेज रह|पाठवतो|पाठवते",
    re.IGNORECASE,
)
_LATIN_DO: Final[str] = (
    r"(?:karo|kare|karen|karein|kariye|kariyega|kijiye|kijiyega|kardo|kar do|kar dena"
    r"|kar dijiye|kara|karna(?! (?:hai|tha|he|hoga|padega)))"
)
_CALL_ME: Final = re.compile(
    r"\b(?:call|phone|ring|fon) (?:me|us)\b"
    r"|\b(?:call|phone) (?:back|later|tomorrow|today|tonight|after|on|at|in|kal)\b"
    rf"|\b(?:call|phone|fon)(?: [^\s]+){{0,2}}? {_LATIN_DO}\b"
    r"|\b(?:want|need|request|arrange|expect\w*) (?:a |your )?call(?: ?back)?\b"
    r"|\bgive (?:me |us )?a (?:call|ring)\b"
    r"|(?:कॉल|फोन|फ़ोन)(?: \S+){0,2}? (?:करो|करें|करे|कीजिए|कीजिये|करिए|करिये|कर दो|कर दीजिए"
    r"|कर देना|करा|करावा|कराल|करशील|करता का|करना(?! (?:है|था|होगा)))(?![\u0900-\u097f])",
    re.IGNORECASE,
)
_LOOSE: Final = re.compile(
    r"(?:call|phone) (?:back|later|tomorrow|today|tonight|after|on|at|in|kal)$", re.IGNORECASE
)
# What stands right before a call that is somebody else's, or was one already.
_NOT_THEIRS: Final = re.compile(
    r"(?:\b(?:i|we|he|she|they|i['’]?ll|we['’]?ll|will|shall|to|the|your|my|last|missed|did you"
    r"|you|had|main|mai|hum))(?: \S+)? ?$",
    re.IGNORECASE,
)
_DID: Final = re.compile(r"\b(?:why|who|did|didn['’]?t|when did|kyu|kyun|kisne)\b", re.IGNORECASE)
_NO: Final[str] = (
    r"\b(?:don['’]?t|dont|do not|no|not|never|stop|mat|nako|naka|nahi|nahin|nhi)\b"
    r"|मत|नको|नका|नहीं|नाही"
)
_NOT: Final = re.compile(_NO, re.IGNORECASE)
_NOT_BEFORE: Final = re.compile(
    r"\b(?:don['’]?t|dont|do not|never|not|stop|no need(?: to)?)(?: (?:ever|please|you))? ?$",
    re.IGNORECASE,
)
_NOT_AFTER: Final = re.compile(rf"^ (?:{_NO})", re.IGNORECASE)


def _parts(text: str | None) -> list[str]:
    """The message's sentences and halves of sentences, a question with its mark."""
    found = re.findall(r"[^.!?;,\n।]+\??", (text or "")[:2000])
    return [part for each in found if (part := " ".join(each.split()))]


def needs(name: str, text: str) -> str | None:
    """What must be so before this message may be offered; None: nothing."""
    for words, what in _CLAIMS:
        if words.search(text):
            return what
    return _OURS.get(re.sub(r"_\d+$", "", name))


def _asks_for(text: str | None, thing: re.Pattern[str]) -> bool:
    for part in _parts(text):
        if not thing.search(part) or _NOT.search(part) or _THEY_SEND.search(part):
            continue
        if _SEND.search(part):
            return True
        if not _HAD.search(part) and (
            part.endswith("?") or _MAYBE.search(part) or len(part.split()) <= 3
        ):
            return True
    return False


def asks_file(text: str | None) -> bool:
    """They want a brochure, photos, the address, the details."""
    return _asks_for(text, _FILE) or _asks_for(text, _WORDS)


def asks_call(text: str | None) -> bool:
    """They want to be called: not that they will call, or that somebody did."""
    for part in _parts(text):
        for hit in _CALL_ME.finditer(part):
            before, after = part[: hit.start()], part[hit.end() :]
            if (
                _NOT_BEFORE.search(before)
                or _NOT_AFTER.search(after)
                or _NOT.search(hit.group())
                or _DID.search(before)
            ):
                continue
            if not _LOOSE.match(hit.group()) or not _NOT_THEIRS.search(before):
                return True
    return False


@dataclass(frozen=True, slots=True)
class Now:
    """What is so for one person at this moment."""

    true: frozenset[str] = field(default_factory=frozenset)
    meeting_at: datetime | None = None
    soon: bool = False
    # Their last word was a plain no: nothing is put forward that isn't about something else.
    declined: bool = False

    def fit(self, name: str, text: str) -> int | None:
        """How well a message fits: None when it isn't true now, 0 when it always may go."""
        what = needs(name, text)
        if self.declined and what in (None, ENQUIRED):
            return None
        if what is None:
            return 0
        if what not in self.true:
            return None
        if what in (NEW, ENQUIRED):
            return 0
        if what == MEETING:
            return 10 if bool(_REMINDS.search(f"{name} {text}")) is self.soon else 6
        return {MISSED: 9, ASKED: 8, CALL_BACK: 8, TRIED: 7}.get(what, 6)

    @property
    def when(self) -> str | None:
        """The booked time as a message says it: "Saturday 26 December, 11:00 am"."""
        if self.meeting_at is None:
            return None
        local = self.meeting_at.astimezone(IST)
        half = "pm" if local.hour >= 12 else "am"
        return f"{local:%A} {local.day} {local:%B}, {local.hour % 12 or 12}:{local:%M} {half}"


def _at(message: LeadWhatsAppMessage) -> datetime:
    return message.meta_time or message.created_at


async def now_for(desk: LeadDesk, lead: Lead, messages: Sequence[LeadWhatsAppMessage]) -> Now:
    """``messages``: the newest of the chat, oldest first."""
    now = desk.now
    true: set[str] = set()
    rows = (
        await desk.db.execute(
            select(LeadEvent.id, LeadEvent.kind, LeadEvent.data, LeadEvent.created_at)
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.kind.in_(("call", "result")),
                LeadEvent.created_at >= now - ASKED_WITHIN,
            )
            .order_by(LeadEvent.created_at)
        )
    ).all()
    hidden = await desk._private_calls(now - ASKED_WITHIN, lead_id=lead.id) if rows else ()
    spoke: datetime | None = None  # when somebody here last called, or noted a result
    last_call: tuple[datetime, Any] | None = None
    for event_id, kind, data, at in rows:
        if str(event_id) in hidden:
            continue
        if missed_call(kind, data):
            if at >= now - CALLS_WITHIN:
                true.add(MISSED)
        elif reached(kind, data):
            true.discard(MISSED)
            spoke = at
        if kind == "call":
            last_call = (at, data)
    wrote = max((_at(m) for m in messages if m.direction == "in"), default=None)
    if last_call is not None:
        at, data = last_call
        if (
            at >= now - CALLS_WITHIN
            and call_out(data)
            and outcome_known(data)
            and not call_answered(data)
            and (wrote is None or wrote < at)
        ):
            true.add(TRIED)
    gave: datetime | None = None  # a file, or the details, went to them
    wrote_back: datetime | None = None  # somebody here answered in words
    for message in messages:
        if message.direction != "out" or message.status == "failed":
            continue
        if message.kind in ("document", "image", "video", "location") or (
            message.template_name and needs(message.template_name, message.body or "") == ASKED
        ):
            gave = _at(message)
        elif message.template_name is None and message.kind in ("text", "interactive"):
            wrote_back = _at(message)
            if "http" in (message.body or ""):
                gave = wrote_back
    declined = False
    for message in messages:
        at = _at(message)
        if message.direction != "in":
            continue
        if message.body and message.kind != "reaction":
            declined = intent.not_interested(message.body)
        if at < now - ASKED_WITHIN or (message.media or {}).get("aside"):
            continue
        if asks_call(message.body) and (spoke is None or spoke < at):
            true.add(CALL_BACK)
        if (_asks_for(message.body, _FILE) and (gave is None or gave < at)) or (
            _asks_for(message.body, _WORDS)
            and max(filter(None, (gave, wrote_back)), default=at) <= at
        ):
            true.add(ASKED)
    if ASKED not in true and await desk.db.scalar(
        select(LeadTask.id)
        .where(
            LeadTask.tenant_id == desk.tenant_id,
            LeadTask.lead_id == lead.id,
            LeadTask.kind == "send_file",
            LeadTask.status == "open",
        )
        .limit(1)
    ):
        true.add(ASKED)
    meeting_at: datetime | None = None
    for status, starts_at, mode in (
        await desk.db.execute(
            select(LeadMeeting.status, LeadMeeting.starts_at, LeadMeeting.mode).where(
                LeadMeeting.tenant_id == desk.tenant_id,
                LeadMeeting.lead_id == lead.id,
                or_(
                    (LeadMeeting.status == "scheduled") & (LeadMeeting.starts_at > now),
                    (LeadMeeting.status == "done")
                    & (LeadMeeting.starts_at >= now - ASKED_WITHIN)
                    & (LeadMeeting.starts_at <= now),
                ),
            )
        )
    ).tuples():
        if status == "scheduled":
            meeting_at = starts_at
            true.add(MEETING)
        elif mode == "in_person":  # a call on Zoom was no visit
            true.add(VISITED)
    if lead.source != "csv" or wrote is not None or MISSED in true:
        true.add(ENQUIRED)
    if (
        lead.source != "csv"
        and lead.created_at >= now - CALLS_WITHIN
        and wrote is None
        and spoke is None
        and not any(m.direction == "out" and m.status != "failed" for m in messages)
    ):
        true.add(NEW)
    return Now(
        frozenset(true),
        meeting_at,
        soon=meeting_at is not None and meeting_at - now <= SOON,
        declined=declined,
    )
