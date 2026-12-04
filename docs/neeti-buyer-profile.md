# P1-1 buyer profile foundation

Local implementation checkpoint for issue #712, integrated with main a0da0c13.
This remains an incomplete slice awaiting reviewed call integration, approved
scoring, staging and real-phone proof. It is not release approval.

`lead_desk.buyer_profile` defines BHK choices, whole-INR budget bounds, timeline,
finance, persona, purpose, preferred/current location and occupation. The choices
come from web atlas W-A-192/193 and the 4 Dec device walk. Partial edits validate
the combined result, keep omitted fields, and allow explicit clearing. The exact
Decimal parser accepts lakh/crore notation and open ranges while rejecting
reversed, ambiguous, fractional-rupee and unrelated inputs.

`lead_desk.buyer_capture.from_form` reads recognized questions from existing form
payload shapes, leaves the payload intact and returns source question names.
Invalid/conflicting answers produce field/code diagnostics without echoing the
answer. Blank capture answers never clear an existing profile. A project name is
an unresolved candidate only: F-024 project matching depends on P1-2 F-192.

`call_data.buyer_requirements` defines an explicit real-estate extraction pack.
It is absent from default fast/deep extraction and does not call a provider. The
fixture adapter validates model-shaped results against saved transcript segments,
respects withheld segments, retains copied evidence spans and returns candidates
requiring a person to review. It never writes a lead or assigns a score. The
shared extraction deduplicator now uses the caller-selected type registry, as its
existing public validation API already permits, rather than the global default.

## Profile decisions and API

`lead_desk.buyer_profiles` stores complete validated profile snapshots as new
`edited` rows in the existing lead event ledger. No new table, migration or
mutable cache is introduced. Existing tenant/lead foreign keys, unique command
keys and the ledger's backup/restore row-count contracts cover this history.
The lead row lock serializes concurrent decisions; its revision is the optimistic
write precondition. The current profile is selected by saved lead revision, not
request start time, which can run backwards while requests wait for the lock.

`GET/PATCH /v1/lead-desk/leads/:id/buyer-profile` and
`POST .../buyer-profile/undo` use the normal host, session, tenant, role, safe
origin and query guards. An exact retry requires the same actor, operation,
lead and normalized payload; access is checked again before replay. Writes are
limited to the assigned seller or managers on an active, unmerged lead. Viewers
read only; Finance cannot read this endpoint. Every decision appends an audit
entry with field names and revision rather than buyer values.

Manual edits preserve omitted fields and explicitly clear null/empty choices.
Undo appends the previous snapshot only while the named manual decision remains
the latest profile decision; later profile work wins. Form ingestion fills only
fields never explicitly set or cleared. Original form payloads stay intact;
profile history records source question lineage. Project matching remains
explicitly deferred to P1-2. Invalid capture budgets cannot break normal intake.

The lead detail uses the existing card, sheet, fields, buttons and load-failure
pattern. It shows budget bounds as lakh/crore with whole-rupee accuracy and
supports partial edits, clears and undo. Editors freeze their opening revision,
retain drafts after failures, reuse retry ids for unchanged edits and offer an
explicit close-and-reload action for conflicts. An older read cannot replace a
newer successful save. The local development-only buyer fixture is for recorded
visual checks; every API request is intercepted with fictional data.

## Source boundary

P1-1 brief and matrix rows F-024/F-033/F-115/F-126/F-179/F-180/F-181/F-182,
web-A buyer profile/qualification modal and queue/settings descriptions, and web-B
form mapping/test-result descriptions were inspected. The atlas supplies the
profile choices and default hot threshold 60; it supplies no scoring weights or
formula. The repository's AC-SVAL report and source-evidence records were read,
but the original controlled AC-SVAL-01 document and the Pro research chat are
unavailable in this environment. No substitute formula, official AI score or
external processing of real calls was introduced.

## Remaining in this same slice

- Wire buyer fields during lead creation and list summaries; connect reviewed
  saved-call requirements with provenance and undo. Default extraction remains
  unchanged until that integration is complete. Check the app's supported
  languages and light/dark phone layouts.
- If later work needs a new migration/table, register it in the exact inventory
  and backup/restore parity contracts before PR verification.
- Obtain an authoritative buyer-score policy, implement its versioned formula
  and labelled per-call intent provenance, then wire threshold/settings, smart
  views and Home/queue counts. Preserve unknown scores as unknown.
- Run touched backend/full web/browser checks and normal unchanged PR CI; one
  P1-1 PR only when the entire slice is reviewable. Driver merges/releases.
- Record staging and real-phone proof only against actual supplied builds and
  accounts. The prior P0-6/P0-7 deployed proof is still pending separately.

Tests use fictional buyer statements and a disposable local test database.
