"""Words a manager reads: India time, and a refusal that says what to fix."""

from datetime import UTC, datetime

from ac_platform.lead_desk import connected_apps
from ac_platform.lead_desk.whatsapp import cloud


def test_times_are_india_time() -> None:
    at = datetime(2026, 12, 18, 8, 12, tzinfo=UTC)
    assert connected_apps.at_words(at) == "18 Dec, 1:42 pm"
    assert connected_apps.at_words(None) is None


def test_a_skipped_comments_time() -> None:
    assert connected_apps._skip_clock("2026-12-18T20:00:00+00:00") == " (19 Dec, 1:30 am)"
    assert connected_apps._skip_clock("2026-12-18T20:00:00") == " (19 Dec, 1:30 am)"
    assert connected_apps._skip_clock(None) == ""


def test_a_missing_payment_method_says_so() -> None:
    words = cloud.delivery_failure("131042")
    assert "payment method" in words
    assert "Try again" not in words
