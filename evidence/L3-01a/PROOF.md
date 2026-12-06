# L3-01a proof: built-in lead policy contract

Scope: a pure policy/action/projection contract, split before authenticated
HTTP/export/UI wiring because those files are actively owned. Base main:
`8e8528f5ac1502ef5def34f707868eddb82a5d08`.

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
