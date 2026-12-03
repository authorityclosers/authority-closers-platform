# Ask Dipak Gemini release wiring (issue 700)

v1.103.0 released the provider source, but the API had neither its settings nor
its child runtime mounts. This preparation closes that deployment gap. It makes
no deployed change and calls no provider. AI-GO.md's order still applies: driver
review, normal release, fictional QA staging acceptance, then production.

The existing digest-bound hosted activation environment accepts the optional
`AC_ASK_DIPAK_GEMINI_ENABLED=true|false`. Absent means off. The base API explicitly
sets false/empty references. Only an admitted true value selects the extra
`compose.ask-dipak-gemini.yaml`; no other service gains settings or mounts. The
API then receives the same exact release/environment/operations-tenant-bound
nonsecret service manifest as call analysis, its pinned SHA-256, the existing
Gemini-only identity directory and the fixed Infisical executable, read-only
with host-path creation disabled. No DB file or other identity is mounted.

Admission requires a non-bootstrap service with exactly one native Gemini
launcher, the fixed container token/executable paths and the existing exact host
leaf/executable. It checks identity path metadata, a token-only directory and
UID10001/0400 singly-linked token without opening its contents. Root-owned
parents remain required. The existing Gemini leaf itself may be owned by
UID/GID10001 with exact mode0700, as provisioned for the isolated runtime;
other ownership, groups or modes are refused. The API runtime
already rechecks the manifest and launches the bounded sterile child; only that
child reads the identity and receives the provider key. The ₹500 IST cap, ledger,
80% audit-only notice and stored fallback remain the merged source's rules.

The installer accepts the optional fourth validator output (an additional source
owned overlay), preserving the previous three-line contract for old/off targets.
The archive verifier requires the new overlay. The development approval tool
re-pins only the changed offline prepare helper’s exact digest; its tamper
refusal stays in force and no development reseal is run.
All three ambient Ask Dipak variables are removed before Compose. A rollback
re-resolves the target's own descriptor; a target without the switch gets no
extra mounts. Existing hosted/OpenAI overlays and worker identities are unchanged.

## Ordered operator procedure after review/merge

1. Update the release controller through `infra/release/install-release-engine.sh`
   from the reviewed clean merged source; verify its installed code hash. Preserve
   pause flags, timer/failure posture and the quiet notifier
   (`AC_TRAIN_NOTIFY_BIN=/usr/bin/true`) so no competing ship or notice starts.
   For the exact new main SHA, prepare a root-owned, mode0444 nonsecret request at
   `/srv/authority-closers/application/operator-inputs/staging/ask-dipak-gemini.json`:

   ```json
   {"schema":"ac.ask-dipak.gemini-release/1","environment":"staging","release_id":"<exact 40-character main SHA>","enabled":true,"approval_ref":"ask-dipak-ai/AI-GO.md"}
   ```

   Its parents must be root-owned and not writable by group/others. The release
   engine reads at most4096 bytes, rejects duplicate/unknown fields, symlinks,
   mutable inputs, wrong environment or nonboolean choices. A request for another
   SHA grants no override; it is retained for evidence. No production input is
   created at this step. Never read/copy the existing identity or enter a panel key.
2. Use normal `ac-release deploy staging <SHA> --dry-run` then install. The engine
   passes the choice to the offline native-activation preparer, checks its echoed
   result, seals/publishes the new digest-bound activation using its normal path,
   and the installer verifies it before Compose. The preparer preserves existing
   approval/provider/native bindings and carries an enabled choice into subsequent
   releases. It never changes the source activation or any identity.
3. Verify API-only mounts/settings and exact source, then perform the10 fictional
   QA checks, actual ledger/cap/recovery acceptance and write STAGING-AI.md per
   AI-GO. Do not promote activation merely because the release or CI is green.
4. Only after staging acceptance, use the equivalent production-scoped request
   for the next exact release, normal production dry-run/install and the3-question
   acceptance/LIVE-AI.md. The source still limits Ask Dipak to₹500/day.
5. `enabled:false` through the same prepare/release path removes the API's extra
   overlay, mounts and active references. Historical rollback likewise follows
   its target's own switch. A requested change cannot mutate an already published
   activation for the same SHA; use a new reviewed release. On AI-GO safety/cost
   triggers stop acceptance immediately and use the existing Admin AI-spend Ask
   Dipak disable control to hold new dispatches, then release the source off.

The prepare-only CLI also accepts `--ask-dipak-gemini-enabled true|false`; with no
argument it carries the source's digest-bound choice, or remains off for older
sources. This flag prepares a fresh output bundle and does not deploy it.

Verification uses fictional manifests/identities only: off/on target selection,
API-only read-only mounts, sterile ambient settings, launcher/path/metadata
refusals, prepared digest binding and unchanged source, carried choice/disable,
commit/environment-scoped sealed operator requests, dry-run and rollback.
Hosted CI results and the exact source pin belong in the worker PR-READY evidence.
