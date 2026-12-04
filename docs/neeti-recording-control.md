# P0-3: recording choice in the after-call sheet

The native scanner accepts a file only when call time and measured duration fit within 15%; it keeps multiple plausible files local. Native PR authorityclosers/sales-xray-apps#46 adds 12-hour Wi-Fi fallback, durable decline and a local metadata channel for the web sheet. Platform issue #707 supplies the sheet controls. Driver merge/deployment and teardown phone/server acceptance remain required.

`WrapUpFrame` accepts the exact `NativeCall` being answered. Its recording card remains above both outcome steps, shows the recording duration, and offers **Don't upload** only for one known compatible waiting job with native `canCancel`. The page sends only job ID and account identity through the origin-restricted native bridge. It never reads or uploads audio to decline. A positive native acknowledgement confirms durable cancellation. A false reply reports that stopping failed; a missing/malformed/failed acknowledgement allows retry without claiming success. The saved wrap-up omits the control.

Ambiguous files require an explicit manual attachment after the outcome is saved. The existing lead recording picker supplies that choice; the card does not guess. Multiple nearby jobs or unknown/zero call length cannot select an upload job. This is deliberately conservative for repeated calls to the same lead.

`autoCaptureLocalStates(identity)` reads only persisted queue metadata for the configured tenant/person, without network requests or the scan executor. It returns no file source, filename, audio, or phone number. `autoCaptureDecline(id, identity)` uses the durable waiting-to-cancelled transition, so even a concurrent worker must observe it before uploading. Uploads still require a fresh authenticated lead book, consent and all existing server gates. No Play recording, foreground-service, install permission, migration, dependency, or workflow changes.

Web responses are discarded after an account change, including switching away and back before a reply. Component state resets for each session/call; stale read/decline results cannot confirm another call's cancellation. Failed refreshes retain a known local control. Browsers show no native controls. Older apps that do not implement the local method get an unavailable message and retain the native notification Undo.

## Integration ownership hold

At branch creation, open platform PR #706 owns `app/leads/lead-sheet.tsx`. This draft does not touch that file. The one-line call prop binding is prepared outside the repo at `/home/acdev/workers/NEETI-ANDROID/P0-3-lead-sheet-integration.patch`:

```tsx
<WrapUpFrame name={detail.lead.name} call={after?.heard ?? null} ...>
```

Apply it only after #706 releases the file, rerun focused/type checks, then push on this same sx-report branch. Until then the new recording card is component-tested but not reachable in the live lead sheet; this draft is not ready for driver merge or phone acceptance. No second sx-report PR is allowed.

## Validation

Focused web tests cover matched duration, native-only decline, acknowledged/too-late/failed/double actions, persisted cancellation, upload states, ambiguity/manual guidance, wrong/repeated calls, offline refresh, old apps, stale responses, session/account boundaries, and the wrap-up frame across both steps/Saved. Native instrumentation covers local metadata privacy/scope, ambiguity expiry/supersession and decline followed by zero mocked uploads. Repository CI is the Android execution authority; no local JDK/SDK.

Real phones must prove back-to-back different-length calls, ring-only rejection, duration and Don't upload with staging server absence after reopen, explicit manual choice, and the Wi-Fi fallback cap. Component tests and mocked emulator counts do not establish phone/server acceptance.
