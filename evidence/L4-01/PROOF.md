# L4-01 — recording nudge with a real cause

Base: platform main `0d686fc765e819e0ed84ff0e49f62a4a4c252d21`.
Coordinator 6 Dec 22:55 IST authorizes this isolated branch despite stale retained branches; single-track/file-overlap remains required. Apps #56 and platform #749 held paths are untouched.

The row now names Auto record only from a fresh (at most two minutes old), non-future native `not_recording/recorder_off` reading. A missing file, empty folder, unknown setting or stale/null reading offers Check recording. Folder loss, permission loss, no recorder, unsupported Phone app and paused uploads have cause-specific actions. Server receipts and native found/uploaded evidence outrank a missing deadline or old setup reading. A measured no-talk result suppresses missing-recording nudges through an additive capture-guard read projection; rates and capture counters are unchanged.

Health reads are shared by account per refresh. Subscription snapshots reject old-account/remount replies; existing bridge generation checks remain in force. Setup is re-read on recordings/resume/folder/setup signals and expires after two minutes. Health reads do not mutate capture state or trigger uploads, provider sends or native changes. The explicit manual repair uses the existing recording uploader only after the seller picks a file, accepts the terms and taps Attach and analyse. It retains the exact lead and call-event identity, revalidates the call, reuses its attempt on retry, and aborts on account/session change.

## Validation

Review follow-up: a distinct no-recorder state now reaches the saved-call report card, with its actual cause and one Attach a recording action. It no longer reuses the ambiguous-file flag or says that multiple files matched. The fixture includes this production report card, and a regression checks both the no-recorder render and the separate true ambiguous-match message. The attach repair opens a kit sheet and calls the existing uploader with the exact call-event ID; it never opens a separate analysis. New synthetic tests cover consent, duplicate taps, retry identity, denied/mismatched calls, file bounds, account switching and native dialog cancel. Fresh frontend CI and per-state/overlay screenshots are required for this follow-up.

Pending CI: changed-area TypeScript lint/typecheck/tests, capture-guard PostgreSQL regression, and screenshots of `/review-fixture/recording-nudge` at 360/390/1440 light/dark. Independent fixed-time tests cover stale/null/future health, unsupported/no-recorder/folder loss, arrived evidence, no-talk projection, signal refresh and account switch-away/back. No local heavy suites or Gradle builds.

The first source head (`e146e28f`) passed CI lint and typecheck. Related frontend tests passed 1,109 of 1,110 assertions; the remaining old assertion treated a native matched-file queue as missing. Native `AutoCapture.java` creates `waiting` jobs only after matching a recording (or receiving a shared file), so that assertion now preserves the recording and checks the later report receipt. The amended tests require a fresh CI result. Exact-head receipts and source review are saved under `/home/acdev/orch/out/sx-lanes/L4/`.

Screenshots and rubric are recorded after rendering; no visual pass claimed yet. Fixture invokes the production presenter with synthetic data and no API requests. Apple-design/design-md-library and Pro research access are unavailable in this session; the existing kit and Sales X-Ray UX skill/references were used.

## Release and phone gate

This is code proof, not installed-device proof. The release owner must pin the installed candidate and test: answered call creates recording and clears the row; revoke folder access and see Choose folder; restore access without restart; true measured off vs unknown; empty folder; private Phone app sharing; explicit no-recorder manual attach; zero-talk result; upload/report evidence wins; switch accounts during a pending read. Preserve queue/capture counters, pending work and uploader behavior. No Play upload. F-105 stays partial until installed answered-call/folder-loss proof and release.

No matching Growth OS capture/phone-health feature appears in the supplied source guides. No code or tests were copied; no provenance append is needed for this slice.
