"""ac-janitor + ac-janitor-drive: decisions against sandbox paths, fake docker/lsof/systemctl/
rclone/ssh, and real git repositories. Nothing here can reach the host's real paths."""

from __future__ import annotations

import io
import json
import os
import pwd
import stat
import subprocess
import sys
import tarfile
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/application/scripts/ac-janitor"
DRIVE = ROOT / "infra/application/scripts/ac-janitor-drive"
UNITS = ROOT / "infra/application/systemd"
DAY = 86400

FAKES = {
    "lsof": """
import os, sys
target = sys.argv[-1]
for p in filter(None, os.environ.get("FAKE_OPEN", "").split(":")):
    if p == target or p.startswith(target.rstrip("/") + "/"):
        print(4242); sys.exit(0)
sys.exit(1)
""",
    "systemctl": """
import os, sys
if sys.argv[1:2] == ["is-active"]:
    print("inactive"); sys.exit(3)
for name in filter(None, os.environ.get("FAKE_WORKERS", "").split(",")):
    print(f"ac-worker-{name}.service loaded active running worker")
""",
    "pgrep": """
import os, sys
sys.exit(int(os.environ.get("FAKE_PGREP", "1")))
""",
    "ac-release": """
import os, sys
print(open(os.environ["FAKE_RELEASE_JSON"]).read())
""",
    "docker": """
import json, os, sys
state_path = os.environ["FAKE_DOCKER"]
state = json.load(open(state_path))
a = sys.argv[1:]
with open(state_path + ".calls", "a") as log:
    log.write(json.dumps(a) + "\\n")
if a[:2] in (["builder", "prune"], ["container", "prune"]):
    print("Total reclaimed space: 0B")
elif a[:1] == ["ps"]:
    for c in state["containers"]:
        print(json.dumps({"ID": c["id"]}))
elif a[:1] == ["inspect"]:
    print(next(c["image"] for c in state["containers"] if c["id"] == a[-1]))
elif a[:2] == ["image", "ls"]:
    for i in state["images"]:
        repo, tag = i["tag"].rsplit(":", 1)
        print(json.dumps({"ID": i["id"], "Repository": repo, "Tag": tag}))
elif a[:2] == ["image", "inspect"]:
    i = next(i for i in state["images"] if i["id"] == a[-1] or i["tag"] == a[-1])
    print(i["id"] + " " + i["created"])
elif a[:2] == ["image", "rm"]:
    state["images"] = [i for i in state["images"] if i["tag"] != a[-1]]
    json.dump(state, open(state_path, "w"))
""",
}

# Fake rclone: "acadmin:" is a sandbox folder, "acsrc:<abs>" is the local path.
FAKE_RCLONE = """
import hashlib, json, os, shutil, sys
drive = os.environ["FAKE_DRIVE"]
a = [x for x in sys.argv[1:]]
def local(p):
    if p.startswith("acadmin:"):
        return os.path.join(drive, p[len("acadmin:"):].lstrip("/"))
    if p.startswith("acsrc:"):
        return p[len("acsrc:"):]
    raise SystemExit(9)
def opt(name):
    return a[a.index(name) + 1] if name in a else None
cmd = a[0]
if cmd == "about":
    print(json.dumps({"free": int(os.environ.get("FAKE_DRIVE_FREE", str(50 * 1024**3)))}))
elif cmd == "rcat":
    os.makedirs(os.path.dirname(local(a[1])), exist_ok=True)
    with open(local(a[1]), "wb") as f:
        shutil.copyfileobj(sys.stdin.buffer, f)
elif cmd == "md5sum":
    print(hashlib.md5(open(local(a[1]), "rb").read()).hexdigest() + "  x")
elif cmd == "cat":
    sys.stdout.buffer.write(open(local(a[1]), "rb").read())
elif cmd in ("copy", "check"):
    src, dst = local(a[1]), local(a[2])
    for rel in open(opt("--files-from")).read().split():
        s, d = os.path.join(src, rel), os.path.join(dst, rel)
        if cmd == "copy":
            os.makedirs(os.path.dirname(d), exist_ok=True)
            shutil.copy2(s, d)
        elif open(s, "rb").read() != open(d, "rb").read():
            sys.exit(1)
elif cmd == "hashsum":
    root = local(a[2])
    for rel in open(opt("--files-from")).read().split():
        p = os.path.join(root, rel)
        if os.path.exists(p):
            print(hashlib.sha256(open(p, "rb").read()).hexdigest() + "  " + rel)
"""

# Fake ssh: drop options and the host, run the remote command here against the sandbox.
FAKE_SSH = """
import os, subprocess, sys
a = sys.argv[1:]
while a and a[0] == "-o":
    a = a[2:]
a = a[1:]
cmd = " ".join(a)
cmd = cmd.replace("/usr/local/sbin/ac-janitor", os.environ["FAKE_JANITOR"])
cmd = cmd.replace("/var/spool/ac-janitor", os.environ["AC_JANITOR_SPOOL"])
sys.exit(subprocess.run(cmd, shell=True).returncode)
"""


def age(path: Path, days: float) -> None:
    t = time.time() - days * DAY
    if path.is_dir() and not path.is_symlink():
        for root, dirs, files in os.walk(path, topdown=False):
            for name in files + dirs:
                os.utime(os.path.join(root, name), (t, t), follow_symlinks=False)
    os.utime(path, (t, t), follow_symlinks=False)


@pytest.fixture
def box(tmp_path: Path) -> dict:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name, body in {**FAKES, "rclone": FAKE_RCLONE, "ssh": FAKE_SSH}.items():
        p = bin_dir / name
        p.write_text(f"#!{sys.executable}\n{body}")
        p.chmod(p.stat().st_mode | stat.S_IEXEC)
    dirs = {
        k: tmp_path / k
        for k in (
            "src",
            "backups",
            "orch",
            "workers",
            "tmp",
            "spool",
            "log",
            "refs",
            "units",
            "proc",
            "drive",
            "mac",
        )
    }
    for d in dirs.values():
        d.mkdir()
    conf = tmp_path / "janitor.conf"
    conf.write_text("# sandbox\n")
    conf.chmod(0o600)
    docker_state = tmp_path / "docker.json"
    docker_state.write_text(json.dumps({"containers": [], "images": []}))
    release = tmp_path / "release.json"
    release.write_text(json.dumps({"artifacts": [], "images": []}))
    env = dict(os.environ)
    env.update(
        AC_JANITOR_CONF=str(conf),
        AC_JANITOR_SRC=str(dirs["src"]),
        AC_JANITOR_BACKUPS=str(dirs["backups"]),
        AC_JANITOR_LANE_DIRS=f"{dirs['orch']} {dirs['workers']}",
        AC_JANITOR_WORKERS_DIR=str(dirs["workers"]),
        AC_JANITOR_LANE_PROTECT=f"{dirs['orch']}/*.md",
        AC_JANITOR_EA_DIRS="",
        AC_JANITOR_TMP_DIRS=str(dirs["tmp"]),
        AC_JANITOR_SPOOL=str(dirs["spool"]),
        AC_JANITOR_LOGDIR=str(dirs["log"]),
        AC_JANITOR_LOCK=str(tmp_path / "lock"),
        AC_JANITOR_RELEASE_CUT=str(tmp_path / "cut"),
        AC_JANITOR_REFERENCE_DIRS=str(dirs["refs"]),
        AC_JANITOR_UNIT_DIR=str(dirs["units"]),
        AC_JANITOR_PROC=str(dirs["proc"]),
        AC_JANITOR_DOCKER=str(bin_dir / "docker"),
        AC_JANITOR_LSOF=str(bin_dir / "lsof"),
        AC_JANITOR_SYSTEMCTL=str(bin_dir / "systemctl"),
        AC_JANITOR_RELEASE=str(bin_dir / "ac-release"),
        AC_JANITOR_PGREP=str(bin_dir / "pgrep"),
        AC_JANITOR_LOAD="0.5",
        AC_JANITOR_OWNER=pwd.getpwuid(os.getuid()).pw_name,
        AC_JANITOR_TMP_UIDS=str(os.getuid()),
        AC_JANITOR_FETCH_MAIN="1",
        AC_JANITOR_DRIVE_CONF=str(tmp_path / "drive.conf"),
        AC_JANITOR_DRIVE_SSH=str(bin_dir / "ssh"),
        AC_JANITOR_DRIVE_RCLONE=str(bin_dir / "rclone"),
        AC_JANITOR_DRIVE_MAC_SPOOL=str(dirs["mac"]),
        AC_JANITOR_DRIVE_STATE=str(tmp_path / "drive-state"),
        AC_JANITOR_DRIVE_LOCK=str(tmp_path / "drive-lock"),
        FAKE_DOCKER=str(docker_state),
        FAKE_RELEASE_JSON=str(release),
        FAKE_DRIVE=str(dirs["drive"]),
        FAKE_JANITOR=str(SCRIPT),
        GIT_AUTHOR_NAME="t",
        GIT_AUTHOR_EMAIL="t@example.invalid",
        GIT_COMMITTER_NAME="t",
        GIT_COMMITTER_EMAIL="t@example.invalid",
        GIT_CONFIG_GLOBAL=str(tmp_path / "gitconfig"),
        PATH=f"{bin_dir}:{os.environ.get('PATH', '')}",
    )
    (tmp_path / "gitconfig").write_text("[init]\n\tdefaultBranch = main\n")
    for step in ("WORKTREES", "DOCKER", "BACKUPS", "LANES", "TMP"):
        env[f"AC_JANITOR_STEP_{step}"] = "0"
    return {"root": tmp_path, "env": env, **dirs}


def janitor(
    box: dict, *args: str, steps: tuple[str, ...] = (), stdin: str | None = None, **extra: str
) -> subprocess.CompletedProcess[str]:
    env = dict(box["env"])
    for step in steps:
        env[f"AC_JANITOR_STEP_{step}"] = "1"
    env.update(extra)
    return subprocess.run(  # noqa: S603
        [sys.executable, str(SCRIPT), *args],
        env=env,
        capture_output=True,
        text=True,
        input=stdin,
        timeout=600,
        check=False,
    )


def jobs(box: dict) -> list[dict]:
    out = janitor(box, "jobs")
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def receipt_for(job: dict, **change) -> str:
    data = {
        "id": job["id"],
        "verified": True,
        "dest": job["dest"],
        "sha256": {f["path"]: f["sha256"] for f in job["files"]},
        "links": {x["path"]: x["target"] for x in job["links"]},
    }
    data.update(change)
    return json.dumps(data)


def test_config_rejects_unknown_keys_and_bad_numbers(box: dict) -> None:
    conf = Path(box["env"]["AC_JANITOR_CONF"])
    conf.write_text("NOT_A_KEY=1\n")
    out = janitor(box, "run")
    assert out.returncode == 1 and "unknown config" in out.stderr
    conf.write_text("KEEP_BACKUPS=0\n")
    assert janitor(box, "run").returncode == 1
    conf.write_text("TMP_DAYS=x\n")
    assert janitor(box, "run").returncode == 1
    conf.write_text("KEEP_BACKUPS=3\n")
    conf.chmod(0o666)
    assert "writable" in janitor(box, "run").stderr


def make_backups(box: dict) -> Path:
    prod = box["backups"] / "application/production"
    (prod / "logical/20261210T000000.1Z-1-production").mkdir(parents=True)
    (prod / "logical/20261210T000000.1Z-1-production/backup.dump").write_bytes(b"ring")
    (prod / "held/AUT-1").mkdir(parents=True)
    (prod / "write-aware-state.json").write_text("{}")
    for n in range(1, 6):
        f = prod / f"2026120{n}T000000Z-pre-{n:040x}.AbCdEf.dump"
        f.write_bytes(f"dump {n}".encode())
        age(f, 10 - n)
    snaps = box["backups"] / "production-snapshots"
    for n in range(1, 6):
        d = snaps / f"2026120{n}T010000Z-scheduled"
        d.mkdir(parents=True)
        (d / "backup.dump").write_bytes(f"snap {n}".encode())
        (d / "receipt.json").write_text("{}")
        age(d, 10 - n)
    age(prod / "logical", 30)
    box["env"]["AC_JANITOR_BACKUP_FAMILIES"] = (
        "application/production:*-pre-*.dump:upload production-snapshots:dir:existing"
    )
    return prod


def test_backups_keep_newest_three_and_never_touch_rings_or_held(box: dict) -> None:
    prod = make_backups(box)
    out = janitor(box, "run", steps=("BACKUPS",))
    assert out.returncode == 0, out.stderr
    queued = {j["kind"]: j for j in jobs(box)}
    oldest_two = [p.name for p in sorted(prod.glob("2026120[12]*.dump"))]
    assert sorted(queued["files"]["items"]) == oldest_two
    assert queued["files"]["dest"].endswith("/backups/application/production")
    assert sorted(queued["existing"]["items"]) == [
        "20261201T010000Z-scheduled",
        "20261202T010000Z-scheduled",
    ]
    assert queued["existing"]["dest"] == "acadmin:AC Backups/postgres/production"
    # Queuing deletes nothing; rings, held sets and state files are never candidates.
    assert len(list(prod.glob("*.dump"))) == 5
    assert (prod / "logical/20261210T000000.1Z-1-production/backup.dump").exists()
    all_items = [i for j in jobs(box) for i in j["items"]]
    assert not any(x in ("logical", "held", "write-aware-state.json") for x in all_items)
    # A second run does not queue the same files twice.
    janitor(box, "run", steps=("BACKUPS",))
    assert len(jobs(box)) == 2


def test_apply_deletes_only_exactly_verified_unchanged_files(box: dict) -> None:
    prod = make_backups(box)
    janitor(box, "run", steps=("BACKUPS",))
    job = next(j for j in jobs(box) if j["kind"] == "files")
    first = prod / job["items"][0]
    wrong = {f["path"]: "0" * 64 for f in job["files"]}
    out = janitor(box, "apply", job["id"], stdin=receipt_for(job, sha256=wrong))
    assert out.returncode == 3 and first.exists()
    out = janitor(box, "apply", job["id"], stdin=receipt_for(job, verified=False))
    assert out.returncode == 3 and first.exists()
    out = janitor(box, "apply", job["id"], stdin=receipt_for(job), FAKE_OPEN=str(first))
    assert out.returncode == 3 and first.exists()
    first.write_bytes(b"changed after the job was made")
    out = janitor(box, "apply", job["id"], stdin=receipt_for(job))
    assert out.returncode == 3 and "changed" in out.stdout and first.exists()


def test_apply_with_matching_receipt_deletes_and_logs(box: dict) -> None:
    prod = make_backups(box)
    janitor(box, "run", steps=("BACKUPS",))
    for job in jobs(box):
        out = janitor(box, "apply", job["id"], stdin=receipt_for(job))
        assert out.returncode == 0, out.stdout + out.stderr
    kept = sorted(p.name[:8] for p in prod.glob("*.dump"))
    assert kept == ["20261203", "20261204", "20261205"]
    snaps = sorted(p.name for p in (box["backups"] / "production-snapshots").iterdir())
    assert snaps == [f"2026120{n}T010000Z-scheduled" for n in (3, 4, 5)]
    assert jobs(box) == []
    log = next(box["log"].glob("*.md")).read_text()
    assert "deleted 2 verified file(s)" in log and "deleted 4 verified file(s)" in log


def test_dry_run_changes_nothing(box: dict) -> None:
    prod = make_backups(box)
    tmp = box["tmp"]
    (tmp / "old.log").write_text("x")
    age(tmp / "old.log", 10)
    out = janitor(box, "run", "--dry-run", steps=("BACKUPS", "TMP"))
    assert out.returncode == 0, out.stderr
    assert "would remove tmp" in out.stdout and "(dry) " in out.stdout
    assert (tmp / "old.log").exists() and len(list(prod.glob("*.dump"))) == 5
    assert jobs(box) == [] and not list(box["log"].glob("*.md"))
    assert not list(box["spool"].glob("outbox/*"))


def test_jobs_whose_items_are_gone_are_dropped(box: dict) -> None:
    prod = make_backups(box)
    janitor(box, "run", steps=("BACKUPS",))
    job = next(j for j in jobs(box) if j["kind"] == "files")
    for item in job["items"]:
        (prod / item).unlink()
    janitor(box, "run")
    assert [j["kind"] for j in jobs(box)] == ["existing"]
    assert list((box["spool"] / "done").glob("*.obsolete"))


def make_lanes(box: dict) -> None:
    orch, workers = box["orch"], box["workers"]
    (orch / "old-out/sub").mkdir(parents=True)
    (orch / "old-out/sub/a.txt").write_text("a")
    os.symlink("sub/a.txt", orch / "old-out/link")
    (orch / "new-out").mkdir()
    (orch / "new-out/b.txt").write_text("b")
    (orch / "named").mkdir()
    (orch / "named/c.txt").write_text("c")
    (orch / "PROTOCOL.md").write_text("protocol")
    (orch / "keys/deep").mkdir(parents=True)
    (orch / "keys/deep/.env").write_text("TOKEN=x")
    (orch / "repo/.git").mkdir(parents=True)
    (workers / "W1").mkdir()
    (workers / "W1/NOTES.md").write_text("notes")
    (workers / "W1.md").write_text(f"brief: keep {workers}/W1/NOTES.md current")
    (workers / "RUN").mkdir()
    (workers / "RUN.md").write_text("running worker brief")
    (workers / "KEPT.md").write_text("a worker a keeper script restarts by name")
    (box["refs"] / "keeper.sh").write_text("for w in KEPT OTHER-ONE; do start $w; done\n")
    (workers / "OTHER.md").write_text(f"read {orch}/named before you start")
    for p in [
        orch / "old-out",
        orch / "named",
        orch / "PROTOCOL.md",
        orch / "keys",
        orch / "repo",
        workers / "W1",
        workers / "W1.md",
        workers / "RUN",
        workers / "RUN.md",
        workers / "KEPT.md",
    ]:
        age(p, 30)
    age(workers / "OTHER.md", 1)


def test_lanes_queue_idle_unreferenced_items_and_roundtrip_through_stream(box: dict) -> None:
    make_lanes(box)
    out = janitor(box, "run", steps=("LANES",), FAKE_WORKERS="run")
    assert out.returncode == 0, out.stderr
    queued = {tuple(j["items"]): j for j in jobs(box)}
    assert set(queued) == {("old-out",), ("W1", "W1.md")}
    manifest = next(box["log"].glob("*.md")).read_text()
    assert "named: named by a unit, script or worker brief" in manifest
    assert "keys: contains a secret-looking file" in manifest
    assert "KEPT.md: named by a unit, script or worker brief" in manifest
    assert "repo: contains a git repository" in manifest
    job = queued[("old-out",)]
    assert job["dest"].endswith("/home-acdev/orch/old-out.tar.zst")
    assert job["links"] == [{"path": "old-out/link", "target": "sub/a.txt"}]
    stream = subprocess.run(  # noqa: S603
        [sys.executable, str(SCRIPT), "stream", job["id"]],
        env=box["env"],
        capture_output=True,
        timeout=120,
        check=True,
    ).stdout
    raw = subprocess.run(  # noqa: S603
        ["zstd", "-dq"],  # noqa: S607
        input=stream,
        capture_output=True,
        check=True,  # noqa: S607
    ).stdout
    names = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r|") as tf:
        for m in tf:
            if m.isreg():
                import hashlib

                names[m.name] = hashlib.sha256(tf.extractfile(m).read()).hexdigest()
    assert names == {f["path"]: f["sha256"] for f in job["files"]}
    out = janitor(box, "apply", job["id"], stdin=receipt_for(job))
    assert out.returncode == 0, out.stdout
    assert not (box["orch"] / "old-out").exists()
    for kept in ("new-out", "named", "PROTOCOL.md", "keys", "repo"):
        assert (box["orch"] / kept).exists()
    assert (box["workers"] / "RUN").exists()


def test_tmp_removes_only_idle_unopened_entries(box: dict) -> None:
    tmp = box["tmp"]
    (tmp / "old.log").write_text("x")
    (tmp / "old-dir/x").mkdir(parents=True)
    (tmp / "open.log").write_text("x")
    (tmp / "new.log").write_text("x")
    (tmp / "systemd-private-abc").mkdir()
    for p in ("old.log", "old-dir", "open.log", "systemd-private-abc"):
        age(tmp / p, 10)
    (tmp / "polled.out").write_text("x")
    age(tmp / "polled.out", 10)
    proc = box["proc"] / "777"
    proc.mkdir()
    (proc / "cmdline").write_bytes(
        b"bash\0-c\0until grep -q done " + str(tmp / "polled.out").encode()
    )
    out = janitor(box, "run", steps=("TMP",), FAKE_OPEN=str(tmp / "open.log"))
    assert out.returncode == 0, out.stderr
    left = sorted(p.name for p in tmp.iterdir())
    assert left == ["new.log", "open.log", "polled.out", "systemd-private-abc"]


def git(*args: str, cwd: Path, env: dict) -> str:
    return subprocess.run(  # noqa: S603
        ["git", *args],  # noqa: S607
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        check=True,  # noqa: S607
    ).stdout.strip()


def test_worktrees_removed_only_when_merged_clean_idle(box: dict) -> None:
    env, src = box["env"], box["src"]
    origin = box["root"] / "origin.git"
    git("init", "--bare", "-q", str(origin), cwd=box["root"], env=env)
    base = src / "dev-backend"
    git("clone", "-q", str(origin), str(base), cwd=box["root"], env=env)
    (base / "f.txt").write_text("1\n")
    git("add", "f.txt", cwd=base, env=env)
    git("commit", "-qm", "base", cwd=base, env=env)
    git("push", "-q", "origin", "HEAD:main", cwd=base, env=env)
    git("fetch", "-q", cwd=base, env=env)
    for name in ("wt-merged", "wt-unmerged", "wt-dirty", "wt-recent", "sx-release-r9"):
        target = str(src / name)
        git("worktree", "add", "-q", "-b", f"b/{name}", target, "origin/main", cwd=base, env=env)
    (src / "wt-merged/m.txt").write_text("merged\n")
    git("add", "m.txt", cwd=src / "wt-merged", env=env)
    git("commit", "-qm", "merged work", cwd=src / "wt-merged", env=env)
    # Land the same patch on main through another clone (squash-like: different commit id).
    other = box["root"] / "other"
    git("clone", "-q", str(origin), str(other), cwd=box["root"], env=env)
    (other / "m.txt").write_text("merged\n")
    git("add", "m.txt", cwd=other, env=env)
    git("commit", "-qm", "land it", cwd=other, env=env)
    git("push", "-q", "origin", "HEAD:main", cwd=other, env=env)
    (src / "wt-unmerged/u.txt").write_text("not in main\n")
    git("add", "u.txt", cwd=src / "wt-unmerged", env=env)
    git("commit", "-qm", "unmerged", cwd=src / "wt-unmerged", env=env)
    (src / "wt-dirty/scratch.txt").write_text("uncommitted\n")
    for name in ("wt-merged", "wt-unmerged", "wt-dirty", "sx-release-r9"):
        age(src / name, 3)
    out = janitor(box, "run", steps=("WORKTREES",), FAKE_OPEN=str(src / "wt-merged/m.txt"))
    assert out.returncode == 0, out.stderr
    assert (src / "wt-merged").exists()  # an open file keeps it
    assert "src/wt-merged: open files inside" in next(box["log"].glob("*.md")).read_text()
    out = janitor(box, "run", steps=("WORKTREES",))
    assert out.returncode == 0, out.stderr
    assert not (src / "wt-merged").exists()
    assert "b/wt-merged" in git("branch", "--list", "b/wt-merged", cwd=base, env=env)
    for kept in ("wt-unmerged", "wt-dirty", "wt-recent", "sx-release-r9", "dev-backend"):
        assert (src / kept).exists(), kept
    manifest = next(box["log"].glob("*.md")).read_text()
    assert "src/wt-unmerged: 1 commit(s) not in origin/main" in manifest
    assert "src/wt-dirty: not clean" in manifest
    assert "src/wt-recent: changed recently" in manifest
    assert "| worktree | src/wt-merged |" in manifest


def docker_box(box: dict) -> Path:
    now = time.time()

    def created(days: float) -> str:
        return time.strftime("%Y-%m-%dT%H:%M:%S.123456789Z", time.gmtime(now - days * DAY))

    repo = "ghcr.io/authorityclosers/authority-closers-api"
    images = [
        {"id": f"sha256:{n:064x}", "tag": f"{repo}:rel{n}", "created": created(n)}
        for n in range(1, 8)
    ]
    images.append({"id": f"sha256:{99:064x}", "tag": "postgres:old", "created": created(90)})
    state = {"containers": [{"id": "c1", "image": f"sha256:{1:064x}"}], "images": images}
    Path(box["env"]["FAKE_DOCKER"]).write_text(json.dumps(state))
    (box["units"] / "ac-sales-xray-native-production.service").write_text(
        f"ExecStart=/x --image-ref sha256:{4:064x}\n"
    )
    Path(box["env"]["FAKE_RELEASE_JSON"]).write_text(
        json.dumps(
            {
                "artifacts": [{"sha": "rel5", "keep": ["production rollback target"]}],
                "images": [{"id": f"sha256:{6:064x}", "keep": ["belongs to kept release"]}],
            }
        )
    )
    return Path(box["env"]["FAKE_DOCKER"] + ".calls")


def test_docker_removes_only_images_outside_the_keep_set(box: dict) -> None:
    calls = docker_box(box)
    out = janitor(box, "run", steps=("DOCKER",))
    assert out.returncode == 0, out.stderr
    made = [json.loads(x) for x in calls.read_text().splitlines()]
    removed = [c[-1] for c in made if c[:2] == ["image", "rm"]]
    # Kept: rel1-3 newest three (rel1 in use), rel4 native ref, rel5 engine sha, rel6 engine image.
    assert removed == ["ghcr.io/authorityclosers/authority-closers-api:rel7"]
    assert ["container", "prune", "-f", "--filter", "until=24h"] in made


def test_docker_images_untouched_while_a_release_runs(box: dict) -> None:
    calls = docker_box(box)
    out = janitor(box, "run", steps=("DOCKER",), FAKE_PGREP="0")
    assert out.returncode == 0, out.stderr
    assert not any(json.loads(x)[:2] == ["image", "rm"] for x in calls.read_text().splitlines())
    assert "a release is running" in next(box["log"].glob("*.md")).read_text()


def test_high_load_skips_steps(box: dict) -> None:
    make_backups(box)
    out = janitor(
        box, "run", steps=("BACKUPS",), AC_JANITOR_LOAD="9", AC_JANITOR_LOAD_WAIT_MINUTES="0"
    )
    assert out.returncode == 0
    assert jobs(box) == []
    assert "load too high" in out.stdout or "load" in next(box["log"].glob("*.md")).read_text()


def drive(env: dict) -> subprocess.CompletedProcess[str]:
    return subprocess.run(  # noqa: S603
        [sys.executable, str(DRIVE)],
        env=env,
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )


def test_drive_roundtrip_copies_verifies_applies_and_posts_mac_line(box: dict) -> None:
    prod = make_backups(box)
    make_lanes(box)
    janitor(box, "run", steps=("BACKUPS", "LANES"), FAKE_WORKERS="run")
    snaps = box["backups"] / "production-snapshots"
    existing = box["drive"] / "AC Backups/postgres/production"
    for d in ("20261201T010000Z-scheduled", "20261202T010000Z-scheduled"):
        (existing / d).mkdir(parents=True)
        for f in (snaps / d).iterdir():
            (existing / d / f.name).write_bytes(f.read_bytes())
    # One existing copy is corrupt on Drive: that job must keep its local files.
    (existing / "20261201T010000Z-scheduled/backup.dump").write_bytes(b"corrupt")
    env = dict(box["env"], FAKE_WORKERS="run")
    out = drive(env)
    assert out.returncode == 0, out.stderr
    assert len(list(prod.glob("*.dump"))) == 3
    assert not (box["orch"] / "old-out").exists()
    assert (box["drive"] / "ac-server-archive").exists()
    assert (snaps / "20261201T010000Z-scheduled").exists()  # not verified -> kept
    assert "NOT verified on Drive" in out.stdout
    reports = {p.name: p.read_text() for p in box["mac"].glob("steward-ac-*.md")}
    assert len(reports) == 2, reports
    run = next(t for t in reports.values() if "kind: janitor" in t)
    archive = next(t for t in reports.values() if "kind: archive" in t)
    assert "backups: removed=0 archived=0 queued=2 skipped=0" in run
    assert "lanes: removed=0 archived=0 queued=2 skipped=4" in run
    assert "backups: removed=0 archived=1 queued=0 skipped=1" in archive
    assert "lanes: removed=0 archived=2 queued=0 skipped=0" in archive
    assert "Drive copy not verified; kept" in archive
    assert not list(box["spool"].glob("outbox/steward-*.md"))  # moved, not copied


STEWARD_FIELDS = (
    r"# steward ac \d{4}-\d{2}-\d{2} \d{2}:\d{2} IST",
    r"host: ac",
    r"run: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z",
    r"kind: (janitor|archive)",
    r"free_gb: \d+\.\d -> \d+\.\d",
    *(
        rf"{step}: removed=\d+ archived=\d+ queued=\d+ skipped=\d+"
        for step in ("worktrees", "docker", "backups", "lanes", "tmp")
    ),
    r"freed_gb: \d+\.\d\d",
    r"skip_reasons: .+",
    r"manifest: ac:/\S+\.md",
)


def test_steward_file_is_named_on_ist_like_the_other_hosts(box: dict) -> None:
    # 2026-12-10 20:36:00 UTC is 2026-12-11 02:06 IST.
    out = janitor(box, "run", AC_JANITOR_NOW="1796934960")
    assert out.returncode == 0, out.stderr
    names = [p.name for p in box["spool"].glob("outbox/steward-ac-*.md")]
    assert names == ["steward-ac-20261211-0206.md"]
    text = (box["spool"] / "outbox" / names[0]).read_text()
    assert text.startswith("# steward ac 2026-12-11 02:06 IST\n")
    assert "run: 2026-12-10T20:36:00Z" in text


def test_steward_file_has_the_shared_field_format(box: dict) -> None:
    import re

    make_backups(box)
    out = janitor(box, "run", steps=("BACKUPS", "TMP"))
    assert out.returncode == 0, out.stderr
    files = list(box["spool"].glob("outbox/steward-ac-*.md"))
    assert len(files) == 1 and re.fullmatch(r"steward-ac-\d{8}-\d{4}\.md", files[0].name)
    lines = files[0].read_text().splitlines()
    assert len(lines) == len(STEWARD_FIELDS)
    for line, pattern in zip(lines, STEWARD_FIELDS, strict=True):
        assert re.fullmatch(pattern, line), (line, pattern)


def test_drive_waits_when_drive_is_nearly_full(box: dict) -> None:
    make_backups(box)
    janitor(box, "run", steps=("BACKUPS",))
    env = dict(box["env"], FAKE_DRIVE_FREE=str(2 * 1024**3))
    out = drive(env)
    assert "waits: Drive free" in out.stdout
    assert len(list((box["backups"] / "application/production").glob("*.dump"))) == 5
    archive = [
        p.read_text()
        for p in box["mac"].glob("steward-ac-*.md")
        if "kind: archive" in p.read_text()
    ]
    assert archive and "Drive nearly full; job waits" in archive[0]


def test_units_and_timers() -> None:
    svc = (UNITS / "ac-janitor.service").read_text()
    timer = (UNITS / "ac-janitor.timer").read_text()
    assert "ExecStart=/usr/local/sbin/ac-janitor run" in svc and "Nice=19" in svc
    assert "OnCalendar=*-*-* 00/6:15:00" in timer and "Persistent=true" in timer
    drive_svc = (UNITS / "ac-janitor-drive.service").read_text()
    assert "ExecStart=/usr/local/sbin/ac-janitor-drive" in drive_svc
    assert "OnCalendar=*-*-* *:45:00" in (UNITS / "ac-janitor-drive.timer").read_text()
    for script in (SCRIPT, DRIVE):
        assert script.stat().st_mode & stat.S_IXUSR
