# Shared organisation trial — issue #691

Authority: owner decision 3 December “Yes, same trial”; driver 13:58Z authorises
PR publication after #692 merged as 232d903e. The branch is rebased onto that main.

A verified self-serve creator gets one immutable eligibility claim, tied to the
canonical Person, organisation and creation command. The organisation projection
adds one derived15day/10,800second trial, starting at its first reservation. Every
member spends the same pool. Existing tenant admission and Person locks serialize
competing reservations/creates; FIFO allocation supplies prior-consumption evidence.
Pending reservations count until released, paid-only use and mere joining do not.
Personal capacity and historical windows stay unchanged. No capacity ledger grant,
seat grant or new seat limit is introduced. Existing/operator-created organisations
receive no retroactive trial. Transfer/deletion/replay never renew creator eligibility.

The additive0170 table is registered through billing models and all3 backup/restore
contracts. Unique creator/tenant/command keys protect provenance. Established ORM
immutability guards plus a bulk-DML guard prevent runtime resets; schema migrations
use governed Core connections. Empty downgrade is rehearsed; populated downgrade
refuses and preserves abuse history. No new trigger/raw-SQL upgrade or gate change.

Plan API reads the actual projected trial in either scope, returning15days for new
organisations. Organisation setup states shared15days/3hours/no card. Billing does
not promise a trial when eligibility is absent. Personal grandfathered copy persists.

Validation on a new isolated loopback PostgreSQL18 container, fictional data only:
428 Python tests passed: organisation creation, replay/concurrent first and second
creation, actual invitation→acceptance→shared use, prior member consumption denial,
no-work/paid-only lineage, Personal exhaustion independent,3hour/15day expiry,
concurrent reservations/no overspend, HTTPcreate→select→plan, empty/populated
migration recovery, metadata parity, backup parity and existing billing/auth paths.
Focused web16tests, TypeScript, focused ESLint/Prettier, Ruff and source mypy passed.
The native preflight prerequisite was built normally with source/hash verification;
its unchanged organisation upload regression then passed. No checks were weakened.

Durable logs and branch handoff: `/home/acdev/orch/out/sx-public-ready/`.
No provider/network dispatch, real calls/customer data, payments, notices or production
DB writes were used. This branch is not production delivery; driver review/merge and
the next coordinated release remain. The v1.102.1 release follows driver merge and
the completed v1.102.0 release.

Rebase validation on main 232d903e: 877 Python tests passed, including real PostgreSQL
organisation/shared-pool/expiry/concurrency/HTTP and recovery-policy regressions. Two
existing restore-drill integrations remain opt-in or require Docker access unavailable
to acdev; the unchanged migration gate ran separately with Docker and passed. The
expanded recovery suite found a downgrade error-message mismatch with its established
contract; the candidate message was corrected without changing recovery behavior or
test expectations. Focused web 16 tests, TypeScript, source mypy, Ruff, focused
ESLint/Prettier, released-migration history and diff checks passed. No gate changed.

Initial full CI correctly rejected the strict model-registry inventory because it
did not list organisation_trial_claims. Added exactly that migrated table to the
expected set; equality remains strict. Local model-registry, claim history and
backup-parity retest: 19 passed. The original failed CI receipt is retained; no
assertion, workflow, gate or unrelated baseline was weakened.
