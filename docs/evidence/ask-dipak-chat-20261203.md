# Ask Dipak chat foundation — issue #680

Source: worker SPEC (3 Dec 2026), complete Ask Dipak 2.1 rulebook (§34 supersedes
prior direction), supplied clickable interaction reference and ten KB DOCX files.
Base: main `c7f34bba2b7721073c6323830bdc302ec5e1f9c5`.

This checkpoint implements private conversations and the price-coaching chat
journey. It is a draft, not a release candidate for the complete SPEC slice.
Remaining scope is explicit: 137 untranslated lessons, report→chat authorised
context/return entry, broader existing-flow browser coverage, driver review,
staging and real-device approval. Existing lesson/report routes and mission
state are preserved. No canonical words or approved answer keys changed.

Validation:

- 319 Ask Dipak web tests pass, including reveal/reduced motion, changed
  suggestions, draft/history restoration, voice edit/stop/cancel/unsupported.
- 70 focused Python/library/import/coaching/backup tests pass.
- 4 migrated PostgreSQL tests pass: private read/write denial, safe origin,
  concurrent retry/idempotency, stale interaction, no-provider hold-off fallback,
  labelled generated draft saved once, empty-schema down/up rehearsal and forward
  recovery guard after history.
- 24 Chromium journeys: 360×740,390×844 and1440×1000, light/dark, EN/HI/MR/Hinglish.
  Each covers price diagnosis→approved answer→Show full reply→changed suggestions,
  same-thread continuation, draft restoration after browsing away, history resume
  and no horizontal overflow. All six size/theme pairs cover reduced motion;
  four phone pairs also check 420px viewport and composer clearance above nav.
- Source lint, web ESLint, TypeScript and focused Python mypy checks are retained
  with the local receipts. No test/gate disabled or baseline changed.

Screenshots and machine receipts are on the ac server at
`/home/acdev/orch/out/ask-dipak-chat/browser/`. Local test logs, original GAP.md,
KB-DIFF.md, structured source diffs and rejected-translation diagnostics are in
that output root. The 14 Mindset revisions require driver review before canonical
content changes. A five-lesson offline translation sample failed meaning checks
and was rejected; none of that machine output is in the app.

Reproduce the browser proof using a disposable loopback PostgreSQL URL, Next dev
on 127.0.0.1:3186, and:

```sh
PYTHONPATH=packages/python:. python scripts/ask-dipak/chat_browser_proof.py --output /tmp/ask-dipak-proof
```

The proof starts its own disposable API on 127.0.0.1:3187 and serves fictional
identities only. `AC_TEST_DATABASE_URL` must select an explicitly disposable
loopback database. On this host Chromium also needs the already-cached shared
libraries in `/home/acdev/.cache/aut2-libs/root/usr/lib/x86_64-linux-gnu`.
Phone recognition accuracy and actual OS keyboard behaviour remain unverified;
short desktop viewports are not a substitute for DEVICE-OK.

Process: driver 2 December 18:05 UTC amendment, explicitly extended by this worker
brief: one `task/sales-xray/680-ask-dipak-chat` branch, no `ac_task.py start`,
unchanged single-track and required checks. No messages/notices, real account/key
changes, merge, staging deployment or production release performed.
