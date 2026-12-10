# Authority Closers VPS Operations

## Access

- Preferred operator: `suyash` using Ed25519 public-key authentication.
- Root SSH and password authentication are disabled.
- Public TCP/22 is denied by UFW. The private management path is Cloudflare Access SSH through the `ssh.authorityclosers.com` hostname.
- Do not add ordinary operators to the `docker` group; use `sudo docker`.

The human control plane is `admin@authorityclosers.com` in Infisical. Use the `AC Infrastructure Secrets` Production project for runtime configuration and `AC Human Recovery` Production for machine bootstrap credentials and the Restic passphrase. There is intentionally no single plaintext “master key”; the admin account plus the human-only recovery project are the recovery path.

Cloudflare Access protects the SSH application with the `AC VPS SSH Admin` policy. The local alias is:

```sshconfig
Host ac
  HostName ssh.authorityclosers.com
  User suyash
  IdentityFile ~/.ssh/id_ed25519
  IdentitiesOnly yes
  ProxyCommand cloudflared access ssh --hostname %h
```

Keep `cloudflared` installed on the operator workstation. A successful `ssh ac` test proves the Access policy, tunnel, local key, and UFW lock-down are all working together.

For a fresh host, use the Ansible playbook with the reviewed archive path/SHA/release ID in `reviewed-release.yml`. It verifies the remote checksum, extracts only that archive, verifies its embedded Git commit and paths, and executes every bootstrap control from the extracted payload. Public TCP/22 is an explicit, temporary bootstrap exception:

```yaml
ac_release_id: foundation-<full-reviewed-git-sha>
ac_release_archive_local: /absolute/controller/path/ac-foundation-<full-reviewed-git-sha>.tar
ac_release_archive_sha256: <reviewed-archive-sha256>
```

```bash
ansible-playbook -i <inventory> ansible/playbooks/bootstrap.yml \
  --extra-vars @reviewed-release.yml --extra-vars ac_bootstrap_phase=baseline
ansible-playbook -i <inventory> ansible/playbooks/bootstrap.yml \
  --extra-vars @reviewed-release.yml \
  --extra-vars '{"ac_bootstrap_phase":"harden","ac_allow_public_ssh_bootstrap":true}'
```

After a second operator session independently proves Cloudflare Access SSH, remove the exception:

```bash
ansible-playbook -i <inventory> ansible/playbooks/bootstrap.yml \
  --extra-vars @reviewed-release.yml \
  --extra-vars '{"ac_bootstrap_phase":"lockdown","ac_cloudflare_ssh_verified":true}'
```

Never run the lock-down phase on the strength of the same SSH session that performed the bootstrap.

## Runtime layout

- Active immutable release: `/srv/authority-closers/current` -> `/srv/authority-closers/releases/foundation-<full-40-character-git-sha>`
- Compose manifests: `/srv/authority-closers/current/compose/`
- Protected configuration: `/srv/authority-closers/env/`
- Durable state: `/srv/authority-closers/volumes/`
- Staged backups: `/srv/authority-closers/backups/`
- Released operational material: `/srv/authority-closers/current/runbooks/`
- Recorded host baseline: `/etc/authority-closers/os-baseline.env` and `/var/lib/authority-closers/baselines/`
- Failed package transition evidence: `/etc/authority-closers/os-baseline-recovery-required.env` and `/var/lib/authority-closers/baselines/recovery-required.packages.tsv`; an active baseline marker is never restored unless the complete live package graph exactly matches its rollback manifest.
- Release-scoped toolchain evidence: `/var/lib/authority-closers/toolchains/foundation-<full-git-sha>.env`
- Root-only Infisical bootstrap: `/etc/authority-closers/secrets/infisical-bootstrap.env` (mode `600`; contains only machine-auth bootstrap values)
- Transitional recovery export: `/etc/authority-closers/secrets/production.env` (mode `600`; do not use for runtime jobs and remove only after an independent recovery check)

## Foundation commands

```bash
sudo docker compose \
  --env-file /srv/authority-closers/current/config/release/foundation-images.env \
  -f /srv/authority-closers/current/compose/foundation/compose.yaml ps
sudo systemctl status cloudflared
sudo systemctl status ac-docker-firewall.timer
sudo systemctl status ac-foundation-health.timer
sudo journalctl -u ac-foundation-health.service --since today
sudo /usr/local/sbin/ac-foundation-health
sudo AC_PUBLIC_HEALTH_URL=https://infra.dipakvishwakarma.com/healthz \
  /usr/local/sbin/ac-validate-foundation
sudo /usr/local/sbin/ac-infisical-login
sudo /usr/local/sbin/ac-infisical-verify
sudo /usr/local/sbin/ac-resend-check
```

## Public ingress

- Tunnel: `ac-kvm4-prod`
- Public health URL: `https://infra.dipakvishwakarma.com/healthz`
- Origin target: `http://localhost:8080`
- Caddy is bound only to loopback; ports 80 and 443 remain closed at the VPS.
- The remotely managed tunnel configuration includes a terminal HTTP 404 rule.
- The connector token is root-owned at `/etc/cloudflared/tunnel-token` and readable only by the dedicated `cloudflared` group.
- Restart with `sudo systemctl restart cloudflared`, then validate both the local and public health URLs.
- The one-minute `ac-docker-firewall.timer` removes duplicate managed rules and inserts established-connection acceptance plus public-ingress drop as rules 1 and 2 in both IPv4/IPv6 `DOCKER-USER`, before Docker's terminal `RETURN`. The five-minute `ac-foundation-health.timer` checks that ordering, Docker, both foundation containers, loopback health, the connector, and the complete public Cloudflare path.
- The GitHub-hosted external probe is intentionally disabled while Free Bot Fight Mode challenges GitHub runner IPs. Do not disable Bot Fight Mode or broadly allow GitHub address ranges merely to make that check green.

## R2 cost and activation gate

R2 is active and the following private Standard buckets exist in Cloudflare's automatic Asia-Pacific placement:

- `authority-closers-backups-prod`
- `authority-closers-objects-prod`

Cloudflare R2 does not provide a hard free-tier spending cap. The repository therefore sets a conservative operating envelope of 8 GiB Standard storage, 700,000 Class A operations per month, 7,000,000 Class B operations per month, and zero Infrequent Access storage. The authoritative policy is `config/r2/free-tier-policy.conf`.

The current pre-platform recovery export is root-only at `/etc/authority-closers/secrets/production.env` and is deliberately excluded from Restic source paths. Runtime, R2 guard, probes, and backup/restore jobs use short-lived Infisical injection through identity-only `/etc/authority-closers/secrets/infisical-bootstrap.env`. Before enabling any additional writer:

1. Supply a rotated metrics-capable Cloudflare API token only through the process environment.
2. Run `scripts/r2-usage-guard.sh`; treat API, unknown-operation, or threshold failures as a deployment block.
3. Use separate bucket-scoped Object Read & Write credentials for backups and application objects.
4. Run `scripts/r2-probe.sh`; it requires both buckets to exist, performs reversible write/read/delete tests in both, and leaves no probe object.
5. Configure Cloudflare account budget email alerts as an additional notification layer. Alerts are not hard caps.

Restic is enabled with the current IP-restricted R2 credential, a human-escrowed passphrase, the usage guard, and successful restore drills. `ac-r2-usage-guard.timer` runs every 30 minutes; `ac-restic-backup.timer` runs daily; `ac-restic-restore-check.timer` runs weekly. The metrics evaluator distinguishes a present empty dataset (valid zero) from a missing field/account/dataset (hard failure). The logical PostgreSQL path adds an 8 MiB initial per-dump bound and a two-environment, 72-points-per-environment projection before every write (336 until 11 Dec 2026). Do not enable public R2 domains, Infrequent Access, Data Catalog, SQL, Sippy, Super Slurper, or another ingestion path without a new cost review.

Useful checks:

```bash
sudo systemctl start ac-r2-usage-guard.service
sudo systemctl start ac-restic-backup.service
sudo systemctl start ac-restic-restore-check.service
systemctl list-timers --all | grep -E 'ac-(r2|restic|foundation)'
```

The canary timers are installed but disabled, and they stay disabled (owner decision, 17 Oct 2026, cost step 1): every canary run pays for a real transcription and analysis, so the canary runs only when `ac-ship` releases to staging and production, through `ac-canary@<environment>.service`. Do not enable the daily timers without the owner's approval; the enable command is `sudo systemctl enable --now ac-canary@staging.timer ac-canary@production.timer`. Each run appends one non-secret result to `/var/lib/authority-closers/canary/<environment>.jsonl`.

The logical PostgreSQL writer is a separate disabled-by-default gate. It uses only `/srv/authority-closers/application/current-staging` and, when present and healthy, `/srv/authority-closers/application/current-production`; it never accepts a free-standing database URL. The runtime Infisical wrapper supplies `AC_DB_BACKUP_PASSWORD` to the exact compose `postgres` service, and the backup Infisical identity supplies only the Restic/R2 environment. A failed upload does not remove the verified local dump.

An activated writer captures and verifies each local pair before checking the off-host quota under the repository lock. A quota rejection prevents the upload and leaves the service failed, while the other resolved healthy environment can still receive its local capture. `--capture-only` performs no R2 query, repository lock or upload. Ordinary `--dry-run` still checks R2; `--dry-run --capture-only` checks release/health without touching the local ring or remote repository. Local capture success is not evidence of a fresh off-host backup or a passed restore/RPO gate.

Before each capture, the environment lock protects cleanup and validation of the existing root-owned ring. After capture, retention protects the exact new pair even when the wall clock moved backward. A failed retention may leave one additional bounded pair; if cleanup cannot safely complete, or valid pairs still exceed the configured count, the next run preserves them and refuses another capture. Repair the reported filesystem/retention condition through reviewed recovery code; do not rename timestamps, delete arbitrary pairs, edit paired metadata, lift the R2 quota, or report the failed upload as a successful backup.

After a reviewed decrease of `R2_POSTGRES_LOGICAL_RETENTION_POINTS_PER_ENVIRONMENT`, the existing ring is larger than the new count and ordinary runs refuse to capture. Pause the timer, install the scoped backup release, run the explicit shrink once, run one ordinary cycle, and resume the timer:

```bash
sudo systemctl stop ac-postgres-backup.timer   # wait until ac-postgres-backup.service is inactive
sudo AC_INSTALL_SCOPE=backup AC_RELEASE_ID=foundation-<sha> ... install-foundation-release.sh
sudo /usr/local/sbin/ac-postgres-backup --shrink-ring --capture-only
sudo systemctl start ac-postgres-backup.service
sudo systemctl start ac-postgres-backup.timer
```

Local ring sizes and the scheduled capture interval are per environment in `config/backup/postgres-local-ring.conf` of the backup release (11 Dec 2026: production 12 points every 5 minutes; staging one capture a day, 1 point kept). Only the timer's all-environment run follows the interval; `--environment <env>` always captures. Lowering a count needs the same one-shot shrink, run per environment: `sudo /usr/local/sbin/ac-postgres-backup --shrink-ring --capture-only --environment <env>`.

The weekly off-site restore proof has `OnFailure=`/`OnSuccess=ac-backup-alert@%N.service`: the first failure writes one `ALERT-ac-backup-<YYYYMMDD>-<hhmm>.md` into `/var/spool/ac-janitor/outbox` (nivi relays it to the Mac); later failures stay silent until a success clears `/var/lib/authority-closers/backup-alerts/<unit>.alerted`. It refuses to restore when `/` has less than 1.5 x the dump + 10 GiB free (the 6 Dec 2026 failure).

`--shrink-ring` still validates every existing pair, captures and verifies one new pair first, and only then trims the ring to the new count while protecting the new pair. Use it only when the previous runs succeeded (no reported retention failure).

Before enabling it on the VPS, use the exact reviewed release archive and run:

```bash
sudo /srv/authority-closers/current/scripts/bootstrap-host.sh activate postgres-backup
```

That gate verifies the installed units byte-for-byte against the current foundation release, checks current R2 usage, performs a no-write dry-run, captures and verifies a local dump with `pg_restore --list`, rechecks R2 usage, and only then enables the five-minute timer. It does not prove a measured 900-second RPO; record successful timer runs and recovery evidence separately before changing G0/G1 status.

Useful post-activation checks:

```bash
sudo systemctl status ac-postgres-backup.timer
sudo systemctl start ac-postgres-backup.service
sudo journalctl -u ac-postgres-backup.service --since today
sudo find /srv/authority-closers/backups/application -path '*/logical/*' -maxdepth 4 -type f -printf '%p %s bytes\n'
```

The backup captures `/srv/authority-closers`, managed host configuration, baseline/toolchain records, released Infisical/rclone binaries, `/usr/local/sbin`, `/usr/local/libexec/authority-closers`, and Docker volumes while excluding `/etc/authority-closers/secrets`. Retention is 7 daily, 4 weekly, and 6 monthly snapshots. The weekly drill restores into an isolated no-exec target and verifies the restored release against the independently installed immutable release, the OS baseline record and complete dependency graph, toolchain hashes, installed-file content/modes/ownership, shell/config syntax, Compose resolution, secret exclusion, snapshot age, restore time, and a repository integrity sample. Restored binaries are never executed by the credentialed drill.

## Infisical runtime injection

The VPS has the Infisical CLI and a root-only bootstrap wrapper:

```bash
sudo /usr/local/sbin/ac-infisical-login
sudo /usr/local/sbin/ac-infisical-verify
sudo /usr/local/sbin/ac-infisical-run -- sh -c 'exec your-command'
sudo /usr/local/sbin/ac-infisical-run-backup -- sh -c 'exec backup-command'
```

The wrappers exchange Universal Auth credentials through a root-owned environment/stdin pipe, expose the short-lived token through `INFISICAL_TOKEN`, remove the bootstrap credentials before the workload starts, and never place either credential or token in process arguments. The VPS bootstrap file is identity-only; use the separate backup identity for backup jobs and separate projects/paths for each future workload.

## Immutable foundation release

The release installer accepts only a full reviewed Git commit and never overwrites an existing release. Build the archive on the trusted workstation from the exact checked-out commit:

```bash
release_sha="$(git rev-parse HEAD)"
git archive --format=tar --output="ac-foundation-${release_sha}.tar" \
  "$release_sha" -- infra/vps-foundation
release_archive_sha="$(sha256sum "ac-foundation-${release_sha}.tar" | awk '{print $1}')"

sudo AC_RELEASE_ID="foundation-${release_sha}" \
  AC_RELEASE_ARCHIVE="/absolute/path/ac-foundation-${release_sha}.tar" \
  AC_RELEASE_ARCHIVE_SHA256="$release_archive_sha" \
  /path/to/reviewed/infra/vps-foundation/scripts/bootstrap-host.sh runtime
```

The trusted controller verifies the archive before any remote extraction. The installer then verifies the SHA-256 and embedded Git commit again, rejects unexpected archive paths and non-regular entries, requires the complete bootstrap payload to equal that archive, generates a release content manifest, reconciles Infisical/rclone to binary hashes in the release policy, installs every explicitly declared script and unit, recreates and health-checks the target Compose foundation, and only then changes `current`. A transaction snapshot restores the previous binaries, managed files, symlink, Compose project, firewall, and timers if any post-mutation gate fails. Provider writers remain disabled until the separate `activate r2-jobs` gate succeeds.

To install only the reviewed backup/R2 targets while the host OS baseline is older, verify and extract the reviewed release archive, then run its installer:

```bash
sudo AC_INSTALL_SCOPE=backup AC_RELEASE_ID=foundation-<sha> \
  AC_RELEASE_ARCHIVE=/abs/ac-foundation-<sha>.tar \
  AC_RELEASE_ARCHIVE_SHA256=<sha256> \
  /path/to/reviewed/infra/vps-foundation/scripts/install-foundation-release.sh
```

A later full foundation install clears the backup scope record and makes the full release authoritative again.

Resend uses a domain-restricted Sending-access key. A send test returning HTTP 200 is the expected runtime check; delivery-log lookup is intentionally unavailable to a sending-only key. Google Workspace remains the receiving system for both domains.

The Infisical runtime and backup Universal Auth client secrets were rotated on 2026-08-27. If either bootstrap identity must be rotated again, create the replacement first, update the recovery project and root-only VPS bootstrap atomically, run `ac-infisical-verify`, then revoke the old client secret.

## Patch procedure

1. Review pending Ubuntu, Docker, and Cloudflare package updates.
2. Create a new `AC_OS_BASELINE_ID` and update every changed exact version/key checksum in `config/release/` through review and CI.
3. Confirm fresh backup, restore, and rollback evidence.
4. Run the reviewed `baseline` phase during a maintenance window. It snapshots the prior hold set, temporarily unholds only packages managed by the old/new baselines, installs and verifies the new exact graph, then holds the new graph. A failure restores the prior marker and hold set only if the complete live graph still exactly matches the rollback manifest. If packages changed before failure, the installer removes the active marker, freezes the managed graph, and writes recovery-required evidence. Never use an ad hoc `dist-upgrade` in a release phase.
5. Reboot if `/var/run/reboot-required` exists, then run the complete local and external validation suite.

## Rollback

- Host configuration archives are under `/root/ac-bootstrap-backups/`; each has exact package and package-hold sidecars for recovery.
- If `os-baseline-recovery-required.env` exists, inspect its live and rollback graph hashes plus the captured `recovery-required.packages.tsv`. Re-run only the reviewed pinned baseline transition or restore exact versions from the archive sidecar; do not recreate `/etc/authority-closers/os-baseline.env` by hand. The installer clears recovery evidence only after the complete target graph, managed holds, recorded manifest, and policy all verify.
- Restore only the required configuration subtree; do not overwrite unrelated current state.
- Validate `sshd -t` before restarting SSH.
- Keep an established SSH session open until a fresh session passes.
- To roll back a foundation release, run the installer from the already verified target release with its own full release ID. It revalidates the recorded OS package set, re-installs that release's host manifest, reconciles its binary-pinned toolchain, recreates the target Compose foundation, verifies local health, and only then changes `current`:

```bash
sudo AC_RELEASE_ID=foundation-<previous-full-git-sha> \
  /srv/authority-closers/releases/foundation-<previous-full-git-sha>/scripts/install-foundation-release.sh
```

## Non-negotiable deployment rule

Never deploy with `git pull` or compile product code on this VPS. Deploy reviewed OCI image digests with externalized configuration and a documented rollback digest.
