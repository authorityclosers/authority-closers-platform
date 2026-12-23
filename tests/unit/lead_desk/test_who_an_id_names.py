"""Whose lead a website form's number is (``same_person``). Fictional people only."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk.capture import extract
from ac_platform.lead_desk.intake import same_person
from ac_platform.lead_desk.models import Lead

ONE, TWO = "+919800000701", "+919800000702"
ASHA = "asha@example.test"


def came(record: dict[str, Any], **now: Any) -> Lead:
    """A lead made from this record; ``now``: what someone changed on it since."""
    found = extract(record, None, default_country="91")
    kept = {"name": found.name or "Website lead", "phone": found.phone, "email": found.email}
    return Lead(id=uuid4(), payload=dict(record), **{**kept, **now})


def same(lead: Lead, **record: Any) -> bool:
    return same_person(lead, extract(record, None, default_country="91"), "91")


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
