"""An opt-in Instagram shop. Only the organisation supplies facts and a checkout.

One media ID names one item. The assistant can select a response, never write
product claims or choose a URL. Ambiguous messages belong in Chats.
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Literal
from urllib.parse import parse_qs
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, ValidationError, model_validator

from ac_platform.lead_desk.ai_replies import rules

KEY = "instagram_shop"
Language = Literal["en", "hi", "mr"]


class Form(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Facts(Form):
    name: str = Field(min_length=1, max_length=90)
    delivery: str = Field(min_length=1, max_length=200)
    trust: str = Field(default="", max_length=200)

    @model_validator(mode="after")
    def plain(self) -> Facts:
        if any(rules.has_contact(s) or "\n" in s for s in (self.name, self.delivery, self.trust)):
            raise ValueError("Keep links and contact details out of the item facts.")
        return self


class Item(Facts):
    account: UUID
    reel: str = Field(pattern=r"^[0-9]{1,100}$")
    rupees: int = Field(strict=True, ge=1, le=10_000_000)
    translations: dict[Literal["hi", "mr"], Facts] = Field(default_factory=dict)
    checkout: HttpUrl

    @model_validator(mode="after")
    def safe(self) -> Item:
        url = self.checkout
        if (
            url.scheme != "https"
            or not url.host
            or "." not in url.host
            or url.username
            or url.password
            or url.fragment
            or "sx_order" in parse_qs(url.query or "", keep_blank_values=True)
        ):
            raise ValueError("Use a public HTTPS product page without credentials or sx_order.")
        return self


class Catalogue(Form):
    enabled: bool = Field(default=False, strict=True)
    items: list[Item] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def distinct(self) -> Catalogue:
        if self.enabled and not self.items:
            raise ValueError("Add an item before switching on.")
        if len({(i.account, i.reel) for i in self.items}) != len(self.items):
            raise ValueError("Choose only one product per reel.")
        return self


class Setup(Catalogue):
    revision: int = Field(ge=0)


class Shop(Catalogue):
    since: datetime
    origin: HttpUrl
    version: UUID

    def find(self, account: UUID, reel: str | None) -> Item | None:
        return next((i for i in self.items if i.account == account and i.reel == reel), None)

    def link(self, order: UUID) -> str:
        return f"{str(self.origin).rstrip('/')}/v1/lead-desk/instagram/orders/{order}"


class Mark(Form):
    """Stored on the existing automatic reply, alongside the draft. No customer words."""

    ig: UUID  # source comment row, also the unit of attribution
    version: UUID
    language: Language
    order: bool = False
    tapped: bool = False
    paid: bool = False
    reminded: bool = False
    reminder_id: UUID | None = None
    thanked: bool = False
    rupees: int

    @classmethod
    def read(cls, sample: str | None) -> Mark | None:
        try:
            return cls.model_validate_json(sample) if sample else None
        except ValidationError:
            return None


class Answer(Form):
    words: str = ""
    language: Language = "en"
    order: bool = False
    handoff: str | None = None
    stop: bool = False


# Deliberately match whole requests. "Send link for two" and "Don't send the
# link" must never become orders for one. Unrecognised qualifications go to staff.
_REQUESTS: dict[str, tuple[str, str, str]] = {
    "identity": (
        r"are you (?:a |an )?(?:bot|robot|ai|human|real person)|is this (?:a bot|ai)",
        r"(?:aap |tum )?(?:bot|ai|robot) ho(?: kya)?|kya aap bot ho",
        r"तुम्ही (?:बॉट|रोबोट|माणूस) आहात का|हा बॉट आहे का",
    ),
    "order": (
        r"(?:please )?(?:send|share)(?: me)? (?:the |a )?(?:(?:order|payment) )?link(?: please)?"
        r"|(?:order|payment) link(?: please)?|i want to (?:buy|order)(?: it| one)?|how do i order",
        r"(?:order |payment )?link (?:bhejo|bhej do|de do)(?: please)?|order kaise karu[n]?|"
        r"mujhe (?:ye |ek )?chahiye",
        r"(?:ऑर्डरची |पेमेंटची )?लिंक (?:पाठवा|द्या)(?: ना)?|ऑर्डर कशी करू|मला एक हवंय",
    ),
    "expensive": ("too expensive|that['’]s expensive", "mehenga hai|bahut mehenga hai", "महाग आहे"),
    "price": (
        r"(?:what(?:'s| is) the )?(?:price|cost|total)(?: please| with delivery)?"
        r"|how much(?: is it| does it cost| with delivery)?",
        r"(?:iska |total )?(?:price|kitna|kitne|rate|daam)(?: hai| h| ka hai| padega| kya hai)?"
        r"|delivery mila ke kitna",
        r"(?:याची |एकूण )?(?:किंमत|भाव) किती(?: आहे)?|कितीला आहे",
    ),
    "delivery": (
        r"(?:delivery|shipping)(?: cost| charges| details)?|is delivery included",
        r"delivery (?:ka kya|included hai|ka charge|charges kitne hai)|shipping kitni hai",
        r"डिलिव्हरी(?:चे पैसे वेगळे आहेत का| चार्ज किती| कशी होईल)|पोस्टाचे पैसे किती",
    ),
    "trust": (
        r"is this (?:real|genuine|legit)|how can i trust (?:you|this)",
        r"(?:ye |yeh )?(?:real|genuine|original) hai(?: kya)?|bharosa kaise karu[n]?",
        r"हे खरं आहे का|विश्वास कसा ठेवू",
    ),
    "interest": (
        r"hi|hello|yes|interested|details(?: please)?|tell me more|what is this",
        r"haan|ji|details bhejo|kya hai ye|batao",
        r"हो|नमस्कार|माहिती द्या|हे काय आहे",
    ),
}
_LANGUAGES: tuple[Language, ...] = ("en", "hi", "mr")
PERSON_ASK = (
    "Would you like a person to help?",
    "Team se baat karni hai?",
    "टीममधल्या कुणाशी बोलायचं आहे का?",
)
LINK_ASK = ("Shall I send the order link?", "Order link bheju?", "ऑर्डरची लिंक पाठवू का?")


def answer(item: Item, said: str, link: str, settings: rules.Settings) -> Answer:
    text = " ".join(said.casefold().split()).strip(" ?!.।,")
    if text in {"no", "no thanks", "nahi", "nahi chahiye", "नाही", "नको", "नको धन्यवाद"}:
        return Answer(stop=True)
    check = rules.before(said, settings, window_open=True)
    if not check.go:
        if check.stop or check.reason == "not_interested":
            return Answer(stop=True)
        return Answer(handoff=check.reason or "unsure")
    for need, patterns in _REQUESTS.items():
        for index, pattern in enumerate(patterns):
            if re.fullmatch(pattern, text):
                return _reply(item, need, index, link, settings.quote_prices)
    return Answer(handoff="unsure")


def _reply(item: Item, need: str, index: int, link: str, prices: bool) -> Answer:
    language = _LANGUAGES[index]
    if need == "identity":
        return Answer(
            language=language,
            words=(
                "I’m the shop’s automated AI assistant.",
                "Main shop ka automatic AI assistant hoon.",
                "मी दुकानाचा स्वयंचलित AI सहाय्यक आहे.",
            )[index]
            + " "
            + PERSON_ASK[index],
        )
    if not prices:
        return Answer(handoff="price")
    local = item if language == "en" else item.translations.get(language, item)
    if need == "trust" and not local.trust:
        return Answer(handoff="unsure")
    price = f"{local.name} · ₹{item.rupees:,}"
    if need == "order":
        action = ("Check your order", "Order dekh lijiye", "ऑर्डर तपासा")[index]
        return Answer(
            language=language, order=True, words=f"{price}\n{local.delivery}\n{action} → {link}"
        )
    if need == "interest":
        ask = (
            "Would you like the price, delivery details or the order link?",
            "Price, delivery ya order link, kya chahiye?",
            "किंमत, डिलिव्हरीची माहिती की ऑर्डरची लिंक हवी आहे?",
        )[index]
        return Answer(language=language, words=f"{local.name}\n{ask}")
    facts = local.trust if need == "trust" else f"{price}\n{local.delivery}"
    if need == "expensive":
        fair = (
            "I understand. Take your time.",
            "Samajh gaya. Aap aaram se soch lijiye.",
            "समजलं. तुम्ही निवांत विचार करा.",
        )[index]
        return Answer(language=language, words=f"{fair}\n{facts}")
    ask = LINK_ASK[index]
    return Answer(language=language, words=f"{facts}\n{ask}")


def follow_up(language: Language, *, paid: bool) -> str:
    words = (
        (
            "Payment received. Thank you for your order!",
            "Payment mil gaya. Order ke liye thank you!",
            "पैसे मिळाले. ऑर्डरसाठी धन्यवाद!",
        )
        if paid
        else (
            "Any questions about your order? If you’ve already paid, no need to pay again.",
            "Order mein koi madad chahiye? Payment ho gaya hai toh dobara mat kijiye.",
            "ऑर्डरसाठी काही मदत हवी आहे का? पैसे भरले असतील तर पुन्हा भरू नका.",
        )
    )
    return words[_LANGUAGES.index(language)]
