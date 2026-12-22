"""AI budget alerts (19 Oct 2026): levels, one task per environment, Telegram only when worse."""

from __future__ import annotations

import datetime as dt
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
from types import ModuleType

SCRIPT = Path(__file__).resolve().parents[2] / "infra" / "metrics" / "ac-budget-alerts"


def _alerts() -> ModuleType:
    loader = importlib.machinery.SourceFileLoader("ac_budget_alerts", str(SCRIPT))
    spec = importlib.util.spec_from_loader("ac_budget_alerts", loader)
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


def test_the_worst_level_that_applies_wins() -> None:
    alerts = _alerts()
    assert alerts.level_of(0.5, 0) is None
    assert alerts.level_of(0.8, 0) == "80"
    assert alerts.level_of(0.95, 0) == "90"
    assert alerts.level_of(1.0, 0) == "out"
    assert alerts.level_of(0.2, 3) == "waiting"


def test_an_alert_opens_once_gets_worse_with_one_line_and_closes_itself() -> None:
    alerts = _alerts()
    low = {"cap": 1_000_000, "used": 820_000, "share": 0.82, "waiting": 0}
    plan, lines, state = alerts.plan_alerts({}, {"production": low})
    assert [item["marker"] for item in plan["create"]] == ["ac-budget-alerts/production/80"]
    assert plan["move"] == [] and len(lines) == 1 and state == {"production": "80"}
    assert "82% used (production)" in plan["create"][0]["title"]
    assert "admin.authorityclosers.com/sales-xray/execution" in plan["create"][0]["notes"]

    # Unchanged: nothing to do, no second line.
    again, lines, _ = alerts.plan_alerts({"alerts": state}, {"production": low})
    assert again == {"create": [], "move": []} and lines == []

    # Worse: calls waiting. The old task closes, a new one opens, one line.
    waiting = {**low, "waiting": 2}
    plan, lines, state = alerts.plan_alerts({"alerts": state}, {"production": waiting})
    assert plan["move"][0]["marker"] == "ac-budget-alerts/production/80"
    assert plan["create"][0]["title"].startswith("2 Sales X-Ray calls are waiting")
    assert len(lines) == 1 and state == {"production": "waiting"}

    # Raised: back under 80% and nothing waits; the task closes, no line.
    fine = {"cap": 2_000_000, "used": 820_000, "share": 0.41, "waiting": 0}
    plan, lines, state = alerts.plan_alerts({"alerts": state}, {"production": fine})
    assert plan["create"] == [] and lines == [] and state == {}
    assert plan["move"] == [
        {
            "marker": "ac-budget-alerts/production/waiting",
            "note": "Back under 80% with no call waiting.",
        }
    ]


def test_it_reads_the_store(tmp_path: Path, monkeypatch) -> None:
    alerts = _alerts()
    (tmp_path / "production").mkdir()
    (tmp_path / "production" / "usage.json").write_text(
        json.dumps(
            {
                "budgets": [
                    {
                        "scope": "s",
                        "cap_paise": 1_000_000,
                        "committed_paise": 900_000,
                        "period": "monthly",
                    }
                ],
                "waiting_calls": 1,
                "call_trouble": {"failed": 2, "stuck": 0, "no_scores": 1},
                "budget_changes": [{"id": "c1", "ceiling_paise": 2_000_000}],
            }
        )
    )
    monkeypatch.setattr(alerts, "STORE", tmp_path)
    figures = alerts.read_env("production")
    assert figures["share"] == 0.9 and figures["waiting"] == 1
    assert figures["trouble"] == {"failed": 2, "stuck": 0, "no_scores": 1}
    assert figures["period"] == "monthly"
    assert [row["id"] for row in figures["changes"]] == ["c1"]
    assert alerts.read_env("staging") is None
    _, notes, _ = alerts.alert_text("production", "90", figures)
    assert notes.startswith("₹9,000 of this month's ₹10,000 cap is spent or held.")


def test_one_line_per_ceiling_or_period_change_none_for_a_cap_raise() -> None:
    alerts = _alerts()
    raised = {
        "id": "a",
        "before_ceiling_paise": 1_000_000,
        "ceiling_paise": 2_000_000,
        "before_period": "lifetime",
        "period": "monthly",
        "cap_paise": 500_000,
    }
    assert alerts.change_line("production", raised) == (
        "Sales X-Ray AI budget ceiling changed (production): ₹10,000 → ₹20,000; "
        "cap ₹5,000 a month. https://admin.authorityclosers.com/sales-xray/execution"
    )
    period_only = {**raised, "before_ceiling_paise": 2_000_000, "period": "daily"}
    assert alerts.change_line("development", period_only).startswith(
        "Sales X-Ray AI budget period changed (dev); cap ₹5,000 a day."
    )
    cap_only = {**raised, "before_ceiling_paise": 2_000_000, "before_period": "monthly"}
    assert alerts.change_line("production", cap_only) is None
    first = {**raised, "before_ceiling_paise": None}
    assert "the release amount → ₹20,000" in alerts.change_line("staging", first)


def test_calls_that_need_a_look_get_one_task_and_at_most_one_line_an_hour() -> None:
    alerts = _alerts()
    start = dt.datetime(2026, 12, 22, 10, 0, tzinfo=dt.UTC)

    def look(told: dict, minutes: int, **counts: int) -> tuple[dict, list[str], dict]:
        trouble = {name: counts.get(name, 0) for name in alerts.TROUBLE}
        return alerts.plan_trouble(
            told, {"production": {"trouble": trouble}}, start + dt.timedelta(minutes=minutes)
        )

    nothing = {"create": [], "move": []}
    assert look({}, 0) == (nothing, [], {})

    plan, lines, told = look({}, 0, failed=2, no_scores=1)
    assert [task["marker"] for task in plan["create"]] == ["ac-budget-alerts/production/calls"]
    assert plan["move"] == []
    assert lines == [
        "Sales X-Ray calls need a look (production): 2 stopped before the report, "
        "1 without coaching scores. Open: https://admin.authorityclosers.com/health?days=1"
    ]

    # The same calls, or more within the hour: no second line, no second task.
    assert look(told, 5, failed=2, no_scores=1) == (nothing, [], told)
    assert look(told, 30, failed=4) == (nothing, [], told)
    # Still more after the hour: one line for all of them.
    plan, lines, later = look(told, 60, failed=4, stuck=1)
    assert plan == nothing and len(lines) == 1
    assert "4 stopped before the report, 1 still running after 20 minutes" in lines[0]
    # Fewer: counted down in silence, so the next one is news again.
    plan, lines, fewer = look(later, 65, failed=1)
    assert plan == nothing and lines == [] and fewer["production"]["calls"] == 1

    plan, lines, told = look(fewer, 70)
    assert lines == [] and told == {}
    assert plan["move"] == [
        {"marker": "ac-budget-alerts/production/calls", "note": "No call needs a look."}
    ]


def test_the_ai_approval_warns_two_weeks_and_three_days_before_it_ends(
    tmp_path: Path, monkeypatch
) -> None:
    alerts = _alerts()
    end = dt.datetime(2030, 6, 14, 6, 30, tzinfo=dt.UTC)
    nothing = {"create": [], "move": []}

    def on(told: dict, days: float, when: dt.datetime | None = end) -> tuple[dict, list[str], dict]:
        return alerts.plan_approval(told, {"production": when}, end - dt.timedelta(days=days))

    assert on({}, 14.1) == (nothing, [], {})
    assert on({}, 5, None) == (nothing, [], {})
    plan, lines, told = on({}, 14)
    (task,) = plan["create"]
    assert task["marker"] == "ac-budget-alerts/production/approval"
    assert "Renewing the approval" in task["notes"] and task["marker"] in task["notes"]
    assert lines == [
        "Sales X-Ray's AI approval ends Fri 14 Jun, 12:00 IST (production): renew it. "
        "After that no call is analysed."
    ]
    # Once, then once more in the last three days, also when it has ended.
    assert on(told, 5) == (nothing, [], told)
    plan, lines, last = on(told, 2.9)
    assert plan == nothing and len(lines) == 1
    assert on(last, 0.5) == (nothing, [], last) and on(last, -1) == (nothing, [], last)
    # Renewed: the task closes itself.
    plan, lines, told = on(last, 90)
    assert plan["move"][0]["marker"] == "ac-budget-alerts/production/approval"
    assert lines == [] and told == {}

    # The newest activation names the approval that runs; its soonest end counts.
    (tmp_path / "production").mkdir()
    for age, (name, bundle, policy) in enumerate((("new", 2_000, 1_000), ("old", 9_000, 9_000))):
        approval = tmp_path / f"{name}.json"
        approval.write_text(
            json.dumps(
                {"expires_at_epoch": bundle, "acquisition_policy": {"expires_at_epoch": policy}}
            )
        )
        activation = tmp_path / "production" / f"activation-{name}.json"
        activation.write_text(json.dumps({"approval_file": str(approval)}))
        os.utime(activation, (1_000 - age, 1_000 - age))
    monkeypatch.setattr(alerts, "ACTIVATIONS", tmp_path)
    assert alerts.approval_end("production") == dt.datetime.fromtimestamp(1_000, dt.UTC)
    assert alerts.approval_end("staging") is None


def test_the_line_goes_out_once_also_while_pulse_is_away(tmp_path: Path, monkeypatch) -> None:
    alerts = _alerts()
    end = dt.datetime.now(dt.UTC) + dt.timedelta(days=2)
    calm = {
        "cap": 1_000_000,
        "used": 100_000,
        "share": 0.1,
        "waiting": 0,
        "trouble": dict.fromkeys(alerts.TROUBLE, 0),
        "changes": [],
    }
    sent: list[str] = []

    def away(_plan: dict, *, commit: bool) -> str:
        raise SystemExit("pulse psql failed: not running")

    monkeypatch.setattr(alerts, "read_env", lambda _env: calm)
    monkeypatch.setattr(alerts, "approval_end", lambda _env: end)
    monkeypatch.setattr(alerts, "apply_pulse", away)
    monkeypatch.setattr(alerts.subprocess, "run", lambda args, **_: sent.append(args[1]))
    monkeypatch.setattr(alerts, "STATE", tmp_path / "state" / "state.json")
    monkeypatch.setattr(alerts, "LOG", tmp_path / "alerts.log")
    monkeypatch.setattr(alerts.sys, "argv", ["ac-budget-alerts", "--apply"])
    monkeypatch.delenv("AC_BUDGET_ALERT_ENVIRONMENTS", raising=False)

    alerts.main()
    assert len(sent) == 1 and sent[0].startswith("Sales X-Ray's AI approval ends ")
    assert "no pulse task" in (tmp_path / "alerts.log").read_text(encoding="utf-8")
    # Told: the next run, five minutes later, says nothing.
    alerts.main()
    assert len(sent) == 1
