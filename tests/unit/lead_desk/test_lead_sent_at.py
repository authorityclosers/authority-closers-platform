"""The time a lead was originally generated, for the leads list and the lead page
(Bipin, 9 Dec 2026: "we need the time at which the lead is originally generated")."""

from datetime import UTC, datetime

from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.store import sent_at

FILED = datetime(2026, 12, 9, 10, 35, tzinfo=UTC)


def lead(**values) -> Lead:
    return Lead(
        **{"source": "meta", "payload": {}, "created_at": FILED, "received_at": None, **values}
    )


def test_the_stored_time_the_person_sent_wins():
    stored = datetime(2026, 12, 9, 9, 1, tzinfo=UTC)
    found = lead(received_at=stored, payload={"meta": {"created_time": "2026-12-01T00:00:00+0000"}})
    assert sent_at(found) == stored


def test_an_older_meta_lead_reads_its_forms_time_from_the_payload():
    found = lead(payload={"meta": {"created_time": "2026-12-09T09:01:00+0000"}})
    assert sent_at(found) == datetime(2026, 12, 9, 9, 1, tzinfo=UTC)


def test_a_form_time_after_filing_is_taken_as_filed():
    found = lead(payload={"meta": {"created_time": "2026-12-09T11:00:00+0000"}})
    assert sent_at(found) == FILED


def test_manual_imported_and_unreadable_leads_have_no_separate_time():
    assert sent_at(lead(payload={})) is None
    assert sent_at(lead(payload={"meta": {"created_time": "yesterday"}})) is None
    manual = Lead(
        source="manual",
        payload={"meta": {"created_time": "2026-12-09T09:01:00+0000"}},
        created_at=FILED,
        received_at=None,
    )
    assert sent_at(manual) is None
