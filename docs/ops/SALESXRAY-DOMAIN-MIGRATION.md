# Sales X-Ray canonical domain

App: https://app.salesxray.in. Marketing: https://salesxray.in.
Staging: https://app-staging.salesxray.in (public DNS is an admin action).

Legacy GET/HEAD app pages return 301 with the original path and query to a
constant destination, except installed clients with a `SalesXrayApp/` user agent.
Their page navigations and RSC fetches stay proxied on the old host, preserving
the WebView session and native bridge. All other methods remain proxied. `/v1` (including GET),
`/.well-known/*`, `/connect`, `/auth`, `/_next/*` and `/sx.js` remain proxied
for installed clients, in-flight provider callbacks, signed manifests and
existing integration issuers. Never use request/forwarded host in the redirect
location. Never redirect webhook writes or replace a host-bound signed manifest.

Sessions use Secure, HttpOnly, Path=/, SameSite=Lax, host-only `__Host-` cookies.
An old browser session requires one clean sign-in on the new host. Do not copy
cookies into links or set a cross-domain Domain attribute. Keep exact old OAuth
redirect URIs while clients and in-flight state retire. New sign-ins on the new
host use its exact redirect URI. An API-host sign-in goes to the app.

## Administrative actions

- Cloudflare: add `app-staging` as a proxied CNAME in the existing salesxray.in
  zone, targeting the existing staging tunnel. Add its published hostname to
  the existing localhost:8080 ingress, preserving Host and all other ingress
  entries. Until then validate the new staging Host through the existing edge;
  require `X-Authority-Closers-Route: sales-xray-staging`, never a generic 200.
- Google and other configured OAuth providers: add each new origin and exact
  same-path callback before removing any old registration. Read-only consent
  redirect checks cannot certify a real account's completed sign-in.
- Native signing: `apps/sales-xray-web/app/native-associations.json` contains
  public identifiers only. Populate `androidSha256CertFingerprints` with the
  Play App Signing SHA-256 certificate fingerprint (colon-separated uppercase
  hex), and `appleAppId` with the actual ten-character Apple Team ID plus
  `.com.authorityclosers.salesxray`. These are intentionally unset until verified
  through the existing store authority; no invented/upload-only identities.
  Both well-known JSON documents are served on the new production host without
  authentication or redirects. Empty associations grant no app any rights.
  Review and release the metadata change, enable the existing Apple identifier's
  Associated Domains capability/profile, then verify links on real signed builds.
- Store listing: website https://salesxray.in; privacy
  https://app.salesxray.in/privacy; support https://app.salesxray.in/contact;
  install help https://app.salesxray.in/apps. Prepare listing edits for the admin;
  never publish them as part of a native build.

## Verification and retirement

Run the real Caddy acceptance in `tests/infra/test_sales_xray_account_edge.py`,
auth/cookie tests in `tests/unit/http/test_sales_xray_auth.py`, and
`scripts/ops/salesxray-domain-check.py`. Release smoke targets the new app and
checks the legacy 301 including query. Until public staging DNS exists, pass
`--sales-xray-edge http://127.0.0.1:8080` to the staging smoke only. It uses
the exact target Host and keeps every status/location assertion; the receipt
records the Host-header transport. Production always uses public HTTPS. Keep all release gates unchanged.
Canary runs inside the API; smoke separately verifies the public app address.

Remove the `SalesXrayApp/` page-redirect exclusion only after a Play/App Store
build with `server.url = https://app.salesxray.in` is live and edge logs show no
old-host `SalesXrayApp/` page traffic for 14 days. A source change or internal
build alone does not satisfy this condition.

Retire each legacy provider callback only after its console registration moves,
signed/challenge deliveries pass, in-flight state expires and legacy traffic
ceases. Retire native API and signed-bundle compatibility only after installed
build adoption and queued upload completion. Customer website snippets require
customer migration; keep existing scripts and intake routes until verified.

Do not run outbound notices or provider messages for acceptance. The worker
brief forbids messaging. Installed ac-ship notice hooks require a supported
quiet path before use; its merged-main/no-op behavior also needs checking before
shipping an already-reviewed lane commit. Do not create a release PR from
unrelated workbench changes to work around that behavior.
