# AC host storage policy

Installed at `/etc/ac-janitor/POLICY.md`. The machine-readable half is `/etc/ac-storage-policy.conf`. Source: `infra/application/config/` in authority-closers-platform.

## Why this exists

On 11 Dec 2026 the AC production server reached 97% disk. The owner's order: "clean this up and make sure that this does not ever happen".

The goal: **the disk stays at or below 70% used, and nobody has to remember to clean it.**

## The one rule

**Every growing thing on this disk has a class in `/etc/ac-storage-policy.conf`.** Each class sets:
- its paths;
- a budget in GB;
- a retention;
- who enforces that retention.

The budgets add up to about 70% of the disk. If every class stays inside its budget, the disk stays at or below 70%.

When you add something that grows, add or extend a class and give it a budget. If that pushes the total above 70%, lower another budget, or ask the owner to change the target.

## What runs, and when

| What | When | Does |
|---|---|---|
| `ac-janitor run` (`ac-janitor.timer`) | every 6 h (00:15, 06:15, 12:15, 18:15 UTC) | Reads this policy. Measures the disk (one `du` pass, nice 19 / idle IO). Cleans what the policy allows. Quarantines orphans and unbudgeted growth. Writes a steward report. |
| `ac-janitor alert` (`ac-janitor-alert.timer`) | every 15 min | At 75% used it writes a **warn** alert; at 85% an **act now** alert. Each level is sent at most once per 6 h. |
| `ac-janitor-drive` (nivi, `ac-janitor-drive.timer`) | hourly at :45 | Copies archive and quarantine jobs to the AC Drive, checks every sha256, then lets ac delete or hold the data. |
| `ac-janitor-drive relay` (nivi, `ac-janitor-relay.timer`) | every 5 min | Moves steward reports and ALERT files from ac to the Mac (`~/orch/to-mac-orch`). |

**Reports reach the Mac orchestrator:**
- After every run: `steward-ac-<YYYYMMDD>-<hhmm>.md`. It shows:
  - free %;
  - the top 5 growers in the last 24 h;
  - classes over budget;
  - unbudgeted growth;
  - what was cleaned;
  - quarantine counts.
- When needed: `ALERT-ac-disk-<YYYYMMDD>-<hhmm>.md`.

## Actions

- **clean**: a tool removes what the retention allows. Every removal is **fail-closed**: it needs positive proof first (clean git tree, not open, not named by any unit or script, idle long enough, a verified copy where one is needed). Anything uncertain is skipped and listed with the reason.
- **monitor**: no tool removes it. Going over budget is reported in every steward report and alert. It is a decision for a person.
- **quarantine**: these steps happen in order:
  1. The item is archived to the AC Drive as a `.tar.zst`.
  2. nivi reads every file's sha256 back from the Drive.
  3. ac holds the data for **7 days**.
  4. The data is deleted, but only if nothing in it has changed and nothing uses it.

  If it changed during the hold, the quarantine is released and the data stays. Every report lists what is held and the date it will be deleted.

## The classes (ac)

| Class | Paths | Budget | Retention | Enforced by |
|---|---|---|---|---|
| backups | `/srv/authority-closers/backups` | 6 GB | **backups: owned by ac-postgres-backup / ac-db-snapshot; janitor monitors only.** Rings, production/staging snapshots, encrypted copies and their retention all belong to the backup tools. One exception: the release engine's pre-deploy dumps (`*-pre-<sha>.dump`) beyond the newest 3 still go to the Drive. | ac-postgres-backup, ac-db-snapshot, ac-disk-guard; janitor size/budget/alerts only |
| release-store | `/srv/authority-closers/release-store` | 5 GB | what runs, plus the current and previous production release, plus the newest 3 builds and the native pins; `native/` is kept for good | release engine `prune_store`, daily via the janitor with keep 3 |
| release-artifacts | `/srv/authority-closers/application/artifacts` | 3.5 GB | **current + 2** | `ac-release prune-artifacts --apply --keep-recent 3`, daily via the janitor |
| release-installs | installed release trees, operator-inputs, edge routes, `/opt/ac-release` | 4 GB | kept by the release engine (containers mount approval files from here) | release engine only |
| docker-images | containerd and Docker image stores | 11 GB | **current + 2** per repository; plus every image any container uses, every native unit `--image-ref`, every release-engine keep, and anything younger than 24 h | janitor docker step |
| crash-temp | `volumes/media-video/{production,staging}/tmp` | 1 GB | `ac-media-ffmpeg-*` dirs last written before every mounting container started | janitor crash step |
| live-data | volumes, media-safety, sales-xray, state, pulse, development, metrics, recovery | 20 GB | **never cleaned**; a decision for the owner | nobody |
| telemetry-spool | `application/intake-spool` | 1 GB | segments older than 7 days move to `telemetry-archive` and are kept until exported | ac-disk-guard |
| ng-brain-dbs (named exception) | the hv2-pg volume (anonymous, `5b4bb5f8…`) and `video-kb-pgdata` | 13.2 GB | **kept**. NayaGrowth data; moves to NG's own server when it exists; never to wl; in the encrypted nightly backup. Never quarantined, even though hv2's volume is anonymous. | nobody |
| docker-volumes | `/var/lib/docker/volumes` (including ng-brain-dbs) | 18 GB | named volumes (live databases) are never touched | nobody |
| orphan-volumes | anonymous volumes no container uses | 1 GB | **quarantine** after 6 h unchanged | janitor volumes step |
| worktrees | `/home/acdev/src` | 12 GB | merged, clean, idle worktrees are removed; `.next`, `.mypy_cache`, `test-results` and similar are removed in worktrees idle 3 days | janitor worktrees + rebuild steps, ac-disk-nightly |
| lane-outputs | `/home/acdev/{orch,research,workers,pulse-hiring}` | 9 GB | idle 14 days → Drive | janitor lanes step |
| acdev-data | datasets, imports, models, mos and other named data folders | 6 GB | kept | nobody (monitor) |
| agent-homes | `.codex`, `.claude`, `.paperclip`, `.config` | 5 GB | kept; session logs are gzipped | ac-disk-compact |
| dev-caches | `.cache`, `.local`, `.npm`, `.venvs` | 5 GB | pruned nightly | ac-disk-nightly |
| logs | `/var/log` | 2.5 GB | journal 1 GB / 7 days; rotated files 14 days | journald, logrotate, ac-disk-nightly |
| tmp | `/tmp`, `/var/tmp` | 3 GB | 3 days idle | ac-disk-nightly, janitor tmp step |
| system | `/usr`, `/opt`, `/var/cache`, swapfile and similar | 12 GB | n/a | apt |
| other-services | `/srv/{rlab,ours,voice-studio,neeti,from-wl}`, `/home/suyash` | 9 GB | kept | nobody (monitor) |

**Unbudgeted growth.** A directory that grows by 1 GB or more in 24 h and is in no class is reported at once. If it sits under `/root` or `/home/acdev`, is at least 500 MB, and has not changed for 48 h, it is quarantined.

These are **never** quarantined:
- hidden entries (`.ssh`, `.config` and so on);
- anything that holds keys or `.env` files;
- nested git repos;
- anything named by a unit, a script or a worker brief.

They are listed as "needs a human" instead.

**New lane checkouts.** Use `git worktree add` from dev-backend, or `git clone --reference`; never a full clone. Make the checkout sparse, without `docs/evidence` (about 149 MB per checkout). Use the one shared pnpm store and the one uv cache: no per-lane `store-dir`, no `UV_LINK_MODE=copy`.

In October, 14 full lane clones under `src/lanes` held 6.5 GB, each with its own 390 MB `.git`. An idle lane clone is retired only after its branches are pushed and its tree is clean.

**Test databases.** Lane test scripts run `docker run -d --rm --name pg-<lane> postgres`, then remove the container with `docker rm -f`. That leaves an ~80 MB anonymous volume every time: 15 of them on 11 Dec.

Remove a test DB with either of these:
- `docker stop <name>`, which lets `--rm` delete the volume;
- `docker rm -fv <name>`.

Better still, add `--tmpfs /var/lib/postgresql/data`, which keeps the test database off the disk. The orphan-volumes rule catches what is left, but it holds each volume for 7 days.

## Never touched by any cleaner

These are never cleaned:
- `/srv/authority-closers/volumes`. The only exception is the crash-temp rule above, which has exact name, owner and age checks.
- media-safety, release-store and application by hand. Only the release engine's own prune touches them.
- the 5-minute logical backup rings, the production and staging snapshots, and held and pre-promote backups. The janitor refuses any backup family named `*snapshot*`.
- running containers and their images.
- named Docker volumes.
- the current release.
- `.codex`, `.claude` and `.paperclip`.
- `sx-release-*` worktrees and the protected source trees.

**Git runs as the repo's owner.** Git in `/home/acdev/src/dev-backend` (and any acdev repo) runs as `sudo -u acdev`, never as root: root-owned refs break everyone's fetch. On 11 Dec a root fetch left `refs/remotes/origin/task/devenv/9001-release-v1-116-0` owned by root, and every acdev `git fetch` failed until it was fixed with chown.

No cleaner runs `rm -rf` on a variable path. The janitor removes exact entries it has checked: it unlinks files and removes directories bottom-up, and never follows a link or crosses to another filesystem.

## When an alert arrives

**Warn (75%):**
1. Read the steward report's `growers_24h` and `over_budget` lines.
2. If one class is over budget, fix that class: for example, lower a backup tool's keep count or archive old lane outputs.
3. The janitor already cleans what the policy allows every 6 h.

**Act now (85%):** take these steps in order.
1. Run `ac-janitor run --dry-run` to see what it would free.
2. Run `systemctl start ac-janitor` to do it now.
3. Look at the over-budget classes. For `monitor` classes the fix is a decision: archive the data, move it to another host, or raise the budget and lower another.
4. Hold any new big copies, image pulls or dataset imports on ac until the disk is back under 85%.

## How to

- **Check the policy after an edit:** `ac-janitor policy`. It exits 1 and names the problem if the file is invalid. An invalid policy turns the policy-driven steps off, and every report then says `policy: INVALID`.
- **See what would go:** `ac-janitor run --dry-run`.
- **Last run:** `ac-janitor status --line`. Full manifests are in `/var/log/ac-janitor/<date>.md`.
- **Archive the outputs of a lane marked DONE:** `ac-janitor archive [--dry-run] <path>...`. It takes items under the lane-output dirs that have been idle 7 days and that nothing uses or names. The item is quarantined: a Drive copy with every sha256 verified, a 7-day hold, then deletion. Each job's `job.json` is the manifest (path, sha256, destination). Lanes still in progress, and any lane whose status is unclear, stay.
- **Withdraw a queued archive job:** `ac-janitor cancel <JOB-ID>`. The job moves to `done/<id>.cancelled` and nothing on disk changes.
- **Keep something that is queued or held in quarantine:** `ac-janitor keep <JOB-ID>`. The job ID is in the manifest and the report. The item is added to `/var/lib/ac-janitor/keep.list` and is never quarantined again.
- **Restore a quarantined or archived item:** it is in the AC Drive (remote `acadmin` on nivi), under `ac-server-archive/<date>/...`.
  - Docker volumes are under `docker-volumes/<name>.tar.zst`.
  - Unbudgeted growth is under `quarantine/<path>.tar.zst`.

  To restore, run `rclone cat` on the object and pipe it through `zstd -d` and `tar -x`.
- **Test an alert:** `ac-janitor alert --force warn` writes a TEST alert. It does not change the real rate limit.
- **Turn things off:**
  - `systemctl disable --now ac-janitor.timer` stops the cleaning.
  - `systemctl disable --now ac-janitor-alert.timer` stops the alerts.
  - `STEP_<NAME>=0` in `/etc/ac-janitor.conf` turns off one step.

## Who else cleans this host (so the tools don't fight)

| Tool | When | Owns |
|---|---|---|
| ac-disk-guard | every 10 min | native image protection, the telemetry archive, and below 25 GB free: dangling images, journal, apt, release prune (keep 3), staging dumps, snapshots |
| ac-disk-hygiene | daily 22:30 UTC | release prune (engine default), journal 500 MB, build cache, old Paperclip run folders, then ac-disk-compact |
| ac-disk-compact | via hygiene | gzips board backups and session logs; Telegram notice to the owner at 75/80% |
| ac-disk-nightly | daily 03:40 UTC | merged idle lane checkouts, Rust `target/debug`, build cache older than 3 days, rotated logs older than 14 days, `/tmp` older than 3 days, uv/pnpm/npm caches |
| release engine | after every deploy | `release-store` (keep 10 there; the janitor brings it to 3 daily) |
| ac-janitor | every 6 h | everything else in this policy |

`ac-image-retention` (the 11 Oct emergency script, which kept the newest 3 images per repository) is retired. It did not know about native unit image refs, so a third native build would have deleted the image that production uploads need. The janitor docker step does the same job and keeps those refs.
