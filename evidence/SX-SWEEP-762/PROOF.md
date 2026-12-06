# Calls library failure recovery

Issue #762. Base main 50e28453. UI lane, independent from #761: no helper/source overlap. Hold for v1.107.0 production; never merge from this worker.

The Calls library previously kept ready status after a later page or warm refresh failed, hiding the failure and sometimes leaving Loading older calls visible indefinitely. A rejected read now keeps all retained rows, ends the loading claim, and provides a corner Try again or Sign in action. Retrying keeps the rows visible while it reads. Aborted reads cannot raise a late notice.

43 focused tests pass across report-library.test.tsx and report-rows.test.ts, serial under nice/ionice. Added real-page regressions cover second-page failure with preserved rows, no loading claim after rejection, corner retry with rows retained while pending, successful recovery, expired-session warm refresh, and cancelled late failure. Receipt: /home/acdev/orch/out/sx-sweep/LIBRARY-TESTS.txt.

No pagination cap, filtering, sorting, save semantics, API, styling, dependency or schema change. The existing 2,000-call cap and a fetch that never settles still need a separate bounded pagination design. This repair handles rejected requests; no speculative transport policy or paid AI was changed. No production sign-in/write, send, merge or deployment.

Exact-head remote CI and pr-check are recorded in external SWEEP.md. No visual pass is claimed for an uncaptured state; this change retains the existing list and notice components.

## Review follow-up — 6 December

REVIEW-763.md asks for changed-state visual proof, not a further policy/logic repair. The new development-only /review-fixture/report-library route renders the actual ReportLibrary, full AcquisitionShell and root NoticeCenter under a fictional workspace provider. Its injected reader reports four retained rows, rejects a later page and resolves all six after the real retry action starts another read. A fixture-only event releases that pending fake reader. No submission API, write, real identity or paid operation is used. Empty, initial failure and loading variants use the same loader. The production default reader and identity-keyed remount remain unchanged.

The source-owned runner helper records retained-row failure/footer, folded notice, retry pending, recovery, initial failure, empty and loading at 390/360/1440 light/dark. It exercises the real standard folded pill (open, then Try again) and asserts four rows remain pending and six arrive after recovery. Route guards deny all live API traffic; no local build/browser is used. Screenshot/rubric results are pending the same-head runner artifact.

43 focused library/row tests pass locally in serial under nice/ionice; typecheck/lint/pr-check and exact-head CI receipts are retained externally. Hold for v1.107.0 production and UI review; no merge/deploy from this worker.

The first 1cf61dc5 runner capture failed and is retained. An independent fixture integration assertion reproduced the real library canonicalising its preview URL to /analysis/calls, which lets the root AppSession classify fictional data as a live route. A fixture-only layout-effect fence preserves the development route while applying the real list's query updates, and restores history on unmount. Production navigation is unchanged. A StrictMode real-loader/NoticeCenter test proves isolated URL, four retained rows during retry, six on recovery, and no API reads. Full runner logs/artifacts remain authoritative for the original capture failure; no live product defect is claimed from the harness issue.

The completed first runner log identifies the actual stopping assertion: all eight 390-light UI states had captured, then the proof incorrectly counted the full shell's 17 blocked preload/summary submission requests as calls by the injected library reader. The guard aborted every API attempt; none reached a service. The corrected assertion uses the real library list's include_kind/include_saved query signature, while retaining all blocked shell attempts separately. No API is allowed by the route guard. Frame captures now use the actual viewport (with separate top/footer shots), avoiding full-page stitching of sticky navigation. First-run screenshots and full log remain under visual-1cf61dc5 and WB-763-FIRST-VISUAL-LOG.txt; they are not claimed as the completed set.
