# Ask Dipak v3 implementation evidence

Issue: #745. Base: `d13ef6b568` (mentor rules #743 included).

The home follows Dipak's supplied 2.1 reference in Sales X-Ray colours. Three
starters lead into a separate chat; the fourth row is a real text/mic/Send
composer. One closed learning drop-down contains the existing lesson, mission,
history, saved and growth destinations. The header, repeated tab and shared Back
stack return chat home while preserving the draft and thread.

Every answer has Listen, Save, Pin mission and the seven requested More actions.
Listen uses browser speech only after a tap and identifies that voice honestly.
Save stores the exact answer and provenance in the existing private conversation
JSON. Pin saves the approved lesson's mission before setting focus, with the
existing server cap. More detail, Test me and Open related sample lesson open the
existing full lesson and its MCQ; Explain simply, dialogue and practice continue
the thread. End for now returns home. A/B/C follow-ups remain optional.

Specific short questions now request adaptation through the existing provider hub
and spend admission, including payment delays and budget timing, rather than
losing buyer facts behind a keyword match. Exact
and close generic matches still use approved text. Generated answers use
`Dipak (AI) · Sample guidance`. A missing route cleanly uses the approved fallback.
No provider settings, keys, budget, activation or canonical KB text changed.

The Home queue uses a horizontal filter strip, wrapped text and a reserved mobile
Call gutter. Keyboard and restored selections reveal the chosen filter by
scrolling only its strip, without moving the surrounding Home page. A regression
covers restoring a filter after the queue finishes loading.

## Verification

- Four screenshot/review rounds, including independent read-only visual reviews.
  The final round has 100 captures at 320/360/390/412/768/1440 in light and dark,
  zero measured page/text overflow and zero page errors. It includes answer/sheet
  ends and a short viewport. Earlier rounds exposed and fixed stacked composer
  controls and a late-resume navigation race.
- Browser journeys cover More Back → chat Back → home, header home, repeated tab,
  a late resume, and Save without generating a new answer. Screens use the real
  UI and pure KB planner with synthetic in-memory API responses; they do not
  establish authentication, DB persistence, spend admission or a live AI route.
- Six separate queue captures at 320/390/1440 in both themes have zero measured
  overflow and pass keyboard filter selection. The assumed floating-control
  geometry is 56px at a 16px inset, leaving a measured 17px gap. The actual native
  floating control is not present in this web fixture.
- Focused frontend tests cover home/chat restoration, draft, navigation races,
  all More actions, mission save/focus order, durable Save and browser voice.
  Routing/prompt tests cover exact/close answers and specific English/Hindi/Marathi
  questions. Real PostgreSQL tests extend origin/person isolation, exact answer
  saving, idempotence and recovery without another dispatch; normal CI must run
  them because no disposable local PostgreSQL is available.

## Evidence and limits

Owner evidence is on ac at `/home/acdev/orch/out/sx-askdipak-v3/`: `STATUS.md`,
`PR-READY.md`, review reports and `shots/`. Final images begin `round4-`; the
matrix is `shots/round4-overflow.json`. Before images are the unmodified home
opening/loading state, not a performance comparison. `owner-queue-before.jpg`
is the supplied issue image. `reference-390.png` is the supplied HTML prototype.

Reproduce the synthetic UI matrix with
`scripts/ask-dipak/v3_browser_proof.py --help` against an isolated loopback Next
server. The script refuses non-loopback URLs and blocks external requests.
The text probe excludes hidden/screen-reader-only text; visible row ends were
also reviewed in screenshots. No screenshot was edited.

The last-call starter retains the existing authorized report link when a report
is available; otherwise B asks about discovery. This change does not add mentor
access to call recordings/reports. No synthetic call or learning progress is
presented as the user's own data.

Physical Android Back/gestures, OS keyboard, microphone permissions and speech,
the actual native floating control, installed staging and live-provider behavior
remain release checks. Native MainActivity already routes Back through
`WebView.goBack()`; no native source change was required. Existing completed-JSON
answer reveal remains; this is not a new streaming protocol.

PC orch must review the PR, merge after normal CI, install staging, run the normal
gate and release web/signed phone bundles. No merge, deployment, provider
activation or Play upload was performed by this worker.

## PR #746 review corrections

Saved answers now uses a dedicated private `/conversations/saved` read. The
server filters for saved assistant messages before the 100-result limit, so an
answer saved in an older thread is available immediately without changing the
thread's timestamp. The UI refreshes this list after Save and history mutations.
A PostgreSQL regression creates 101 newer threads, saves the older answer,
checks private access, and verifies that Unsave removes it from this list.

The chat parent reads growth once and shares active missions with every answer
control. Pin checks freshness on a user tap and shares the returned focus state.
A 100-answer resumed conversation regression verifies one growth read and all
100 pinned states. No reply control reads growth on mount.

Practice mode is stored in assistant message metadata, including fallback and
pending recovery answers. Its follow-ups request grounded provider adaptation
even for lesson keywords or exact titles, retain the original practice lesson,
and explicitly ask for one fictional buyer turn. Explicitly ending practice
clears the state; exact approved titles outside practice remain stored-first.
The PostgreSQL regression resumes the persisted chat, sends “I can offer a
discount”, checks provider history/grounding, verifies retry idempotence, then
ends practice and checks ordinary KB routing. Providers in these tests are fakes.

Local review checks: all 368 Ask Dipak frontend and 46 routing/prompt tests, frontend
types, touched ESLint/Ruff, backend mypy and HTTP import. New real PostgreSQL
cases require normal CI; no disposable PostgreSQL is available on this worker.
These are behavior/data changes; the existing four-round visual evidence
predates the review corrections and does not certify database/provider behavior.

The compiled reconnect browser fixture also treats `/conversations/saved` as a
list read, separately from its two pending-answer polls. Normal CI caught this
mock contract mismatch on the first review head. Its exact retry, two-poll and
no-duplicate-answer assertions are retained; no gate was weakened.

The full frontend gate also exposed an incomplete optional growth response in an
existing lesson-view fixture. A missing active list now leaves the mission count
unknown instead of crashing chat during render. A new chat regression checks
this path; all 19 Ask Dipak frontend test files (368 tests) pass locally.
