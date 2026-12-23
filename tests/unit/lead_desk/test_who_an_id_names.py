"""Whose lead a record's own id is: a website form's number (``same_person``), and the id a
list or an app sends with a person (``someone_else``). Fictional people only."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk.capture import extract
from ac_platform.lead_desk.intake import same_person, someone_else
from ac_platform.lead_desk.models import Lead

ONE, TWO = "+919800000701", "+919800000702"
ASHA, BINA = "asha@example.test", "bina@example.test"


def came(record: dict[str, Any], **now: Any) -> Lead:
    """A lead made from this record; ``now``: what someone changed on it since."""
    found = extract(record, None, default_country="91")
    kept = {"name": found.name or "Website lead", "phone": found.phone, "email": found.email}
    return Lead(id=uuid4(), payload=dict(record), **{**kept, **now})


def same(lead: Lead, **record: Any) -> bool:
    return same_person(lead, extract(record, None, default_country="91"), "91")


def other(lead: Lead, **record: Any) -> bool:
    return someone_else(lead, extract(record, None, default_country="91"), "91")


@pytest.mark.parametrize("name", [{}, {"name": "Asha"}])
def test_a_phone_and_an_email_are_two_people_whatever_the_names(name: dict[str, str]) -> None:
    assert not same(came({**name, "phone": ONE}), **name, email=ASHA)
    assert not same(came({**name, "email": ASHA}), **name, phone=ONE)


def test_the_same_answer_sent_again_is_the_same_person() -> None:
    assert same(came({"phone": ONE}), phone=ONE)
    assert same(came({"name": "Asha", "email": ASHA}), name="Asha", email=ASHA)
    # A seller corrected the number, or added one, since: the lead as it first came counts.
    assert same(came({"name": "Asha", "phone": ONE}, phone=TWO), name="Asha", phone=ONE)
    assert same(came({"name": "Asha"}, phone=TWO, email=ASHA), name="Asha")
    assert not same(came({"name": "Asha"}), name="Bina")


def test_an_id_with_another_persons_details_is_someone_else() -> None:
    lead = came({"name": "Asha Demo", "phone": ONE, "email": ASHA})
    assert other(lead, name="Bina Demo", phone=TWO)
    assert other(lead, name="Bina Demo", email=BINA)
    assert other(lead, phone=TWO)
    # The same name, and neither the phone nor the email: two people.
    assert other(lead, name="Asha Demo", phone=TWO, email=BINA)
    assert other(came({"phone": ONE}), name="Bina Demo", email=BINA)


def test_an_id_keeps_its_person_when_a_detail_changed() -> None:
    lead = came({"name": "Asha Demo", "phone": ONE, "email": ASHA})
    assert not other(lead, name="Asha  demo", phone=TWO)
    assert not other(lead, name="Asha Kumar", phone=TWO, email=ASHA)
    assert not other(lead, name="Asha Kumar", phone=ONE)
    # One of the lead's more numbers is the lead's.
    lead.payload = {**lead.payload, "phone_numbers": [TWO]}
    assert not other(lead, name="Bina Demo", phone=TWO)
    # Changed by a seller since: the list still sends what it first sent.
    moved = came({"name": "Asha Demo", "phone": ONE}, name="Asha K", phone=TWO)
    assert not other(moved, name="Asha Demo", phone=ONE)


def test_with_no_phone_or_email_on_one_side_the_names_decide() -> None:
    lead = came({"name": "Asha Demo", "phone": ONE, "email": ASHA})
    named = came({"name": "Asha Demo"})
    assert other(lead, name="Bina Demo")
    assert other(named, name="Bina Demo", phone=ONE)
    assert not other(lead, name="asha demo")
    assert not other(named, name="Asha Demo", phone=ONE)
    # One of them has no name: the id decides, so a detail that comes later finds its lead.
    assert not other(named, phone=ONE)
    assert not other(came({"phone": ONE}), name="Asha Demo")
