"""AI budget alerts (19 Oct 2026): levels, one task per environment, Telegram only when worse."""

from __future__ import annotations

import datetime as dt
import importlib.machinery
import importlib.util
import json
import os
import re
import subprocess
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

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
        "generated_at": dt.datetime.now(dt.UTC).isoformat(),
    }
    sent: list[str] = []

    def away(_plan: dict, *, commit: bool) -> str:
        raise SystemExit("pulse psql failed: not running")

    monkeypatch.setattr(alerts, "read_env", lambda _env: calm)
    monkeypatch.setattr(alerts, "approval_end", lambda _env: end)
    monkeypatch.setattr(alerts, "apply_pulse", away)

    def notify(args: list[str], **_: Any) -> subprocess.CompletedProcess[str]:
        sent.append(args[1])
        return subprocess.CompletedProcess(args, 0, "sent\n", "")

    monkeypatch.setattr(alerts.subprocess, "run", notify)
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


# ----- whole runs, five minutes apart, with a made-up Pulse and Telegram ------------------

UP = (0, "created\t1\nclosed\t0\n")
SENT = (0, "sent\n")
NOT_SENT = (0, "not sent\n")
TASK = "ac-budget-alerts/production"
FAILED = {"trouble": {"failed": 2, "stuck": 0, "no_scores": 0}}
CEILING = {
    "id": "c1",
    "before_ceiling_paise": 1_000_000,
    "ceiling_paise": 2_000_000,
    "before_period": "monthly",
    "period": "monthly",
    "cap_paise": 500_000,
}


class Host:
    """The server: its state file, what Pulse did and what Telegram took."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.alerts = _alerts()
        self.state = tmp_path / "state" / "state.json"
        self.state.parent.mkdir()
        self.log = tmp_path / "alerts.log"
        # What each of them answers: an exit code with its words, or an error.
        self.pulse: tuple[int, str] | Exception = UP
        self.telegram: tuple[int, str] | BaseException = SENT
        self.asked = 0
        self.open: set[str] = set()
        self.moves: list[tuple[str, str]] = []
        self.tried: list[str] = []
        self.heard: list[str] = []
        monkeypatch.setattr(self.alerts, "read_env", lambda _env: self.figures)
        monkeypatch.setattr(self.alerts, "approval_end", lambda _env: self.ends)
        monkeypatch.setattr(self.alerts, "STATE", self.state)
        monkeypatch.setattr(self.alerts, "LOG", self.log)
        monkeypatch.setattr(self.alerts.sys, "argv", ["ac-budget-alerts", "--apply"])
        monkeypatch.setattr(self.alerts.subprocess, "run", self.answer)
        monkeypatch.delenv("AC_BUDGET_ALERT_ENVIRONMENTS", raising=False)

    def next(self, ends_in: float | None = None, **figures: Any) -> None:
        """The next run, with these figures; without any, all is calm."""
        calm = {
            "cap": 1_000_000,
            "used": 100_000,
            "share": 0.1,
            "waiting": 0,
            "trouble": dict.fromkeys(self.alerts.TROUBLE, 0),
            "changes": [],
            "generated_at": dt.datetime.now(dt.UTC).isoformat(),
        }
        self.figures = {**calm, **figures}
        self.ends = ends_in and dt.datetime.now(dt.UTC) + dt.timedelta(days=ends_in)
        self.alerts.main()

    def answer(self, args: list[str], **options: Any) -> subprocess.CompletedProcess[str]:
        assert options["timeout"] == 30
        ours = args[0] == self.alerts.NOTIFY
        how = self.telegram if ours else self.pulse
        if ours:
            self.tried.append(args[1])
        else:
            self.asked += 1
        if isinstance(how, BaseException):
            raise how
        if ours and how == SENT:
            self.heard.append(args[1])
        elif not ours and how == UP:
            self.work(json.loads(next(a for a in args if a.startswith("plan="))[5:]))
        return subprocess.CompletedProcess(args, how[0], how[1], "")

    def work(self, plan: dict[str, list[dict[str, str]]]) -> None:
        """As APPLY_SQL: one open task per marker, and only an open one closes."""
        for task in plan["create"]:
            if task["marker"] not in self.open:
                self.open.add(task["marker"])
                self.moves.append(("opened", task["marker"].removeprefix(f"{TASK}/")))
        for task in plan["move"]:
            if task["marker"] in self.open:
                self.open.remove(task["marker"])
                self.moves.append(("closed", task["marker"].removeprefix(f"{TASK}/")))


@pytest.fixture
def host(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Host:
    return Host(tmp_path, monkeypatch)


@pytest.mark.parametrize(
    "away",
    (
        (1, "Error: no such service"),
        subprocess.TimeoutExpired("docker", 30),
        FileNotFoundError("docker"),
    ),
    ids=("refused", "hangs", "missing"),
)
def test_what_pulse_missed_is_done_once_when_it_answers_again(
    host: Host, away: tuple[int, str] | Exception
) -> None:
    host.pulse = away
    host.next(**FAILED)
    host.next(**FAILED)
    assert host.moves == [] and len(host.heard) == 1
    assert "no pulse task yet, kept for the next run" in host.log.read_text(encoding="utf-8")
    host.pulse = UP
    host.next(**FAILED)
    assert host.moves == [("opened", "calls")]
    # Done: the next runs leave Pulse and Telegram alone.
    asked = host.asked
    host.next(**FAILED)
    assert host.asked == asked and len(host.tried) == 1

    # The same for a task that should have closed meanwhile.
    host.pulse = away
    host.next()
    host.next()
    assert host.open == {f"{TASK}/calls"}
    host.pulse = UP
    host.next()
    asked = host.asked
    host.next()
    assert host.moves == [("opened", "calls"), ("closed", "calls")]
    assert host.asked == asked and len(host.tried) == 1


def test_pulse_catches_up_with_the_alerts_as_they_stand_by_then(host: Host) -> None:
    down = (1, "Error: no such service")
    host.next(**FAILED)
    # Over and due again while Pulse was away: its task stays open, and there is one.
    host.pulse = down
    host.next()
    host.next(**FAILED)
    host.pulse = UP
    host.next(**FAILED)
    assert host.moves == [("opened", "calls")]
    host.next()
    assert host.open == set()

    # Due and over while it was away, through two levels: nothing opens.
    host.moves.clear()
    host.pulse = down
    for share in (0.85, 0.95, 0.1):
        host.next(share=share)
    host.pulse = UP
    host.next()
    assert host.moves == []

    # A worse level and back: the first task stays. Worse for good: replaced, once.
    host.next(share=0.85)
    host.pulse = down
    host.next(share=0.95)
    host.next(share=0.85)
    host.pulse = UP
    host.next(share=0.85)
    assert host.moves == [("opened", "80")]
    host.pulse = down
    host.next(share=0.95)
    host.pulse = UP
    host.next(share=0.95)
    host.next(share=0.95)
    assert host.moves == [("opened", "80"), ("opened", "90"), ("closed", "80")]
    assert host.open == {f"{TASK}/90"}


def test_pulse_gives_up_on_a_step_before_the_run_does() -> None:
    alerts = _alerts()
    limit = re.search(r"begin;\nset local statement_timeout = '(\d+)s';", alerts.CONTEXT)
    writes = alerts.APPLY_SQL.count(";\n")
    assert limit is not None and int(limit[1]) * writes < alerts.PATIENCE == 30


@pytest.mark.parametrize(
    "answer",
    (
        NOT_SENT,
        (1, "sent\n"),
        (0, ""),
        subprocess.TimeoutExpired("ac-notify-owner", 30),
        FileNotFoundError("ac-notify-owner"),
    ),
    ids=("not sent", "failed", "no word", "hangs", "missing"),
)
@pytest.mark.parametrize(
    ("figures", "moves"),
    (
        ({"share": 0.95}, [("opened", "90")]),
        (FAILED, [("opened", "calls")]),
        ({"ends_in": 10}, [("opened", "approval")]),
        ({"changes": [CEILING]}, []),
    ),
    ids=("budget", "calls", "approval", "ceiling"),
)
def test_a_line_counts_as_told_only_once_telegram_took_it(
    host: Host, figures: dict[str, Any], moves: list[Any], answer: tuple[int, str] | Exception
) -> None:
    host.telegram = answer
    host.next(**figures)
    host.next(**figures)
    assert len(host.tried) == 2 and host.heard == []
    host.telegram = SENT
    host.next(**figures)
    host.next(**figures)
    # Told once, and never a second task for it.
    assert len(host.tried) == 3 and len(host.heard) == 1
    assert host.moves == moves and host.asked == len(moves)


def test_a_line_telegram_missed_is_said_as_things_are_by_then(host: Host) -> None:
    # Over before it was heard: nothing to say any more.
    host.telegram = NOT_SENT
    host.next(ends_in=10, share=0.95, **FAILED)
    assert len(host.tried) == 3 and len(host.open) == 3
    host.next(ends_in=90)
    host.telegram = SENT
    host.next(ends_in=90)
    assert host.heard == [] and len(host.tried) == 3 and host.open == set()

    # Better by then, and the owner heard nothing yet: the level of now.
    host.telegram = NOT_SENT
    host.next(share=0.95)
    host.telegram = SENT
    host.next(share=0.85)
    assert [line.partition(". ")[0] for line in host.heard] == [
        "Sales X-Ray AI budget 85% used (production)"
    ]
    # Worse for one missed line, then back at the level he heard: no line. Worse again: one.
    host.telegram = NOT_SENT
    host.next(share=1.0)
    host.telegram = SENT
    host.next(share=0.85)
    assert len(host.heard) == 1
    host.next(share=1.0)
    host.next(share=1.0)
    assert len(host.heard) == 2 and "used up" in host.heard[1]


def test_a_later_line_of_the_same_alert_is_said_again_too(host: Host) -> None:
    host.next(ends_in=10, **FAILED)
    assert len(host.heard) == 2
    # An hour on, with more calls, and in the approval's last three days.
    state = json.loads(host.state.read_text(encoding="utf-8"))
    state["calls"]["production"]["at"] = "2026-01-01T00:00:00+00:00"
    host.state.write_text(json.dumps(state), encoding="utf-8")
    more = {"trouble": {"failed": 5, "stuck": 0, "no_scores": 0}}
    host.telegram = NOT_SENT
    host.next(ends_in=2, **more)
    host.telegram = SENT
    host.next(ends_in=2, **more)
    host.next(ends_in=2, **more)
    assert len(host.heard) == 4 and "5 stopped before the report" in host.heard[2]
    assert host.moves == [("opened", "calls"), ("opened", "approval")]


def test_a_run_cut_short_leaves_only_the_rest_to_say(host: Host) -> None:
    taken = iter((SENT, KeyboardInterrupt()))
    answer = host.answer

    def cut(args: list[str], **options: Any) -> subprocess.CompletedProcess[str]:
        if args[0] == host.alerts.NOTIFY:
            host.telegram = next(taken)
        return answer(args, **options)

    host.alerts.subprocess.run = cut
    with pytest.raises(KeyboardInterrupt):
        host.next(share=0.95, **FAILED)
    host.alerts.subprocess.run = answer
    host.telegram = SENT
    host.next(share=0.95, **FAILED)
    host.next(share=0.95, **FAILED)
    assert len(host.heard) == 2 and "95% used" in host.heard[0] and "calls" in host.heard[1]
    assert host.moves == [("opened", "90"), ("opened", "calls")] and host.asked == 1


def test_a_state_file_from_before_goes_on_without_a_word(host: Host) -> None:
    before = {
        "alerts": {"production": "90"},
        "calls": {"production": {"calls": 2, "at": "2026-12-22T10:00:00+00:00"}},
        "approval": {"production": 14},
        "changes": ["c1"],
    }
    host.state.write_text(json.dumps(before), encoding="utf-8")
    same = {"ends_in": 10, "share": 0.95, "changes": [CEILING], **FAILED}
    host.next(**same)
    host.next(**same)
    assert host.tried == [] and host.asked == 0
    # And closes what it opened.
    host.open = {f"{TASK}/{name}" for name in ("90", "calls", "approval")}
    host.next(ends_in=90)
    assert host.open == set() and host.tried == []


def test_every_change_the_export_still_lists_stays_told(host: Host) -> None:
    changes = [{**CEILING, "id": f"c{n}"} for n in range(230)]
    host.state.write_text(json.dumps({"changes": [c["id"] for c in changes]}), encoding="utf-8")
    host.next(changes=changes)
    host.next(changes=[*changes, {**CEILING, "id": "new"}])
    host.next(changes=[*changes, {**CEILING, "id": "new"}])
    assert len(host.tried) == 1


def test_a_dry_run_says_what_is_due_and_does_nothing(
    host: Host, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    host.pulse = (1, "Error: no such service")
    host.next(**FAILED)
    before = host.state.read_text(encoding="utf-8")
    capsys.readouterr()
    monkeypatch.setattr(host.alerts.sys, "argv", ["ac-budget-alerts"])
    host.next(share=0.95, **FAILED)
    plan, words = capsys.readouterr().out.splitlines()
    assert json.loads(plan)["pulse"] == {"create": 2, "move": 0}
    assert len(json.loads(plan)["telegram"]) == 1 and words == "Dry run only. Add --apply."
    assert host.asked == 1 and len(host.tried) == 1
    assert host.state.read_text(encoding="utf-8") == before


# ----- numbers that stand still ---------------------------------------------------------


def test_numbers_that_stand_still_are_told_once_and_decide_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    host = Host(tmp_path, monkeypatch)
    old = (dt.datetime.now(dt.UTC) - dt.timedelta(minutes=31)).strftime("%Y-%m-%dT%H:%M:%SZ")
    line = (
        "Sales X-Ray's numbers have stood still for over 30 minutes (production). "
        "Until then no alert on budget or calls can come."
    )
    host.next(**FAILED)
    told = len(host.heard)
    # Telegram is away at first: the line stays due, its task opens once.
    host.telegram = NOT_SENT
    host.next(generated_at=old)
    host.telegram = SENT
    host.next(generated_at=old)
    host.next(generated_at=old)
    assert host.heard[told:] == [line]
    # Old counts of calls neither close nor open anything.
    assert host.moves == [("opened", "calls"), ("opened", "stale")]
    host.next()
    assert sorted(host.moves[2:]) == [("closed", "calls"), ("closed", "stale")]
    assert host.heard[told:] == [line]


def test_missing_numbers_are_told_and_the_approval_still_warns(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    host = Host(tmp_path, monkeypatch)
    monkeypatch.setattr(host.alerts, "read_env", lambda _env: None)
    host.next(ends_in=2)
    assert len(host.heard) == 2
    assert host.heard[0].startswith("Sales X-Ray's AI approval ends ")
    assert host.heard[1].startswith("Sales X-Ray's numbers have stood still")


def test_the_alerts_run_also_when_one_export_fails() -> None:
    """systemd skips ExecStartPost after a failed ExecStart unless that failure is allowed; and
    the collector's own hold (an empty ExecStartPost) must keep working."""
    unit = (SCRIPT.parent / "ac-metrics-collect.service").read_text(encoding="utf-8")
    assert "\nExecStart=-/usr/local/sbin/ac-metrics-collect\n" in unit
    assert "\nExecStartPost=-/usr/local/sbin/ac-budget-alerts --apply\n" in unit
