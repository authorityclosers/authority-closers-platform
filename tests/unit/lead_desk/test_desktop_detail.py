"""Lead-page report clips use the report's authorized and withheld projection."""

from ac_platform.conversation_intelligence.sensitive_segments import WITHHELD_MARKER
from ac_platform.lead_desk.desktop_detail import _moments


def test_report_moments_skip_withheld_and_duplicate_intervals() -> None:
    def item(label: str, start: int, end: int, quote: str = "Fictional words") -> dict:
        return {"text": label, "evidence": [{"start_ms": start, "end_ms": end, "quote": quote}]}

    found = _moments(
        {
            "overview": {
                "rewatch": [
                    item(WITHHELD_MARKER, 0, 100),
                    item("Withheld clip", 100, 200, WITHHELD_MARKER),
                    item("First", 200, 300),
                    item("Duplicate", 200, 300),
                    item("Second", 300, 500),
                    item("Third", 500, 700),
                ]
            }
        }
    )

    assert [(moment.label, moment.start_ms, moment.end_ms) for moment in found] == [
        ("First", 200, 300),
        ("Second", 300, 500),
    ]
