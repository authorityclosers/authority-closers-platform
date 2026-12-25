# App compatibility switches

`GET /v1/app/config` is public and contains no personal data. Responses cache for
60 seconds. Web refreshes once a minute and on window focus. Settings take effect
on API restart through the normal release/config process; never edit production
by hand. Defaults block no version and switch no features off.

Settings (all prefixed `AC_`):

- `APP_MIN_ANDROID_VERSION`, `APP_MIN_IOS_VERSION`, `APP_MIN_DESKTOP_VERSION`
- `APP_RECOMMENDED_ANDROID_VERSION`, `APP_RECOMMENDED_IOS_VERSION`, `APP_RECOMMENDED_DESKTOP_VERSION`
- `APP_FEATURES_OFF`: comma-separated registered keys, currently `press_feedback` (tap feedback and its keyboard focus helper) and `desktop_calm` (the new Sales X-Ray desktop layout: off here keeps every workspace and viewer on the classic desktop; per workspace it is the admin action `org.set_desktop_ui`, per viewer the `?ui=calm|classic|auto` cookie).
- `APP_UPDATE_MESSAGE`: optional plain text, at most 280 characters.

Versions are three numeric parts, e.g. `1.10.2`, no leading zeroes, suffixes or
prefixes; each part is at most six digits. Default is `0.0.0`. Invalid versions
fall back individually to `0.0.0`. Unknown feature keys invalidate the whole off
list; it falls back to empty. Invalid messages are omitted. Warnings name settings
only. Config fetch/validation failure leaves the app usable.

Raise the recommended Android version first. Raise the minimum only after that
build has been live on Play for **at least three days**, rollout is complete for
all affected users, and the operator has verified installation and the update
link. Keep minimum at or below recommended. The existing download-link app uses
a different signing key: confirm affected users can move to Play before blocking
it. Roll back a mistaken minimum to `0.0.0` through the normal configuration path.

The web client recognises `SalesXrayApp/<major.minor.patch>` in the installed
app's user agent, on Android and iPhone. Browsers are unaffected.

- **Required** covers the app and cannot be dismissed.
- **Recommended** covers nothing. It is said once per version in a small pop-up at a
  quiet moment, and stays on Settings, App updates, with the store's button. Set it
  only once that version is live in that store: it is the only way the pages know of
  it. Android and iPhone have a value each. `0.0.0` says nothing.
- Managers see how many of their team's Android phones run an older app than the
  recommended one on Settings, Sellers' phones. The download-link app (`0.x`) and a
  phone not heard from in 14 days are left out.

An app that lists `openStoreUpdate` in its `webShell` answer opens Google Play's own
update window; an older one opens the Play listing, an iPhone the App Store page.

The pop-up after an update and the What's new list read `app/updates/news.ts`, newest
first. A release text says `What's new: <title>` for an entry there, or `What's new:
nothing to see`; a test fails when it says neither, or when the newest entry is older
than 14 days.

API changes only add: keep old fields, routes and meanings working for installed
clients. This guard is a user-experience switch, not authorization and not a reason
to break the API. A feature off-switch applies only where `useFeatureEnabled` (or
`FeatureGate`) is wired; register and test each new key at both ends before use.
Do not switch on a provider or bypass consent through this config.
