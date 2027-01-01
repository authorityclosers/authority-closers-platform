"""What a lead's history says when somebody asked us to stop, came back, or a teammate read their
words and found no stop. Names and words are made up."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk import outreach, stop_line
from ac_platform.lead_desk.ai_replies import brain, gate, service
from ac_platform.lead_desk.contracts import StopLine
from ac_platform.lead_desk.whatsapp import inbox

WROTE = {gate.MESSAGE: str(uuid4()), "written_at": "2026-12-28T09:00:00+00:00"}


@pytest.mark.parametrize(
    ("data", "line"),
    [
        (
            {inbox.OPT_IN: False, "how": "They wrote STOP on WhatsApp", **WROTE},
            StopLine(did="stopped", channel="WhatsApp"),
        ),
        (
            {inbox.OPT_IN: False, "how": f"{gate.ASKED} on WhatsApp", outreach.FIRM: True},
            StopLine(did="stopped", channel="WhatsApp", auto_only=True),
        ),
        (
            {inbox.OPT_IN: False, "how": inbox.STOPPED_OFFERS},
            StopLine(did="stopped_offers", channel="WhatsApp"),
        ),
        (
            {outreach.OPT_OUT: "instagram", "said": True, "how": "They asked to stop on Instagram"},
            StopLine(did="stopped", channel="Instagram"),
        ),
        (
            {inbox.OPT_IN: False, "how": "They asked to stop on Instagram"},
            StopLine(did="stopped", channel="WhatsApp", said_on="Instagram"),
        ),
        (
            {inbox.OPT_IN: False, "how": service.asked_to_stop("messenger")},
            StopLine(did="stopped", channel="WhatsApp", said_on="Messenger"),
        ),
        # From before: where they said it stands nowhere, so it isn't told.
        (
            {inbox.OPT_IN: False, "how": "They asked to stop (AI replies)"},
            StopLine(did="stopped"),
        ),
        # Told by an outside tool, in its own words or in none: the line is WhatsApp's.
        (
            {inbox.OPT_IN: False, "how": "Fictional Tool: unsubscribed"},
            StopLine(did="stopped", channel="WhatsApp"),
        ),
        ({inbox.OPT_IN: False}, StopLine(did="stopped", channel="WhatsApp")),
        (
            {inbox.OPT_IN: True, "how": "They wrote on WhatsApp that we may message them again"},
            StopLine(did="yes_again", channel="WhatsApp"),
        ),
        (
            {outreach.OPT_OUT: "messenger", "said": False, "how": "They wrote on Messenger"},
            StopLine(did="yes_again", channel="Messenger"),
        ),
    ],
)
def test_their_own_words_are_told_with_the_channel(data: dict[str, Any], line: StopLine) -> None:
    assert stop_line.stop_line("edited", data, by_person=False) == line


def test_what_a_teammate_wrote_down_is_told_as_theirs() -> None:
    for agreed, did in ((False, "stopped"), (True, "yes_again")):
        found = stop_line.stop_line(
            "edited", {inbox.OPT_IN: agreed, "how": "Said on a call"}, by_person=True
        )
        assert found is not None and (found.did, found.noted) == (did, True)
        assert (found.channel, found.how) == ("WhatsApp", "Said on a call")
    mail = {"email_opt_in": False, "evidence": "Asked by phone"}
    found = stop_line.stop_line("edited", mail, by_person=True)
    assert found == StopLine(did="stopped", channel="Email", noted=True, how="Asked by phone")


def test_a_teammates_note_is_told_once() -> None:
    marker = {outreach.OPT_OUT: "email", "said": True, "how": "recorded_by_seller"}
    assert stop_line.told_already("edited", marker)
    for data in (
        {"email_opt_in": False, "evidence": "Asked by phone"},
        {**marker, "how": "They clicked unsubscribe"},
        {inbox.OPT_IN: False, "how": "Said on a call"},
    ):
        assert not stop_line.told_already("edited", data)


def test_not_a_stop_is_told_also_from_a_line_that_has_only_the_words() -> None:
    words = "Asha Fictional read it: automatic messages may go again"
    old = {gate.TALK: "open", "note": words}
    new = {**old, gate.READ: "-", "channel": "whatsapp"}
    assert stop_line.stop_line(brain.LINE, old, by_person=True) == StopLine(did="not_a_stop")
    assert stop_line.stop_line(brain.LINE, new, by_person=True) == StopLine(
        did="not_a_stop", channel="WhatsApp"
    )


@pytest.mark.parametrize(
    ("kind", "data"),
    [
        ("edited", {"changed": ["city"]}),
        ("suggestion", {"note": "They are not interested (WhatsApp)"}),
        ("suggestion", {}),
        ("note", {"note": "read it: automatic messages may go again"}),
        ("call", {inbox.OPT_IN: False}),
    ],
)
def test_every_other_line_stays_as_it_was(kind: str, data: dict[str, Any]) -> None:
    assert stop_line.stop_line(kind, data, by_person=True) is None


def test_the_names_are_those_that_write_the_lines() -> None:
    assert stop_line._WHATSAPP == outreach.WHATSAPP_OPT_IN == inbox.OPT_IN
    assert stop_line._OTHER == outreach.OPT_OUT and stop_line._FIRM == outreach.FIRM
    assert stop_line._READ == gate.READ and stop_line._OFFERS == outreach.STOPPED_OFFERS
    assert brain.LINE == "suggestion"
    assert all(stop_line.CHANNELS[key] == words for key, words in gate.CHANNEL_WORDS.items())
    desk: Any = type("Desk", (), {"viewer": type("Viewer", (), {"name": "Asha"})()})()
    assert gate._read_words(desk).endswith(stop_line._READ_WORDS)
