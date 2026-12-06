# Ask Dipak: Chat and Mentor modes

The owner's 6 December 19:25 IST direction supersedes the single-home design.
Mentor is the default. The shared segmented control remembers Chat or Mentor per
person and workspace in local preferences; private drafts stay in session storage.
Both modes use the existing private conversation history and answer transport.
Switching modes never sends a message, starts a new thread or loses the draft.

Chat's home JSX comes directly from the approved v1.102 source `232d903e90`:
centred greeting, mission chip, bilingual starters and floating composer. Mentor
uses those same styles for its starters and fourth composer-focus shortcut. Its
closed learning chip opens the shared sheet for training, roleplay, missions,
resume, challenge, topics, saved lessons/answers, growth and practice formats.
Practice formats start questions through the existing grounded answer path, or
open the approved lesson/mission flow; they are optional. The sample-call card is
explicitly fictional. An accessible actual report keeps its existing report link.

Both modes retain the seven Reply actions, optional follow-ups and one-tap home,
repeated-tab home and shared Android/browser Back behavior from #746. Reply actions
use the existing sheet/menu components. Send appears only for a written draft.
No backend, approved content, provider setting, spend policy or after-call timing
flag changes. The existing combined after-call check-in and its admission remain
unchanged. This PR does not certify live AI, microphone accuracy or native keyboard.

## Verification

The serial loopback proof is `scripts/ask-dipak/v3_browser_proof.py`. It runs the
real pure KB planner with synthetic in-memory HTTP responses and no database,
login, provider call or external network. It captures both modes in light/dark at
320, 360, 390, 412, 768 and 1440 px, including reply sheet, learning sheet and
expanded formats, plus short viewport checks. It also checks Save, Back order,
mode persistence after reload and clean no-provider fallback.

The owner evidence pack is `/home/acdev/orch/out/sx-askdipak-v3/`. Its current
STATUS.md, PR-READY.md and JUDGE-LIVE-VS-V3.md identify the final head and results.
Live-source screenshots reconstruct the four pinned chat UI files on the current
fixture/shell for equal-data comparisons; retained v1.102 production shots remain
separately identified. The old UI had no seven-action More sheet, so that pair
compares its answer with the new sheet, rather than inventing an old sheet.

Focused tests cover per-user mode memory, draft privacy, same-thread switching,
fourth-starter focus, all fifteen practice entry points, back/resume races,
one-growth-read behavior and every Reply action. Normal CI remains the release
gate. No merge, deployment or Play upload is part of this worker's handoff.
