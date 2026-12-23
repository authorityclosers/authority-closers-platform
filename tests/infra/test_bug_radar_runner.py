"""ac-bug-radar: radar groups become AC Pulse cards, close when fixed, never carry names."""

from __future__ import annotations

import importlib.machinery
import importlib.util
import json
import os
import stat
import sys
from datetime import UTC, datetime
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/application/scripts/ac-bug-radar"
SERVICE = ROOT / "infra/application/systemd/ac-bug-radar.service"
TIMER = ROOT / "infra/application/systemd/ac-bug-radar.timer"

# A fake ac-pulse-tasks: logs every request and keeps one task per marker, as Pulse does. Pulse
# takes no change to a finished task; "stuck" is a task it always refuses.
PULSE = """
import json, os, sys
request = json.loads(sys.stdin.read())
with open(sys.argv[0] + ".log", "a") as log:
    log.write(json.dumps(request) + "\\n")
kept = sys.argv[0] + ".tasks"
tasks = json.load(open(kept)) if os.path.exists(kept) else {}
done = ("done", "cancelled")

def refuse(why):
    print(json.dumps({"error": why, "committed": False}))
    raise SystemExit(1)

results = []
for op in request["ops"]:
    if op["op"] == "ensure":
        task = "task-" + op["marker"]
        made = task not in tasks
        tasks.setdefault(task, "open")
        results.append({"r": {"id": task, "created": made, "parentId": None}})
    elif op["op"] == "state":
        found = [{"marker": m, "id": "task-" + m, "status": tasks["task-" + m], "parent": True}
                 for m in op["markers"] if "task-" + m in tasks]
        results.append({"r": found})
    elif op["op"] == "save":
        if tasks.get(op["id"]) in (*done, "stuck"):
            refuse("a finished task takes no change")
        results.append({"r": {"id": op["id"]}})
    elif op["op"] == "move":
        tasks[op["id"]] = op["status"]
        results.append({"r": {"ok": True}})
    elif op["op"] == "close":
        task = "task-" + op["marker"]
        if tasks.get(task) == "stuck":
            refuse("not this one")
        moved = tasks.get(task, "done") not in done
        tasks[task] = op["status"]
        results.append({"r": {"moved": int(moved)}})
    else:
        results.append({"r": {"ok": True}})
if not request["dry"]:
    json.dump(tasks, open(kept, "w"))
print(json.dumps({"results": results}))
"""


def _fake(path: Path, body: str) -> str:
    path.write_text(f"#!{sys.executable}\n{body}")
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return str(path)


def _load(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> ModuleType:
    pulse = _fake(tmp_path / "pulse", PULSE)
    monkeypatch.setenv("AC_BUG_RADAR_PULSE", pulse)
    monkeypatch.setenv("AC_BUG_RADAR_STATE", str(tmp_path / "state"))
    monkeypatch.setenv("AC_BUG_RADAR_SHIP_LOG", str(tmp_path / "ac-ship.log"))
    monkeypatch.setenv("AC_BUG_RADAR_GATE", str(tmp_path / "gate.json"))
    monkeypatch.setenv("AC_BUG_RADAR_CACHE", str(tmp_path / "cache"))
    monkeypatch.setenv("AC_BUG_RADAR_AS_IS", "1")
    loader = importlib.machinery.SourceFileLoader("ac_bug_radar", str(SCRIPT))
    spec = importlib.util.spec_from_loader("ac_bug_radar", loader)
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


def _requests(tmp_path: Path) -> list[dict]:
    log = tmp_path / "pulse.log"
    return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []


def _set_task(tmp_path: Path, marker: str, status: str) -> None:
    """Somebody changes the task in Pulse itself."""
    kept = tmp_path / "pulse.tasks"
    tasks = json.loads(kept.read_text()) if kept.exists() else {}
    kept.write_text(json.dumps({**tasks, f"task-{marker}": status}))


def _ops(tmp_path: Path, name: str) -> list[dict]:
    return [op for request in _requests(tmp_path) for op in request["ops"] if op["op"] == name]


def _group(
    gid: str, severity: str, check: str = "clipped-label", pages: tuple[str, ...] = ("leads-all",)
) -> dict:
    return {
        "id": gid,
        "key": f"{check} | div.leads-desk__tabs … button[role=tab]#{gid}",
        "check": check,
        "severity": severity,
        "pages": list(pages),
        "states": 3,
        "crop": f"crops/{gid}.jpg",
        "findings": [f"{check} | {pages[0]} | button#{gid}"],
    }


def _finding(gid: str, check: str = "clipped-label", page: str = "leads-all") -> dict:
    return {
        "key": f"{check} | {page} | button#{gid}",
        "check": check,
        "page": page,
        "path": "/review-fixture/leads?tab=all",
        "label": "Edit Asha Fictional's lead rules",
        "detail": '"All leads" ends in …: 38 of 61 px shown, plan ₹4,999',
        "where": ["320x640 130% text light", "360x800 130% text light"],
        "context": 'tap "Asha Fictional"',
    }


def _page(key: str, *, failed: bool = False, crawled: bool = True) -> dict:
    return {
        "key": key,
        "path": f"/review-fixture/{key}",
        "loads": 14,
        "failed": ["x"] if failed else [],
        "crawled": crawled,
    }


def _run(tmp_path: Path, name: str, groups: list[dict], pages: list[dict] | None = None) -> Path:
    folder = tmp_path / "runs" / name
    folder.mkdir(parents=True)
    findings = [_finding(g["id"], g["check"], g["pages"][0]) for g in groups]
    radar = {
        "schema": "wb-radar/1",
        "source_sha": "0123456789abcdef",
        "pages": pages or [_page("leads-all"), _page("leads-desk")],
        "findings": findings,
        "groups": groups,
    }
    (folder / "radar.json").write_text(json.dumps(radar))
    (folder / "report.md").write_text("### Bug radar\n")
    return folder


def test_units_run_nightly_on_development_only() -> None:
    assert "ExecStart=/usr/local/sbin/ac-bug-radar nightly" in SERVICE.read_text()
    assert "TimeoutStartSec=7h" in SERVICE.read_text()
    timer = TIMER.read_text()
    assert "OnCalendar=*-*-* 22:30:00 UTC" in timer and "Persistent=true" in timer
    assert os.access(SCRIPT, os.X_OK) or os.name == "nt"


def test_names_and_amounts_never_reach_a_card(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    radar = _load(monkeypatch, tmp_path)
    assert radar.names_out("Edit Asha Fictional's lead rules") == "Edit [name] lead rules"
    assert radar.names_out("All leads · Pro ₹4,999") == "All leads · Pro [amount]"
    group = _group("g1", "high")
    run = {
        "dir": "/var/lib/ac-bug-radar/runs/20261026T2230Z",
        "stamp": "20261026T2230Z",
        "sha": "0123456789abcdef",
    }
    title, notes = radar.card_text(
        group, {f["key"]: f for f in [_finding("g1")]}, {**run, "url": None}
    )
    assert title == "[dev] Radar: label cut short · leads-desk__tabs / button · 1 page"
    assert "Asha" not in notes and "Fictional" not in notes and "4,999" not in notes
    assert "Example: Edit [name] lead rules" in notes
    assert (
        "Fixture on dev: https://salesxray-dev.authorityclosers.com/review-fixture/leads?tab=all"
        in notes
    )
    assert "Crop on ac: /var/lib/ac-bug-radar/runs/20261026T2230Z/crops/g1.jpg" in notes
    assert notes.endswith("Marker: radar:g1")


def test_a_baseline_records_every_group_and_cards_only_the_first_to_fix(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    radar = _load(monkeypatch, tmp_path)
    groups = [_group("a", "high"), _group("b", "medium"), _group("c", "medium"), _group("d", "low")]
    radar.ingest(_run(tmp_path, "20261026T2230Z", groups), baseline=True, cards=2, dry=False)
    ensured = [op["marker"] for op in _ops(tmp_path, "ensure")]
    assert ensured == ["radar:parent", "radar:a", "radar:b"]
    # The parent sits under HQ; each card under the parent.
    saves = {op["id"]: op["fields"].get("parentId") for op in _ops(tmp_path, "save")}
    assert saves["task-radar:parent"] == radar.HQ
    assert saves["task-radar:a"] == "task-radar:parent"
    state = json.loads((tmp_path / "state/state.json").read_text())
    assert {gid: g["status"] for gid, g in state["groups"].items()} == {
        "a": "open",
        "b": "open",
        "c": "known",
        "d": "known",
    }
    assert state["groups"]["a"]["task"] == "task-radar:a"
    assert state["runs"][-1]["cards"] == 2 and state["runs"][-1]["baseline"] is True


def test_a_later_run_cards_new_groups_and_closes_fixed_ones_only_where_checked(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    radar = _load(monkeypatch, tmp_path)
    first = [
        _group("a", "high"),
        _group("b", "medium", pages=("leads-desk",)),
        _group("c", "medium"),
        _group("t", "high", check="tab-no-switch", pages=("hub-leads",)),
    ]
    pages = [_page("leads-all"), _page("leads-desk"), _page("hub-leads")]
    radar.ingest(_run(tmp_path, "r1", first, pages), baseline=True, cards=2, dry=False)
    (tmp_path / "pulse.log").unlink()
    # Night 2: a (carded) and c (known) are gone with their page checked; b's page failed; t's
    # page was not crawled; n is new and serious, l is new and low.
    later = [_group("n", "high", pages=("leads-all",)), _group("l", "low")]
    night = [
        _page("leads-all"),
        _page("leads-desk", failed=True),
        _page("hub-leads", crawled=False),
    ]
    summary = radar.ingest(_run(tmp_path, "r2", later, night), baseline=False, cards=10, dry=False)
    assert [op["marker"] for op in _ops(tmp_path, "close")] == ["radar:a"]
    assert [op["marker"] for op in _ops(tmp_path, "ensure")] == ["radar:n"]
    state = json.loads((tmp_path / "state/state.json").read_text())["groups"]
    assert state["a"]["status"] == "fixed" and state["c"]["status"] == "fixed"
    assert state["b"]["status"] == "open"  # its page failed: not known to be fixed
    assert state["t"]["status"] == "known"  # a tap check, page not crawled
    assert state["n"]["status"] == "open" and state["l"]["status"] == "known"
    assert summary["closed"] == 1 and summary["fixed_without_card"] == 1 and summary["cards"] == 1
    # Night 3: a comes back: its card reopens.
    (tmp_path / "pulse.log").unlink()
    radar.ingest(
        _run(tmp_path, "r3", [_group("a", "high"), *later], pages),
        baseline=False,
        cards=10,
        dry=False,
    )
    moves = _ops(tmp_path, "move")
    assert moves == [
        {"op": "move", "id": "task-radar:a", "status": "open", "note": "Came back in radar run r3."}
    ]
    assert json.loads((tmp_path / "state/state.json").read_text())["groups"]["a"]["came_back"] == 1


def test_a_finished_task_is_opened_before_its_text_changes(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    radar = _load(monkeypatch, tmp_path)
    # The parent was finished by a person and a card of an earlier state was cancelled.
    _set_task(tmp_path, "radar:parent", "done")
    _set_task(tmp_path, "radar:a", "cancelled")
    radar.ingest(_run(tmp_path, "r1", [_group("a", "high")]), baseline=False, cards=10, dry=False)
    assert [(op["id"], op["status"]) for op in _ops(tmp_path, "move")] == [
        ("task-radar:parent", "open"),
        ("task-radar:a", "open"),
    ]
    assert [op["id"] for op in _ops(tmp_path, "save")] == ["task-radar:parent", "task-radar:a"]
    state = json.loads((tmp_path / "state/state.json").read_text())
    assert state["groups"]["a"]["status"] == "open" and radar.REFUSED == []


def test_one_refused_card_never_holds_the_others_back(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    radar = _load(monkeypatch, tmp_path)
    pages = [_page("leads-all"), _page("leads-desk")]
    old = [_group(gid, "high") for gid in ("x", "y", "z")]
    radar.ingest(_run(tmp_path, "r1", old, pages), baseline=False, cards=10, dry=False)
    # Night 2: x and y are fixed, but Pulse refuses to close x; of the new ones it refuses b.
    _set_task(tmp_path, "radar:x", "stuck")
    _set_task(tmp_path, "radar:b", "stuck")
    capsys.readouterr()
    new = [_group(gid, "high") for gid in ("a", "b", "c")]
    radar.ingest(_run(tmp_path, "r2", [*new, old[2]], pages), baseline=False, cards=10, dry=False)
    assert radar.REFUSED == ["radar:b", "radar:x"]
    said = capsys.readouterr().err.splitlines()
    assert [line.split(": ")[1] for line in said] == ["radar:b skipped", "radar:x skipped"]
    state = json.loads((tmp_path / "state/state.json").read_text())["groups"]
    assert {gid: state[gid]["status"] for gid in "abcxyz"} == {
        "a": "open",
        "b": "waiting",
        "c": "open",
        "x": "open",
        "y": "fixed",
        "z": "open",
    }
    # Night 3: Pulse takes them.
    radar.REFUSED.clear()
    _set_task(tmp_path, "radar:x", "open")
    _set_task(tmp_path, "radar:b", "open")
    radar.ingest(_run(tmp_path, "r3", [*new, old[2]], pages), baseline=False, cards=10, dry=False)
    state = json.loads((tmp_path / "state/state.json").read_text())["groups"]
    assert state["b"]["status"] == "open" and state["x"]["status"] == "fixed"
    assert radar.REFUSED == []


def test_what_a_stopped_run_already_carded_is_kept(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    radar = _load(monkeypatch, tmp_path)
    ensure = radar.ensure_task

    def stops_at_b(marker: str, *args, **kwargs):
        if marker == "radar:b":
            raise KeyboardInterrupt
        return ensure(marker, *args, **kwargs)

    monkeypatch.setattr(radar, "ensure_task", stops_at_b)
    groups = [_group("a", "high"), _group("b", "high")]
    with pytest.raises(KeyboardInterrupt):
        radar.ingest(_run(tmp_path, "r1", groups), baseline=False, cards=10, dry=False)
    state = json.loads((tmp_path / "state/state.json").read_text())
    assert state["groups"]["a"]["task"] == "task-radar:a"
    assert state["parent"] == "task-radar:parent"


def test_a_night_cards_at_most_its_cap_and_the_rest_follow_later(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    radar = _load(monkeypatch, tmp_path)
    groups = [_group(f"g{i:02}", "medium") for i in range(12)]
    radar.ingest(_run(tmp_path, "r1", groups), baseline=False, cards=10, dry=False)
    assert len([op for op in _ops(tmp_path, "ensure") if op["marker"] != "radar:parent"]) == 10
    [comment] = _ops(tmp_path, "comment")
    assert comment["taskId"] == "task-radar:parent"
    assert "2 more new groups wait for a card" in comment["body"] and "radar:g10" in comment["body"]
    state = json.loads((tmp_path / "state/state.json").read_text())["groups"]
    assert state["g11"]["status"] == "waiting"
    (tmp_path / "pulse.log").unlink()
    radar.ingest(_run(tmp_path, "r2", groups), baseline=False, cards=10, dry=False)
    assert [op["marker"] for op in _ops(tmp_path, "ensure")] == ["radar:g10", "radar:g11"]


def test_a_dry_run_changes_nothing(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys) -> None:
    radar = _load(monkeypatch, tmp_path)
    radar.ingest(_run(tmp_path, "r1", [_group("a", "high")]), baseline=False, cards=10, dry=True)
    assert all(request["dry"] for request in _requests(tmp_path))
    assert not (tmp_path / "state/state.json").exists()
    assert '"card": "radar:a"' in capsys.readouterr().out


def test_waits_while_a_release_runs(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    radar = _load(monkeypatch, tmp_path)
    log = tmp_path / "ac-ship.log"
    at = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    started = f"{at} === ship v0.99.0 (the lead sheet)\n"
    log.write_text(f"2026-10-26T16:10:21Z === cut v0.98.0 from workbench x\n{started}")
    assert "still open" in (radar.ship_busy() or "")
    log.write_text(f"{started}{at} === ship v0.99.0 done\n")
    assert radar.ship_busy() is None
    log.write_text("2026-10-01T10:00:00Z === ship v0.40.0 (old, never finished)\n")
    assert radar.ship_busy() is None


def test_a_release_hold_lists_groups_the_baseline_does_not_know(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys
) -> None:
    radar = _load(monkeypatch, tmp_path)
    radar.ingest(_run(tmp_path, "r1", [_group("a", "high")]), baseline=True, cards=1, dry=False)
    # The release's run: a is known, n is new and high.
    built = _run(tmp_path, "built", [_group("a", "high"), _group("n", "high")])
    wb_ci = _fake(
        tmp_path / "wb-ci", "print('wb-ci: run https://github.com/o/r/actions/runs/4242')"
    )
    gh = _fake(
        tmp_path / "gh",
        f"import shutil, sys\nshutil.copytree({str(built)!r}, sys.argv[sys.argv.index('-D') + 1])",
    )
    monkeypatch.setattr(radar, "WB_CI", wb_ci)
    monkeypatch.setattr(radar, "GH", gh)
    capsys.readouterr()
    assert radar.main(["check", "--sha", "0123456789abcdef"]) == 1
    out = capsys.readouterr().out
    assert "1 not in the nightly baseline" in out
    assert "radar:n" in out and "radar:a" not in out
    # No cards and no state from a hold.
    assert [op["marker"] for op in _ops(tmp_path, "ensure")] == ["radar:parent", "radar:a"]


def _speed(tmp_path: Path, name: str, findings: list[dict], measured: list[str]) -> Path:
    folder = tmp_path / "runs" / name / "speed"
    folder.mkdir(parents=True)
    rows = []
    for key in measured:
        _, screen, action = key.split(":")
        rows.append({"screen": screen, "action": action, "rates": {"6": {"median": 400}}})
    (folder / "speed.json").write_text(json.dumps({"rows": rows, "findings": findings}))
    return folder


def _slow(screen: str, action: str, ms: int, severity: str = "slow") -> dict:
    return {
        "key": f"perf:{screen}:{action}",
        "screen": screen,
        "action": action,
        "label": "Leads, All",
        "words": "opening a lead",
        "path": "/perf-fixture/leads?tab=all",
        "severity": severity,
        "ms": ms,
        "limit": 1000,
        "builder": 2000,
        "at4": ms // 2,
        "at1": ms // 6,
    }


def test_slow_screens_become_speed_cards_and_close_when_fast(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    radar = _load(monkeypatch, tmp_path)
    run = {"dir": "/runs/r1", "stamp": "r1", "sha": "0123456789abcdef", "url": None}
    state: dict = {}
    first = [_slow("leads", "lead_open", 1300), _slow("report", "load", 5600, "builder")]
    measured = ["perf:leads:lead_open", "perf:report:load", "perf:home:load"]
    counts = radar.speed_ingest(_speed(tmp_path, "r1", first, measured), run, state, dry=False)
    assert counts == {"slow": 2, "cards": 2, "updated": 0, "reopened": 0, "closed": 0}
    ensured = {op["marker"]: op["fields"]["title"] for op in _ops(tmp_path, "ensure")}
    assert set(ensured) == {"perf:parent", "perf:leads:lead_open", "perf:report:load"}
    assert ensured["perf:report:load"].endswith("slow on a low-end phone · for the builder")
    notes = next(
        op["fields"]["notes"]
        for op in _ops(tmp_path, "ensure")
        if op["marker"] == "perf:leads:lead_open"
    )
    assert "1300 ms with the CPU at 6x" in notes and "650 ms at 4x" in notes
    assert "/review-fixture/leads?tab=all" in notes and notes.endswith(
        "Marker: perf:leads:lead_open"
    )
    parents = {op["id"]: op["fields"].get("parentId") for op in _ops(tmp_path, "save")}
    assert parents["task-perf:parent"] == radar.HQ
    assert parents["task-perf:leads:lead_open"] == "task-perf:parent"
    # Night 2: opening a lead is fast; the report load wasn't measured, so it stays open.
    (tmp_path / "pulse.log").unlink()
    radar.speed_ingest(
        _speed(tmp_path, "r2", [], ["perf:leads:lead_open"]),
        {**run, "stamp": "r2"},
        state,
        dry=False,
    )
    assert [op["marker"] for op in _ops(tmp_path, "close")] == ["perf:leads:lead_open"]
    assert state["speed"]["perf:report:load"]["status"] == "open"
    # Night 3: slow again: its card reopens.
    (tmp_path / "pulse.log").unlink()
    again = [_slow("leads", "lead_open", 1500)]
    counts = radar.speed_ingest(
        _speed(tmp_path, "r3", again, measured), {**run, "stamp": "r3"}, state, dry=False
    )
    assert counts["reopened"] == 1
    assert _ops(tmp_path, "move")[0]["id"] == "task-perf:leads:lead_open"
    # Night 4: a person closed that card by hand, and it got worse: the same card opens again.
    (tmp_path / "pulse.log").unlink()
    _set_task(tmp_path, "perf:leads:lead_open", "done")
    worse = [_slow("leads", "lead_open", 2600, "builder")]
    counts = radar.speed_ingest(
        _speed(tmp_path, "r4", worse, measured), {**run, "stamp": "r4"}, state, dry=False
    )
    assert counts["updated"] == 1 and radar.REFUSED == []
    [moved] = _ops(tmp_path, "move")
    assert moved["id"] == "task-perf:leads:lead_open" and moved["status"] == "open"
    [saved] = _ops(tmp_path, "save")
    assert saved["fields"]["title"].endswith("for the builder")


@pytest.mark.parametrize("command", ["nightly", "check"])
def test_failed_ci_reports_its_run_without_downloading_or_writing_cards(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, command: str
) -> None:
    radar = _load(monkeypatch, tmp_path)
    wb_ci = _fake(
        tmp_path / "wb-ci",
        "import sys\n"
        "print('wb-ci: run https://github.com/o/r/actions/runs/4242')\n"
        "print('result: failure')\n"
        "print('FICTIONAL-SECRET', file=sys.stderr)\n"
        "sys.exit(1)\n",
    )
    monkeypatch.setattr(radar, "WB_CI", wb_ci)
    monkeypatch.setattr(radar, "workbench_head", lambda: "a" * 40)
    monkeypatch.setattr(radar, "wait_for_ship", lambda: None)

    def no_download(*args, **kwargs):
        pytest.fail("failed CI must not download artifacts")

    monkeypatch.setattr(radar, "download", no_download)
    with pytest.raises(RuntimeError, match="radar CI failed") as caught:
        radar.main([command])
    assert "https://github.com/o/r/actions/runs/4242" in str(caught.value)
    assert "FICTIONAL-SECRET" not in str(caught.value)
    assert _requests(tmp_path) == []
    assert not (tmp_path / "state").exists()


def test_failed_unrelated_ci_job_does_not_discard_a_published_radar_report(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    radar = _load(monkeypatch, tmp_path)
    wb_ci = _fake(
        tmp_path / "wb-ci",
        "import sys\n"
        "print('wb-ci: run https://github.com/o/r/actions/runs/4242')\n"
        "print('result: failure')\n"
        "print('  lint failure 12s')\n"
        "print('  artifact wb-radar (123 KB): https://github.com/o/r/actions/runs/4242/artifacts/1')\n"
        "sys.exit(1)\n",
    )
    monkeypatch.setattr(radar, "WB_CI", wb_ci)
    assert radar.run_radar("a" * 40) == ("4242", "https://github.com/o/r/actions/runs/4242")


def test_a_cancelled_run_is_tried_again(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    radar = _load(monkeypatch, tmp_path)
    count = tmp_path / "count"
    wb_ci = _fake(
        tmp_path / "wb-ci",
        f"from pathlib import Path\np = Path({str(count)!r})\n"
        "n = int(p.read_text()) if p.exists() else 0\n"
        "p.write_text(str(n + 1))\n"
        "print(f'wb-ci: run https://github.com/o/r/actions/runs/{100 + n}')\n"
        "print('result: cancelled' if n == 0 else 'result: success')",
    )
    monkeypatch.setattr(radar, "WB_CI", wb_ci)
    waits: list[float] = []
    monkeypatch.setattr(radar.time, "sleep", waits.append)
    assert radar.run_radar("0123456789abcdef") == ("101", "https://github.com/o/r/actions/runs/101")
    # subprocess polls with short sleeps of its own; the radar waited once, ten minutes.
    assert [wait for wait in waits if wait >= 1] == [600]


def test_the_ai_review_needs_the_subscription_gate_and_files_findings_only(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys
) -> None:
    radar = _load(monkeypatch, tmp_path)
    run = _run(tmp_path, "r1", [_group("a", "high")])
    (run / "pages").mkdir()
    for key in ("home", "leads-all", "settings"):
        (run / "pages" / f"{key}.jpg").write_bytes(b"jpg")
    calls = tmp_path / "claude.log"
    answer = {
        "findings": [
            {
                "problem": "Asha Fictional row crowds the chips",
                "where": "list",
                "severity": "medium",
                "rule": "rows",
            }
        ]
    }
    claude = _fake(
        tmp_path / "claude",
        f"import sys\nopen({str(calls)!r}, 'a').write(sys.argv[-1] + '\\n')\n"
        f"print('Here: ' + {json.dumps(answer)!r})",
    )
    monkeypatch.setattr(radar, "CLAUDE", claude)
    state = {"parent": "task-radar:parent"}
    closed = {"claude_ok": False, "reason": "weekly ahead of pace"}
    (tmp_path / "gate.json").write_text(json.dumps(closed))
    assert radar.ai_review(run, 2, state, dry=False) == []
    assert "gate is closed (weekly ahead of pace)" in capsys.readouterr().out and not calls.exists()
    (tmp_path / "gate.json").write_text(json.dumps({"claude_ok": True}))
    found = radar.ai_review(run, 2, state, dry=False)
    assert [f["page"] for f in found] == ["home", "leads-all"]
    assert found[0]["problem"] == "[name] row crowds the chips"
    assert "sales-xray-ux/SKILL.md" in calls.read_text()
    assert state["ai_cursor"] == 2
    assert "#### AI review (Claude subscription, 2 pages" in (run / "report.md").read_text()
    [comment] = _ops(tmp_path, "comment")
    assert "findings only, no cards" in comment["body"] and "Asha" not in comment["body"]


def _real(
    key: str,
    score: int,
    people: int = 1,
    title: str = "Script error (typeerror, ab12cd34) on Leads",
) -> dict:
    return {
        "key": key,
        "title": title,
        "score": score,
        "people": people,
        "unit": "per_100_sessions",
        "now": 2.5,
        "before": None,
        "by_release": [{"release": "v1.01.0", "value": 2.5}],
        "task": f"{title}\n{people} people affected in 7d on production.",
    }


def test_real_use_cards_what_affects_enough_people_and_closes_when_gone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    radar = _load(monkeypatch, tmp_path)
    state: dict = {}
    crash = _real("exit:crash", 4, title="The Android app crashes")
    error = _real("error:typeerror:ab12cd34", 6, 2, "Script error (typeerror, ab12cd34) on Leads")
    dead = _real("tap:dead:leads:row", 1, title="Taps on a row that does nothing on Leads")
    many = [_real(f"error:typeerror:{n:08x}", 6, 2) for n in range(radar.TEL_CARDS)]
    answer = {"window": "7d", "items": [crash, error, dead, *many], "more": 0, "truncated": False}
    counts = radar.telemetry_ingest("production", answer, state, dry=False)
    # The highest scores become cards, 6 a night; the rest wait, and one dead tap is no card.
    assert counts == {
        "findings": 3 + radar.TEL_CARDS,
        "cards": radar.TEL_CARDS,
        "reopened": 0,
        "closed": 0,
        "waiting": 2,
    }
    known = state["telemetry"]["production"]
    assert known["tap:dead:leads:row"]["status"] == "known"
    assert sorted(entry["status"] for entry in known.values()).count("waiting") == 2
    ensured = {op["marker"]: op["fields"] for op in _ops(tmp_path, "ensure")}
    assert "tel:parent" in ensured
    card = next(fields for marker, fields in ensured.items() if marker != "tel:parent")
    assert card["title"].startswith("[prod] Real use: ")
    assert "By release: v1.01.0 2.5" in card["notes"]
    assert "Admin → Product telemetry → Fix next" in card["notes"]
    parents = {op["id"]: op["fields"].get("parentId") for op in _ops(tmp_path, "save")}
    assert parents["task-tel:parent"] == radar.HQ
    # Night 2: the crash is gone from the week; an answer cut short closes nothing.
    opened = [key for key, entry in known.items() if entry["status"] == "open"]
    (tmp_path / "pulse.log").unlink()
    rest = [item for item in answer["items"] if item["key"] != opened[0]]
    radar.telemetry_ingest("production", {**answer, "items": rest, "more": 3}, state, dry=False)
    assert _ops(tmp_path, "close") == []
    radar.telemetry_ingest("production", {**answer, "items": rest}, state, dry=False)
    [closed] = _ops(tmp_path, "close")
    assert closed["marker"] == radar.tel_marker("production", opened[0])
    assert "Gone from real use: not seen in the last 7d on production" in closed["note"]
    # Night 3: it comes back: the same card reopens, outside the night's cap.
    (tmp_path / "pulse.log").unlink()
    counts = radar.telemetry_ingest("production", answer, state, dry=False)
    assert counts["reopened"] == 1
    assert _ops(tmp_path, "move")[0]["status"] == "open"


def test_real_use_reads_the_week_inside_the_environment_and_waits_for_the_module(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    answer = tmp_path / "answer.json"
    answer.write_text(json.dumps({"window": "7d", "items": [], "more": 0}))
    runner = _fake(
        tmp_path / "runner",
        "import sys, pathlib\n"
        f"pathlib.Path({str(tmp_path / 'argv')!r}).write_text(' '.join(sys.argv[1:]))\n"
        f"print(pathlib.Path({str(answer)!r}).read_text())\n",
    )
    monkeypatch.setenv("AC_BUG_RADAR_TELEMETRY_RUNNER", runner)
    radar = _load(monkeypatch, tmp_path)
    assert radar.main(["telemetry", "production"]) == 0
    assert (tmp_path / "argv").read_text() == "--environment production --window 7d --limit 200"
    # A release without the module yet: nothing to card, no failure.
    missing = _fake(
        tmp_path / "missing",
        "import sys\n"
        "sys.stderr.write('No module named ac_platform.telemetry.fix_next_cli')\n"
        "sys.exit(1)\n",
    )
    monkeypatch.setenv("AC_BUG_RADAR_TELEMETRY_RUNNER", missing)
    assert radar.read_fix_next("production") is None
    assert radar.main(["telemetry", "nowhere"]) == 2


def test_names_never_reach_a_real_use_card(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    radar = _load(monkeypatch, tmp_path)
    title, notes = radar.tel_text(
        _real("error:x", 6, 2, "Script error on Asha Menon's lead, ₹ 45,000 deal"), "production"
    )
    assert "Asha Menon" not in title + notes
    assert "45,000" not in title + notes
