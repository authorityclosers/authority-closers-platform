"""Whose name a call says: the salesperson's own name, company and city never become the
lead's (pure parts).

Every person and company here is fictional.
"""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest

from ac_platform.call_data import deep, names, policy, taxonomy
from ac_platform.call_data.extraction import SELLERS_NAME_RULE, Draft, build_prompt
from ac_platform.one_pass import analysis, markers, stage

TEAM = ["Dipak Vishwakarma", "Puja Rane", "Dipak"]
ROLES = {"speaker_0": "salesperson", "speaker_1": "prospect"}
UNNAMED = {"name": None, "company": None, "city": None, "interest": None}
TYPED = {**UNNAMED, "name": "Meera Joshi"}


def _name(
    display: str,
    *lines: tuple[str, str],
    confidence: float = 0.97,
    mentions: int | None = None,
) -> Draft:
    cited = lines or (("speaker_1", "Haan ji, boliye."),)
    return Draft(
        type_key="person.name",
        category="people",
        value={"text": display},
        display=display,
        confidence=confidence,
        basis="observed",
        mentions=len(cited) if mentions is None else mentions,
        evidence=[
            {"segment_id": f"s{n}", "quote": quote, "start_ms": n, "end_ms": n + 1, "speaker": who}
            for n, (who, quote) in enumerate(cited)
        ],
    )


def _plan(draft: Draft, lead: dict[str, Any] | None = None, **more: Any) -> policy.Plan:
    return policy.plan([draft], lead=lead or UNNAMED, auto_filled={}, **more)[0]


@pytest.mark.parametrize(
    "heard",
    [
        "Dipak Vishwakarma",
        "Deepak",
        "deepak vishvakarma",
        "DEEPAK VISHWAKARMA",
        "Deepak ji",
        "Mr. Deepak Vishwakarma",
        "Dipak Kumar Vishwakarma",
        "दीपक",
        "दीपक विश्वकर्मा",
        "Pooja",
        "पूजा राणे",
    ],
)
def test_our_own_people_are_known_in_every_spelling(heard: str) -> None:
    assert names.is_ours(heard, TEAM)


@pytest.mark.parametrize(
    "heard",
    [
        "Deepak Sharma",  # a customer may share the first name, also with a one-word profile
        "Vishwakarma",  # or the surname
        "Mr Vishwakarma",
        "Ramesh Vishwakarma",
        "Deepa",
        "Deepika",
        "Pooja Sharma",
        "ji",
        "",
        None,
    ],
)
def test_a_customer_who_shares_part_of_a_name_is_not_ours(heard: str | None) -> None:
    assert not names.is_ours(heard, TEAM)
    assert not names.is_ours(heard, [])


def test_our_own_name_is_never_filled_and_never_asked() -> None:
    for heard in ("Deepak", "Deepak Vishwakarma"):
        # Sure enough to fill, too weak to fill, and over a typed name: all were a
        # question or a write before.
        assert _plan(_name(heard)).action == "auto_fill"
        assert _plan(_name(heard), team=TEAM).action == "keep"
        assert _plan(_name(heard, confidence=0.5)).question == "fill"
        assert _plan(_name(heard, confidence=0.5), team=TEAM).action == "keep"
        assert _plan(_name(heard), TYPED).question == "replace"
        assert _plan(_name(heard), TYPED, team=TEAM).action == "keep"
    assert policy.plan([_name("Deepak")], lead=None, auto_filled={}, team=TEAM)[0].action == "keep"


def test_a_prospects_name_is_still_filled_and_asked() -> None:
    for heard in ("Deepak Sharma", "Amit Kulkarni"):
        filled = _plan(_name(heard), team=TEAM, roles=ROLES)
        assert (filled.action, filled.lead_field, filled.lead_value) == ("auto_fill", "name", heard)
        assert _plan(_name(heard), TYPED, team=TEAM, roles=ROLES).question == "replace"
        assert _plan(_name(heard, confidence=0.5), team=TEAM, roles=ROLES).question == "fill"
    # Only the name fact: a company that sounds like a teammate is untouched.
    company = _name("Dipak")
    company.type_key = "company.name"
    assert _plan(company, team=TEAM).action == "auto_fill"


@pytest.mark.parametrize(
    ("quote", "heard"),
    [
        ("Namaste, main Rohan, Acme se baat kar raha hoon.", "Rohan"),
        ("Main Rohan Acme se bol raha hoon", "Rohan"),
        ("I'm Rohan, sir, from Acme", "Rohan"),
        ("Hi Amit, this is Rohan from Acme.", "Rohan"),
        ("My name is Rohan Deshmukh. How are you?", "Rohan Deshmukh"),
        ("नमस्ते, मैं रोहन बोल रहा हूँ", "Rohan"),
        ("मेरा नाम रोहन है", "Rohan"),
        ("नमस्कार, मी रोहन देशमुख बोलतोय", "Rohan Deshmukh"),
        ("माझं नाव रोहन आहे", "Rohan"),
    ],
)
def test_the_salesperson_introducing_themself_is_not_the_lead(quote: str, heard: str) -> None:
    said = _name(heard, ("speaker_0", quote))
    assert _plan(said).action == "auto_fill"
    assert _plan(said, roles=ROLES).action == "keep"
    assert _plan(said, TYPED, roles=ROLES).action == "keep"


@pytest.mark.parametrize(
    ("quote", "heard"),
    [
        ("Hi Amit, this is Rohan from Acme.", "Amit"),
        ("Kya main Amit ji se baat kar raha hoon?", "Amit"),
        ("Main Amit Kulkarni se baat kar raha hoon kya", "Amit Kulkarni"),
        ("Main Amit Kumar Kulkarni se baat kar raha hoon kya", "Amit Kumar Kulkarni"),
        ("क्या मैं अमित जी से बात कर रहा हूँ", "Amit"),
        ("This is Amit?", "Amit"),
        ("This is Amit, right?", "Amit"),
        ("Amit ji, main Rohan bol raha hoon", "Amit"),
        ("Aapka naam Amit hai na", "Amit"),
    ],
)
def test_the_salesperson_saying_the_prospects_name_still_counts(quote: str, heard: str) -> None:
    said = _name(heard, ("speaker_0", quote))
    assert _plan(said, team=TEAM, roles=ROLES).action == "auto_fill"
    assert _plan(said, TYPED, team=TEAM, roles=ROLES).question == "replace"


def test_an_introduction_counts_only_when_every_line_and_both_speakers_are_known() -> None:
    intro = ("speaker_0", "Main Rohan bol raha hoon")
    both = _name("Rohan", intro, ("speaker_1", "Main bhi Rohan hoon"))
    assert _plan(both, roles=ROLES).action == "auto_fill"
    # The prospect's own introduction, roles not told apart, or a line that was not kept.
    assert _plan(_name("Rohan", ("speaker_1", intro[1])), roles=ROLES).action == "auto_fill"
    for roles in ({}, {"speaker_0": "salesperson"}, {"speaker_1": "prospect"}):
        assert _plan(_name("Rohan", intro), roles=roles).action == "auto_fill"
    assert _plan(_name("Rohan", intro, mentions=4), roles=ROLES).action == "auto_fill"


def _place(display: str, *lines: tuple[str, str], kind: str = "company.name", **more: Any) -> Draft:
    """A company or city heard in these lines."""
    draft = _name(display, *lines, **more)
    draft.type_key, draft.category = kind, "company"
    return draft


CITY = "company.location"
OUR_LINE = "Hi, I'm Rohan, I am calling from Acme Homes in Pune."


def test_our_own_company_and_city_stay_off_the_lead() -> None:
    known = {**UNNAMED, "company": "Sharma Traders", "city": "Nagpur"}
    for said in (
        _place("Acme Homes", ("speaker_0", OUR_LINE)),
        _place("Pune", ("speaker_0", OUR_LINE), kind=CITY),
    ):
        assert _plan(said).action == "auto_fill"  # nobody told the two speakers apart
        assert _plan(said, roles=ROLES).action == "keep"
        assert _plan(said, known, roles=ROLES).action == "keep"
    theirs = ("speaker_1", "Main Nagpur se, Sharma Traders.")
    company = _plan(_place("Sharma Traders", theirs), workspace="Acme Homes", roles=ROLES)
    assert (company.action, company.lead_field, company.lead_value) == (
        "auto_fill",
        "company",
        "Sharma Traders",
    )
    city = _plan(_place("Nagpur", theirs, kind=CITY), workspace="Acme Homes", roles=ROLES)
    assert (city.action, city.lead_field, city.lead_value) == ("auto_fill", "city", "Nagpur")


@pytest.mark.parametrize("heard", ["Acme Homes", "ACME HOMES PVT LTD", "Acme", "The Acme Homes"])
def test_the_workspaces_own_name_is_never_the_leads_company(heard: str) -> None:
    said = _place(heard, ("speaker_1", "Achha, aap Acme Homes se ho."))
    assert _plan(said, roles=ROLES).action == "auto_fill"
    for own in ("Acme Homes", "Acme Homes Private Limited"):
        assert _plan(said, workspace=own, roles=ROLES).action == "keep"
        assert _plan(said, workspace=own).action == "keep"
    # Another company that shares a word is a customer's.
    for customer in ("Acme Traders", "Sharma Homes", "Homes"):
        assert _plan(_place(customer), workspace="Acme Homes", roles=ROLES).action == "auto_fill"


@pytest.mark.parametrize(
    ("quote", "heard"),
    [
        ("Hi, I'm Rohan from Acme Homes, how are you?", "Acme Homes"),
        ("This is Rohan from Acme Homes, Pune, how are you?", "Pune"),
        ("I'm Rohan, sir, from Acme Homes regarding your enquiry", "Acme Homes"),
        ("I am calling you from Acme Homes", "Acme Homes"),
        ("Calling from Acme Homes, Pune", "Pune"),
        ("Main aapko Acme Homes se call kar raha hoon", "Acme Homes"),
        ("Acme Homes se Rohan bol raha hoon, kya aapse baat ho sakti hai?", "Acme Homes"),
        ("Pune mein hamara office hai", "Pune"),
        ("मैं रोहन, एक्मे होम्स पुणे से बोल रहा हूँ", "Pune"),
        ("हमारा ऑफिस नागपुर में है, आप कहाँ से हैं?", "Nagpur"),
        ("नमस्कार, मी रोहन, पुण्यातून बोलतोय", "Pune"),
        ("Hello, this is Acme Homes, Pune", "Pune"),
        ("We are Acme Homes", "Acme Homes"),
        ("We are based in Pune", "Pune"),
        ("We have an office in Pune", "Pune"),
        ("Hamari company Acme Homes hai", "Acme Homes"),
        ("आमचे ऑफिस नागपूरला आहे", "Nagpur"),
        ("आमचं ऑफिस नागपूरला आहे", "Nagpur"),
        ("We are in Pune", "Pune"),
        ("We're located in Baner, Pune", "Pune"),
        ("Our showroom is in Pune", "Pune"),
        ("We have a clinic in Pune", "Pune"),
        ("Hamara project Baner mein hai", "Baner"),
        ("Hum Pune mein hain", "Pune"),
        ("I work for Acme Homes", "Acme Homes"),
        ("Main Rohan, Acme Homes ki taraf se baat kar raha hoon", "Acme Homes"),
        ("Hamara Pune showroom kal khula hai", "Pune"),
    ],
)
def test_where_the_salesperson_calls_from_is_not_the_leads(quote: str, heard: str) -> None:
    for kind in ("company.name", CITY):
        said = _place(heard, ("speaker_0", quote), kind=kind)
        assert _plan(said, roles=ROLES).action == "keep"


@pytest.mark.parametrize(
    ("quote", "heard"),
    [
        ("You're from Sharma Traders, right?", "Sharma Traders"),
        ("This is Sharma Traders, right?", "Sharma Traders"),
        ("Am I speaking with Sharma Traders", "Sharma Traders"),
        ("Kya main Sharma Traders se baat kar raha hoon", "Sharma Traders"),
        ("I have your business as Sharma Traders", "Sharma Traders"),
        ("We saw your business, Sharma Traders, on Google", "Sharma Traders"),
        ("Aapne hamara form Nagpur se bhara tha", "Nagpur"),
        ("Nagpur se bol rahe hain aap", "Nagpur"),
        ("Okay, Nagpur.", "Nagpur"),
        ("क्या आप नागपुर से हैं?", "Nagpur"),
        ("तुमचा बिझनेस नागपूरला आहे ना", "Nagpur"),
        # Where we go and what we do, not where we are.
        ("Our engineer will visit Kothrud on Friday", "Kothrud"),
        ("We will come to Nagpur tomorrow", "Nagpur"),
        ("Main kal Kothrud aa jaunga", "Kothrud"),
        ("Main kal Kothrud mein hoon", "Kothrud"),
        ("We are in Nagpur next week for the demo", "Nagpur"),
        ("Our engineer will come to the clinic in Kothrud", "Kothrud"),
        ("Our team will visit the shop in Nagpur", "Nagpur"),
        ("Sharma Traders ki taraf se order aaya hai mere paas", "Sharma Traders"),
        ("Your showroom is in Nagpur", "Nagpur"),
        ("Aap Nagpur mein hain", "Nagpur"),
        ("I have saved Sharma Traders as the company", "Sharma Traders"),
        ("हम कल नागपुर आएंगे", "Nagpur"),
        ("आम्ही उद्या नागपूरला येतो", "Nagpur"),
    ],
)
def test_the_salesperson_saying_the_leads_company_or_city_still_counts(
    quote: str, heard: str
) -> None:
    for kind in ("company.name", CITY):
        said = _place(heard, ("speaker_0", quote), kind=kind)
        assert _plan(said, roles=ROLES).action == "auto_fill"


def test_a_place_is_ours_only_when_every_line_is_the_salespersons() -> None:
    ours = ("speaker_0", OUR_LINE)
    both = _place("Pune", ours, ("speaker_1", "Main bhi Pune se hoon"), kind=CITY)
    assert _plan(both, roles=ROLES).action == "auto_fill"
    more = _place("Pune", ours, kind=CITY, mentions=4)  # a line that was not kept
    assert _plan(more, roles=ROLES).action == "auto_fill"
    for roles in ({}, {"speaker_0": "salesperson"}, {"speaker_1": "prospect"}):
        assert _plan(_place("Pune", ours, kind=CITY), roles=roles).action == "auto_fill"
    # Only the company and the city: the city they want to buy in is another fact.
    wanted = _name("Pune", ours)
    wanted.type_key, wanted.category = "need.goal", "need"
    assert _plan(wanted, roles=ROLES).action == "auto_fill"


def _current(display: str, kind: str = "person.name") -> deep.Current:
    return deep.Current(
        uuid4(), kind, display, {"text": display}, [], 0.6, "observed", 1, "fast", "asked"
    )


def test_the_deep_read_never_replaces_a_prospects_name_with_ours() -> None:
    def merge(held: deep.Current, heard: str) -> deep.Merge:
        return deep.plan_merge(
            [_name(heard)],
            [held],
            lead=TYPED,
            auto_filled={},
            rejected=frozenset(),
            team=TEAM,
            roles=ROLES,
        )

    real = _current("Amit Kulkarni")
    assert merge(real, "Deepak") == deep.Merge([], [], [], [], 0)
    # Our own name asked by an earlier read gives way: to nothing, or to the real name.
    ours = _current("Deepak")
    quiet = merge(ours, "Dipak Vishwakarma")
    assert (quiet.supersedes, [p.action for p in quiet.plans]) == ([ours.id], ["keep"])
    asked = merge(ours, "Amit Kulkarni")
    assert (asked.supersedes, [p.question for p in asked.plans]) == ([ours.id], ["replace"])


def test_the_deep_read_never_replaces_the_leads_company_with_ours() -> None:
    def merge(held: deep.Current, heard: Draft) -> deep.Merge:
        return deep.plan_merge(
            [heard],
            [held],
            lead={**UNNAMED, "company": "Sharma"},
            auto_filled={},
            rejected=frozenset(),
            workspace="Acme Homes",
            roles=ROLES,
        )

    ours = _place("Acme Homes Pvt Ltd", ("speaker_0", OUR_LINE))
    real = _current("Sharma Traders", "company.name")
    assert merge(real, ours) == deep.Merge([], [], [], [], 0)
    city = _place("Pune", ("speaker_0", OUR_LINE), kind=CITY)
    assert merge(_current("Nagpur", CITY), city) == deep.Merge([], [], [], [], 0)
    # Our own company asked by an earlier read gives way: to nothing, or to the real one.
    asked = _current("Acme Homes", "company.name")
    quiet = merge(asked, ours)
    assert (quiet.supersedes, [p.action for p in quiet.plans]) == ([asked.id], ["keep"])
    found = merge(asked, _place("Sharma Traders"))
    assert (found.supersedes, [p.question for p in found.plans]) == ([asked.id], ["replace"])


def test_the_prompt_says_whose_name_it_wants() -> None:
    for types in (taxonomy.FAST_TYPES, taxonomy.DEEP_EXTRACT_TYPES):
        system, _ = build_prompt([], types=types, call_date="Friday 18 December 2026")
        assert system.count(SELLERS_NAME_RULE) == 1
    # The one-pass request keeps its bytes: its digest finds each plan's paid read.
    assert SELLERS_NAME_RULE not in analysis.call_data_instructions()
    for recipe in markers.RECIPES:
        assert SELLERS_NAME_RULE not in stage.system_prompt(recipe)
