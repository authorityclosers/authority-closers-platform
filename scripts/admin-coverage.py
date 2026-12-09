#!/usr/bin/env python3
"""Rebuild docs/ops/ADMIN-COVERAGE.md (and the computed fields of docs/ops/admin-coverage.json)
from the coverage matrix and the admin actions now in code.

    PYTHONPATH=packages/python python scripts/admin-coverage.py [--check]

Owner, 10 Dec 2026: every Sales X-Ray feature gets an admin-level way to do it. The matrix
(``actions``: one row per admin action behind the 678 UI features; ``features``: each feature
to its actions or "display") was mapped once against the code; each admin action declares the
rows it closes (``covers=`` in ac_platform/admin_actions), so this report follows the code.
``--check`` fails when the committed report is stale.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
MATRIX = ROOT / "docs/ops/admin-coverage.json"
REPORT = ROOT / "docs/ops/ADMIN-COVERAGE.md"
AREAS = (
    "People & access",
    "Org & user profile",
    "Leads",
    "Sources, forms & rules",
    "Calls & reports",
    "Coaching & Ask Dipak",
    "Billing, plan & quotas",
    "Integrations, keys & webhooks",
    "Notifications",
    "Telemetry, flags & platform",
    "Other",
)
SLICES = {
    1: "People & access",
    2: "Org & user profile",
    3: "Leads, sources, forms & rules",
    4: "Calls & reports",
    5: "Billing, plan & quotas",
    6: "Everything else",
}


def _cell(values: list[str] | str | None, limit: int = 60) -> str:
    if not values:
        return "—"
    text = ", ".join(values) if isinstance(values, list) else str(values)
    text = text.replace("|", "/").replace("\n", " ")
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _example(item: Any) -> tuple[str, str]:
    data = {k: v for k, v in item.example.items() if k != "image_base64"}
    files = " --file image_base64=logo.png" if "image_base64" in item.example else ""
    flags = " --apply --reason '...'" if item.writes else ""
    sa = f"ac-admin action run {item.name} '{json.dumps(data)}'{files}{flags}"
    if item.tier != "org_admin":
        return sa, "—"
    org = {k: v for k, v in data.items() if k != "tenant_id"}
    return sa, f"sx admin run {item.name} '{json.dumps(org)}'{files}{flags}"


def _key_reachable(name: str) -> bool:
    """Whether a staff key reaches this action (billing words stay in the browser)."""
    from ac_platform.admin_settings.staff_keys import BLOCKED

    return not BLOCKED.search(f"/v1/platform/actions/{name}")


def compute(matrix: dict[str, Any], registry: dict[str, Any]) -> dict[str, Any]:
    covering: dict[str, list[Any]] = defaultdict(list)
    for item in registry.values():
        for row_id in item.covers:
            covering[row_id].append(item)
    for row in matrix["actions"]:
        layer = covering.get(row["action_id"], [])
        row["admin_actions"] = sorted(item.name for item in layer)
        sa_before = (
            "full"
            if row["ac_admin"]
            else "server-cli"
            if row["admin_py"]
            else "browser"
            if row["platform_routes"]
            else "none"
        )
        org_before = bool(row["api"] or row["mcp"])
        row["coverage"] = {
            "superadmin_before": sa_before if row["superadmin_needed"] else "n/a",
            "superadmin_now": (
                "full"
                if row["ac_admin"] or any(_key_reachable(i.name) for i in layer)
                else "session-only"
                if layer
                else sa_before
            )
            if row["superadmin_needed"]
            else "n/a",
            "org_key_before": org_before if row["org_admin_key_needed"] else "n/a",
            "org_key_now": (org_before or any(i.tier == "org_admin" for i in layer))
            if row["org_admin_key_needed"]
            else "n/a",
        }
    return matrix


def _pct(part: int, whole: int) -> str:
    return f"{(100 * part / whole):.0f}%" if whole else "—"


def render(matrix: dict[str, Any], registry: dict[str, Any]) -> str:
    rows = matrix["actions"]
    features = matrix["features"]
    sa_rows = [r for r in rows if r["superadmin_needed"]]
    org_rows = [r for r in rows if r["org_admin_key_needed"]]
    sa_before = sum(r["coverage"]["superadmin_before"] == "full" for r in sa_rows)
    sa_now = sum(r["coverage"]["superadmin_now"] == "full" for r in sa_rows)
    org_before = sum(r["coverage"]["org_key_before"] is True for r in org_rows)
    org_now = sum(r["coverage"]["org_key_now"] is True for r in org_rows)
    display = sum(1 for f in features.values() if f["maps_to"] == "display")
    out: list[str] = []
    w = out.append
    w("# Sales X-Ray admin coverage")
    w("")
    w(
        "Owner, 10 Dec 2026: every Sales X-Ray feature gets an admin-level way to do it, "
        "a superadmin CLI command plus superadmin MCP and API access, and org admins get "
        "the same actions for their own organisation through scoped API keys."
    )
    w("")
    w(
        "This file is generated by `scripts/admin-coverage.py` from `docs/ops/admin-coverage.json` "
        "and the admin actions in `packages/python/ac_platform/admin_actions/` (each action "
        "declares the rows it closes). Do not edit it by hand: run the script after adding an "
        "action. The guide to the actions themselves is `docs/ops/ADMIN-ACTIONS.md`."
    )
    w("")
    w("## Where it stands")
    w("")
    w(
        f"- **Features:** {len(features)} UI features, {len(features) - display} with a data action and {display} display-only."
    )
    w(f"- **Admin actions behind them:** {len(rows)}.")
    w(
        f"- **Superadmin coverage** (CLI + MCP + API): {sa_now} of {len(sa_rows)} actions "
        f"({_pct(sa_now, len(sa_rows))}); before the admin layer {sa_before} ({_pct(sa_before, len(sa_rows))})."
    )
    w(
        f"- **Org admin key coverage** (API or MCP for their own org): {org_now} of {len(org_rows)} "
        f"({_pct(org_now, len(org_rows))}); before {org_before} ({_pct(org_before, len(org_rows))})."
    )
    w(f"- **Admin actions in code:** {len(registry)}.")
    w("")
    w(
        '"Session-only" means an admin action exists but a staff key cannot reach it (billing words stay in the browser by the staff-key rule), so it runs from a signed-in Admin session. "Full" superadmin means one definition reachable from `ac-admin action` (CLI), `ac-admin mcp` (MCP) and `/v1/platform/actions` (REST), or the older `ac-admin operator` tools. Rows that only `admin.py` (inside the production container) or only the Admin web can do are counted as gaps.'
    )
    w("")
    w("### By slice")
    w("")
    w("| Slice | Superadmin needed | Covered now | Org key needed | Covered now |")
    w("| --- | ---: | ---: | ---: | ---: |")
    for number, label in SLICES.items():
        s = [r for r in sa_rows if r["slice"] == number]
        o = [r for r in org_rows if r["slice"] == number]
        sc = sum(r["coverage"]["superadmin_now"] == "full" for r in s)
        oc = sum(r["coverage"]["org_key_now"] is True for r in o)
        w(
            f"| {number}. {label} | {len(s)} | {sc} ({_pct(sc, len(s))}) | {len(o)} | {oc} ({_pct(oc, len(o))}) |"
        )
    w("")
    w("### By area")
    w("")
    w("| Area | Actions | Superadmin covered | Org key covered | Superadmin gaps |")
    w("| --- | ---: | ---: | ---: | ---: |")
    for area in AREAS:
        a = [r for r in rows if r["area"] == area]
        s = [r for r in a if r["superadmin_needed"]]
        o = [r for r in a if r["org_admin_key_needed"]]
        sc = sum(r["coverage"]["superadmin_now"] == "full" for r in s)
        oc = sum(r["coverage"]["org_key_now"] is True for r in o)
        w(f"| {area} | {len(a)} | {sc}/{len(s)} | {oc}/{len(o)} | {len(s) - sc} |")
    w("")
    w("## Admin actions in code")
    w("")
    w(
        "Each runs the same way everywhere: a dry run unless `apply`, a reason and request id to apply, one audit row (`admin_action.applied`) with who, channel, input, before, after and the undo; `admin.undo` reverses a run once."
    )
    w("")
    w("| Action | Who | Changes | Superadmin (CLI) | Org admin (CLI) |")
    w("| --- | --- | --- | --- | --- |")
    for item in sorted(registry.values(), key=lambda i: i.name):
        sa, org = _example(item)
        who = {
            "superadmin": "owner only",
            "operator": "operator+",
            "org_admin": f"org key `{item.org_scope}`",
        }[item.tier]
        change = ("yes, destructive" if item.destructive else "yes") if item.writes else "read"
        w(
            f"| `{item.name}`: {item.title} | {who} | {change} | `{sa}` | {'`' + org + '`' if org != '—' else '—'} |"
        )
    w("")
    w(
        "MCP: `ac-admin mcp` lists every action as `sx_<area>__<verb>` (superadmin/operator, staff key); the Sales X-Ray MCP lists the org-level ones as `admin_<area>_<verb>` for an owner's or admin's org key. REST: `GET/POST /v1/platform/actions[/NAME]` (Admin host) and `GET/POST /v1/api/admin/actions[/NAME]` (API host)."
    )
    w("")
    w("## The matrix")
    w("")
    w(
        "Channels as they are today. **Admin layer** names the admin action that now covers the row. Gaps are what is still missing; superadmin gaps are closed slice by slice."
    )
    for area in AREAS:
        a = sorted(
            (r for r in rows if r["area"] == area), key=lambda r: (r["slice"], r["action_id"])
        )
        if not a:
            continue
        w("")
        w(f"### {area} ({len(a)})")
        w("")
        w("| Action | Slice | UI | CLI | MCP | API | Who (UI) | SA / Org | Admin layer | Gap |")
        w("| --- | :-: | --- | --- | --- | --- | --- | --- | --- | --- |")
        for r in a:
            cli = [
                *(f"sx {c}" for c in r["sx_cli"]),
                *(f"admin.py {c}" for c in r["admin_py"]),
                *(f"ac-admin {c}" for c in r["ac_admin"]),
            ]
            api = [*r["api"], *r["platform_routes"]]
            c = r["coverage"]
            flags = f"{c['superadmin_now'] if c['superadmin_now'] != 'n/a' else '·'} / {('yes' if c['org_key_now'] else 'no') if c['org_key_now'] != 'n/a' else '·'}"
            gap = "" if r["admin_actions"] and c["superadmin_now"] in {"full", "n/a"} else r["gap"]
            w(
                f"| `{r['action_id']}` {_cell(r['title'], 70)} | {r['slice']} | {_cell(r['ui'], 40)} | {_cell(cli, 50)} | "
                f"{_cell(r['mcp'], 40)} | {_cell(api, 50)} | {_cell(r['who_in_ui'], 24)} | {flags} | "
                f"{_cell([f'`{n}`' for n in r['admin_actions']], 60)} | {_cell(gap, 160)} |"
            )
    w("")
    w("## Features")
    w("")
    w(
        "Every one of the 678 features maps to at least one action above, or is display-only (layout, rails, fallbacks, phone-only presentation). The full map is `features` in `admin-coverage.json`."
    )
    w("")
    w("| Feature area | Features | Display-only |")
    w("| --- | ---: | ---: |")
    by_area: Counter[str] = Counter(f["area"] for f in features.values())
    shown: Counter[str] = Counter(f["area"] for f in features.values() if f["maps_to"] == "display")
    for area, count in sorted(by_area.items()):
        w(f"| {area} | {count} | {shown[area]} |")
    w("")
    return "\n".join(out) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    from ac_platform.admin_actions import REGISTRY

    matrix = compute(json.loads(MATRIX.read_text()), REGISTRY)
    text = render(matrix, REGISTRY)
    data = json.dumps(matrix, indent=1, ensure_ascii=False) + "\n"
    if args.check:
        stale = REPORT.read_text() != text or MATRIX.read_text() != data
        if stale:
            print(
                "docs/ops/ADMIN-COVERAGE.md is stale: run scripts/admin-coverage.py",
                file=sys.stderr,
            )
            return 1
        return 0
    REPORT.write_text(text)
    MATRIX.write_text(data)
    print(f"wrote {REPORT.relative_to(ROOT)} and {MATRIX.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
