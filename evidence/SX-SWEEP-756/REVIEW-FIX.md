# Attachment refresh review fix

Manual attachment now dispatches an in-memory lead-id-scoped evidence-change signal after successful upload. The existing parent evidence-refresh hook consumes it in browsers and the phone app, forces a fresh lead read and preserves the current answer form/key. Native calls/resume subscriptions remain phone-only. Lead changes/unmount cancel queued or active reads; unrelated leads are ignored. No recording payload is placed in the event and no new write/API is added.

The new integration test mounts the actual attachment controller and parent evidence-refresh hook with fictional readers/uploader. For both phone and browser it performs file selection/consent/upload, refreshes the original call to its submission link without navigation and retains the unsaved answer. Hook tests cover scoped events and cancelled lead changes. Existing cancelled-account attachment tests remain.

Validation: 22 focused tests passed (attachment, integration, evidence refresh); TypeScript noEmit passed; focused ESLint and diff whitespace passed. External receipts: /home/acdev/orch/out/sx-sweep/PR-756-*.txt. Reviewer baseline reproduction is retained under sx-review-batch/PR-756. No UI layout, provider, paid AI, production data or migration changes. Physical phone/OS attachment remains a release-owner acceptance requirement. Never merge from this worker.

A manual change received while the browser is hidden remains pending until visible. Unrelated browser visibility changes do not refresh. The focused hook regression covers this upload-completes-in-background case.
