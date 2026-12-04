# Lead desk P0-1: durable lead calls

Android pins a UUID, workspace/person and lead before opening the dialer. The browser uses that UUID as its call command; native `phone-log` rows carry the same `app_call_id` and `lead_id`. Either arrival order creates one event. The lead lock precedes the idempotency read, including concurrent retries. A fresh phone book is matched locally on every replay. `X-Auto-Capture-Identity` rejects an account switch during a native request.

Unrecognised/missing OEM history is `not_confirmed`, never inferred from time away or an OEM duration without an answer classification. The lead and after-call question say Not confirmed. An explicit pick uses POST `/v1/lead-desk/leads/{lead}/calls/{event}/confirmation`; only that call's seller may pick. Phone readings and picks append history markers; the original call never changes. Measured call-log evidence supersedes a manual answer. A late unknown retry cannot erase either a measured result or a manual pick. Ring seconds are nullable and are explicitly an observed elapsed-minus-talk estimate, never an OEM-provided ringing measurement; recovery after death/reboot must leave them unknown.

The phone retains each pending question separately from its server receipt. The shell consumes the scoped native queue in order after reopen, including calls older than the legacy freshness limit. Saving one question acknowledges exactly its pin. The Phones section returns automatic confirmation percentage for 30 days (automatically confirmed / calls with reported confirmation metadata), plus manual and not-confirmed counts. Legacy calls without this metadata are excluded from this diagnostic denominator.

Phone-log responses include `tracked_ids`, containing the exact native UUIDs accepted by the server. A legacy batch without native pins receives an empty list. Late measured evidence preserves a zero-second unanswered call in the lead's event view. Unknown durations remain unknown. The existing `test_calls_the_phone_logged_by_itself_reach_their_leads` regression checks the complete legacy response and its zero-duration, privacy and deduplication behaviour.

Validation: `tests/database/test_lead_call_tracking_postgresql.py` covers native-first/browser-first, concurrent retries, stored ringing, OEM uncertainty/manual pick, immutable original history, lead-number rejection and late provider duration. Unit rules cover evidence precedence and strict metadata bounds. Web tests cover durable queue replay after a day offline. Android draft: authorityclosers/sales-xray-apps#45, with TrackedCallRulesTest and the existing pending/cursor/device tests. No migration, workflow, lockfile or Play permission change.

Release order: platform review/merge and staging first; build a staging APK pinned to that exact deployed platform SHA, then all seven P0-1 scenarios on OnePlus, Redmi and Samsung. CI compilation and local PostgreSQL proof do not replace the phone bench. The worker cannot merge/release. No staging or real-phone pass is claimed here.

The recorded driver amendment (2 Dec 18:05 UTC; restated in SX-PARITY-ANDROID.md) authorizes this one sx-report branch from current main without ac_task.py start because historical branches make its BUSY report stale. Every unchanged PR gate remains required. Pro research chat/artifacts are unavailable in this server session; this bounded integration uses the supplied parity brief and atlas, source review and executable regression tests.

## BUG-P0-1-007: provider start versus intent time

Measured phone evidence retains `started_at` from the matched call-log row. Read
projections use it for call rows, lead history, activity and the call Touches time.
The original event timestamp/data and delivery ledger remain immutable. Missing
or invalid provider time keeps the existing audit time; unconfirmed/manual rows
cannot move it. Provider ownership and native dial-window checks remain in force.
The phone computes ringing from provider DATE to a live observed end minus talk,
never from the tap or from reopening the app.

The APK 214 regression covers a 21-second pre-dial pause followed by 25 seconds
ringing, idempotent replay, every projected call surface and unchanged raw audit.
`test_measured_provider_start_replaces_tap_only_in_the_projection` also checks
stale missing-log/different-provider evidence and malformed/naive timestamps.
