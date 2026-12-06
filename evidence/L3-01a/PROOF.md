# L3-01a proof: built-in lead policy contract

Scope: a pure policy/action/projection contract, split before authenticated
HTTP/export/UI wiring because those files are actively owned. Base main:
`50e28453c6b6e21b18a8dac67fb8584e6d6aa5bc`.

This contract is not activated. It sends nothing, changes no DB or deployed
role, and does not claim L3-01/B-178/F-262/F-219 complete. No screenshot, endpoint,
staging, provider, phone or production proof is claimed. The complete adapter
acceptance is in `docs/implementation/lead-field-access.md`.

Policy tests use only fictional/synthetic local values. Expected field schemas
and permission decisions are independently enumerated rather than copied from
the implementation's field table. Focused test/lint/typecheck results and exact
PR head/CI links are recorded outside the commit at
`/home/acdev/orch/out/sx-lanes/L3/L3-01a/` to avoid a circular head reference.

Rollback/activation: no live behavior changes; remove/leave unused the policy
import to roll back this contract. Integration must remain off/uninstalled until
its own reviewed endpoint matrix and compatibility checks pass. No migration.


Review repair F1–F4: actor identity UUID validation precedes comparisons and
capability lookup; canonical lead UUIDs and explicit presented IDs are required;
page scope excludes the direct-read history exception. All independent review
regression cases are retained in the focused suite, with additional malformed
identity/action/query/empty-page cases and full field-set/recording denials.
The initial local run found a missing test import (261 passed, 1 failed); it was
corrected before the final checks. Exact final results live in the external
L3-01a review-r2 evidence directory, bound to the published head.
