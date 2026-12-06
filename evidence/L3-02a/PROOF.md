# L3-02a: dormant reveal model/service/test contract

Base: `8e8528f5ac1502ef5def34f707868eddb82a5d08` (current main on 6 December).
Approved source: Growth OS `67bc5d1c`; actual source/test ports are listed in
`THIRD_PARTY/GROWTH-OS.md`.

Local fixture scope: synthetic, in-memory SQLite with foreign keys enabled;
real canonical Person/Tenant/Membership/Session/Lead tables plus isolated new
core metadata. No providers, routes, PII responses, customer data, containers,
deployment, live migrations or messages. Focused checks run sequentially under
`nice -n 19 ionice -c3`, using the existing venv and `PYTHONPATH=packages/python`.

Initial focused validation: 38 tests passed; Ruff lint/format and repository
strict mypy passed for the two new source modules. The first invocation lacked
the checkout PYTHONPATH and failed import collection; corrected before tests.
Final counts and exact-head CI are saved in the worker evidence directory.

Coverage: approved-source fixed-clock lease case; exact creation/expiry bounds;
invalid durations and reasons; export/AI/list rejection; actor/session/tenant/
lead/field mismatches; canonical suspension/logout/membership/tenant switch/
Bin/test-data changes; missing/revoked permission; unique immediate revoke;
no contact values in persisted receipts; failed receipt leaves no usable lease.

The migration draft is deliberately dormant: #735 owns central registry and
schema tests. Creating real tables without registering them would break existing
schema comparisons. No full B-177/F-273/P3-4 row is closed. Endpoint permission
matrix, PostgreSQL race proof, browser cache discipline, phone screenshots and
staging/release proof remain at the integrated boundary. No screenshots are
fabricated for a core with no screen.
