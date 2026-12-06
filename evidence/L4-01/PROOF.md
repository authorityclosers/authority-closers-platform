# L4-01 — recording nudge with a real cause

PR #756, reopened from #752 on the coordinator-corrected `task/sx-report/752-recording-cause` branch. Base main: `0d686fc765e819e0ed84ff0e49f62a4a4c252d21`. Tested runtime: `017ebc1155937791930e74c591a9c2db0ac9f31c`. The final evidence update changes documentation only.

The coordinator authorized L4-01 past retained-branch BUSY. The required single-track/file-overlap checks remain in force and pass for this lane. Apps #56/native, held platform lead-sheet/shared files, migrations, workflows and gate code are untouched.

## Resulting behavior

The call row names Auto record only from a fresh (at most two minutes old), finite, non-future native `not_recording/recorder_off` reading. Missing files, empty folders, unknown settings and stale/null readings cannot assert that the recorder is off. Folder/access loss, no recorder, unsupported Phone app and paused uploads have separate guidance. Received recordings, matched files and reports outrank missing/setup evidence. A measured no-talk result suppresses the nudge through the existing tenant-scoped append-only evidence projection; read-only capture rates/counters are unchanged.

No-recorder status is separate from ambiguous file matches, including the saved-call report card. Its manual repair uses the existing uploader with the exact lead and call-event IDs. It requires a bounded file, accepted terms and an explicit tap, revalidates access, and aborts on account/session/target change. A retry retains its attempt and may resume only that attempt's own already-attached submission. Both presenters keep the active sheet alive when a recording receipt arrives before analysis starts. The sheet renders through a portal outside inline call markup and uses the existing kit's Back/cancel handling.

Health reads do not mutate capture state or trigger uploads. No real recording, send, phone operation, production change or Play upload was performed.

## Checks and evidence

- Current runtime frontend CI **47657584910 passed**: lint, TypeScript, **1,077 related tests in 110 files**. This includes 13 attachment tests and seven cause/nudge tests. Tests cover fixed freshness bounds, folder/unsupported/no-recorder states, matched-file/report precedence, account races, file/consent requirements, exact call binding, duplicate taps, denied/mismatched calls, retry after attachment, unrelated-attachment rejection, both presenters' receipt refresh and native dialog cancel. Synthetic uploads are mocked.
- PostgreSQL CI **47652979207**, targeted capture-guard job: **3 passed** on `e146e28f`. The Python and database-test trees are unchanged in the tested runtime. Covers tenant/permission scope, call vs attachment accounting and late immutable measured outcomes.
- Earlier frontend failure is retained: one old matched-file assertion contradicted the native queue contract and was corrected. The later unused test-double argument warning was also fixed. Failed logs were not replaced by green claims.
- Original `e146e28f` fixture: eight 360/390/393/1440 light/dark captures, zero horizontal overflow and zero critical axe issues. Inspected 360 light, 390 dark and 1440 light. Original phone overlap probe passed all 48 states. Later states were below the original phone screenshot viewport, so they were not scored from those pictures.
- Final `/review-fixture/recording-nudge?state=...` routes expose `missing`, `folder`, `off`, `stale`, `none`, `unsupported`, `arrived`, `saved`, `attach` and `attach-loading` separately. The fixture uses synthetic read-only presenters; it never installs a native bridge or sends an upload.

SHA-bound requests, exact source-tree comparisons, logs, review receipts, images and the installed-phone plan are saved in `/home/acdev/orch/out/sx-lanes/L4/` (`CHECKS-L4-01.json`, `REVIEW-L4-01.md`, `PR-BLOCKED-L4-01.md`, `TEST-PLAN-L4-01.md`).

## Holds and release proof

**Full CI and visual approval are not green. No PR-READY or capability-live claim.** Fresh per-state/overlay screenshots are blocked by CI prerequisite storage admission in run **47655867923**. Original global readability found eight overlaps in the unchanged Ask Dipak fixture; the pixel guard found four desktop Home/Leads differences outside L4's diff, with no base-control rerun yet. The reports are retained; no baseline, workflow, storage policy or gate was changed. Apple-design/design-md-library and Pro research access were unavailable; the existing kit and Sales X-Ray UX skill were used. No complete screenshot rubric is claimed for unpictured current states.

The release owner must pin the installed candidate and prove: answered call creates a recording and clears the row; folder loss and restore without restart; measured off vs unknown/empty/stale evidence; private/unsupported/no-recorder behavior; no-talk outcome; receipt/report precedence; account changes; and explicit manual attachment to the original call, including Back, post-attachment retry and pending-work preservation. Use approved synthetic data/consent only. No Play upload. F-105 remains partial until release and installed answered-call/folder-loss/manual-attachment proof.

No matching Growth OS capture/phone-health feature appears in the supplied source guides. No outside code or translated tests were copied; no provenance append is needed for this slice.
