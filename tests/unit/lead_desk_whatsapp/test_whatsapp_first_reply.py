"""Who the instant WhatsApp first reply may greet: real leads that reached us just now.

Test data never gets an automatic message (the outreach guard and the welcome email hold
the same rule), and an old lead brought in later (a Meta backfill, a recovered lead) is
not greeted as new: "new" counts from when the person sent it, not when it was filed.
"""

from datetime import UTC, datetime, timedelta

import pytest

from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.whatsapp import inbox

NOW = datetime(2027, 1, 18, 6, 0, tzinfo=UTC)  # a Monday, 11:30 India time


def lead(*, created: timedelta, received: timedelta | None = None, test_data: bool = False) -> Lead:
    return Lead(
        name="Meera Shah",
        source="meta",
        test_data=test_data,
        created_at=NOW - created,
        received_at=None if received is None else NOW - received,
    )


@pytest.mark.parametrize(
    "case, fits",
    [
        (lead(created=timedelta(minutes=1)), True),
        (lead(created=timedelta(minutes=2), received=timedelta(minutes=4)), True),
        (lead(created=inbox.FIRST_REPLY_WITHIN), True),
        (lead(created=inbox.FIRST_REPLY_WITHIN + timedelta(seconds=1)), False),
        # A Meta backfill: filed now, sent three weeks ago.
        (lead(created=timedelta(minutes=1), received=timedelta(days=21)), False),
        # A lead the release spool kept for an hour, then filed.
        (lead(created=timedelta(minutes=1), received=timedelta(hours=1)), False),
        # Meta's lead ads testing tool, Google Ads' "Send test data", a sandbox workspace.
        (lead(created=timedelta(minutes=1), test_data=True), False),
    ],
)
def test_first_reply_greets_only_real_leads_that_just_arrived(case: Lead, fits: bool) -> None:
    assert inbox.first_reply_fits(case, NOW) is fits
