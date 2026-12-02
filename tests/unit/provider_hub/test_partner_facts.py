"""Partner route mode CLI boundaries and write-only pinned approval handling."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.conversation_intelligence.service_config import ProviderHubLauncherConfig
from ac_platform.partner_events import cli
from ac_platform.provider_hub import partner_facts as hub
from ac_platform.provider_hub.adapters import Failure

BASE = ["--service-config", "fictional", "--database-url-file", "fictional"]
APPROVAL = ["--route-approval", "fictional", "--route-approval-sha256", "a" * 64]


@pytest.mark.parametrize(
    "flags",
    [
        ["--route-approval", "fictional", "run"],
        [*APPROVAL, "--inner", "run"],
        [*APPROVAL, "--token-file", "fictional", "run"],
        [*APPROVAL, "--infisical", "fictional", "run"],
        [*APPROVAL, "list"],
    ],
)
def test_route_mode_cannot_run_inside_or_use_native_secret_launcher(flags: list[str]) -> None:
    with pytest.raises(SystemExit):
        cli._arguments([*BASE, *flags])


def test_route_main_enters_parent_without_native_key_or_launcher(monkeypatch: Any) -> None:
    seen = []

    def parent(args: Any) -> int:
        seen.append(args)
        return 17

    def forbidden(*args: Any) -> Any:
        raise AssertionError("native launcher must not run")

    monkeypatch.setattr(cli, "_routes", parent)
    monkeypatch.setattr(cli, "_reexec_inside_infisical", forbidden)
    assert cli.main([*BASE, *APPROVAL, "run", "--apply"]) == 17
    assert len(seen) == 1 and seen[0].route_approval_sha256 == "a" * 64


def test_pinned_approval_never_opens_master_during_preparation(tmp_path: Path) -> None:
    tenant = uuid4()
    master = tmp_path / "not-present"
    config = SimpleNamespace(
        release_id="a" * 40,
        operations_tenant_id=tenant,
        environment="staging",
        providers=[
            ProviderHubLauncherConfig(
                mode="provider_hub",
                provider_id="gemini",
                credential_ref="ref:ai-hub/" + str(uuid4()),
                master_key_file=str(master),
            )
        ],
    )
    document = {
        "schema_version": "ac.ai.partner_facts_routes/1",
        "release_id": "a" * 40,
        "operations_tenant_id": str(tenant),
        "environment": "staging",
        "approval_ref": "fictional/1",
        "expires_at_epoch": 1900000000,
        "usd_to_inr": "90",
        "max_input_bytes": 10000,
        "max_output_tokens": 20,
        "scopes": [
            {
                "tenant_id": str(uuid4()),
                "endpoint_id": str(uuid4()),
                "endpoint_sha256": "b" * 64,
                "profile_sha256": "c" * 64,
                "destinations": [
                    {
                        "connection_id": str(uuid4()),
                        "provider": "openai",
                        "kind": "openai",
                        "base_url": "https://api.openai.com/v1",
                        "model": "synthetic",
                        "max_cost_usd": ".1",
                        "input_rate": "2",
                        "output_rate": "8",
                    }
                ],
            }
        ],
    }
    path = tmp_path / "approval.json"
    path.write_text(json.dumps(document))
    sha = hashlib.sha256(path.read_bytes()).hexdigest()
    runtime = hub.from_files(None, config=config, path=path, sha256=sha)  # type: ignore[arg-type]
    assert runtime.approval().operations_tenant_id == tenant and not master.exists()
    path.write_text(path.read_text() + " ")
    with pytest.raises(Failure, match="route_approval_unavailable"):
        runtime.approval()
    path.write_text(json.dumps(document))
    config.environment = "production"
    with pytest.raises(Failure, match="route_approval_unavailable"):
        runtime.approval()
    config.environment = "staging"
    with pytest.raises(Failure, match="credential_unavailable"):
        runtime.open_key(None, "staging")


def test_cross_provider_schema_is_closed_nullable_and_preserves_native_profile() -> None:
    from ac_platform.partner_events.quote_facts import load_profile

    profile = load_profile("rooftop-solar-quote-v1")
    before = json.dumps(profile.response_schema, sort_keys=True)
    schema = hub.response_schema(profile)

    def check(node: Any) -> None:
        if isinstance(node, dict):
            if node.get("type") == "object":
                assert node["additionalProperties"] is False
                assert set(node["required"]) == set(node["properties"])
            for value in node.values():
                check(value)
        elif isinstance(node, list):
            for value in node:
                check(value)

    check(schema)
    facts = schema["properties"]["facts"]["items"]["properties"]
    assert facts["alternatives"]["anyOf"][-1] == {"type": "null"}
    assert facts["value"]["properties"]["stated_as"]["anyOf"][-1] == {"type": "null"}
    assert json.dumps(profile.response_schema, sort_keys=True) == before


def test_budget_reserves_each_fallback_rounding_unit() -> None:
    from decimal import Decimal

    targets = tuple(
        SimpleNamespace(grant=SimpleNamespace(max_cost_usd=Decimal(".000001"))) for _ in range(4)
    )
    plan = SimpleNamespace(targets=targets)
    assert hub.reservation_inr(plan, Decimal(90)) == Decimal(".0004")
    assert hub.money(Decimal(".000004") * 90) == Decimal(".0004")
    assert hub.reservation_inr(plan, Decimal(1)) == Decimal(".0004")
    assert hub.money(Decimal(".000004")) == Decimal(".0001")
