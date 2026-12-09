# Dipak: platform operator access for Sales X-Ray (owner order, 9 Dec 2026 15:35 IST)

Owner order (approver `suyash`, issue ref `sx-operator-dipak-20261209`): Dipak Vishwakarma (AC partner who
sells Sales X-Ray) runs client organisations himself, by plain request, from his own Claude Code.

Tool: `scripts/data-changes/grant-platform-access-manage.py` (unchanged; it already grants
`platform_tenants_read` and `platform_organisations_manage`). Dipak was already an active operations owner and held
`platform_access_manage`, `platform_catalog_write` and `platform_catalog_publish`.

## What was run (production, 9 Dec 2026)

1. Snapshot: `sudo /usr/local/sbin/ac-db-snapshot production before-dipak-operator-grants`
   -> `/srv/authority-closers/backups/production-snapshots/20261209T095818Z-before-dipak-operator-grants`
   (48,006,349 bytes, 2,612 TOC entries, alembic 20261204_0172, copied to Drive).
2. Dry run, then `--apply`, once per permission (command ids are uuid5 of the URL namespace and
   `sx-operator-dipak-20261209-<permission>`, so a rerun replays and changes nothing):

   | permission                      | command id                             |
   | ------------------------------- | -------------------------------------- |
   | `platform_tenants_read`         | `0ecfc190-f56b-57e2-bbe0-40030cc639db` |
   | `platform_organisations_manage` | `b861fda4-4efd-5caf-8c63-b45529f06792` |

   ```sh
   docker exec -i ac-application-production-api-1 python - --environment production --allow-production \
     --email dipak@authorityclosers.com --command-id <id> --permission <permission> \
     --approver suyash --issue sx-operator-dipak-20261209 \
     --reason "Owner order 9 Dec 2026: Dipak operates Sales X-Ray organisations for AC partners" \
     [--apply] < scripts/data-changes/grant-platform-access-manage.py
   ```

3. Read back: Dipak's active platform grants are now access_manage, tenants_read, organisations_manage,
   catalog_write, catalog_publish. Each grant has its own `authorization.capability_granted` audit event.

## Undo

Revoke each grant with the capability CLI `revoke --grant-id <command id above>` by a platform access manager
(`python -m ac_platform.authorization.cli revoke ...`). A full rollback would restore the snapshot above, which is
not needed for a grant: the history is append-only and revocation is the supported undo.
