"""Connected apps, lead ads: only this workspace's live Pages (owner #254, 10 Dec 2026).

The lead ads sheet listed 6 Pages, other businesses' among them, while the card said
"1 Page connected". Off, removed and token-less Pages stay out of the card's
connections (they are managed in Leads setup -> Sources); the card's count is unchanged,
and the "Approved by Meta" note is no longer sent.
"""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk import connected_apps as apps
from ac_platform.lead_desk.connectors import meta

TOKEN = {"v": 1, "sealed": "fictional"}  # a sealed token's shape; never opened here
AT = datetime(2026, 12, 10, 6, 0, tzinfo=UTC)


def page(page_id: str, name: str, *, active: bool = True, **config: Any) -> Any:
    return SimpleNamespace(
        id=uuid4(),
        label=f"Meta: {name}",
        active=active,
        received=2,
        last_received_at=AT,
        created_at=AT,
        config={"page_id": page_id, "page_name": name, "forms": "all", **config},
    )


def health(monkeypatch: pytest.MonkeyPatch, sources: list[Any]) -> apps.AppHealth:
    async def found(db: Any, tenant_id: Any, *kinds: str) -> list[Any]:
        assert kinds == ("meta",)
        return sources

    monkeypatch.setattr(apps, "_sources", found)
    monkeypatch.setattr(meta, "config", lambda *args: object())
    return asyncio.run(apps._meta_leads(None, uuid4()))  # type: ignore[arg-type]


def test_only_the_pages_that_are_on_here_are_listed(monkeypatch: pytest.MonkeyPatch) -> None:
    sources = [
        page("101", "Fictional Homes", token=TOKEN),
        page("102", "Other Business Page", active=False, token=TOKEN),
        page("103", "Removed Page", token=TOKEN, removed=True),
        page("104", "Disconnected Account Page", disconnected_at=1765000000),
        page("105", "Fictional Homes Pune", token=TOKEN, last_error={"text": "Token expired."}),
    ]
    card = health(monkeypatch, sources)
    assert [(c.id, c.label, c.state) for c in card.connections] == [
        ("101", "Fictional Homes", "ready"),
        ("105", "Fictional Homes Pune", "problem"),
    ]
    assert all(c.state != "off" for c in card.connections)
    # The card's count is the switched-on Pages, as before.
    assert card.words == "Token expired."
    assert card.tests and card.tests[0].needs == ["pageId", "formId"]


def test_the_card_count_is_unchanged(monkeypatch: pytest.MonkeyPatch) -> None:
    sources = [
        page("101", "Fictional Homes", token=TOKEN),
        page("102", "Other Business Page", active=False, token=TOKEN),
        page("103", "Another Business Page", active=False, token=TOKEN),
    ]
    card = health(monkeypatch, sources)
    assert card.words == "1 Page connected."
    assert [c.id for c in card.connections] == ["101"]


def test_nothing_on_lists_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    card = health(monkeypatch, [page("102", "Other Business Page", active=False, token=TOKEN)])
    assert card.connections == [] and card.tests == []
    assert card.state == "not_connected"


def test_the_meta_approval_note_is_not_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    card = apps._card(health(monkeypatch, [page("101", "Fictional Homes", token=TOKEN)]))
    dumped = card.model_dump(by_alias=True)
    # Still in the shape for older clients, always null.
    assert "review" in dumped and dumped["review"] is None
