"""Practice reports are four distinct signals; none is a mastery score."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from pydantic import ValidationError

from ac_platform.ask_dipak.coaching import _fold_counts
from ac_platform.ask_dipak.coaching_http import MissionAnswer

NOW = datetime(2026, 12, 2, tzinfo=UTC)


def test_latest_answer_per_call_counts_only_yes_and_separates_no_opportunity() -> None:
    person, first, second, third, fourth = [uuid4() for _ in range(5)]
    rows = [
        (person, first, "PB03", "yes", NOW),
        (person, first, "PB03", "yes", NOW + timedelta(seconds=1)),
        (person, second, "PB03", "partly", NOW),
        (person, third, "PB03", "not_yet", NOW),
        (person, fourth, "PB03", "no_opportunity", NOW),
    ]
    counts = _fold_counts(rows)[person]["PB03"]
    assert (counts["done_calls"], counts["not_done_calls"]) == (1, 1)
    assert (counts["partly_calls"], counts["no_opportunity_calls"]) == (1, 1)
    rows.append((person, first, "PB03", "no_opportunity", NOW + timedelta(seconds=2)))
    changed = _fold_counts(rows)[person]["PB03"]
    assert changed["done_calls"] == 0 and changed["no_opportunity_calls"] == 2


def test_legacy_boolean_history_keeps_its_existing_counts_without_reclassifying() -> None:
    person, first, second = [uuid4() for _ in range(3)]
    counts = _fold_counts(
        [(person, first, "PB03", True, NOW), (person, second, "PB03", False, NOW)]
    )[person]["PB03"]
    assert counts["done_calls"] == 1 and counts["not_done_calls"] == 1
    assert counts["no_opportunity_calls"] == 0


@pytest.mark.parametrize("answer", ["yes", "partly", "not_yet", "no_opportunity"])
def test_explicit_answers_and_old_clients_are_supported(answer: str) -> None:
    assert MissionAnswer.model_validate({"question_id": "PB03", "answer": answer}).answer == answer
    assert MissionAnswer.model_validate({"question_id": "PB03", "done": False}).done is False


@pytest.mark.parametrize(
    "fields", [{}, {"answer": "skipped"}, {"answer": "no_opportunity", "done": True}]
)
def test_invalid_or_ambiguous_answers_are_rejected(fields: dict) -> None:
    with pytest.raises(ValidationError):
        MissionAnswer.model_validate({"question_id": "PB03", **fields})
