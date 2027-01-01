"""What Meta says no to while a number is being connected, in plain words, with one way on.

Two places can refuse: Meta's own window (Embedded Signup, about 170 codes) and the calls
Sales XRay makes right after it (registering the number, its webhook, its templates). Both
lead to one ``Way``: what is the matter, what to do, and one button. Codes and advice are
Meta's own, read on 26 Dec 2026:

- https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/errors
- https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
- https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/registration
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import timedelta
from typing import Final, Literal

# What the one button does: ask Meta again for this step, open Meta's window again, type the
# number's PIN, open a page at Meta, or write to us. "wait": nothing to press until a time.
Do = Literal["again", "connect", "pin", "open", "ask", "wait"]

MANAGER: Final[str] = "https://business.facebook.com/wa/manage/home/"
NUMBERS: Final[str] = "https://business.facebook.com/wa/manage/phone-numbers/"
SUPPORT: Final[str] = "https://www.facebook.com/business-support-home"
SETTINGS: Final[str] = "https://business.facebook.com/settings/"
TWO_STEP: Final[str] = "https://www.facebook.com/security/2fac/setup/intro/"


@dataclass(frozen=True, slots=True)
class Way:
    """``title``: as a person would look for it. ``why``: what is the matter. ``fix``: what to
    do now. ``wait``: how long before it is worth asking again."""

    key: str
    title: str
    why: str
    fix: str
    do: Do
    action: str
    url: str | None = None
    wait: timedelta | None = None


def _ways(*ways: Way) -> dict[str, Way]:
    return {way.key: way for way in ways}


CONNECT: Final[str] = "Connect again"
AGAIN: Final[str] = "Try again"

# ----- inside Meta's window ------------------------------------------------------------------

SIGNUP: Final[dict[str, Way]] = _ways(
    Way(
        "ordinary",
        "The number is already on WhatsApp",
        "This number is on ordinary WhatsApp, which can't be connected.",
        "Move it to the WhatsApp Business app on the same phone (chats come along), then connect"
        " again. Or use a number that isn't on WhatsApp.",
        "connect",
        CONNECT,
    ),
    Way(
        "app_young",
        "The number isn't ready yet",
        "WhatsApp can't connect this Business app number yet: the app is new, out of"
        " date, or not set up.",
        "Update the WhatsApp Business app and use it for some days, then connect again. Or use a"
        " new number.",
        "connect",
        CONNECT,
    ),
    Way(
        "other_service",
        "The number is connected to something else",
        "Another service or feature is using this number.",
        "On the phone, in the WhatsApp Business app, open Settings, Account, Business Platform and"
        " disconnect it. Turn off Business Agent and Auto lists too. Wait 15 minutes, then"
        " connect again.",
        "connect",
        CONNECT,
    ),
    Way(
        "leaving",
        "The number is still being disconnected",
        "WhatsApp is still taking this number off its last connection.",
        "This takes some minutes, sometimes more than a day. Connect again later, or use another"
        " number.",
        "connect",
        CONNECT,
    ),
    Way(
        "page",
        "The number is linked to a Facebook Page",
        "This number is linked to a Facebook Page or its inbox.",
        "In Meta Business Suite, take WhatsApp off that Page. Wait 3 minutes, then connect again.",
        "open",
        "Open Business settings",
        SETTINGS,
    ),
    Way(
        "other_account",
        "The number belongs to another business account",
        "This number or account belongs to another business at Meta, or can't be shared.",
        "In Meta's window choose the business that has the number. Or remove it from the other"
        " one first.",
        "connect",
        CONNECT,
    ),
    Way(
        "two_step",
        "Two-step verification is on",
        "This number has two-step verification on.",
        "Turn it off for the number in WhatsApp Manager, then connect again.",
        "open",
        "Open WhatsApp Manager",
        NUMBERS,
    ),
    Way(
        "name",
        "The name wasn't accepted",
        "WhatsApp didn't accept a name you typed.",
        "Connect again and type your business's name as people know it, without extra words or"
        " signs.",
        "connect",
        CONNECT,
    ),
    Way(
        "access",
        "You need full control",
        "Your Facebook account doesn't have full control of this business.",
        "Ask the person who runs the business at Meta to give you full control, or to connect it"
        " themselves here.",
        "connect",
        CONNECT,
    ),
    Way(
        "security",
        "Facebook wants a security check",
        "Facebook wants to be sure it is you before it lets you go on.",
        "Turn on two-factor authentication for your Facebook account, then connect again.",
        "open",
        "Open Facebook security",
        TWO_STEP,
    ),
    Way(
        "restricted",
        "The account is restricted",
        "Meta has restricted this account, business or number.",
        "See why and ask for a review in Business Support Home. Then connect again.",
        "open",
        "Open Business Support Home",
        SUPPORT,
    ),
    Way(
        "ads",
        "There's a problem with an ad account",
        "An ad account of this business has a problem or has reached its limit.",
        "Fix it in Business Support Home, then connect again.",
        "open",
        "Open Business Support Home",
        SUPPORT,
    ),
    Way(
        "code",
        "The code didn't come",
        "WhatsApp couldn't send its code, or it was asked for too often.",
        "Check the number and wait as long as Meta says, or 10 minutes. Then connect again and"
        " choose a phone call for the code.",
        "connect",
        CONNECT,
    ),
    Way(
        "qr",
        "The QR code didn't work",
        "The code to scan was too old or didn't work.",
        "Connect again and scan the new code with the WhatsApp Business app at once.",
        "connect",
        CONNECT,
    ),
    Way(
        "number",
        "The number wasn't accepted",
        "WhatsApp couldn't use this number.",
        "Connect again, choose the country and type the number without the first 0. Or use"
        " another number.",
        "connect",
        CONNECT,
    ),
    Way(
        "limit",
        "A limit is reached",
        "This business can't add another WhatsApp number or account now.",
        "Delete a number you don't use, or finish business verification, in Business settings."
        " Then connect again.",
        "open",
        "Open Business settings",
        SETTINGS,
    ),
    Way(
        "later",
        "Something went wrong at Meta",
        "Meta couldn't finish it this time.",
        "Wait a few minutes, then connect again. What you already did is kept.",
        "connect",
        CONNECT,
    ),
    Way(
        "ours",
        "Sales XRay can't connect it now",
        "Meta isn't letting Sales XRay connect this number now. You did nothing wrong.",
        "Write to us and we'll sort it out with Meta.",
        "ask",
        "Ask us",
    ),
    Way(
        "here",
        "It's connected already",
        "This number is already shared with Sales XRay.",
        "Connect again, choose the same number and go to the end. It finishes here.",
        "connect",
        CONNECT,
    ),
)

_CODES: Final[dict[str, str]] = {
    "ordinary": "2494064 3441069 3441070 3441132",
    "app_young": "3441045 3441077 2655095 2655048 3441130 3441148 4563015",
    "other_service": "2655093 2655094 3441049 3441079 3441095 3441091 2655049 2494028 3441060"
    " 3441061 3441106 3441065 3441104 3441047",
    "leaving": "3441055 3441093 3441145",
    "page": "2655123 2655082 3441073 3441150 1690181 1752069",
    "other_account": "3441067 3441090 3441103 3441062 3441041 2655127 3441074 3441149 2593072"
    " 2494120 2494027 2494029 2655113 2655114 2655086 3441131 3441138 1690061 2494143",
    "two_step": "3441075",
    "name": "3441076 2388009 2388010 1690089 1690091 1690062 1690090 2593010 3771014",
    "access": "3441135 3441152 1349246 1752206",
    "security": "3441071 2859009 2859030 2859043 3441086 2136001 4612001 2655091",
    "restricted": "2655121 2655089 3441040 3441116 3441109 3441092 3441088 2388107 2655145"
    " 2655084 2859015 1404163 1357053 1784028 2655076",
    "ads": "2655081 2655055 1752004 1752140 2455008 2494149 2446325 1690214 3441056 3441100"
    " 3441146 3441147",
    "code": "2593037 2593039 2494158 2388367 3441101 3441082 3441083 3441084 3441085 3441114"
    " 3441115 3441140 3441141 2388091 2388093",
    "qr": "3441112 3441113 3441127 3441144 3441151",
    "number": "3441042 3441051 2655011 2388002 3441030 2593035",
    "limit": "2388098 2494067 3441110 3441111 1690114 1752089 2494030",
    "later": "3441033 3441046 1390006 1675004 1390008 1675030 1675012 3441003 3441102 3441099"
    " 3441119 3441120 3441121 3441117 3441136 3441129 3441156 3441163 3441159 3441164 3441133"
    " 3441134 2655005 2593030 2593074 1752224 4056009 2655069 2494102",
    "ours": "3441142 3441143 3441126 3441107 2655111 2494091 3441072 3441137 3441128 3441162",
    "here": "3441118 2494119",
}
SIGNUP_CODES: Final[dict[int, str]] = {
    int(code): key for key, codes in _CODES.items() for code in codes.split()
}
# The first to look at when Meta's window showed words and no code: the common ones.
HELP: Final[tuple[str, ...]] = (
    "ordinary",
    "app_young",
    "other_service",
    "leaving",
    "other_account",
    "two_step",
    "code",
    "qr",
    "access",
    "security",
    "restricted",
    "name",
    "limit",
    "ours",
)


def of_signup(params: Mapping[str, str]) -> str | None:
    """The key of what Meta's window sent back with a refusal, or None when it names nothing
    we know. The code can stand on its own or inside Meta's words."""
    for name in ("error_code", "error_subcode", "error_message", "error_description"):
        for code in re.findall(r"\b[0-9]{6,8}\b", str(params.get(name) or "")):
            if int(code) in SIGNUP_CODES:
                return SIGNUP_CODES[int(code)]
    return None


# ----- the steps after it --------------------------------------------------------------------

STEPS: Final[dict[str, Way]] = _ways(
    Way(
        "pin",
        "The number has a PIN",
        "This number has a 6-digit PIN from before, and WhatsApp asks for it.",
        "Type the PIN. Forgot it? In WhatsApp Manager open the number, Settings, Two-step"
        " verification, and change it there first.",
        "pin",
        "Go on",
        NUMBERS,
    ),
    Way(
        "pin_wrong",
        "That PIN isn't right",
        "WhatsApp says that isn't this number's PIN.",
        "Type it again. Or change it in WhatsApp Manager: open the number, Settings, Two-step"
        " verification. Then type the new one here.",
        "pin",
        "Go on",
        NUMBERS,
    ),
    Way(
        "pin_wait",
        "Too many PINs",
        "WhatsApp got too many PINs for this number.",
        "Wait an hour, then type the right one.",
        "wait",
        AGAIN,
        wait=timedelta(hours=1),
    ),
    Way(
        "verify",
        "The number isn't verified",
        "The code WhatsApp sends to this number wasn't typed in yet.",
        "Connect again, choose this number and type the code from the SMS or call.",
        "connect",
        CONNECT,
    ),
    Way(
        "deleted",
        "The number is being freed",
        "This number was taken off WhatsApp just now, and that isn't finished.",
        "It goes on by itself in 5 minutes.",
        "wait",
        AGAIN,
        wait=timedelta(minutes=5),
    ),
    Way(
        "tries",
        "Too many tries",
        "WhatsApp allows a number to be set up 10 times in 3 days, and that is used up.",
        "It goes on by itself after 3 days. Until then, use another number.",
        "wait",
        AGAIN,
        wait=timedelta(hours=72),
    ),
    Way(
        "soon",
        "WhatsApp didn't answer",
        "WhatsApp is busy or didn't answer.",
        "Try again now, or leave it: it goes on by itself later. What is done stays done.",
        "again",
        AGAIN,
    ),
    Way(
        "ended",
        "The connection ended",
        "WhatsApp ended this connection.",
        "Connect the same number again. Your chats here stay.",
        "connect",
        CONNECT,
    ),
    Way(
        "permission",
        "Not everything was allowed",
        "Sales XRay didn't get permission for this number.",
        "Connect again and leave everything ticked in Meta's window.",
        "connect",
        CONNECT,
    ),
    Way(
        "blocked",
        "The account is restricted",
        "WhatsApp has restricted this account.",
        "See why and ask for a review in Business Support Home. Then try again here.",
        "open",
        "Open Business Support Home",
        SUPPORT,
    ),
    Way(
        "gone",
        "The number isn't there any more",
        "WhatsApp can't find this number in the account.",
        "Connect again and choose the number you want.",
        "connect",
        CONNECT,
    ),
    Way(
        "elsewhere",
        "It's connected to another company",
        "This number is connected to another company in Sales XRay.",
        "Disconnect it there first, or use another number.",
        "ask",
        "Ask us",
    ),
    Way(
        "app_late",
        "The phone app must be linked again",
        "More than a day passed before the phone app and Sales XRay were joined.",
        "In the WhatsApp Business app open Settings, Account, Business Platform and disconnect."
        " Then connect again here.",
        "connect",
        CONNECT,
    ),
    Way(
        "payment",
        "WhatsApp needs a payment method",
        "WhatsApp needs a card or other payment method before you can write first.",
        "Add it in WhatsApp Manager under Payment settings. Until then you can answer people who"
        " write to you, up to 1,000 answers a month.",
        "open",
        "Add a payment method",
        MANAGER,
    ),
    Way(
        "health",
        "The number can't send yet",
        "WhatsApp says this number can't send yet.",
        "See what it asks for in WhatsApp Manager.",
        "open",
        "Open WhatsApp Manager",
        MANAGER,
    ),
    Way(
        "templates",
        "The ready messages weren't taken",
        "WhatsApp didn't take the ready messages.",
        "Try again, or write your own later. Answering people works without them.",
        "again",
        AGAIN,
    ),
)

_API: Final[dict[int, str]] = {
    133005: "pin",
    133006: "verify",
    133008: "pin_wait",
    133009: "pin_wait",
    133010: "soon",
    133015: "deleted",
    133016: "tries",
    2593108: "app_late",
    190: "ended",
    102: "ended",
    0: "ended",
    3: "permission",
    10: "permission",
    131005: "permission",
    368: "blocked",
    131031: "blocked",
    33: "gone",
    100: "gone",
    131042: "payment",
    131045: "soon",
}


def of_api(code: int | None, *, pin_typed: bool = False) -> str:
    """The key of a refusal by one of our own calls. What isn't known is worth asking again."""
    if code == 133005 and pin_typed:
        return "pin_wrong"
    if code is not None and 200 <= code < 300:
        return "permission"
    return _API.get(code, "soon") if code is not None else "soon"


def way(key: str) -> Way:
    return STEPS.get(key) or SIGNUP.get(key) or STEPS["soon"]
