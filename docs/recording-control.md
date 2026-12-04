# P0-3: recording choice in the after-call sheet

The native scanner accepts a file only when call time and measured duration fit within 15%; it keeps multiple plausible files local. Native PR authorityclosers/sales-xray-apps#46 adds 12-hour Wi-Fi fallback, durable decline and a local metadata channel for the web sheet. Platform issue #707 supplies the sheet controls. Driver merge/deployment and teardown phone/server acceptance remain required.

`WrapUpFrame` accepts the exact `NativeCall` being answered. Its recording card remains above both outcome steps, shows the recording duration, and offers **Don't upload** only for one known compatible waiting job with native `canCancel`. The page sends only job ID and account identity through the origin-restricted native bridge. It never reads or uploads audio to decline. A positive native acknowledgement confirms durable cancellation. A false reply reports that stopping failed; a missing/malformed/failed acknowledgement allows retry without claiming success. The saved wrap-up omits the control.

Ambiguous files require an explicit manual attachment after the outcome is saved. The existing lead recording picker supplies that choice; the card does not guess. Multiple nearby jobs or unknown/zero call length cannot select an upload job. This is deliberately conservative for repeated calls to the same lead.

`autoCaptureLocalStates(identity)` reads only persisted queue metadata for the configured tenant/person, without network requests or the scan executor. It returns no file source, filename, audio, or phone number. `autoCaptureDecline(id, identity)` uses the durable waiting-to-cancelled transition, so even a concurrent worker must observe it before uploading. Uploads still require a fresh authenticated lead book, consent and all existing server gates. No Play recording, foreground-service, install permission, migration, dependency, or workflow changes.

Web responses are discarded after an account change, including switching away and back before a reply. Component state resets for each session/call; stale read/decline results cannot confirm another call's cancellation. Failed refreshes retain a known local control. Browsers show no native controls. Older apps that do not implement the local method get an unavailable message and retain the native notification Undo.

## Integration

The lead sheet passes `after?.heard` into `WrapUpFrame.call`, so both app-pinned calls and fresh phone call-history events show the card while their outcome is answered. Manual/browser wrap-ups have no native call to control. A focused integration test mounts the real lead sheet, receives the native call, finds the duration and decline control inside its wrap-up dialog, and verifies decline adds no server request.

PR #706 originally owned lead-sheet.tsx. Its merge at main 8ed7e14b released the file; this branch integrated that main and then applied the call binding. The external one-line patch remains historical evidence and must not be reapplied. No other open PR owns the integrated paths.

Only the native queue may automatically read/upload dialler files. A native status of off or unavailable leaves the manual picker available; the web must never fall back to standing-consent upload of a phone file, because that would bypass durable decline, native network policy and retry identity. Company-number recordings keep their existing server-backed automatic path. A regression mounts the real LeadCard with standing consent enabled and checks zero phone-file reads for native status on, off and unavailable.

## Validation

Focused web tests cover matched duration, native-only decline, acknowledged/too-late/failed/double actions, persisted cancellation, upload states, ambiguity/manual guidance, wrong/repeated calls, offline refresh, old apps, stale responses, session/account boundaries, and the wrap-up frame across both steps/Saved. Native instrumentation covers local metadata privacy/scope, ambiguity expiry/supersession and decline followed by zero mocked uploads. Repository CI is the Android execution authority; no local JDK/SDK.

Real phones must prove back-to-back different-length calls, ring-only rejection, duration and Don't upload with staging server absence after reopen, explicit manual choice, and the Wi-Fi fallback cap. Component tests and mocked emulator counts do not establish phone/server acceptance.
