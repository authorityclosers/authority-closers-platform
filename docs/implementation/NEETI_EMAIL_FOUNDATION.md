# Lead email foundation — issue #718

Source: NEETI-EXTRA owner brief, 4 December 2026; parity F-246..F-252.
This is an **inactive implementation checkpoint**, not a completed email feature
or a release candidate. No route, worker or UI imports/registers the new package.

`lead_desk/email/content.py` bounds subjects, recipients, attachments and variable
expansion, sanitizes rich text, removes remote images/styles/active content, and
produces stable MIME bytes and message identity for a frozen sending time.
Lead variables are text, never HTML or URLs. The supported attachment extensions
must agree with the declared allowed MIME type. This is not malware scanning;
the existing upload scanner must still approve attachments before dispatch.

`providers.py` implements Outlook/Graph first and Gmail second, with PKCE URL
construction, token exchange/refresh, granted-scope validation, provider-derived
mailbox identity and MIME send. Credentials use the existing
`AC_LEAD_DESK_TOKEN_KEY` and AES-GCM bound to tenant, connecting person, provider
and token purpose. Credentials and message content are excluded from relevant
DTO representations. Provider errors never include response text or credentials.

Sending has no automatic retries. A lost response, unexpected success response,
HTTP 408 or server failure is unconfirmed delivery and must be reconciled before
another send. Graph's 202 means acceptance for processing, not delivery. Gmail's
actual response supplies its message/thread identifiers. Resend uses an immutable
tenant/send idempotency key, a separate `mail.salesxray.in` identity and one
recipient per send, with one-click unsubscribe headers and a visible footer. The
existing approved-template-only transactional adapter is unchanged.

`threading.py` matches provider-authenticated replies only through known sent
message references, original recipient and the exact tenant/mailbox. Subject or
conversation similarity cannot attach a reply to a lead. Ambiguity refuses a
match. This does not authenticate a public webhook or persist deduplication.

Before exposing any entry point, finish all of the following in the same slice:

- Transactional, expiring, single-use OAuth state bound to the active user,
  tenant, sign-in session and provider; persist the verifier encrypted. A signed
  or random state string alone does not provide replay prevention.
- Authorized callback, token rotation and disconnect/revocation flow; no secret
  may appear in the browser, audit payload or error. The planned callback URLs
  are not registered API routes in this checkpoint.
- Durable outbox state committed before external effects, quota/reservation and
  concurrency fencing, recovered/ambiguous-delivery handling, safe retries, and
  active membership/lead ownership/consent/suppression rechecks at execution.
  Reuse Lead Desk outreach guard/touch history, bulk jobs and the existing worker.
- Provider reply synchronization, verified callbacks, tenant/message dedupe,
  original-message lineage, append-only status history, and permitted inbox/
  lead history views. A send receipt alone is not proof of delivery or reply.
- Append-only template versions, previews and safe restoration; welcome and
  bulk automation with frozen audiences, cancellation and per-recipient logs.
- Authenticated settings, honest “being set up” state, lead composer/history,
  templates and campaign UI on desktop/phone, with accessible error/recovery
  states. Staging must restrict every outbound recipient to fictional test data.
- DB/HTTP/worker negative/concurrency tests, unchanged CI and screenshot gate,
  staging test video and real-phone proof. Do not create PR-READY from unit mocks.

Configuration read by these foundation adapters:

| Purpose | Names |
|---|---|
| Outlook app | `AC_EMAIL_MICROSOFT_CLIENT_ID`, `AC_EMAIL_MICROSOFT_CLIENT_SECRET` |
| Gmail app | `AC_EMAIL_GOOGLE_CLIENT_ID`, `AC_EMAIL_GOOGLE_CLIENT_SECRET`, `AC_EMAIL_GOOGLE_REVIEWED=1` after restricted-scope review |
| Existing encryption key | `AC_LEAD_DESK_TOKEN_KEY` (do not rotate an existing key for this feature) |
| Existing Resend account | `AC_RESEND_API_KEY` |
| Separate marketing identity | `AC_EMAIL_BULK_FROM`, `AC_EMAIL_BULK_DOMAIN_VERIFIED=1` only after verification |

Primary API constraints were checked against the
[Graph send contract](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0),
[Gmail send API](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send),
[Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes),
[Resend send API](https://resend.com/docs/api-reference/emails/send-email) and
[Resend idempotency window](https://resend.com/docs/dashboard/emails/idempotency-keys)
on 4 December 2026. Resend's 24-hour provider window must not become an unbounded
retry guarantee in the eventual durable dispatcher.
