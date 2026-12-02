# Ask Dipak chat foundation — issue #680

Source: worker SPEC (3 Dec 2026), complete Ask Dipak 2.1 rulebook (§34 supersedes
prior direction), supplied clickable interaction reference and ten KB DOCX files.
Base: main `c7f34bba2b7721073c6323830bdc302ec5e1f9c5`.

This checkpoint implements private conversations and the price-coaching chat
journey. It is a draft, not a release candidate for the complete SPEC slice.
Remaining scope follows the driver’s latest 22:49Z slice order below, plus driver review,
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
that output root. The driver approved the 14 newer Mindset revisions for canonical adoption
in the later slice 3; no canonical changes belong in this PR. A five-lesson offline translation sample failed meaning checks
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

## Catalogue language continuation

The separate chat asset now covers all 150 IDs × EN/HI/MR/Hinglish, adding the
137 missing entries without changing the previous 13. Each entry contains only
the translated title, Quick Answer and better-thinking line plus its source
hash. Hindi Quick Answers and better-thinking lines retain the approved text.
Existing full lessons, missions, Next Questions IDs and MCQ answer keys are
unchanged. The 14 newer Mindset source revisions are approved for later canonical slice 3;
translations are pinned to the currently bundled lessons, not those proposals.

Translations were authored from the source's meaning, including its conditions
on consent, evidence, estimates, approvals, prices and guarantees. These chat
adaptations use concise wording; examples are illustrative, not new company
claims. This is an engineering meaning check, not Dipak or independent native
speaker approval. The API continues to return `translation_reviewed=false`.
The rejected offline sample was not reused.

Catalogue checks exercise all 600 exact titles in Auto and explicit mode (1,200
routes), all 1,800 Next Questions edges, language continuity, suppression of
answered IDs, explicit-picker override, forged-choice rejection and stale-source
fallback for all 600 entries. They exposed a language switch on valid Marathi or
Roman Hindi suggestion taps; trusted choices now inherit the last answer's
language, while free text and the picker can still switch it. A source-pinned
translated title resolves directly even when the general recognizer is unsure.

The continuation's focused Ask Dipak unit + chat backup suite passes 83 tests;
Ruff, formatting, focused mypy and the application import check also pass.

This continuation's checks and source integrity receipt are retained under
`/home/acdev/orch/out/ask-dipak-chat/translation-*`. The earlier browser evidence
still belongs to its recorded source pin; this continuation does not certify a
new browser-ready head, real phones or the full SPEC scope.

Process: driver 2 December 18:05 UTC amendment, explicitly extended by this worker
brief: one `task/sales-xray/680-ask-dipak-chat` branch, no `ac_task.py start`,
unchanged single-track and required checks. No messages/notices, real account/key
changes, merge, staging deployment or production release performed.


## Driver slice 1 browser continuation

The driver’s 2 December 22:49Z order keeps all 150 completed translations in
slice 1, superseding the earlier 13-entry boundary. They remain source-hash
pinned and labelled translated, not reviewed by Dipak. Translation slice 2 is
therefore complete inside this PR. The 14 revised Mindset lessons remain
canonical slice 3; report-grounded chat remains slice 4.

The branch is rebased onto main d811eaef5 (#679). The checked-in proof now opens
the production `/ask-dipak` route. Each of the 24 price journeys clicks the real
mobile Leads tab (or desktop Work sidebar), renders `/leads`, and returns to the
same transcript and unsent draft. Desktop returns with browser Back because its
shipped sidebar groups Coaching under Results. Neither navigation is replaced
with an internal Ask Dipak view.

Six additional viewport/theme journeys open PB03 directly from the chat answer,
load its canonical practice screen, save its bookmark and mark its mission, then
open Missions from the chat menu. A ticked mission can be made active there;
Back from both screens restores the transcript and draft. The proof retains
reduced-motion, 420px short-viewport/composer clearance, history and changed
suggestion checks. No layout, global navigation, test gate or baseline changes.

All chat, lesson, bookmark and mission requests use the real API and disposable
migrated PostgreSQL. Browser identity, empty Leads and empty recent-report list
responses are fictional; other non-Ask-Dipak API calls are refused and nonlocal
browser requests are blocked. Report-grounded chat and real-device speech/keyboard
behaviour are outside this proof.

Receipts and screenshots: `/home/acdev/orch/out/ask-dipak-chat/browser-expanded/`.
`acceptance.json` records the 24 language journeys; `entry-points.json` records
the six lesson/mission journeys; `source.json` pins the exact tested commit and
proof-script SHA-256. Success receipts are cleared before a rerun, so a failure
cannot retain an earlier success claim. The output-root log retains the result.
All required GitHub checks must pass on the eventual ready head; this browser
proof alone does not mark the draft PR ready.


## CSS tokens and registry continuation

The chat now uses existing Sales Xray text-size/line-height and shadow tokens.
No raw-colour/type-scale baseline or test gate changed. The model registry's
explicit migrated-table expectation includes the new private conversation table.
All 12 registry tests and the three raw-colour/type-scale guard tests pass.
Ruff, format and diff checks pass. All 150 translations remain unchanged.

A fresh expanded browser run must certify the committed source after these CSS
changes. Its source.json and acceptance/entry-points receipts in the output root
are authoritative; earlier screenshots alone do not certify this continuation.
Unchanged required GitHub checks must pass on the final head before readiness.
