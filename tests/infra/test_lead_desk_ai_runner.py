"""The AI replies runner's host wrapper and systemd unit (the key path, cap alerts)."""

import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/application/scripts/ac-lead-desk-ai"
SERVICE = ROOT / "infra/application/systemd/ac-lead-desk-ai@.service"
CALL_DATA = ROOT / "infra/application/scripts/ac-call-data"
REAL_NOTIFY = "/usr/local/sbin/ac-notify-owner"


def test_wrapper_parses_and_uses_the_call_data_key_path() -> None:
    subprocess.run(["bash", "-n", str(SCRIPT)], check=True, timeout=30)  # noqa: S603, S607
    text = SCRIPT.read_text()
    assert "common=(--loop --apply)" in text
    # The provider key only ever lives in the runner's own infisical child, through
    # the same launcher entries as the call data engine.
    assert "GEMINI_API_KEY" not in text
    for launch in (
        "--service-config /etc/authority-closers/development/service-live.json",
        "--token-file /etc/authority-closers/development/identities/gemini/token",
        "--service-config /run/ac-sales-xray/service.json",
    ):
        assert launch in text and launch in CALL_DATA.read_text()


def test_service_restarts_and_picks_up_releases() -> None:
    text = SERVICE.read_text()
    assert "ExecStart=/usr/local/sbin/ac-lead-desk-ai %i" in text
    assert "Restart=always" in text and "RuntimeMaxSec=" in text
    assert "ExecStop=/usr/local/sbin/ac-lead-desk-ai stop %i" in text


def test_the_runner_left_inside_the_worker_is_stopped_before_a_new_one() -> None:
    text = SCRIPT.read_text()
    start = text.index('    docker exec "$worker" python -m "$module"')
    assert text.rindex('stop_container_runner "$worker"', 0, start) < start
    assert "ac_platform.lead_desk.ai_replies.cli" in text
    result = subprocess.run(  # noqa: S603
        ["bash", str(SCRIPT), "stop", "development-live"],  # noqa: S607
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0 and result.stdout == ""


def test_a_reached_cap_tells_the_owner_once_per_period(tmp_path: Path) -> None:
    record = tmp_path / "sent.txt"
    fake = tmp_path / "notify"
    fake.write_text(f"#!/bin/bash\nprintf '%s\\n' \"$1\" >> '{record}'\n")
    fake.chmod(0o755)
    assert str(fake) != REAL_NOTIFY
    cap = (
        '{{"stopped": "lead_desk_ai_cap", "spent_inr": "{spent}", "cap_inr": "100", '
        '"period": "{period}", "period_key": "{key}", "waiting": 1, "suggestions_stopped": 0}}'
    )
    lines = "\n".join(
        [
            '{"started": "lead-desk-ai", "apply": true}',
            cap.format(spent="100.0123", period="daily", key="2026-10-20"),
            '{"reply": "x", "mode": "auto", "outcome": "drafted"}',
            cap.format(spent="100.0123", period="daily", key="2026-10-20"),  # no 2nd alert
            cap.format(spent="300.50", period="monthly", key="2026-10"),
            '{"stopped": "lead_desk_ai_off"}',
        ]
    )

    def forward() -> str:
        return subprocess.run(  # noqa: S603
            ["bash", "-c", 'source "$1"; forward_alerts staging', "test", str(SCRIPT)],  # noqa: S607
            input=lines + "\n",
            capture_output=True,
            text=True,
            check=True,
            env={
                "PATH": "/usr/local/bin:/usr/bin:/bin",
                "NOTIFY": str(fake),
                "LEAD_DESK_AI_STATE": str(tmp_path),
            },
            timeout=60,
        ).stdout

    for _ in range(2):  # a second process in the same period sends nothing new
        assert '"outcome": "drafted"' in forward()  # lines pass through unchanged
    assert record.read_text().splitlines() == [
        "Sales X-Ray AI replies (staging): the cap was reached (Rs 100.0123 spent today). "
        "Automatic replies wait and suggestions pause; nothing is lost. "
        "Admin -> AI replies -> Raise and resume.",
        "Sales X-Ray AI replies (staging): the cap was reached (Rs 300.50 spent this month). "
        "Automatic replies wait and suggestions pause; nothing is lost. "
        "Admin -> AI replies -> Raise and resume.",
    ]


# One line for each time the worker is looked at: its ID, state and health, or "absent".
GONE, STOPPED, STARTING = "absent", "old exited unhealthy", "new running starting"
NEW, PLAIN = "new running healthy", "new running"


def _docker(tmp_path: Path, states: list[str], probes: dict[str, int]) -> dict[str, str]:
    """A made-up docker and sleep that write down what they are asked; the last state stays."""
    (tmp_path / "states").write_text("\n".join(states) + "\n")
    for worker, code in probes.items():
        (tmp_path / f"probe.{worker}").write_text(str(code))
    (tmp_path / "docker").write_text("""#!/bin/bash
here=$(dirname "$0")
if [[ $1 == inspect ]]; then
  state=$(head -1 "$here/states")
  if [[ $(wc -l <"$here/states") -gt 1 ]]; then
    sed 1d "$here/states" >"$here/rest"
    mv "$here/rest" "$here/states"
  fi
  [[ $state != absent ]] || exit 1
  echo "$state"
elif [[ $1 == exec && $2 == -i ]]; then
  cat >/dev/null
  echo "stop $3" >>"$here/log"
elif [[ $1 == exec && $4 == -c ]]; then
  echo "probe $2" >>"$here/log"
  exit "$(cat "$here/probe.$2")"
elif [[ $1 == exec && $4 == -m ]]; then
  echo "start $2" >>"$here/log"
else
  exit 98
fi
""")
    (tmp_path / "sleep").write_text(
        '#!/bin/bash\nprintf "sleep %s\\n" "$1" >>"$(dirname "$0")/log"\n'
    )
    for name in ("docker", "sleep"):
        (tmp_path / name).chmod(0o755)
    return {
        "PATH": f"{tmp_path}:/usr/bin:/bin",
        "LEAD_DESK_AI_STATE": str(tmp_path / "state"),
    }


def _log(tmp_path: Path) -> list[str]:
    log = tmp_path / "log"
    return log.read_text().splitlines() if log.exists() else []


@pytest.mark.parametrize(
    ("states", "probes", "status", "waits"),
    [
        ([NEW], {"new": 0}, 0, 0),
        ([PLAIN], {"new": 0}, 0, 0),  # a worker without a health check
        (["new running unhealthy"], {"new": 0}, 0, 0),  # at a long call
        ([GONE, STOPPED, "new restarting starting", STARTING, NEW], {"new": 0}, 0, 4),
        # The old one goes away while it is asked: no image without a runner.
        (["old running healthy", NEW], {"old": 42, "new": 0}, 0, 1),
        (["old running healthy", GONE, NEW], {"old": 1, "new": 0}, 0, 2),
        ([NEW], {"new": 42}, 42, 0),
        ([STARTING, NEW], {"new": 42}, 42, 1),
        ([GONE], {}, 1, 47),
        ([NEW], {"new": 1}, 1, 47),
    ],
)
def test_a_swapped_worker_is_waited_for_in_short_steps(
    tmp_path: Path, states: list[str], probes: dict[str, int], status: int, waits: int
) -> None:
    result = subprocess.run(  # noqa: S603
        ["bash", "-c", 'source "$1"; wait_for_runner worker', "test", str(SCRIPT)],  # noqa: S607
        env=_docker(tmp_path, states, probes),
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == status, result.stderr
    assert result.stdout == ("new\n" if status == 0 else "")
    assert [line for line in _log(tmp_path) if "sleep" in line] == ["sleep 5"] * waits
    assert len(result.stderr.splitlines()) == min(waits, 1)


@pytest.mark.parametrize(
    ("states", "probe", "last", "said"),
    [
        ([GONE, STARTING, NEW], 0, ["probe new", "stop new", "start new"], None),
        ([NEW], 42, ["probe new", "sleep 300"], "AI replies runner is not in this release yet"),
        ([GONE], 0, ["sleep 5", "sleep 5"], "AI replies worker is not back yet"),
    ],
)
def test_one_runner_starts_in_the_worker_that_is_there(
    tmp_path: Path, states: list[str], probe: int, last: list[str], said: str | None
) -> None:
    result = subprocess.run(  # noqa: S603
        ["bash", str(SCRIPT), "staging"],  # noqa: S607
        env=_docker(tmp_path, states, {"new": probe}),
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    )
    log = _log(tmp_path)
    assert log[-len(last) :] == last
    # What was left in the worker is stopped first, and one is started, or none.
    assert log.count("start new") == log.count("stop new") == (0 if said else 1)
    assert result.stdout.splitlines() == ([said] if said else [])
