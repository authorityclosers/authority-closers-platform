"""Exercise the actual price sheet on either side of the India midnight change."""

from datetime import UTC, datetime, timedelta, tzinfo

import pytest

from ac_platform.conversation_intelligence import admin_pricing

NEW_YEAR = datetime(2026, 12, 31, 18, 30, tzinfo=UTC)
LAST_SECOND = NEW_YEAR - timedelta(seconds=1)


def price_at(monkeypatch: pytest.MonkeyPatch, moment: datetime) -> None:
    class Clock(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> "Clock":
            return cls.fromtimestamp(moment.timestamp(), tz)

    monkeypatch.setattr(admin_pricing, "datetime", Clock)
