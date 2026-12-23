"""The Pulse organisation move carries exactly the organisation's rows, renumbers only what the
target numbers itself, keeps a dry run a dry run, and refuses to apply without the owner's words
or to skip production's snapshot."""

import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import tarfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
SHARED = ROOT / "infra/pulse-ac-shared"
spec = importlib.util.spec_from_file_location(
    "pulse_org_move", ROOT / "scripts/data-changes/pulse-org-move.py"
)
assert spec is not None and spec.loader is not None
move = importlib.util.module_from_spec(spec)
sys.modules["pulse_org_move"] = move
spec.loader.exec_module(move)

ORG = "350ce338-d796-4de2-b17b-07cbc337f27a"


def col(name: str, *, fresh: bool = False, generated: bool = False) -> dict:
    return {"name": name, "type": "text", "fresh": fresh, "generated": generated}


def table(
    name: str,
    rows: int,
    columns: list[dict],
    *,
    forced: bool = True,
    referenced: list[str] | None = None,
) -> dict:
    return {
        "t": name,
        "rows": rows,
        "forced": forced,
        "columns": columns,
        "referenced": referenced or [],
    }


INFO = {
    "tables": [
        table(
            "pulse.task", 3, [col("id"), col("org_id"), col("title"), col("search", generated=True)]
        ),
        table("pulse.event", 2, [col("seq", fresh=True), col("tx_id"), col("org_id"), col("id")]),
        table(
            "pulse.projection_cursor",
            1,
            [col("org_id"), col("name"), col("last_tx"), col("last_seq"), col("status")],
        ),
        table("pulse.login_credential", 5, [col("org_id"), col("person_id"), col("password_hash")]),
        table("pulse.login_session", 7, [col("org_id"), col("token_hash")]),
        table("pulse_priv.pulse_licence", 1, [col("id"), col("org_id")], forced=False),
        table("pulse.empty", 0, [col("org_id")], forced=False),
    ]
}


def test_moves_organisation_tables_and_leaves_sign_in_state_and_the_register() -> None:
    moving, staying = move.plan_tables(INFO, carry_passwords=False)
    assert [e["table"] for e in moving] == ["pulse.task", "pulse.event", "pulse.projection_cursor"]
    assert {s["table"] for s in staying} == {
        "pulse.login_credential",
        "pulse.login_session",
        "pulse_priv.pulse_licence",
    }
    task = moving[0]
    assert task["columns"] == ["id", "org_id", "title"]  # a generated column is never copied
    event = moving[1]
    assert event["fresh"] == ["seq", "tx_id"] and event["columns"] == ["org_id", "id"]


def test_passwords_move_only_when_asked() -> None:
    moving, staying = move.plan_tables(INFO, carry_passwords=True)
    assert "pulse.login_credential" in [e["table"] for e in moving]
    assert "pulse.login_session" in [s["table"] for s in staying]  # sessions never move


def test_refuses_unforced_tables_and_renumbered_keys_that_something_points_at() -> None:
    unforced = {"tables": [table("pulse.odd", 1, [col("org_id")], forced=False)]}
    with pytest.raises(SystemExit, match="forced row-level security"):
        move.plan_tables(unforced, carry_passwords=False)
    pointed = {
        "tables": [
            table(
                "pulse.chat_event", 1, [col("seq", fresh=True), col("org_id")], referenced=["seq"]
            )
        ]
    }
    with pytest.raises(SystemExit, match="renumbers"):
        move.plan_tables(pointed, carry_passwords=False)


def test_rows_are_read_in_order_and_cursors_restart() -> None:
    moving, _ = move.plan_tables(INFO, carry_passwords=False)
    event_sql = move.select_for(moving[1], ORG)
    assert (
        event_sql.endswith(f"where org_id = '{ORG}' order by \"seq\"")
        and '"tx_id"' not in event_sql
    )
    cursor_sql = move.select_for(moving[2], ORG)
    assert (
        "'0'::xid8 as \"last_tx\"" in cursor_sql
        and '0 as "last_seq"' in cursor_sql
        and "'building' as \"status\"" in cursor_sql
    )


def manifest(tables: list[dict]) -> dict:
    return {
        "org": {
            "id": ORG,
            "name": "Authority Closers",
            "code": "AC",
            "slug": "authority-closers",
            "handle": "authorityclosers",
        },
        "migrations": ["0949", "0950"],
        "rows": sum(t["rows"] for t in tables),
        "tables": tables,
        "staying": [],
        "carry_passwords": False,
        "bundle_sha256": "x",
        "source": {"exec": "docker exec -i pulse-postgres-1", "database": "pulse"},
    }


def test_one_transaction_triggers_paused_for_the_rows_then_checked_before_commit() -> None:
    moving, _ = move.plan_tables(INFO, carry_passwords=False)
    m = manifest(moving)
    args = {
        "actor": "Data change x",
        "host": "pulse.authorityclosers.com",
        "link": ("suyash", ORG),
        "licence_central": True,
        "licence_note": "moved",
    }
    dry = move.import_script(m, "BUNDLE\n", {"licence": {"id": "l"}}, apply=False, **args)
    real = move.import_script(m, "BUNDLE\n", {"licence": {"id": "l"}}, apply=True, **args)
    assert dry.rstrip().endswith("rollback;") and "\ncommit;" not in dry
    assert real.rstrip().endswith("commit;") and "\nrollback;" not in real
    order = [
        dry.index(s)
        for s in (
            "begin;",
            "session_replication_role = replica",
            "BUNDLE",
            "$counts$",
            "session_replication_role = origin",
            "insert into pulse.org_domain",
            "$verify$",
        )
    ]
    assert order == sorted(order)
    assert dry.count("begin;") == 1
    assert "update pulse_priv.pulse_licence set hosting = 'central'" in dry
    assert "where a.handle = 'suyash'" in dry
    plain = move.import_script(
        m,
        "BUNDLE\n",
        {"licence": {"id": "l"}},
        apply=False,
        actor="a",
        host="",
        link=None,
        licence_central=False,
        licence_note="",
    )
    assert (
        "org_domain(" not in plain
        and "account_member(" not in plain
        and "update pulse_priv.pulse_licence" not in plain
    )


def test_actor_text_is_quoted() -> None:
    assert move.lit("it's") == "'it''s'"


class FakePg:
    def __init__(self, target: dict) -> None:
        self.target = target

    def one_json(self, sql: str) -> dict:
        return self.target


def test_target_checks_name_every_clash() -> None:
    moving, _ = move.plan_tables(INFO, carry_passwords=False)
    m = manifest(moving)
    target = {
        "migrations": ["0949"],
        "org_taken": [{"id": ORG}],
        "handle_taken": True,
        "host_taken": "6f1a",
        "account": None,
        "licence": None,
        "orgs": [],
        "columns": {"pulse.task": ["id", "org_id"]},
    }
    _, problems = move.check_target(FakePg(target), m, "pulse.authorityclosers.com", "suyash")
    text = " ".join(problems)
    for phrase in (
        "migrations differ",
        "already has an organisation",
        "handle",
        "already claimed",
        "no Pulse account",
        "columns differ",
        "does not exist in the target",
    ):
        assert phrase in text, phrase


def bundle_dir(tmp_path: Path) -> Path:
    body = b"COPY x FROM stdin;\n\\.\n"
    m = manifest([])
    m["bundle_sha256"] = hashlib.sha256(body).hexdigest()
    (tmp_path / "bundle.sql").write_bytes(body)
    (tmp_path / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
    return tmp_path


def test_apply_needs_the_owners_words(tmp_path: Path) -> None:
    with pytest.raises(SystemExit, match="--approver"):
        move.main(["import", "--bundle", str(bundle_dir(tmp_path)), "--apply"])


def test_a_changed_bundle_is_refused(tmp_path: Path) -> None:
    d = bundle_dir(tmp_path)
    (d / "bundle.sql").write_bytes(b"something else")
    with pytest.raises(SystemExit, match="sha256"):
        move.main(["import", "--bundle", str(d)])


def test_production_always_gets_a_snapshot(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    clean = {
        "migrations": ["0949", "0950"],
        "org_taken": None,
        "handle_taken": False,
        "host_taken": None,
        "account": None,
        "licence": None,
        "orgs": [],
        "columns": {},
    }
    monkeypatch.setattr(move, "check_target", lambda *a, **k: (clean, []))
    with pytest.raises(SystemExit, match="scratch copies only"):
        move.main(
            [
                "import",
                "--bundle",
                str(bundle_dir(tmp_path)),
                "--apply",
                "--no-snapshot",
                "--database",
                "pulse",
                "--approver",
                "a",
                "--words",
                "w",
                "--issue",
                "i",
            ]
        )


def test_an_empty_target_is_fine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A restore drill imports into a Pulse that has no organisation yet."""
    empty = {
        "migrations": ["0949", "0950"],
        "org_taken": None,
        "handle_taken": False,
        "host_taken": None,
        "account": None,
        "licence": None,
        "orgs": None,
        "columns": {},
    }
    monkeypatch.setattr(move, "check_target", lambda *a, **k: (empty, []))
    assert move.main(["import", "--bundle", str(bundle_dir(tmp_path)), "--print-sql"]) == 0


@pytest.mark.parametrize("schema", ["pulse", "pulse_priv"])
@pytest.mark.parametrize("backup", [False, True])
def test_access_tokens_stay_behind_with_their_reason(schema: str, backup: bool) -> None:
    tokens = table(f"{schema}.api_token", 3, [col("org_id"), col("token_hash")], forced=False)
    moving, staying = move.plan_tables(
        {"tables": [*INFO["tables"], tokens]}, carry_passwords=False, backup=backup
    )
    assert "pulse.task" in [e["table"] for e in moving]
    (entry,) = [s for s in staying if s["table"] == f"{schema}.api_token"]
    assert entry["why"].startswith("access tokens") and "undecided" not in entry


def test_a_new_table_is_named_by_a_backup_and_still_stops_a_move(tmp_path, monkeypatch, capsys):
    odd = table("pulse.odd", 4, [col("org_id")], forced=False)
    info = {
        "org": {"id": ORG, "name": "Example", "code": "EX", "handle": "example"},
        "handles": [],
        "migrations": ["0001"],
        "tables": [*INFO["tables"], odd],
    }
    monkeypatch.setattr(move, "discover", lambda _pg, _org: info)
    monkeypatch.setattr(move.Pg, "psql", lambda _pg, _sql, stdout: stdout.write(b"rows"))
    argv = ["export", "--org", "example", "--out"]

    with pytest.raises(SystemExit, match="forced row-level security"):
        move.main([*argv, str(tmp_path / "move")])
    assert not (tmp_path / "move").exists()

    assert move.main([*argv, str(tmp_path / "copy"), "--backup"]) == 0
    manifest = json.loads((tmp_path / "copy" / "manifest.json").read_text())
    assert "pulse.task" in [entry["table"] for entry in manifest["tables"]]
    assert [s["table"] for s in manifest["staying"] if s.get("undecided")] == ["pulse.odd"]
    assert "NOT SAVED, decide on it: pulse.odd (4)" in capsys.readouterr().out


def test_the_nightly_export_asks_for_a_backup() -> None:
    root = (SHARED / "ea" / "pulse-org-export-root").read_text()
    assert "pulse-org-move.py export " in root and " --carry-passwords --backup >&2" in root


# What the nightly copy calls on its server, made up: an export, the encryption and the Drive.
STUBS = {
    "ssh": 'echo "refused: pulse.odd" >&2; [ -n "$EXPORT" ] && cat "$EXPORT"',
    "gpg": 'while [ $# -gt 1 ]; do [ "$1" = -o ] && out="$2"; shift; done; cp "$1" "$out"',
    "rclone": """case "$*" in
  *" size "*) printf '{"bytes": %s}' "$(stat -c %s "$COPIES"/*.gpg)";;
esac""",
    "notify": 'printf "%s\\n" "$1" >> "$TOLD"',
}


@pytest.fixture
def nightly(tmp_path: Path):
    """Run the nightly copy with its own folders; returns (exit code, log lines, owner lines)."""
    if sys.platform == "darwin":
        pytest.skip("the script uses GNU tools")
    tools, copies = tmp_path / "bin", tmp_path / "copies"
    tools.mkdir()
    for name, body in STUBS.items():
        (tools / name).write_text(f"#!/bin/bash\n{body}\n")
        (tools / name).chmod(0o755)
    (tmp_path / "passphrase").write_text("fictional")
    text = (SHARED / "ac" / "ac-pulse-snapshot").read_text()
    for path, ours in {
        "/srv/authority-closers/pulse/backups/scheduled": copies,
        "/etc/pulse/secrets/backup-passphrase": tmp_path / "passphrase",
        "/var/log/ac-pulse-snapshot.log": tmp_path / "log",
        "/usr/local/sbin/ac-notify-owner": tools / "notify",
    }.items():
        assert path in text
        text = text.replace(path, str(ours))
    script = tmp_path / "snapshot"
    script.write_text(text)

    def run(undecided: list[str] | None) -> tuple[int, list[str], list[str]]:
        export = ""
        if undecided is not None:
            bundle = tmp_path / "work" / "bundle"
            bundle.mkdir(parents=True, exist_ok=True)
            (bundle / "bundle.sql").write_bytes(b"rows")
            (bundle / "manifest.json").write_text(
                json.dumps(
                    {
                        "bundle_sha256": hashlib.sha256(b"rows").hexdigest(),
                        "org": {"handle": "authorityclosers"},
                        "rows": 1,
                        "staying": [{"table": "pulse.login_session"}]
                        + [{"table": name, "undecided": True} for name in undecided],
                    }
                )
            )
            export = str(tmp_path / "export.tar")
            with tarfile.open(export, "w") as tar:
                tar.add(bundle, "bundle")
        told = tmp_path / "told"
        told.write_text("")
        result = subprocess.run(  # noqa: S603 - the repository's own script, with stand-ins
            ["/bin/bash", str(script)],
            env={
                "PATH": f"{tools}:{os.environ['PATH']}",
                "EXPORT": export,
                "COPIES": str(copies),
                "TOLD": str(told),
            },
            capture_output=True,
            text=True,
            check=False,
        )
        return (
            result.returncode,
            (tmp_path / "log").read_text().splitlines(),
            told.read_text().splitlines(),
        )

    return run


def test_a_failed_night_tells_the_owner_once_and_leaves_no_empty_copy(nightly, tmp_path) -> None:
    code, log, told = nightly(None)
    assert code != 0
    assert "FAILED" in log[-1] and "no new off-site copy" in log[-1]
    assert len(told) == 1 and told[0].startswith("AC Pulse backup failed tonight")
    assert list((tmp_path / "copies").glob("*.tar")) == []


def test_a_table_left_out_is_logged_each_night_and_told_once(nightly, tmp_path) -> None:
    code, log, told = nightly([])
    assert (code, told) == (0, []) and " ok: " in log[-1] and "NOT SAVED" not in log[-1]
    for night in range(2):
        for copy in (tmp_path / "copies").glob("*"):
            if copy.name != "left-out":
                copy.unlink()
        code, log, told = nightly(["pulse.odd"])
        assert code == 0 and log[-1].endswith("off-site; NOT SAVED: pulse.odd")
        assert len(told) == (1 if night == 0 else 0)
