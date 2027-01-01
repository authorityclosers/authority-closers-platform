"""The stages of lists that are not sales, and where people go when they change lists."""

import pytest

from ac_platform.lead_desk import list_moves, purposes_write
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import transitions
from ac_platform.lead_desk.journey.model import Journey, JourneyError
from ac_platform.lead_desk.journey.templates import (
    LIST_TEMPLATES,
    TEMPLATES,
    list_template,
    template,
)


def _list(purpose: str) -> Journey:
    profile = list_template(purpose)
    stages = journeys.from_profile(profile, journeys.default_journey(), {}, sells=False)
    return Journey(1, profile.id, stages, pipeline=purpose)


def _sales(name: str = "b2b_services") -> Journey:
    return Journey(1, name, journeys.from_template(name, journeys.default_journey(), {}))


def test_each_purpose_starts_with_its_own_stages_and_no_sale_among_them() -> None:
    shown = {
        purpose: [s.label for s in _list(purpose).live if not s.hidden]
        for purpose in ("partners", "suppliers", "experts", "other")
    }
    assert shown["partners"] == [
        "To contact",
        "Asked",
        "Talking",
        "Agreed",
        "Live",
        "Ended",
        "Not a fit",
    ]
    assert shown["suppliers"] == [
        "To ask",
        "Price asked",
        "Price received",
        "Sample",
        "Chosen",
        "Reserve",
        "Not a fit",
    ]
    assert shown["experts"] == [
        "To contact",
        "Asked",
        "Talking",
        "Agreed",
        "Checking",
        "Done",
        "Declined",
    ]
    for purpose in shown:
        journey = _list(purpose)
        assert not journey.sells
        assert {stage.kind for stage in journey.live} == journeys.LIST_KINDS
        assert "junk" not in {stage.kind for stage in journey.board()}
        assert journey.stage_for("junk") is None and journey.stage_for("won") is None
        assert [s.key for s in journey.live if s.hidden] == ["no_answer"]
        for stage in journey.live:
            needs, _ = transitions.needs_of(stage)
            assert needs == ()  # No amount, no reason, nothing asked.
    assert not {item.id for item in LIST_TEMPLATES} & {item.id for item in TEMPLATES}
    assert template("list_partners") is LIST_TEMPLATES[0]


def test_a_saved_list_reads_back_the_same() -> None:
    journey = _list("partners")
    assert journeys.from_rows(journey.as_json()) == journey.stages


def test_a_list_that_is_not_sales_never_takes_a_sales_stage() -> None:
    before = _list("partners")
    rows = [
        {"key": s.key, "label": s.label, "kind": s.kind, "milestone": s.milestone}
        for s in before.live
    ]
    renamed = [{**row, "label": "Reached out"} if row["key"] == "asked" else row for row in rows]
    after = journeys.build(renamed, before, {})
    assert next(s for s in after if s.key == "asked").label == "Reached out"
    for extra in ({"label": "Won"}, {"label": "Hot", "kind": "interested"}, {"label": "Spam"}):
        with pytest.raises(JourneyError, match="no sales stages"):
            journeys.build([*rows, extra], before, {})
    # A sales list still keeps its Won.
    sales = _sales()
    without = [
        {"key": s.key, "label": s.label, "kind": s.kind, "milestone": s.milestone}
        for s in sales.live
        if s.kind != "won"
    ]
    with pytest.raises(JourneyError, match="at least one Won"):
        journeys.build(without, sales, {})


@pytest.mark.parametrize(
    ("purpose", "expected"),
    [
        (
            "partners",
            {
                "new": "to_contact",
                "not_connected": "no_answer",
                "follow_up": "asked",
                "interested": "talking",
                "won": "live",
                "lost": "not_a_fit",
                "junk": "not_a_fit",
            },
        ),
        (
            "suppliers",
            {
                "new": "to_ask",
                "not_connected": "no_answer",
                "follow_up": "price_asked",
                "interested": "price_received",
                "won": "chosen",
                "lost": "not_a_fit",
                "junk": "not_a_fit",
            },
        ),
        (
            "experts",
            {
                "new": "to_contact",
                "not_connected": "no_answer",
                "follow_up": "asked",
                "interested": "talking",
                "won": "done",
                "lost": "declined",
                "junk": "declined",
            },
        ),
    ],
)
def test_where_people_of_a_sales_list_stand_in_another(
    purpose: str, expected: dict[str, str]
) -> None:
    target = _list(purpose)
    default = journeys.default_journey()
    kinds = {stage.kind: stage for stage in default.board()}
    found = {kind: list_moves.suggest(kinds[kind], target, from_sales=True) for kind in expected}
    assert found == expected
    # Only our letter went out: they were asked, no more.
    assert (
        list_moves.suggest(kinds["interested"], target, from_sales=True, no_reply=True)
        == expected["follow_up"]
    )


def test_nobody_is_moved_into_won() -> None:
    sales = _sales()
    won = {stage.key for stage in sales.live if stage.kind == "won"}
    partners = _list("partners")
    for stage in partners.board():
        allowed = list_moves.choices(stage, sales, from_sales=False)
        assert allowed and not won & set(allowed)
        assert list_moves.suggest(stage, sales, from_sales=False) in allowed
    # Between two sales lists a won lead stays won, and an open one stays open.
    other = _sales("software")
    for stage in sales.board():
        kinds = {
            other.stage_for(key).kind  # type: ignore[union-attr]
            for key in list_moves.choices(stage, other, from_sales=True)
        }
        if stage.kind == "won":
            assert kinds == {"won"}
        elif stage.kind not in journeys.CLOSED_KINDS:
            assert not kinds & journeys.CLOSED_KINDS


def test_the_same_stage_is_kept_between_lists_of_one_kind() -> None:
    partners, experts = _list("partners"), _list("experts")
    for key in ("to_contact", "asked", "talking", "agreed", "no_answer"):
        stage = partners.by_key[key]
        assert list_moves.suggest(stage, experts, from_sales=False) == key
    assert list_moves.suggest(partners.by_key["live"], experts, from_sales=False) == "asked"


def test_a_list_turned_back_to_sales_gets_its_won_again() -> None:
    sales = _sales()
    turned = Journey(
        2, "list_partners", journeys.from_profile(list_template("partners"), sales, {}, sells=False)
    )
    assert purposes_write.fits(turned, "partners") and not purposes_write.fits(turned, "sales")
    back = Journey(3, None, purposes_write.sales_stages(turned))
    assert back.sells
    own = next(stage for stage in sales.live if stage.kind == "won")
    assert next(stage for stage in back.live if stage.kind == "won").key == own.key
    assert [s.key for s in back.live if s.kind != "won"] == [s.key for s in turned.live]


def test_won_money_leaves_only_when_it_is_repeated() -> None:
    list_moves.check_won(0, 0, None)
    list_moves.check_won(2, 4200, 4200)
    list_moves.check_won(1, 0, 0)
    for confirmed in (None, 0, 4199):
        with pytest.raises(DeskError, match="2 won deals, ₹4,200, will leave your revenue") as no:
            list_moves.check_won(2, 4200, confirmed)
        assert no.value.status == 409


@pytest.mark.parametrize(
    ("words", "asks"),
    [
        ("I want to buy 20 copies", True),
        ("Order karna hai", True),
        ("मला पुस्तक विकत घ्यायचे आहे", True),
        ("Thank you, I will send the video on Monday", False),
        ("In order to finish I need two days", False),
    ],
)
def test_what_reads_as_asking_to_buy(words: str, asks: bool) -> None:
    assert (list_moves._WANTS.search(words.casefold()) is not None) is asks


def test_a_quoted_letter_is_not_their_words() -> None:
    mail = "Yes, happy to help.\n\nOn Mon, 21 Dec 2026, Asha wrote:\n> The course costs Rs 750"
    assert "750" not in list_moves._QUOTED.split(mail, maxsplit=1)[0]
