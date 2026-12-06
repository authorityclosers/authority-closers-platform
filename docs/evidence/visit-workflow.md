# Visit workflow (P1-3 / A4)

A seller can finish or cancel a visit with a reason/outcome, record buyer feedback,
choose a permitted next stage, and keep a next follow-up. Cancelled visits offer an
optional buyer draft after the save. Calendar and sharing opens a private calendar
export, a Google Calendar link, and a WhatsApp draft with time, place and directions.
No messages are sent by the application in this workflow.

The lead sheet's existing MeetingCard is extended in place; its parent is unchanged.
There is no migration. Structured reason/outcome data and readable notes use existing
meeting events, preserving the audit trail. Legacy completion commands can omit the
outcome; the new UI requires it. Explicit cancellation commands now require a reason.
Other requires feedback. Normal configured stage permissions and idempotency apply.

Home adds new leads, completed in-person visits and bookings for this month, last
month, seven days or thirty days. Bookings are distinct leads moved to Won in the
period, excluding import/merge/template bookkeeping and undone answers. Counts follow
existing seller visibility and sandbox/test-lead policy. Calendar month boundaries
follow the existing India reporting zone. A WhatsApp read/reply rate is not inferred.

## Validation

- Focused frontend suite covers reasons, required completion fields, calendar links,
  buyer drafts, late-save navigation, the existing stage sheet and Home integration.
- Calendar unit tests cover UTC start/end, stable UID/revision, text escaping, UTF-8
  75-octet folding, Google query parameters, and month/year timezone boundaries.
- Real PostgreSQL HTTP tests cover cancellation validation/history, completion stage
  permissions, retries, multiple visits, private calendar access and counted outcomes.
  These need a disposable database and run in normal CI; local unit checks are not
  represented as PostgreSQL evidence.
- TypeScript, touched-file ESLint, Ruff, Python types and HTTP import are checked.

## Visual review

`/review-fixture/visits` is development-only. It renders the actual MeetingCard and
VisitMetricsCard using fictional browser responses. Run a loopback development server
on port 18217, then `node scripts/visits/browser-proof.mjs <output-directory>`.
The script blocks external requests and substitutes private API fixture responses.
It captures 390 light/dark, 360 light and 1440 light, each overlay, Other's required
feedback, late/empty/loading states, and the result of Back. It also checks page
errors and horizontal overflow. It never opens a provider link or sends a message.

Server-specific dependency symlinks, temporary Next configuration and caches are not
part of the change. Screenshot files and final CI receipts are handed off separately
under `/home/acdev/orch/out/sx-crm-parity/`.

## Release acceptance

PC orch owns review, merge, staging and release. After staging, verify booking,
rescheduling, cancellation, completion, follow-up and tile refresh with real data.
The installed phone must open Calendar and WhatsApp correctly and close overlays
one at a time with hardware/gesture Back. The browser fixture does not certify native
handoff, keyboard behavior, provider delivery or production rollout.
