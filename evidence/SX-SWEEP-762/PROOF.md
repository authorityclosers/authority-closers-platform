# Calls library failure recovery

Issue #762. Base main 50e28453. UI lane, independent from #761: no helper/source overlap. Hold for v1.107.0 production; never merge from this worker.

The Calls library previously kept ready status after a later page or warm refresh failed, hiding the failure and sometimes leaving Loading older calls visible indefinitely. A rejected read now keeps all retained rows, ends the loading claim, and provides a corner Try again or Sign in action. Retrying keeps the rows visible while it reads. Aborted reads cannot raise a late notice.

43 focused tests pass across report-library.test.tsx and report-rows.test.ts, serial under nice/ionice. Added real-page regressions cover second-page failure with preserved rows, no loading claim after rejection, corner retry with rows retained while pending, successful recovery, expired-session warm refresh, and cancelled late failure. Receipt: /home/acdev/orch/out/sx-sweep/LIBRARY-TESTS.txt.

No pagination cap, filtering, sorting, save semantics, API, styling, dependency or schema change. The existing 2,000-call cap and a fetch that never settles still need a separate bounded pagination design. This repair handles rejected requests; no speculative transport policy or paid AI was changed. No production sign-in/write, send, merge or deployment.

Exact-head remote CI and pr-check are recorded in external SWEEP.md. No visual pass is claimed for an uncaptured state; this change retains the existing list and notice components.
