# Ask Dipak H1v2

Issue #690 implements the owner's 3 Dec 09:01Z pick, “1 · ChatGPT-calm”. The exact source is `/home/acdev/orch/out/ask-dipak-ux/PICKED-H1v2/H1v2-{1..5}-light.html/.png`, plus dark frames 1 and 4 and that folder's README. Earlier R2a/R3 image directions are void. There is no available authorized Pro design-chat artifact; the picked local HTML/PNGs supply the design.

The existing private chat API, stored lesson wording/IDs, translations, budgets and provider routing are unchanged. Chat home replaces its workspace header with the existing brand mark and two actions. History is a native modal drawer (search, resume, rename/delete, saved lessons, missions, library and privacy); `/ask-dipak?view=history` remains directly reachable. Escape, focus trapping and focus restoration use the browser's dialog implementation. Drawer actions wait for initial transcript restoration, so starting a new chat cannot race a delayed saved-thread read; a delayed-load regression covers it. Other Ask Dipak screens retain their existing header. The chat header retains `env(safe-area-inset-top)` in normal and short viewports; browser proof overrides the real CSS environment to47px and checks both header actions remain below it.

Answers use neutral user bubbles, plain mentor text, teal source/quick-answer/better-thinking labels and hairline next-question rows. Canonical text is split only on the server's existing language-specific better-thinking delimiter. Copy writes the original stored text. A hidden, aria-hidden layout copy reserves the reply's space during reveal so Show full reply stays clickable; it is not exposed as visible text or a second answer. Reduced motion still shows the full answer immediately. The latest user turn anchors at the top of the scroll area; older turns remain readable.

The compact composer keeps the language picker, actual browser microphone, Stop/Cancel, editable transcription and Send. It never adds a live voice conversation or synthetic Listen control. The notice anchor and save-before-activation mission code remain in place. Home's legacy library, challenge and introduction remain available in the drawer.

## Intentional differences from the concept

- The app retains its current five navigation labels, icons and shell, and uses the brand asset's current geometry.
- Type maps to Sales X-Ray's existing Jakarta/Noto family and rem-based scale. Canvas and user fill are aliases in the shared token system; module CSS adds no raw colours or off-scale type. Teal is the existing official #07746B token, with its existing dark counterpart.
- Browser captures contain no fabricated OS status bar/home indicator. Installed-device chrome belongs to the OS/native shell.
- Replies, diagnosis options, lesson IDs, translations, counts and history are real harness-owned data. The concept's shortened lesson 42 text, fictional person and sample thread list are not substituted. Longer canonical replies require scrolling to the later actions/questions.
- The header shows AI mentor; the full identity is on home, in the drawer and in the header's accessible name/tooltip. Conversations carry source labels and translated/not-reviewed labels.
- The composer has one working dictation control and the language override instead of a nonfunctional voice-mode/attachment button. Speech remains edit-before-send.
- Library/challenge/account privacy functions stay reachable in the drawer; no fabricated profile/footer is used.

## Verification

The unchanged web suite and guards run with `pnpm --filter @ac/sales-xray-web test`; TypeScript and ESLint cover the app. New tests cover direct history navigation, modal search/draft preservation, calendar-day grouping and exact stored-text copying. Existing lesson/mission/library tests remain; the old intro-toggle selector is narrowed to exclude the new history trigger.

`scripts/ask-dipak/chat_browser_proof.py` retains all 24 language/size/theme and six canonical lesson/bookmark/mission journeys, including delayed first-time save → focus ordering. It also captures all five H1v2 states in every viewport/theme, tests native drawer focus/Escape and the direct history route. Each viewport's empty-home setup removes only disposable harness conversations through the real private API; no canonical state is rewritten. Read-only API proxy requests allow connection-reset retries; mutations are never retried by the observer.

`scripts/ask-dipak/notice_browser_proof.py --voice` adds explicit fictional speech-contract fixtures to the existing 12 notice journeys: all four recognition languages, short-screen listening, Cancel restores draft, transcription stays editable and no automatic write. This proves browser contracts/geometry, not device recognition. Actual device microphone/OS keyboard/download remain unverified.

Final receipts and picked-frame comparisons belong under `/home/acdev/orch/out/ask-dipak-chat/h1v2-match/`. Initial failures stay in separately named historical directories. PR-READY is written only after current browser proof and all required CI checks pass. The driver reviews/merges; staging → v1.102.0 → both signed bundles follows that merge. No self-merge or notices.
