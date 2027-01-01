"""What the AI puts forward beside its words: one thing of the shelf and up to three buttons.

The model picks by id from a short list; the program checks each id against the shelf
(``whatsapp/things.py``) and puts the message together. It never writes a button, a link or a file
name itself. "Yes" the program adds, under a question that a plain yes answers. A person reads
the words, sees the thing and the buttons, and sends them. An answer that goes by itself carries
one thing at most, when they asked for it (``fits``), and no buttons.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Any, Final

from ac_platform.lead_desk.ai_replies import holding, intent
from ac_platform.lead_desk.whatsapp import things

CALL: Final = "call"
# In the buyer's own way of writing; each reads as a wish for a call when it comes back.
YES: Final = "yes"
YES_WORDS: Final[dict[str, str]] = {
    "en": "Yes",
    "hi": "हाँ",
    "mr": "हो",
    "hinglish": "Yes",
    "minglish": "Yes",
}
CALL_WORDS: Final[dict[str, str]] = {
    "en": "Call me",
    "hi": "मुझे कॉल करें",
    "mr": "मला कॉल करा",
    "hinglish": "Call me",
    "minglish": "Call me",
}
RULE: Final = "\n".join(
    (
        "",
        "15. A person reads your reply before it is sent, and can send one thing with it. Things "
        "ready to send, by id:",
        "{things}",
        'When one of them answers their last message, put its id in "send" and say in the reply '
        'that it is here; else leave "send" empty. Never say that you send or attach anything '
        "else.",
        'In "buttons" you may put up to three ids of what they are likely to want next, also '
        '"call" for a call back, never the one in "send"; leave it empty when nothing fits.',
    )
)
# The same where nobody reads it before it goes: one thing, and no buttons.
RULE_ALONE: Final = "\n".join(
    (
        "",
        "15. One thing can go along with your reply. Things ready to send, by id:",
        "{things}",
        "When they ask for one of them, or for details, photos or a video that one of them holds, "
        'put its id in "send", say in a few words that it is here, and still give the facts that '
        'matter; else leave "send" empty. Never say that you send or attach anything else.',
    )
)
SHAPE_ALONE: Final = ', "send": "<id or empty>"'
# How a model says "no thing" when it doesn't leave the place empty.
NOTHING: Final = frozenset({"", "empty", "none", "null"})
SHAPE: Final = ', "send": "<id or empty>", "buttons": ["<id>"]'


@dataclass(frozen=True, slots=True)
class Offer:
    """What was chosen, by id only."""

    thing: str | None = None
    buttons: tuple[str, ...] = ()

    def __bool__(self) -> bool:
        return self.thing is not None or bool(self.buttons)


@dataclass(frozen=True, slots=True)
class Shown:
    """The same as it stands on the shelf now."""

    thing: things.Thing | None
    buttons: tuple[things.Option, ...]


_TELLS_PRICE: Final = re.compile(
    r"(?<!\S)(?:tariffs?|packages?|payment|emi|bha?av|dar ?patrak|kimmat|दर ?पत्रक|"
    r"पॅकेज|पैकेज|पेमेंट)(?!\S)"
)


def priced(thing: things.Thing) -> bool:
    """It tells what something costs: by its name, the name of its file, or an amount in the
    words that go with it. What stands inside a file nobody reads here."""
    if thing.id == "price_list":
        return True
    names = [thing.name, thing.media.filename or "" if thing.media is not None else ""]
    if any(
        intent.asks_price(name) or _TELLS_PRICE.search(" ".join(intent.clauses(name)))
        for name in names
    ):
        return True
    return bool(intent.money(f"{thing.text}\n{thing.words}"))


def alone(shelf: things.Shelf | None, *, prices: bool) -> things.Shelf | None:
    """What may go along with an answer nobody reads first: a price list, or what is called one,
    only where prices may be given."""
    if shelf is None:
        return None
    return replace(
        shelf,
        things=tuple(one for one in shelf.offered if prices or not priced(one)),
    )


def rule(shelf: things.Shelf | None, *, by_person: bool = True) -> str:
    """The rule the model gets, with the names of what is ready; nothing where nothing is."""
    if shelf is None or not shelf.offered:
        return ""
    names = (f"- {one.id}: {json.dumps(one.name, ensure_ascii=False)}" for one in shelf.offered)
    return (RULE if by_person else RULE_ALONE).format(things="\n".join(names))


def chosen(send: Any, buttons: Any, shelf: things.Shelf | None) -> Offer | None:
    """What the model picked: None when it promised something that isn't there. Buttons that
    lead nowhere are left out."""
    known = {one.id for one in shelf.offered} if shelf is not None else set()
    if not known:
        return Offer()  # it was told of nothing to send (``rule``)
    thing = send.strip() if isinstance(send, str) else ""
    if thing.casefold() in NOTHING:
        thing = ""
    if thing and thing not in known:
        return None
    picked: list[str] = []
    for one in buttons if isinstance(buttons, list) else []:
        if not isinstance(one, str) or one == thing or one in picked:
            continue
        if things.is_product(one):
            continue  # a product goes with its picture; its name is too long for a button
        if one in known or one == CALL:
            picked.append(one)
    return Offer(thing or None, tuple(picked[: things.MOST_BUTTONS]))


def with_yes(offer: Offer, reply: str, shelf: things.Shelf | None) -> Offer:
    """A draft that ends in a yes-or-no question gets "Yes" as its first button, where buttons go
    along at all."""
    if shelf is None or not shelf.offered or not intent.asks_yes_or_no(reply):
        return offer
    rest = tuple(one for one in offer.buttons if one != YES)
    return Offer(offer.thing, (YES, *rest)[: things.MOST_BUTTONS])


def dump(offer: Offer | None) -> str | None:
    """As the draft's row keeps it: ids of the shelf, no words."""
    if not offer:
        return None
    return json.dumps({"thing": offer.thing, "buttons": list(offer.buttons)})


def load(kept: str | None) -> Offer:
    try:
        value = json.loads(kept or "{}")
    except ValueError:
        return Offer()
    if not isinstance(value, Mapping):
        return Offer()
    thing, buttons = value.get("thing"), value.get("buttons")
    return Offer(
        thing if isinstance(thing, str) else None,
        tuple(str(one) for one in buttons) if isinstance(buttons, list) else (),
    )


def shown(offer: Offer, shelf: things.Shelf | None, said: str | None) -> Shown | None:
    """What a person sees and sends. None: the thing the words speak of isn't ready any more, so
    the words are no answer either."""
    ready = {one.id: one for one in shelf.offered} if shelf is not None else {}
    if shelf is not None:
        ready |= {one.id: one for one in shelf.products if one.ready}
    if offer.thing is not None and offer.thing not in ready:
        return None
    options = []
    for one in offer.buttons:
        if one in (CALL, YES):
            title = (CALL_WORDS if one == CALL else YES_WORDS)[holding.tongue(said)]
            options.append(things.Option(title=title))
        elif one in ready:
            options.append(things.Option(thing=one, title=ready[one].name))
    return Shown(ready[offer.thing] if offer.thing else None, tuple(options))


def words(thing: things.Thing) -> str:
    """What stands with a thing nobody wrote an answer for."""
    return thing.words or thing.name
