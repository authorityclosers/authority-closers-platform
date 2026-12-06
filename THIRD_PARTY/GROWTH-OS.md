# Growth OS code used in Sales X-Ray

The owner recorded on 6 December 2026 that Growth OS is NayaGrowth Pvt Ltd's
own code, licensed to AC. The signed licence formalises that decision. Only
the owner-approved, read-only snapshot at commit `67bc5d1c` is used below.
No other outside product's code is included.

## L3-02a: dormant reveal core

- `packages/python/ac_platform/lead_desk/reveal_sessions.py` ←
  `services/api/src/services/workspace-access/privacy-controls.ts` @`67bc5d1c`,
  `buildPiiRevealSession` and `isPiiRevealSessionActive` (lines 38–62).
  Ported reason normalisation, a default 15-minute lease and strict expiry.
  SX adds a hard 1–15-minute bound, reason/field allowlists, tenant/person/login/
  lead/field scope, fresh canonical account checks, a required server permission
  adapter, explicit detail-only use, early revoke and value-free receipts.
- `packages/python/ac_platform/lead_desk/reveal_models.py` and draft
  `evidence/L3-02a/schema/20261206_0175_lead_reveal.py` ←
  `services/api/prisma/schema.prisma` @`67bc5d1c`, `PiiRevealSession`
  (lines 4109–4124). Replaced project/user IDs with SX's actual tenant/person/
  session/lead IDs and scoped foreign keys; added exact field and append-only
  receipt tables, retaining history rather than cascading deletion. The draft
  migration is intentionally outside Alembic's live versions directory.
- `tests/unit/lead_desk/test_reveal_sessions.py` ←
  `services/api/src/services/workspace-access/privacy-controls.test.ts`
  @`67bc5d1c`, “creates time-bound PII reveal sessions” (lines 10–28).
  Ported the fixed 10:00/10:15 lease with 10:14 allowed and 10:16 denied.
  Additional SX tests cover exact expiry, hard bounds, revocation, account
  changes, scope mismatch, permission loss, forbidden purposes and failed audit.

The export-job helper/test and classification map were read but not ported in
this change. This core has no live route, UI, schema activation or PII read.
