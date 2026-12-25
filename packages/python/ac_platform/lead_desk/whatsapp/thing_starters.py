"""What a company of each trade usually sends: the names its shelf starts with and the
questions its buyers ask (``things.py``). Names fit a button (20 letters) or a list's row (24).
The answers are always the company's own: none stands here."""

from __future__ import annotations

from typing import Final

from ac_platform.lead_desk.company_profile.trades import OTHER

# In the order of the shelf.
SLOTS: Final[tuple[str, ...]] = (
    "price_list",
    "brochure",
    "picture",
    "video",
    "place",
    "hours",
    "website",
    "instagram",
    "reviews",
    "booking",
    "pay",
)
_SAME: Final[dict[str, str]] = {
    "hours": "Opening hours",
    "website": "Website",
    "instagram": "Instagram",
    "reviews": "Reviews",
    "pay": "How to pay",
}
# price list, brochure, picture, video, place, booking
_NAMES: Final[dict[str, tuple[str, str, str, str, str, str]]] = {
    "property": (
        "Price list",
        "Project brochure",
        "Floor plan",
        "Site video",
        "Site location",
        "Book a site visit",
    ),
    "coaching": (
        "Course fees",
        "Course brochure",
        "Timetable",
        "Demo class video",
        "Centre location",
        "Book a demo class",
    ),
    "insurance": (
        "Plans we offer",
        "Plan brochure",
        "Papers you need",
        "How it works",
        "Office location",
        "Book a call",
    ),
    "loans": (
        "Loans we offer",
        "Loan brochure",
        "Papers you need",
        "How it works",
        "Office location",
        "Book a call",
    ),
    "solar": (
        "Price list",
        "Solar brochure",
        "Our work",
        "Site video",
        "Office location",
        "Book a site survey",
    ),
    "software": (
        "Plans and prices",
        "Product brochure",
        "Screenshot",
        "Demo video",
        "Office location",
        "Book a demo",
    ),
    "agency": (
        "Packages",
        "Company profile",
        "Our work",
        "Showreel",
        "Office location",
        "Book a meeting",
    ),
    "clinic": (
        "Fee list",
        "Clinic brochure",
        "Our clinic",
        "Clinic video",
        "Clinic location",
        "Book a visit",
    ),
    "travel": (
        "Package prices",
        "Trip plan",
        "Trip picture",
        "Trip video",
        "Office location",
        "Plan a trip",
    ),
    "b2b_supply": (
        "Rate list",
        "Product catalogue",
        "Product picture",
        "Factory video",
        "Factory location",
        "Order form",
    ),
    "interiors": (
        "Price guide",
        "Design book",
        "Our work",
        "Home tour video",
        "Studio location",
        "Book a visit",
    ),
    "vehicles": (
        "On-road prices",
        "Vehicle brochure",
        "Vehicle picture",
        "Vehicle video",
        "Showroom location",
        "Book a test drive",
    ),
    "recruitment": (
        "Our charges",
        "Company profile",
        "Open jobs",
        "Office video",
        "Office location",
        "Book a call",
    ),
    "events": (
        "Packages",
        "Event brochure",
        "Our events",
        "Event video",
        "Venue location",
        "Book a visit",
    ),
    "service_contracts": (
        "Rate card",
        "Service brochure",
        "Our work",
        "Work video",
        "Office location",
        "Book a survey",
    ),
    "logistics": (
        "Rate card",
        "Company profile",
        "Our fleet",
        "Fleet video",
        "Office location",
        "Booking form",
    ),
    "gym": (
        "Plans and prices",
        "Gym brochure",
        "Class timetable",
        "Gym tour video",
        "Gym location",
        "Book a trial",
    ),
    "accounts_legal": (
        "Fee list",
        "Company profile",
        "Papers you need",
        "How we work",
        "Office location",
        "Book a meeting",
    ),
    "shop": (
        "Price list",
        "Catalogue",
        "New arrivals",
        "Shop video",
        "Shop location",
        "Order page",
    ),
    OTHER: (
        "Price list",
        "Brochure",
        "Picture",
        "Video",
        "Our location",
        "Book a visit",
    ),
}
_QUESTIONS: Final[dict[str, tuple[str, ...]]] = {
    "property": (
        "Is it ready to move in?",
        "Which banks give a loan for it?",
        "Is parking included?",
        "What is the maintenance per month?",
        "Is it registered with RERA?",
    ),
    "coaching": (
        "When does the next batch start?",
        "How many students are in one batch?",
        "Can I pay the fees in parts?",
        "Are classes online or at the centre?",
        "Do I get notes and tests?",
    ),
    "insurance": (
        "What does the plan cover?",
        "What is not covered?",
        "How do I make a claim?",
        "Which papers do you need?",
        "Can I add my family?",
    ),
    "loans": (
        "Which papers do you need?",
        "How long does it take?",
        "Who can apply?",
        "Are there any charges?",
        "Can I pay it back early?",
    ),
    "solar": (
        "How much roof do I need?",
        "Is there a government subsidy?",
        "How long does the work take?",
        "What is the warranty?",
        "Who cleans and repairs it?",
    ),
    "software": (
        "Can I try it first?",
        "Does it work on my phone?",
        "Who helps us to start?",
        "Can I bring my old data?",
        "Where is our data kept?",
    ),
    "agency": (
        "What do you do each month?",
        "Who have you worked with?",
        "How soon can you start?",
        "Is there a minimum period?",
        "How do I see the results?",
    ),
    "clinic": (
        "Do I need an appointment?",
        "Which days is the doctor in?",
        "Do you take insurance?",
        "What should I bring?",
        "Is there parking?",
    ),
    "travel": (
        "What is included?",
        "Are flights included?",
        "Can you change the plan for us?",
        "What if I have to cancel?",
        "Which papers do we need?",
    ),
    "b2b_supply": (
        "What is the smallest order?",
        "How soon can you deliver?",
        "Can I get a sample?",
        "Do you deliver to my city?",
        "Is GST extra?",
    ),
    "interiors": (
        "How long does a home take?",
        "Do you work in my area?",
        "Can I see a finished home?",
        "What is the warranty?",
        "Can I pay in parts?",
    ),
    "vehicles": (
        "Can I take a test drive?",
        "How long is the waiting?",
        "Do you take my old vehicle?",
        "Can you help with a loan?",
        "What is the warranty?",
    ),
    "recruitment": (
        "What do you charge?",
        "How soon can you send people?",
        "Which jobs do you fill?",
        "What if the person leaves?",
        "Do candidates pay anything?",
    ),
    "events": (
        "Is our date free?",
        "How many guests can you take?",
        "Is food included?",
        "What is the advance?",
        "What if we change the date?",
    ),
    "service_contracts": (
        "What does the contract cover?",
        "How soon do you come?",
        "Are parts included?",
        "Do you work on Sundays?",
        "Which areas do you cover?",
    ),
    "logistics": (
        "Which cities do you cover?",
        "How long does it take?",
        "Can I track my goods?",
        "Are the goods insured?",
        "Do you load and unload?",
    ),
    "gym": (
        "Is there a free trial?",
        "Do you have a personal trainer?",
        "Are there timings for women?",
        "Can I pause my plan?",
        "Is there parking?",
    ),
    "accounts_legal": (
        "Which papers do you need?",
        "How long does it take?",
        "What do you charge?",
        "Can we do it online?",
        "What happens if we are late?",
    ),
    "shop": (
        "Do you deliver?",
        "Can I exchange it?",
        "Do you have my size?",
        "Can I pay when it arrives?",
        "Is there a warranty?",
    ),
    OTHER: (
        "How does it work?",
        "How long does it take?",
        "Do you come to my area?",
        "What do I need to bring?",
        "What if I change my mind?",
    ),
}


def name(slot: str, trade: str | None) -> str:
    if slot in _SAME:
        return _SAME[slot]
    at = ("price_list", "brochure", "picture", "video", "place", "booking").index(slot)
    return _NAMES.get(trade or OTHER, _NAMES[OTHER])[at]


def questions(trade: str | None) -> tuple[str, ...]:
    return _QUESTIONS.get(trade or OTHER, _QUESTIONS[OTHER])


def words(slot: str, title: str) -> str:
    """What stands with it when nobody wrote other words."""
    if slot == "website":
        return "You can see more on our website."
    if slot == "instagram":
        return "You can see us on Instagram."
    if slot == "reviews":
        return "This is what our customers say."
    if slot == "booking":
        return f"{title}: pick a time here." if title.startswith("Book") else "You can do it here."
    if slot in ("place", "hours", "pay"):
        return ""
    first, last = title.split()[0].casefold(), title.split()[-1].casefold()
    many = any(word.endswith("s") and not word.endswith("ss") for word in (first, last))
    known = title if title[:2].isupper() else title[:1].lower() + title[1:]
    if slot in ("price_list", "brochure", "picture", "video"):
        if known.startswith(("how ", "our ")):
            return f"Here {'are' if many else 'is'} {known}."
        return f"Here {'are' if many else 'is'} the {known}."
    return f"Here it is: {title}."
