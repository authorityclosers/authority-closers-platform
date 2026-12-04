# P0-4 recording health on the active Calls page

The v1.104.0 pre-production gate found the existing native recording-health card mounted only in `calls-library.tsx`. `/calls` redirects to `/analysis/calls`, whose route uses `ReportLibrary`. The actual Calls list and its Your phone calls view therefore could not display the new P0-4 status/repair controls.

The active Reports V4 list and phone-call views now mount the existing `RecordingHealthCard` before their existing recording-setup line. Its own ready/authenticated/workspace/native checks, tenant/person binding, local offline health read, fallback binding, repair actions and stale-account guards are reused unchanged. Ordinary web views still render no native card; the upload view and navigation remain unchanged. No CSS, native permission, provider, database, cap, release input or deployed configuration is changed.

The actual ReportLibrary component is exercised with the real card and only the native boundary stubbed: list, phone-call view and filtered phone-call view expose the phone's failure and repair action under the exact tenant/person identity; both ordinary web views omit the card and perform no native health read. These three native cases fail on the unmodified main composition and pass after the repair. The focused component suite passes32/32 with no skips. Normal hosted PR validation is required before readiness; see the worker's PR-READY packet for the exact head and outcomes.

Release gate evidence: `/home/acdev/orch/out/neeti-parity/release-v1.104.0/`, with GATE-FAIL.md,144 paired production/staging screenshots,48 staging Admin captures, raw pixel differences and contact sheets. Browser absence alone is not claimed as native proof; the route/source graph establishes the omission. No live native bridge was injected. Real-device verification and the post-merge deployment/gate remain separate.

This repair does not waive the independent staging strict-smoke DNS/redirect failure, missing production QA Admin coverage or unmatched QA visual state. Production remains held, Ask Dipak AI stays OFF, and no v1.104.0 LIVE claim is made.
