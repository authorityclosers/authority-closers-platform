# Sales Xray apps: where the code lives

Since 17 Oct 2026 the app code lives in the public repo https://github.com/authorityclosers/sales-xray-apps (owner's go: "public, no secrets or signing keys in it"). It holds:

- `apps/phone`: Android and iPhone (Capacitor 8).
- `apps/chrome`: the Chrome extension.
- `apps/desktop`: Mac and Windows (Tauri 2).

The repo also has their GitHub build workflows. It is the only copy of that code. The old Android and Chrome projects and their workflows were removed from this repo after v0.50.0 (#483).

These stay here, because they are the web side the apps talk to:

- `apps/sales-xray-web/app/leads/native-phone.ts`: the `SXPhone` channel between the page and the Android app.
- `apps/sales-xray-web/app/leads/phone-app.tsx`: the Phone app dialog and Google Play link.

## Getting the apps

The Android button and QR code on `/apps`, the link in Settings and the phone dialog all use the same Google Play destination in `apps/play.ts`. Existing installations continue to work. Settings shows a one-time reminder to people who installed directly. Keep the current installation until Google Play is available to the user and all pending updates and recordings have been sent.

Computer installation, Chrome information and the iPhone App Store entry remain separate.
