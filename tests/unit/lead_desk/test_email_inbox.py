"""Provider reads stay bounded and never follow a response URL with credentials."""

from __future__ import annotations

from datetime import UTC, datetime
from urllib.parse import parse_qs

import httpx
import pytest

from ac_platform.lead_desk.email import inbox, providers


def test_gmail_reads_bounded_metadata_and_keeps_opaque_page_progress() -> None:
    import asyncio

    async def exercise() -> None:
        at = datetime(2026, 12, 4, 12, tzinfo=UTC)
        calls: list[httpx.Request] = []

        def handle(request: httpx.Request) -> httpx.Response:
            calls.append(request)
            assert request.url.host == "gmail.googleapis.com"
            if request.url.path.endswith("/messages"):
                query = parse_qs(request.url.query.decode())
                assert query["maxResults"] == ["10"]
                assert query["pageToken"] == ["opaque prior page"]
                return httpx.Response(
                    200,
                    json={"messages": [{"id": "message_1"}], "nextPageToken": "opaque next page"},
                )
            assert request.url.path.endswith("/messages/message_1")
            return httpx.Response(
                200,
                json={
                    "id": "message_1",
                    "internalDate": str(int(at.timestamp() * 1000)),
                    "snippet": "Literal {{buyerWords}}",
                    "payload": {
                        "headers": [
                            {"name": "From", "value": "Fictional Buyer <buyer@example.test>"},
                            {"name": "Subject", "value": "Re: welcome"},
                            {"name": "Message-ID", "value": "<reply@example.test>"},
                            {"name": "In-Reply-To", "value": "<known@mail.salesxray.in>"},
                        ]
                    },
                },
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            adapter = providers.Mailbox(
                providers.App("google", "fixture", "fixture", b"x" * 32), client
            )
            page = await inbox.page(
                adapter, "fictional-access", since=at, until=at, cursor="opaque prior page"
            )
        assert len(calls) == 2 and page.cursor == "opaque next page"
        assert page.items[0].sender == "buyer@example.test"
        assert page.items[0].preview == "Literal {{buyerWords}}"

    asyncio.run(exercise())


@pytest.mark.parametrize(
    "next_link",
    [
        "https://untrusted.example.test/v1.0/me/mailFolders/inbox/messages?$skiptoken=secret",
        "https://graph.microsoft.com/v1.0/me/other?$skiptoken=secret",
    ],
)
def test_graph_never_follows_an_untrusted_next_page(next_link: str) -> None:
    import asyncio

    async def exercise() -> None:
        calls: list[httpx.Request] = []

        def handle(request: httpx.Request) -> httpx.Response:
            calls.append(request)
            return httpx.Response(200, json={"value": [], "@odata.nextLink": next_link})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            adapter = providers.Mailbox(
                providers.App("microsoft", "fixture", "fixture", b"x" * 32), client
            )
            with pytest.raises(providers.ProviderError, match="unexpected response"):
                await inbox.page(
                    adapter,
                    "fictional-access",
                    since=datetime.now(UTC),
                    until=datetime.now(UTC),
                    cursor=None,
                )
        assert len(calls) == 1 and calls[0].url.host == "graph.microsoft.com"

    asyncio.run(exercise())
