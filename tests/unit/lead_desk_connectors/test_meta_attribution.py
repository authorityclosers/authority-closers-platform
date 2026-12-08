"""A Meta lead's campaign, ad set and ad (owner, 8 Dec 2026: the Leads filter held only "All").

Graph's lead may name the ad and nothing more, or nothing: the webhook names the ad, and the
ad's own record (read with the workspace's ads_read token) names its ad set and campaign."""

import asyncio
import json
from typing import Any

import httpx

from ac_platform.lead_desk.connectors import meta, meta_pull

CFG = meta.MetaConfig("app", "secret", "login", "verify", b"k" * 32, "v23.0")
LINEAGE = {
    "name": "Clip",
    "adset": {"id": "S1", "name": "Set one"},
    "campaign": {"id": "C1", "name": "AI Video | 08 Dec"},
    "id": "A1",
}


def graph_for(seen: list[httpx.Request]) -> meta.Graph:
    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path.endswith("/A1"):
            return httpx.Response(200, json=LINEAGE)
        return httpx.Response(400, json={"error": {"message": "no", "code": 100}})

    return meta.Graph(CFG, httpx.AsyncClient(transport=httpx.MockTransport(answer)))


def test_the_ad_lineage_is_read_with_the_ads_token() -> None:
    seen: list[httpx.Request] = []
    found = asyncio.run(graph_for(seen).ad_lineage("A1", "ads-token"))
    assert found == {
        "ad_name": "Clip",
        "adset_id": "S1",
        "adset_name": "Set one",
        "campaign_id": "C1",
        "campaign_name": "AI Video | 08 Dec",
    }
    assert seen[0].url.params["access_token"] == "ads-token"  # noqa: S105
    assert seen[0].url.params["fields"] == "name,adset{id,name},campaign{id,name}"


def test_a_lead_named_by_the_webhook_only_gets_its_campaign_from_the_ad() -> None:
    seen: list[httpx.Request] = []
    lead: dict[str, Any] = {"id": "L1", "form_id": "F1", "is_organic": False}
    asyncio.run(meta.enrich_leads(graph_for(seen), [lead], "ads", ad_ids={"L1": "A1"}))
    record = meta.lead_record(lead, page_name="Authority Closers")
    assert record["meta"]["campaign_name"] == "AI Video | 08 Dec"
    assert record["meta"]["adset_name"] == "Set one"
    assert record["meta"]["ad_id"] == "A1" and record["meta"]["ad_name"] == "Clip"


def test_what_meta_already_said_is_kept_and_a_complete_lead_asks_nothing() -> None:
    seen: list[httpx.Request] = []
    named = {"id": "L1", "ad_id": "A1", "campaign_name": "Theirs"}
    full = {
        "id": "L2",
        "ad_id": "A1",
        "ad_name": "x",
        "adset_id": "x",
        "adset_name": "x",
        "campaign_id": "x",
        "campaign_name": "x",
    }
    asyncio.run(meta.enrich_leads(graph_for(seen), [named, full], "ads"))
    assert named["campaign_name"] == "Theirs" and named["campaign_id"] == "C1"
    assert len(seen) == 1  # once for the first; none for the complete lead


def test_an_organic_lead_a_missing_token_and_a_refusal_change_nothing() -> None:
    seen: list[httpx.Request] = []
    organic: dict[str, Any] = {"id": "L1", "is_organic": True}
    asyncio.run(meta.enrich_leads(graph_for(seen), [organic], "ads"))
    unread: dict[str, Any] = {"id": "L2", "ad_id": "A1"}
    asyncio.run(meta.enrich_leads(graph_for(seen), [unread], None))
    refused: dict[str, Any] = {"id": "L3", "ad_id": "BAD"}
    asyncio.run(meta.enrich_leads(graph_for(seen), [refused], "ads"))
    assert organic == {"id": "L1", "is_organic": True}
    assert unread == {"id": "L2", "ad_id": "A1"}
    assert refused == {"id": "L3", "ad_id": "BAD"}
    assert len(seen) == 1  # only the refused one asked


def test_the_pull_fills_each_lead_from_its_ad_once() -> None:
    seen: list[httpx.Request] = []
    real = graph_for(seen)

    class Pulling:
        async def forms(self, page_id: str, page_token: str) -> list[dict[str, str]]:
            return []

        async def recent_leads(
            self, form_ids: list[str], page_token: str, *, since: int
        ) -> list[dict[str, Any]]:
            return [{"id": "L1", "ad_id": "A1"}, {"id": "L2", "ad_id": "A1"}]

        async def ad_lineage(self, ad_id: str, token: str) -> dict[str, str]:
            return await real.ad_lineage(ad_id, token)

    config = {
        "page_id": "p1",
        "forms": ["F1"],
        "token": meta.seal(CFG.token_key, "page-token", page_id="p1"),
    }
    fetched = asyncio.run(
        meta_pull.fetch(config, Pulling(), CFG, now=1_000_000, ads_token="ads")  # type: ignore[arg-type]  # noqa: S106
    )
    assert [lead["campaign_id"] for lead in fetched.leads] == ["C1", "C1"]
    assert len(seen) == 1
    json.dumps(fetched.leads)
