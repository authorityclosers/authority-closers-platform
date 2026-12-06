# L2-01 — Send controls and emergency stop

Status: implementation complete; review, CI and staging acceptance pending. This receipt does not claim provider activation or a live capability.

## Contract

Rows: B-130 send policy; F-205 final-guard delta. All existing Cloud text/template/media dispatches and the connected-app test send use the shared guard. Automatic campaign, sequence, first reply, after-hours and concierge calls enter the guarded inbox seam. DRY_RUN always yields zero provider sends. MANUAL_ONLY permits human replies and refuses automatic sends. ALLOWLIST_ONLY compares full canonical E.164 numbers. Unknown/missing policy and paused numbers refuse sends after explicit rollout. Existing consent, opt-out, approved-template and recipient-window rules still apply.

Each number stores a checked command in existing config, protected by a row lock and expected revision, with append-only audit metadata (no phone values). Repeated identical commands are idempotent; stale/different commands conflict. Auto-reply edits preserve the policy and share the number lock. No schema change or migration 0174 is needed.

The guard reads scalar columns from PostgreSQL immediately before each provider call, bypassing the ORM cache. Media checks run before upload and again after upload. An already started network request cannot be recalled; the stop prevents subsequent dispatches.

## Rollout and stop

No deployment or activation configuration changed. `AC_WHATSAPP_DISPATCH_POLICY_ON` defaults to `0`: existing sending rules continue until the release owner approves rollout. Set `1` only after saving reviewed per-number policies. Unknown flag values refuse sends. The UI explicitly labels controls saved for later rollout.

`AC_WHATSAPP_SEND_STOP=1` blocks all dispatch paths even with rollout off. Running workers recheck the shared sentinel at `AC_WHATSAPP_STOP_FILE` (default `/run/ac/whatsapp-stop`) on each dispatch; every sender must mount the same operator-controlled file path. Existence or a filesystem access error stops sending. This PR does not create that production mount or sentinel. For rollback keep the emergency stop active while restoring rollout `0`; removing the stop deliberately restores previous behavior. Per-number pause applies when the ladder is on.

Unsigned webhook events remain rejected in all modes. This PR introduces no signature bypass. All test provider calls are mocked; no live provider requests or customer sends were made.

## Validation

- Focused Python policy/Cloud tests: 66 passed. Includes the ported Growth OS safety cases, canonical number/suffix/country collisions, all four modes, manual/automatic origins, missing state, fresh scalar reads and dynamic emergency stop.
- Database acceptance added for real persisted command replay/conflict/audit, two-tenant denial, all send origins, queued cached row versus later committed pause, and existing full consent/window/template acceptance under explicit LIVE. Both acceptance tests now pass on isolated PostgreSQL 16.15 (16.37 seconds), rechecked after rebasing on main `50e28453c6` with merged email migration 0172: `postgresql-local.json` and `postgresql-local.log`. An unprivileged cluster used only a dedicated synthetic loopback database; Ubuntu binaries were extracted into this worker without installing a system service. The cluster was stopped and its temporary files removed. The initial run caught invalid fixture origin labels; they now match SX database values `drip` and `ai_reply`. Exact-head CI remains required before readiness.
- Frontend: 14 tests passed across dispatch controls and existing WhatsApp views. Full Sales Xray TypeScript check passed; focused ESLint and Prettier passed. Changed Python mypy passed (4 source files), Ruff lint and format passed (6 files). No full local suite/build was run. Exact PR head and CI results are in the external status receipt.

## Screen evidence

Owner/admin job: choose who one number can message. Primary action: Save controls. Uses the existing app card, status, switch and sticky save bar; live sending needs a separate confirmation. Field errors are inline; save errors use the existing corner notice. No new overlay or navigation flow is added. Missing policy uses paused test controls; no new loading or empty screen is added.

Synthetic review fixture: `/review-fixture/whatsapp-dispatch/`, development only. The fixture refuses writes and browser proof blocks all external/API requests. Screenshots at 360/390/1440, light and dark, cover saved/test-phone, global-stop, rollout-off, missing-policy and live-confirmation states. Each batch closes its browser before the next. Local preview required temporary webpack compatibility settings for the available dependencies; those are excluded from the product diff. These are component review shots, not staging or physical-phone proof.

Source adaptation and test mapping: `THIRD_PARTY/growth-os/L2.md`, pin `67bc5d1c`. Apple/design-library skills and authorized Pro research access were unavailable; existing SX kit and local UX references were used. No messages were sent.

## Remaining release gates

Exact-head CI, no unresolved review threads, current-main rebase and lane-specific provenance; staging screenshot/control smoke with a mocked provider; release-owner rollout approval and shared stop-path setup. Meta review and number/template readiness remain separate activation gates. L2-02 and L2-03 depend on this guard landing and are separate slices.

## Screenshot rubric

Reviewed the contact sheet and full-size 360 light and dark confirmation shots. Applicable component criteria: primary action 3; job first 3; fit 3; touch/reach 2; controls 2; words 3; states 2; craft 3; house rules 3. Total **24/27 for the nine applicable criteria**, all at least 2. Navigation/back, list anatomy and charts are outside this control's scope and are unscored; this is not a full-screen 36-point certification. Save is 48 px high with safe-area padding; native selects remain native. The settings shell/navigation and its existing loading state require staging smoke. No owner-ready claim.

Run the bounded browser script one width at a time (`python evidence/L2-01/browser-proof.py 390`) with a development preview on loopback port 31822. The screenshot harness denies API/external requests, uses reserved synthetic data, checks overflow/page errors and live confirmation, and closes the browser after each width. Three JSON receipts cover 24 base-state captures plus 6 confirmation captures, 30 screenshots total.

## Review repair — pause during in-flight dispatch

A new review correctly identified that `FOR UPDATE` on the number conflicts with the `KEY SHARE` lock acquired by an uncommitted message foreign key. That delayed policy pause until an entire send transaction finished. The policy command and auto-reply settings writer now use PostgreSQL `FOR NO KEY UPDATE`: it remains exclusive against other policy writers, while FK readers can stay active.

Two real PostgreSQL regression cases reproduce the old failure with a bounded lock timeout: pause between text sends in one open transaction, and pause during a mocked media upload after the message FK is flushed. Both failed on the old lock (two existing acceptance cases passed); see `review-lock-red.json`. With the repair, all four cases pass. Both also verify a concurrent policy writer remains blocked, then the sender's fresh guard refuses the next text/media provider call after pause commits. The accepted first text cannot be recalled; the media case makes zero provider sends. Updated green cases/timings are in `postgresql-local.json` and `.log`.

The text case also saves auto-reply settings through HTTP while the send transaction stays open and verifies the saved policy is preserved. The same 66 focused unit tests, Ruff lint/format, app import and changed-source mypy (both modified source files) pass for this repair. Existing frontend/screenshot proof remains applicable because no UI changed. Exact new-head CI is required; the previous green run 47658455500 covers the superseded head only. The PR was returned to draft during repair. Per the latest brief, staging mocked-provider proof belongs to the release owner after merge and does not block PR-READY.
