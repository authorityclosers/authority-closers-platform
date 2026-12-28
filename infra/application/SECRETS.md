# Application secret contract

Application deployments read Infisical path `/application` from the `staging`
or `prod` environment. The VPS machine identity injects values only into the
short-lived `docker compose` process; no rendered environment file is written
to disk.

## Required per environment

| Secret                          | Constraint                                                                  |
| ------------------------------- | --------------------------------------------------------------------------- |
| `AC_POSTGRES_OWNER_PASSWORD`    | independent random database bootstrap credential                            |
| `AC_DB_MIGRATOR_PASSWORD`       | independent random migration-role credential                                |
| `AC_DB_RUNTIME_PASSWORD`        | independent random runtime-role credential                                  |
| `AC_DB_BACKUP_PASSWORD`         | independent random read-only backup credential                              |
| `AC_DATABASE_URL`               | `postgresql+psycopg://ac_runtime:<runtime-password>@postgres/ac_platform`   |
| `AC_DATABASE_MIGRATOR_URL`      | `postgresql+psycopg://ac_migrator:<migrator-password>@postgres/ac_platform` |
| `AC_SESSION_TOKEN_PEPPER`       | independent random value of at least 32 bytes                               |
| `AC_OAUTH_TRANSACTION_SECRET`   | independent random value of at least 32 bytes                               |
| `AC_EMAIL_CHALLENGE_SECRET`     | independent random value of at least 32 bytes                               |
| `AC_GOOGLE_OAUTH_CLIENT_ID`     | Google web client ID ending in `.apps.googleusercontent.com`                |
| `AC_GOOGLE_OAUTH_CLIENT_SECRET` | non-empty secret for that exact Google web client                           |
| `AC_PUBLIC_LEARNER_TENANT_ID`   | exact active tenant UUID selected for public/self-directed learner access   |
| `AC_OPERATIONS_TENANT_ID`       | exact existing control-tenant UUID required before side effects release     |

The four database passwords must be distinct. The three identity secrets must
also be mutually distinct. The two SQLAlchemy URLs must be
constructed from the matching role passwords and must never use the owner or
backup role.

Google OAuth is mandatory for every activated staging and production release.
The installer clears ambient OAuth credentials, loads the Infisical values,
and rejects a missing, empty, whitespace-only, or partial pair before image
loading or any Compose command. This preflight reports variable names only,
never values. Compose, settings validation, and application composition retain
independent required-pair checks. The Google web client must contain the exact
same-surface callback URLs listed in the application release contract.
This preflight proves configuration presence only; credential rotation and a
real Google login/callback remain deployment-time operational evidence.

## Provider activation profiles

The reviewed staging and production profiles select `AC_EMAIL_PROVIDER=resend`
and `AC_EXTERNAL_SIDE_EFFECTS_HOLD=false`. Production activation is a separate
immutable release after the held bootstrap release; it requires verified active
operations/public-learner tenant references and independently reviewed prod
`/application` provider facts. The production `AC_RESEND_API_KEY` and reviewed
`AC_RESEND_FROM` must be present as one pair, with the sender domain verified.
No sender or key is embedded in source. Enabling Resend requires both provider
names; the legacy unprefixed `RESEND_API_KEY` is not read.
Compose injects the selector, key, and sender into the worker only. The API and
migrator do not receive these variables or the mail credential; their provider
configuration remains at the application default `fake`. This process-level
least-privilege boundary applies even though Infisical supplies the values to
the short-lived Compose invocation.
The activation record must prove the sender domain, consent version, bounded
invitation volume, delivery/complaint monitoring, and a live verification plus
recovery journey without printing the key or recipient address.

Changing the source profile does not reconcile the durable recovery generation
or authorize a backlog of sends. The worker also requires persisted recovery
state `READY`; held work must use the existing audited recovery path. Verify the
production queue and approved initial delivery scope before releasing the worker.

`AC_LEARNER_CONSENT_VERSION` is release-owned configuration: the installer clears
ambient and injected values before applying the release profiles. Production
registration therefore requires the exact approved consent version in its
reviewed profile contract; adding it only to Infisical is insufficient. The profiles carry `ac-learner-terms-privacy-2026-10-18-v2`
(wording change recorded in
`docs/evidence/20261018_AUTHORITY_CLOSERS_ACCOUNT_CONSENT_V2.md`).

`AC_PUBLIC_LEARNER_TENANT_ID` is not authority by itself. It points to the
canonical active tenant whose persisted membership rows remain the authorization
source of truth. Keep it in the environment-scoped secret/config store so a
staging identifier cannot be reused accidentally in production.

`AC_OPERATIONS_TENANT_ID` is also a reference, not authority. A first, empty
environment may omit it only while `AC_EXTERNAL_SIDE_EFFECTS_HOLD=true`. That
held bootstrap phase keeps the worker unavailable and makes every tenantless
retry/recovery operation fail closed. Before the hold is released, select an
exact existing active control tenant in Infisical; deployment validation then
requires it. The selected actor must be an owner of that exact tenant and hold
the separate global retry/recovery permissions. Actions and idempotency markers
remain attributable in the control tenant's append-only audit chain.

Release SHA, image IDs, registry digests, URLs, Compose project names, state
paths, and edge aliases are non-secret reviewed release metadata. They belong
in the Git archive or workflow artifact, not Infisical.

Do not copy production database or identity secrets into staging. Rotation is
create-new, update Infisical, prove a candidate deployment, then revoke-old;
never overwrite a working recovery path before the replacement is verified.

## Billing R0 names reservation (AUT-579)

This reserves names only; it does not create or read secrets or enable billing.
Each row is a separate `/application` mapping in Infisical `dev`, `staging`, and
`prod`; production credentials must never supply either other environment.

| Plan name                 | Runtime name read by `Settings`                      | Reservation                                 |
| ------------------------- | ---------------------------------------------------- | ------------------------------------------- |
| `RAZORPAY_KEY_ID`         | `AC_RAZORPAY_KEY_ID`                                 | dev/staging TEST; prod awaits S7            |
| `RAZORPAY_KEY_SECRET`     | `AC_RAZORPAY_KEY_SECRET`                             | same environment's matching key pair        |
| `RAZORPAY_WEBHOOK_SECRET` | `AC_RAZORPAY_WEBHOOK_SECRET`                         | separate webhook credential per environment |
| `CASHFREE_CLIENT_ID`      | not implemented; reserve `AC_CASHFREE_CLIENT_ID`     | S3 only, not injected                       |
| `CASHFREE_CLIENT_SECRET`  | not implemented; reserve `AC_CASHFREE_CLIENT_SECRET` | S3 only, not injected                       |

The canonical Razorpay store names are the runtime names above: settings uses
`env_prefix="AC_"`, with no unprefixed aliases. Existing application Compose does
not forward these fields; R1 must consume reviewed deployment wiring, not assume
Infisical presence reaches a container. Check names and availability only.
`AC_TRIAL_POLICY=v2` in the plan maps to release configuration
`AC_SALES_XRAY_TRIAL_POLICY=v2`, paired with
`AC_SALES_XRAY_TRIAL_POLICY_SWITCH_AT`; the shorthand is not a settings alias.
See [the ingress and rollout packet](BILLING_INGRESS.md) for the fixed proposed
UTC instant, production hold, release checks and rollback boundary.

## Sales Xray sign-in with Facebook and Apple (optional)

The API reads these from the same Infisical `/application` path (dev:
`/sales-xray-dev`). Each provider shows on the Sales Xray sign-in screen only
once all its settings exist and are valid; missing or malformed values keep it
off and never stop the API. No release requires them. Compose forwards them to
the API only.

| Secret                           | Constraint                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `AC_FACEBOOK_LOGIN_APP_ID`       | numeric App ID of that environment's "Sales Xray Sign-in" app (production the parent, staging and dev test apps)               |
| `AC_FACEBOOK_LOGIN_APP_SECRET`   | that same app's App Secret; redirect URI `<Sales Xray URL>/v1/auth/facebook/callback`                                          |
| `AC_FACEBOOK_LOGIN_CLIENT_TOKEN` | that same app's Client token (Settings → Advanced → Security); the Android app uses it to sign in with Facebook inside the app |
| `AC_APPLE_SIGN_IN_SERVICE_ID`    | the Sign in with Apple Services ID; return URL `<Sales Xray URL>/v1/auth/apple/callback`                                       |
| `AC_APPLE_SIGN_IN_TEAM_ID`       | the 10-character Apple Team ID                                                                                                 |
| `AC_APPLE_SIGN_IN_KEY_ID`        | the 10-character ID of the Sign in with Apple key                                                                              |
| `AC_APPLE_SIGN_IN_PRIVATE_KEY`   | that key's `.p8` file: PEM, PEM with `\n`, or base64 of the file                                                               |

`AC_FACEBOOK_LOGIN_GRAPH_VERSION` is optional and not secret (default `v23.0`).
Never copy a production value into staging or dev. On hosts behind Cloudflare
Access (dev, staging), `POST /v1/auth/apple/callback` needs an Access bypass:
Apple posts it cross-site. Setup: `docs/product/identity/facebook-login-app.md`
and `docs/product/identity/apple-sign-in.md`.

## Sales Xray Sign in with Pulse and the Pulse org link (optional)

The API reads these from the same Infisical `/application` path (dev:
`/sales-xray-dev`). "Sign in with Pulse" on the sign-in screen stays hidden
until the issuer, client ID and client secret all exist; "Connect your Pulse org"
under Organisation → Connections also needs a sealing key. No release requires
them. Compose forwards them to the API only. Contract:
`docs/architecture/pulse-identity-contract.md`.

| Secret                   | Constraint                                                                                                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AC_PULSE_ISSUER`        | that environment's Pulse address, no trailing slash (production `https://app.vitalsos.ai`, the Vitals OS app, also the default when unset there); not secret                                           |
| `AC_PULSE_CLIENT_ID`     | the client ID of that environment's Sales Xray app on Pulse (Settings → Developer apps); redirect URIs `<Sales Xray URL>/v1/auth/pulse/callback` and `<Sales Xray URL>/v1/integrations/pulse/callback` |
| `AC_PULSE_CLIENT_SECRET` | that app's client secret                                                                                                                                                                               |
| `AC_PULSE_SEAL_KEY`      | independent 32-byte url-safe base64 key that seals stored Pulse tokens and webhook secrets; without it the API falls back to `AC_INTEGRATIONS_SEAL_KEY`                                                |

Each environment has its own Pulse app and its own values; never copy a
production value into staging or dev. Changing `AC_PULSE_SEAL_KEY` means every
linked organisation must connect Pulse again.

## Sales Xray CRM lead sources (optional)

The API reads these from the same Infisical `/application` path. The Meta Lead
Ads connector stays off (the CRM shows "Coming soon") until all five exist, and
no release requires them. Compose forwards them to the API only, not to the
worker or the migrator.

| Secret                         | Constraint                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------- |
| `AC_META_APP_ID`               | that environment's Meta app: production the parent app, staging its own test app |
| `AC_META_APP_SECRET`           | the App Secret of that same app                                                  |
| `AC_META_LOGIN_CONFIG_ID`      | the Facebook Login for Business configuration ID in that app                     |
| `AC_META_WEBHOOK_VERIFY_TOKEN` | independent random value, entered once in that app's lead webhook subscription   |
| `AC_LEAD_DESK_TOKEN_KEY`       | independent 32-byte url-safe base64 key that seals stored Page tokens            |

Each environment has its own Meta app and its own values; never copy a
production value into staging or dev. Changing `AC_LEAD_DESK_TOKEN_KEY` means
every connected Page must connect again. `POST /v1/lead-desk/meta/webhook`
accepts only requests signed with that app's App Secret (`X-Hub-Signature-256`).

## Sales Xray CRM Google Ads lead forms (optional)

The API reads these from the same Infisical `/application` path for "Continue
with Google" on the CRM's Sources tab. The connector stays off (the CRM shows
"Coming soon") until the client ID and secret exist alongside `AC_LEAD_DESK_TOKEN_KEY`, which
also seals each account's Google refresh token and webhook key. No release
requires them. Compose forwards them to the API only.

Google retired developer tokens on 9 Sep 2026. The access level (Test, Explorer,
Basic, Standard) now belongs to the Google Cloud project that owns the OAuth
client, so `AC_GOOGLE_ADS_DEVELOPER_TOKEN` is optional, and the API sends it only
while it is set.

| Secret                          | Constraint                                                                                                                         |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `AC_GOOGLE_ADS_CLIENT_ID`       | that environment's OAuth web client in GCP project ac-sales-xray-ads; redirect URI `<Sales Xray URL>/v1/lead-desk/google/callback` |
| `AC_GOOGLE_ADS_CLIENT_SECRET`   | that client's secret                                                                                                               |
| `AC_GOOGLE_ADS_DEVELOPER_TOKEN` | optional, retired by Google; the project's own level (Explorer or above) is what reaches live Ads accounts                         |

`AC_GOOGLE_ADS_API_VERSION` is optional and not secret (default `v25`). Each
environment has its own OAuth client; never copy a production value into
staging or dev. A Google Ads lead form posts to
`/v1/lead-desk/capture/{source}/google-ads` with the key Sales Xray wrote into it.

## Sales Xray Google Sheets and Drive (optional)

Settings → Connected apps → Google uses the same OAuth client as Google Ads, with the
`drive.file` scope only (the files a person picks and the ones Sales X-Ray makes; see
`docs/product/lead-desk/google-sheets-drive.md`). Connecting works once the Google Ads
client ID and secret exist. Import from a Google Sheet also needs Google's file picker,
which reads these two from the same Infisical `/application` path. Compose forwards them
to the API only, and the API hands them to the owner's or admin's browser for the
picker, so neither is secret in the usual sense; keep them per environment anyway.

| Setting                    | Constraint                                                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `AC_GOOGLE_PICKER_API_KEY` | a browser API key in GCP project ac-sales-xray-ads, restricted to the Sales Xray web address and the Picker API |
| `AC_GOOGLE_PROJECT_NUMBER` | that project's number (digits), Google's "app ID" for the picker                                                |

## Sales Xray CRM WhatsApp (optional)

The API reads these from the same Infisical `/application` path for each
organisation's own WhatsApp number in Settings → Integrations (Meta's Embedded
Signup, the separate "Sales Xray Messaging" Meta app; see
`docs/product/lead-desk/whatsapp-app.md`). The channel stays off (Settings shows
nothing) until the first four exist alongside `AC_LEAD_DESK_TOKEN_KEY`, which also
seals each number's business token and PIN. No release requires them. Compose
forwards them to the API only. Customers' messages are billed by Meta to the
customer's own WhatsApp account.

| Secret                             | Constraint                                                                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `AC_WHATSAPP_APP_ID`               | that environment's WhatsApp app: production the parent app, staging and dev their own test apps                                          |
| `AC_WHATSAPP_APP_SECRET`           | the App Secret of that same app; it also signs the webhook (`X-Hub-Signature-256`)                                                       |
| `AC_WHATSAPP_CONFIG_ID`            | that app's Facebook Login for Business configuration for Embedded Signup; redirect URI `<Sales Xray URL>/v1/lead-desk/whatsapp/callback` |
| `AC_WHATSAPP_WEBHOOK_VERIFY_TOKEN` | independent random value, entered once in that app's WhatsApp webhook (`<Sales Xray URL>/v1/lead-desk/whatsapp/webhook`)                 |

`AC_WHATSAPP_GRAPH_VERSION` is optional and not secret (default: the Meta
leads connector's version). Each environment has its own app and values; never
copy a production value into staging or dev. On dev and staging the webhook path
needs a Cloudflare Access bypass, like the Meta leads webhook.

`AC_WHATSAPP_SIGNUP_OPEN` is optional and not secret: `all` lets every company
connect its own WhatsApp number in Settings, a comma-separated list of workspace ids
only those. Left out, the page explains it and offers to do it together.

Compose sets `AC_WHATSAPP_DISPATCH_POLICY_ON` to `1` for the API in every profile.
A connected number starts paused until a workspace admin saves a mode that allows
sends. The emergency stop file still takes precedence. The policy flag is a fixed
Compose setting and requires no Infisical entry.

Messenger and Instagram conversations (Settings → Integrations → Messenger &
Instagram) use the same app: its App ID, App Secret and verify token above, plus
`AC_MESSAGING_LOGIN_CONFIG_ID`, that app's Facebook Login for Business
configuration for Pages and Instagram accounts (redirect URI
`<Sales Xray URL>/v1/lead-desk/messaging/callback`; webhook
`<Sales Xray URL>/v1/lead-desk/messaging/webhook` for the Page and Instagram
objects). They stay off until it exists; WhatsApp's own configuration isn't needed
for them. See `docs/product/lead-desk/instagram-messenger-app.md`.

## Sales Xray CRM push alerts (optional)

The API reads these from the same Infisical `/application` path to send Lead Desk
alerts to the Sales Xray Android app through Firebase Cloud Messaging. Alerts stay
off until all four exist; no release requires them. Compose forwards them to the
API only.

| Secret                   | Constraint                                                          |
| ------------------------ | ------------------------------------------------------------------- |
| `AC_FCM_SERVICE_ACCOUNT` | that environment's Firebase service-account key (JSON), never shown |
| `AC_FCM_APP_ID`          | the Android app's Firebase app ID                                   |
| `AC_FCM_API_KEY`         | the Android app's Firebase client API key                           |
| `AC_FCM_SENDER_ID`       | the Firebase project's sender ID                                    |

Each environment keeps its own values; never copy a production value into staging
or dev.

### The same alerts on an iPhone (optional, off)

Straight through Apple's push service (`lead_desk/apns.py`). Off until the switch is
`true`, the three key settings exist, the devices table takes an iPhone (a migration) and
the `h2` package is installed (Apple speaks HTTP/2 only). Compose forwards them to the API
only.

| Setting               | Constraint                                                               |
| --------------------- | ------------------------------------------------------------------------ |
| `AC_APNS_ENABLED`     | `true` turns it on; anything else is off                                 |
| `AC_APNS_TEAM_ID`     | the Apple developer team's ID                                            |
| `AC_APNS_KEY_ID`      | the push key's ID                                                        |
| `AC_APNS_PRIVATE_KEY` | the push key (`.p8`), as text or base64, never shown                     |
| `AC_APNS_TOPIC`       | the app's bundle ID; empty means the App Store app                       |
| `AC_APNS_SANDBOX`     | `true` only for an app built from Xcode; TestFlight and the store: empty |
