# Lead email — issue #718

Owner brief: SX-PARITY-EXTRA, 4 December 2026; parity F-246..F-252. This slice adds
email settings, a lead composer/history panel, versioned templates, frozen bulk
audiences and an opt-in welcome rule. After PR #714 merged at 004930bc, the new panel mounts after the existing
lead task controls in `lead-sheet.tsx`. Its call brief → Log a call order stays intact.
Outreach/store/contracts paths remain untouched.
The existing mail-app action remains available. The Email row on a lead has its own
explicit entry point and never mistakes opening another app for provider delivery.

## Authorization and persistence

Eight additive tables (migration 0172) hold mailbox credentials, OAuth challenges,
messages, append-only status transitions, template versions, campaigns, unsubscribe
state and webhook dedupe receipts. Mutable message bodies are erasable domain data,
never immutable audit payloads. Lead deletion cascades to email bodies/history;
mailbox credentials remain separately scoped to the connecting workspace/person.
Revision 0172 also extends the versioned backup, restore-proof and restore-drill
row-count contract to all eight email tables. Missing or changed mailbox/message/
transition counts fail recovery validation; prior revision contracts stay intact.

Mailbox OAuth is Outlook first, Gmail second. State is random, hashed, bound to
workspace/person/sign-in session/provider, expires in ten minutes and is consumed
in a committed transaction before exchange. PKCE verifiers and provider tokens
use the existing credential key with AES-GCM purpose/workspace/person binding.
A connection generation fences stale callbacks and pending messages after
reconnect/disconnect. Refresh rotation preserves the old refresh token when a
provider omits a replacement. Disconnect immediately erases local tokens; the
settings UI explains revoking app consent in the provider's account permissions.
Gmail stays in setup state until its restricted-scope review flag is provisioned.

Sales team authorization uses the existing role definitions and current active
membership. Every send resolves its recipient from the permitted lead. The sender
must be the requesting person's connected mailbox. Server code rechecks active
membership, lead visibility, live/suppression state, mailbox generation, recipient
and the existing outreach guard at execution. Campaigns/templates require a
manager who can sell. Authenticated email replies feed the same outreach guard
through a new module, preserving the file boundary with PR #714.

## Durable delivery and recovery

The queue transaction commits before external effects. An execution transaction
holds the tenant, membership, lead, mailbox and campaign fences through the bounded
provider request; a separate immutable lease identifies each attempt. An expired
or interrupted attempt becomes **uncertain**, remains counted toward outreach
limits, and is never automatically resent. A stale worker cannot acknowledge a
recovered attempt. Known provider rejections become failed; ambiguous network,
408/5xx or malformed-success responses become uncertain. A bounded per-workspace
safety ceiling holds after 1,000 accepted/in-progress/uncertain sends per UTC day;
it does not claim a purchased provider quota. Outreach holds are revisited without
another send attempt. Paused campaigns do not starve other queue entries.

Graph 202 and a Gmail/Resend send receipt mean acceptance, not recipient delivery.
The UI says so explicitly. An uncertain mailbox send can be reconciled by an
explicit read of the exact Message-ID, sender and recipient in the authenticated
Sent folder. No match leaves it uncertain; this operation never sends mail.
Resend events use signed immutable send/workspace tags and exact sender/recipient
matching to reconcile a provider effect even after its local acknowledgement was
lost. Only a verified delivered event marks bulk mail delivered. Bounces and
complaints suppress the address and cannot be reversed by a late delivery event.

Inbox reads use fixed provider endpoints, bounded pages, validated cursors and
transactional progress/deduplication. Only replies referencing a known sent
Message-ID, from its recipient, in that exact workspace/mailbox, attach to a lead.
Subjects alone never match. Only headers and a bounded safe text preview are
retained. Inbox content is rendered as text in the UI; outgoing HTML is sanitized,
variables are escaped and remote assets/active content are removed.

## Templates and automation

Each template edit/archive/restore inserts a version. Messages render and freeze
that version and the lead variables when queued. Bulk selection is explicit and
frozen (up to 2,000 leads), with duplicates by recipient rejected. Each recipient
needs an active email opt-in plus a retained actor/evidence consent event; its ID
is snapshotted on the message and consent is checked again at execution. Changing
a payload boolean alone is insufficient. A seller can record consent or a stop
on the lead. Address-wide unsubscribe also applies to future duplicate leads.

The welcome rule uses the same guard, consent reference and outbox. It enrolls
future opted-in leads once, excluding CSV/sheet imports, prior leads and test
records. At most one active/paused welcome rule exists per workspace. Pause,
resume, end, per-status totals and recipient logs are available in Email settings.
GET unsubscribe is informational; POST is the opaque one-click capability, so
link scanners do not unsubscribe people merely by opening a link. Signed Resend
webhooks verify the exact raw body, event ID and timestamp (five-minute tolerance)
and retain only a dedupe receipt, never the provider payload or signature.

The separate Resend marketing transport sends one recipient at a time from
`mail.salesxray.in`, with a visible unsubscribe footer and one-click headers. It
does not change the existing approved-template-only transactional adapter. No
attachment upload UI is exposed: attachments cannot bypass the existing scanner.

## Configuration and operational boundary

| Purpose | Runtime configuration |
|---|---|
| Outlook | `AC_EMAIL_MICROSOFT_CLIENT_ID`, `AC_EMAIL_MICROSOFT_CLIENT_SECRET` |
| Gmail | `AC_EMAIL_GOOGLE_CLIENT_ID`, `AC_EMAIL_GOOGLE_CLIENT_SECRET`, `AC_EMAIL_GOOGLE_REVIEWED=1` after review |
| Existing encryption | `AC_LEAD_DESK_TOKEN_KEY` (do not rotate for this feature) |
| Existing bulk transport | `AC_RESEND_API_KEY` |
| Verified marketing identity | `AC_EMAIL_BULK_FROM`, `AC_EMAIL_BULK_DOMAIN_VERIFIED=1` after verification |
| Signed bulk events | `AC_EMAIL_RESEND_WEBHOOK_SECRET` |
| Additional exact staging QA recipients | `AC_EMAIL_TEST_RECIPIENTS` (comma-separated exact addresses; no wildcard domains) |

Missing account configuration returns a clear setup state. Non-production dispatch
accepts only reserved example domains or exact configured test identities; it
refuses arbitrary customer addresses. Local/test environments do not start the
background loop. The API's existing lifespan runs bounded email passes in other
environments; credentials and content never enter runtime log messages.

The worker did not create apps/accounts/numbers/DNS, enter keys, send real email,
merge, deploy or claim staging/provider/phone proof. The required release
screenshot gate and real-account tests remain the driver's handoff. Billing and
voice are separate subsequent slices; this PR changes neither.

## Evidence and primary contracts

Focused database/HTTP/worker tests exercise replay, concurrency, durable attempts,
execution changes, ambiguous recovery, consent, templates, authenticated reply
lineage, Resend delivery events and welcome dedupe with fictional data and mocked
HTTP. UI tests verify setup truthfulness, error handling and accurate delivery
labels. Local screenshot fixtures are supplemental; they do not replace the
unchanged staging/production screenshot gate.

Primary contracts checked 4 December 2026:
[Graph sending](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0),
[Gmail sending](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send),
[Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes),
[Resend sending](https://resend.com/docs/api-reference/emails/send-email),
[Resend idempotency window](https://resend.com/docs/dashboard/emails/idempotency-keys),
[Resend signature verification](https://resend.com/docs/webhooks/verify-webhooks-requests),
[delivery payload](https://resend.com/docs/webhooks/emails/delivered) and
[Svix signed-content protocol](https://www.svix.com/guides/receiving/receive-webhooks-with-javascript-express/).

## Review activation boundary (PR #735, F4)

Bulk email is explicitly disabled by default. `AC_EMAIL_BULK_ENABLED` must be
exactly `1` for readiness, campaign creation, enrollment, and execution. Removing
it stops existing queued work too. This change does **not** authorize activation.
Keep it absent/off until a subsequent reviewed change implements and proves a
durable shared-account limiter across processes and tenants, request pacing,
operator-configured current-plan quotas, and definite-429 deferral using provider
retry guidance. Ambiguous sends must never retry automatically. The workspace
1,000/day ceiling is only an additional safety ceiling, not a provider allowance.
No automatic plan increase, provider setup, or spend is authorized.

Bulk additionally requires a valid `AC_EMAIL_RESEND_WEBHOOK_SECRET`,
`AC_EMAIL_RESEND_WEBHOOK_EVENTS` including `email.bounced,email.complained`, and
`AC_EMAIL_RESEND_WEBHOOK_SETUP_EVIDENCE` naming the reviewed subscription setup
evidence. These are operator attestations; readiness does not claim account or
DNS verification through a live API. Changes to these settings are outside this
repair. The API-scoped deployment configuration still needs review before any
activation; never place mailbox credentials in the transactional worker.


Operations recovery closure (review R1): `POST /v1/admin/recovery/reconcile`
accepts `email_message_ids` alongside the existing job/outbox selection, at most
100 records combined with no duplicates and a required investigation reason.
Only an authenticated actor in the configured operations tenant with persisted
`recovery_reconcile` and `global_recovery_reconcile` authority can close email
holds. Customer tenants may stay suspended/deleted or without active managers.
Each closure appends an audit event in the operations tenant naming the target
workspace and message; attempt, provider and generation history is retained.
The selected messages become cancelled, never rebound or replayed. Unselected
holds keep global recovery held; closing the last hold permits audited release.
The isolated restore-drill control command supports repeated
`--email-message-id` selections with its existing persisted-owner and explicit
acknowledgement guards. This does not expand its disposable-target restriction.
