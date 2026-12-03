# Ask Dipak notification / composer clearance

Issue684 follows the driver’s 3 December05:22Z continuation after Ask Dipak chat
v1.100.0. Public staging phone screenshots showed the lead notice covering the
composer until dismissal. A salesperson must be able to type and send with that
notice still present.

The chat composer now explicitly participates in the existing notice center’s
bar avoidance. This covers its flex layout without changing it to a fixed bar.
The stack stays above a visible composer with overlapping horizontal bounds,
even when input focus scrolls the composer away from the stack’s original place.
Composer resize and visual viewport resize/scroll trigger placement. The fitted
chat frame uses composer avoidance instead of page-end notice padding, preventing
a padding/resize/focus-scroll cycle while typing. Removing the
composer releases the reserved placement; other destinations retain their
existing bar detection. Notifications retain their actions and explicit dismissal.

Validation:
-37 focused tests pass, including static/flex composer geometry, focus movement,
 visual viewport changes, retained notice and release on leaving chat.
-The complete local web suite passes723 files /6107 tests. Its existing3-file /
 8-test conditional corpus/browser-layout skips are unchanged; no test or gate
 was disabled.
-TypeScript, focused ESLint, Ruff/format and diff checks pass.
-`scripts/ask-dipak/notice_browser_proof.py` exercises12 fictional browser cases:
 360×740,390×844,1440×1000 ×light/dark ×normal/reduced motion. It leaves the real
 notification UI present while focusing/editing the draft, opens the notification,
 checks stable placement over six consecutive samples after focus plus Send/input
 hit targets, resizes phone viewports to420px, grows the composer
 without a viewport resize, then uses the actual Dismiss control. No typing action
 sends a message or acknowledges the notification. Every API response is fictional;
 no account, database or provider is used. Nonlocal requests are blocked.

Evidence: `/home/acdev/orch/out/ask-dipak-chat/notification-browser/` and adjacent
notification logs. Initial failed browser runs are retained; they drove the
focus-scroll correction. Only final source-pinned acceptance counts for readiness.
The test viewport is not an actual OS keyboard or real-device microphone check.
No baseline, dependency, release gate or production deployment is changed here.

Delivery authority: the 2 December amendment used for SX-DOMAIN-SWAP, applied by
the ASK-DIPAK-CHAT driver brief: issue first, one sales-xray branch from green main,
no ac_task.py start, unchanged single-track/required checks, driver review/merge.
