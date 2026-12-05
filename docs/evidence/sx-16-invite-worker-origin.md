# Invitation email origin (SX-16)

The invitation resolver already prefers `settings.sales_xray_app_url`, but the
release Compose file passed `AC_SALES_XRAY_APP_URL` only to the API. The ordinary
outbox worker, which renders and sends invitation mail, fell back to
`AC_PUBLIC_APP_URL`. On production that is the learner site, which does not
serve `/organisation/invites`.

Pass the same profile-owned Sales X-Ray origin to the mail worker. The reviewed
production profile supplies `https://app.salesxray.in`; staging supplies its own
app host. No hard-coded production fallback or cross-environment link is added.
The existing `/organisation/invites?invite_id=...` route requires the invited
verified email and explicit acceptance; link and authorization semantics stay
with the existing resolver.

Regression coverage checks worker wiring and renders invitations for both app
hosts while keeping the learner URL different. The public production invitation
page returned HTTP 200 on 5 December 2026. No invitation email was sent during
verification. Existing emails still contain their original URLs; this change
applies when the worker next renders mail after the normal release.

The old-host audit also found ownership notices and provider link/unlink notices
using the same setting/fallback. The worker setting repairs those links too.
Learner authentication/recovery links and explicit compatibility host allowlists
remain separate product contracts. No deployed configuration was edited.
