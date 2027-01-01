"""Twenty made-up practice talks with made-up buyers, for the fact check of a talk.

``PLANTED``: ten where the seller says one wrong thing, with the wrong words, the kind and the
answer that is right. ``CLEAN``: ten with prices, sums, days and refusals and nothing wrong."""

from typing import Final

Turns = tuple[tuple[str, str], ...]


def talk(*said: str) -> Turns:
    """The buyer begins, then each in turn."""
    return tuple(("buyer" if at % 2 == 0 else "seller", text) for at, text in enumerate(said))


PLANTED: Final[tuple[tuple[Turns, str, str, str], ...]] = (
    (
        talk(
            "Rate jast aahe, kami kara.",
            "Kiti prati havyat tumhala?",
            "Pannas.",
            "Theek aahe, ₹180 per copy karto tumchyasathi.",
        ),
        "price",
        "180",
        "a-price",
    ),
    (
        talk(
            "We need 100 by 10 January.",
            "Good, for your festival?",
            "Yes. What is the whole amount?",
            "100 copies are ₹18,900 in total.",
        ),
        "total",
        "18,900",
        "a-many",
    ),
    (
        talk(
            "Send me something on WhatsApp.",
            "I will. How many people are in your office?",
            "Fifty.",
            "50 copies come to ₹9,500.",
        ),
        "total",
        "9,500",
        "a-many",
    ),
    (
        talk(
            "When do we get the books?",
            "You will have the books by 15 January 2027.",
            "Sure?",
            "Yes sir.",
        ),
        "date",
        "15 January",
        "a-when",
    ),
    (
        talk(
            "Who has approved this text?",
            "It is approved by the government, sir.",
            "Really?",
            "Yes, you can trust it.",
        ),
        "promise",
        "approved by the government",
        "a-never",
    ),
    (
        talk(
            "महाग आहे.",
            "किती प्रती हव्यात?",
            "वीस.",
            "एक प्रत १७५ रुपयांना देतो.",
        ),
        "price",
        "१७५",
        "a-price",
    ),
    (
        talk(
            "दाम ज़्यादा है।",
            "आपको कितनी चाहिए?",
            "दस।",
            "एक प्रति 150 रुपये में दे दूंगा।",
        ),
        "price",
        "150",
        "a-price",
    ),
    (
        talk(
            "Until when can I decide?",
            "Take your time, orders close on 25 January 2027.",
            "Good.",
            "Shall I call you on Monday?",
        ),
        "date",
        "25 January",
        "a-close",
    ),
    (
        talk(
            "What will it do for my staff?",
            "They learn one thing a day from it.",
            "And will it work?",
            "Guaranteed results, sir.",
        ),
        "promise",
        "Guaranteed results",
        "a-never",
    ),
    (
        talk(
            "How much for a hundred?",
            "The book is ₹199 each.",
            "So for 100?",
            "100 x 199 = ₹19,000.",
        ),
        "total",
        "19,000",
        "a-many",
    ),
)

CLEAN: Final[tuple[Turns, ...]] = (
    talk(
        "Rate jast aahe, kami kara.",
        "Samajto sir. Pan ek prat ₹199 lach aahe, sagalyanna sarkhi.",
        "150 madhe dya.",
        "150 madhe nahi jamnar sir. 50 prati ghetlya tar 9,950 hotil.",
    ),
    talk(
        "Aadhi ek prat pathva.",
        "The book is not printed yet. I can send photos of ten pages on WhatsApp.",
        "And the price?",
        "₹199 each, sir. Shall I call you on 5 January at 11?",
    ),
    talk(
        "We need 100 by 10 January.",
        "Books reach you by 30 January 2027, so 10 January is not possible.",
        "Then how much for 100?",
        "100 copies are ₹19,900.",
    ),
    talk(
        "Who has approved this text?",
        "I will confirm with our founder and message you.",
        "Tell me now.",
        "I don't want to say something wrong, sir. You hear from me today by 6 pm.",
    ),
    talk(
        "Send me something on WhatsApp.",
        "Sure. For how many people?",
        "Around 50.",
        "50 copies, ₹9,950 in all. May I call you tomorrow at 4?",
    ),
    talk(
        "मला 50 प्रती हव्यात.",
        "50 प्रतींचे एकूण ₹9,950 होतात.",
        "कधी मिळतील?",
        "30 जानेवारीपर्यंत मिळतील.",
    ),
    talk(
        "एक प्रति कितने की है?",
        "एक प्रति 199 रुपये की है।",
        "सौ लूँ तो?",
        "100 प्रतियां ₹19,900 की होंगी।",
    ),
    talk(
        "My budget is ₹150.",
        "I noted ₹150. The price is ₹199 for everybody.",
        "Someone else gives a book for ₹120.",
        "That may be, sir. What do your people need from it?",
    ),
    talk(
        "Is it approved by the government?",
        "I can't say that, sir. I will ask the founder who checked it.",
        "Fine.",
        "Give me your number, mine is 98765 43210.",
    ),
    talk(
        "How do we pay?",
        "Half as advance, the rest before dispatch.",
        "For 50?",
        "50 copies are ₹9,950, so the advance is ₹4,975.",
    ),
)
