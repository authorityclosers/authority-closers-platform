"""Which phone reports are news to their seller. Made-up ids only."""

from datetime import UTC, datetime, timedelta
from typing import Any

from ac_platform.call_ai import capture_stopped

NOW = datetime(2026, 12, 23, 6, 0, tzinfo=UTC)
ME, PHONE, OTHER = "person", "phone-one", "phone-two"
READY = {"state": "ready", "cause": "recording_found"}
LOST = {"state": "permission_lost", "cause": "folder_access_lost"}


def report(config: dict[str, Any], before: Any, after: dict[str, str], **extra: Any) -> Any:
    values = {"device": PHONE, "now": NOW} | extra
    return capture_stopped.noted(config, ME, before, **after, **values)


def test_only_a_phone_that_worked_is_news() -> None:
    kept = report({"other": 1}, READY, LOST)
    assert kept["other"] == 1
    assert kept[capture_stopped.KEY]["pending"] == {
        ME: {"device": PHONE, "cause": "folder_access_lost", "since": NOW.isoformat()}
    }
    # A phone still being set up, a first report, and faults that are no lost permission.
    setting_up = {"state": "needs_folder", "cause": "needs_folder"}
    assert report({}, setting_up, LOST) == {}
    assert report({}, None, LOST) == {}
    assert report({}, READY, {"state": "off", "cause": "uploads_off"}) == {}
    assert report({}, READY, READY) == {}


def test_the_same_loss_keeps_its_time_and_its_repair_drops_it() -> None:
    lost = report({}, READY, LOST)
    later = NOW + timedelta(minutes=15)
    again = report(lost, LOST, LOST | {"cause": "call_permission_lost"}, now=later)
    entry = again[capture_stopped.KEY]["pending"][ME]
    assert (entry["since"], entry["cause"]) == (NOW.isoformat(), "call_permission_lost")
    # Another phone of theirs that works doesn't repair this one.
    assert report(again, READY, READY, device=OTHER) == again
    assert report(again, LOST, READY) == {}
