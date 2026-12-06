# Call CSV and report read recovery

Tracked issue: #759. Base: 50e28453c6b6e21b18a8dac67fb8584e6d6aa5bc. Hold for v1.107.0 production; never merge from this worker.

Changing report dates used to leave old rows and CSV export active while the new read was pending or failed. CSV also escaped quotes without neutralizing formulas. The Results hub turned read failures into normal empty-state copy.

The repair binds call data/export to its requested range, ignores cancelled answers, reuses csvRows, and preserves report categories independently. Failed categories show recovery copy and a corner notice with Try again; expired sessions offer Sign in. GET readers have a 15-second deadline and one transient retry. Auth, permission, validation and rate-limit failures are not automatically retried. No writes or paid AI operations are retried.

63 focused tests pass in five files, serial under nice -n 19 ionice -c3. Coverage includes selected-range CSV filename/blob, formula/control/full-width/CRLF escaping, stale loading/error, late answers, partial success/recovery, 401/403, role changes, deadlines, abort and timer cleanup. No full local build or suite. Exact receipt: /home/acdev/orch/out/sx-sweep/FIX-TESTS.txt.

Review fixtures (fictional, development only): /review-fixture/reports?failed=1; /review-fixture/reports?calls=1 plus failed=1, loading=1 or quiet=1. Calls fixture injects a local reader and never contacts an API. Screenshot/rubric results require the actual remote artifact; no visual pass is claimed before capture. Runner screenshots showed a pre-existing sideways phone table and cramped date fields. A local calls-report stylesheet now shows seller totals as phone rows and stacks dates below 600 px; the desktop day table remains. Shared leads.module.css is untouched (owned by #754). Retry actions remain visible on folded notice pills. Updated exact-head screenshots are required before any visual pass.

Main Application validation green: run 47658231980. Pre-implementation open PR file lists do not overlap #754–#757. pr-check and exact-head CI are recorded in the external SWEEP.md as they complete.

Production investigation remains read-only. Worker logs contain no lines, so absence of failures cannot be inferred. Known account sessions expired, but old-host requests cannot be attributed to people from available logs. Short-call report holds are intentional policy. This patch does not claim to fix a pre-boot HTTP/2 connection failure or prove a physical Android journey.

## Review follow-up — 6 December

Addressed both P3 items in REVIEW-761.md on the same task branch. Results fixtures now run the actual useReportsData hook with fictional injected readers and the actual NoticeCenter. The calls category fails both bounded attempts, and succeeds when the user taps Try again. A focused StrictMode integration test clicks the folded notice and verifies successful facts, notice removal and no network reads.

Calls now has seller-row outlines using the same 20/16 px token line boxes, padding and gaps as ready rows. A persistent phone results container reserves one 64 px row initially; later reads use the last successful active-seller count, without keeping stale names or totals visible. The desktop 140 px loading outline remains. Unknown initial seller counts and wrapped long rows cannot be predicted; the matched one-seller phone captures are the bounded layout proof.

64 focused tests pass across six files; application typecheck and pr-check pass locally. Local runs are serial under nice/ionice as the worker brief requests. Runner proof helper capture-recovery.mjs exercises before/folded/after recovery and matched loading/ready at 390/360/1440 light/dark against an isolated fixture server. Source/request adaptation and exact remote outcomes are retained externally; no production or staging deployment is implied. Full UI and v1.107.0 production holds remain pending.

The fixture uses the root layout's real NoticeCenter, without mounting a second host. The isolated DOM test supplies that root host explicitly. The first review CI request at e8c692ea was cancelled before visual execution after finding the duplicate host in the inherited fixture; its receipts are historical.

Full Application validation at 93b6f489 found a type-scale guard failure in the new raw line-height declarations. Calls rows now use the existing --sx-leading-20/16 tokens, with matching 64 px minimum phone outlines. No token, guard or baseline was changed. The 93b6f489 actual recovery and geometry assertions passed but its old screenshots are not claimed as final-head proof.

Artifact inspection found the old panel-height selector returned null (the kit labels its section by id, not aria-label). Row heights were measured correctly and the inspected loading/ready phone panels match visually, but null subtraction cannot certify container geometry. The proof now selects the kit's data-panel and requires positive panel/row measurements before comparing them. Final-head artifacts must carry those numbers.
