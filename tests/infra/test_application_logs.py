"""Application logs outlive a release: journald, not the container's own log (28 Oct 2026)."""

import os
import subprocess
import time
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
COMPOSE = ROOT / "infra/application/compose.yaml"
BEAT = "/tmp/ac-worker-heartbeat"  # noqa: S108 - a file inside the worker's own container
SERVICES = ("migrate", "api", "intake-spool", "worker", "learner-web", "admin-web", "coach-web")


def test_application_services_log_to_the_journal() -> None:
    services = yaml.safe_load(COMPOSE.read_text())["services"]
    for name in SERVICES:
        logging = services[name]["logging"]
        assert logging == {"driver": "journald", "options": {"tag": "{{.Name}}"}}, name


def test_the_ai_worker_logs_to_the_journal_and_shows_its_health() -> None:
    for path in (
        "infra/application/compose.sales-xray-hosted.yaml",
        "infra/application/compose.sales-xray-hosted-openai.yaml",
        "infra/conversation-worker/compose.hosted.yaml",
        "infra/conversation-worker/compose.hosted-openai.yaml",
    ):
        worker = yaml.safe_load((ROOT / path).read_text())["services"]["sales-xray-worker"]
        assert worker["logging"] == {"driver": "journald", "options": {"tag": "{{.Name}}"}}, path
        # The worker writes the file the check reads, in the one place it may write to.
        assert worker["command"][-2:] == ["--heartbeat", BEAT], path
        assert [mount.split(":")[0] for mount in worker["tmpfs"]] == [str(Path(BEAT).parent)], path
        assert worker["healthcheck"] == {
            "test": ["CMD-SHELL", f'test -n "$$(find {BEAT} -mmin -5)"'],
            "interval": "30s",
            "timeout": "5s",
            "retries": 3,
            "start_period": "120s",
            "start_interval": "1s",
        }, path


def test_the_health_check_reads_the_age_of_the_heartbeat(tmp_path: Path) -> None:
    worker = yaml.safe_load((ROOT / "infra/application/compose.sales-xray-hosted.yaml").read_text())
    check = worker["services"]["sales-xray-worker"]["healthcheck"]["test"][1]
    beat = tmp_path / "beat"
    command = check.replace("$$", "$").replace(BEAT, str(beat))

    def healthy() -> bool:
        result = subprocess.run(["/bin/sh", "-c", command], capture_output=True)  # noqa: S603
        return result.returncode == 0

    assert not healthy()
    beat.touch()
    assert healthy()
    os.utime(beat, (time.time() - 360, time.time() - 360))
    assert not healthy()
