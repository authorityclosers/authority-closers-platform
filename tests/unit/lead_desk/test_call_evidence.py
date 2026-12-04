"""Unknown OEM results stay unknown; evidence upgrades never erase a manual pick."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from ac_platform.lead_desk.call_evidence import EVIDENCE, MANUAL, overlay, values
from ac_platform.lead_desk.contracts import PhoneLogCall
from ac_platform.lead_desk.store import call_answered, outcome_known


def test_unknown_oem_duration_is_not_proof_of_answering() -> None:
    row = PhoneLogCall(
        log_id="1",
        number="9876072001",
        started_at=datetime.now(UTC),
        duration_seconds=25,
        direction="outgoing",
        confirmation="not_confirmed",
        raw_type=1001,
    )
    evidence = values(row)
    assert evidence["duration_seconds"] == 0 and evidence["connected"] is None
    assert not call_answered(evidence) and not outcome_known(evidence)


def test_manual_pick_is_explicit_and_later_measured_evidence_wins() -> None:
    original = {"confirmation": "not_confirmed", "duration_seconds": 0, "connected": None}
    manual = {MANUAL: "event", "connected": True}
    answered = overlay(original, [manual])
    assert answered["confirmation"] == "manual" and call_answered(answered)
    measured = {
        EVIDENCE: "event",
        "confirmation": "call_log",
        "duration_seconds": 0,
        "connected": False,
        "ring_seconds": 12,
    }
    result = overlay(original, [manual, measured])
    assert result["confirmation"] == "call_log" and result["connected"] is False
    assert result["ring_seconds"] == 12 and original["confirmation"] == "not_confirmed"


def test_old_missing_log_retry_cannot_undo_call_log_evidence() -> None:
    base = {"confirmation": "call_log", "duration_seconds": 80, "connected": True}
    late = {EVIDENCE: "event", "confirmation": "not_confirmed", "duration_seconds": 0}
    assert overlay(base, [late]) == base


def test_metadata_is_bounded_and_personal_content_is_refused() -> None:
    body = {
        "log_id": "1",
        "number": "9876072001",
        "started_at": datetime.now(UTC),
        "duration_seconds": 0,
        "direction": "outgoing",
        "app_call_id": uuid4(),
        "lead_id": uuid4(),
        "in_app": True,
        "ring_seconds": 10,
    }
    assert PhoneLogCall.model_validate(body).ring_seconds == 10
    for extra in ({"ring_seconds": -1}, {"ring_seconds": 14401}, {"contact_name": "private"}):
        with pytest.raises(ValidationError):
            PhoneLogCall.model_validate(body | extra)


def test_a_later_provider_row_or_null_ring_cannot_replace_the_first_call() -> None:
    base = {"confirmation": "not_confirmed", "duration_seconds": 0}
    first = {
        EVIDENCE: "call",
        "confirmation": "call_log",
        "log_id": "244",
        "duration_seconds": 0,
        "connected": False,
        "ring_seconds": 39,
        "raw_type": 2,
    }
    later = {
        EVIDENCE: "call",
        "confirmation": "call_log",
        "log_id": "245",
        "duration_seconds": 45,
        "connected": True,
        "ring_seconds": None,
    }
    null = {**first, "ring_seconds": None, "raw_type": None}
    result = overlay(base, [first, later, null])
    assert result["log_id"] == "244" and result["connected"] is False
    assert result["duration_seconds"] == 0 and result["ring_seconds"] == 39
    assert result["raw_type"] == 2
